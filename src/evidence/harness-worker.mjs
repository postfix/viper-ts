// Runs inside the worker of harness.mjs: loads the target once and runs one input after the other. What it
// sends ends up in a line that the host validates.
import { parentPort, workerData } from "node:worker_threads";
// Static, because import() would call an exported function named "then".
import * as module from "./module.mjs";

// The built-ins for objects, copied before the first call of the target. Loading the module runs no code of the
// project, which the eligibility check ensures. This is no protection against code in this realm (R-SEC-04).
const RealProxy = Proxy;
const {
  get, set, has, ownKeys, getOwnPropertyDescriptor, deleteProperty, getPrototypeOf, setPrototypeOf, isExtensible,
  preventExtensions, defineProperty: reflectDefineProperty,
} = Reflect;
const { defineProperty } = Object;
const { isArray } = Array;
const { fromCharCode } = String;
const { charCodeAt } = String.prototype;

// A number travels as the 16 hex digits of its bits, never as a decimal text.
const view = new DataView(new ArrayBuffer(8));

function decode({ type, value }) {
  switch (type) {
    case "bigint":
      return BigInt(value);
    case "boolean":
      return value;
    case "number":
      view.setBigUint64(0, BigInt(`0x${value}`));
      return view.getFloat64(0);
    case "string": {
      let text = "";
      for (let i = 0; i < value.length; i += 4) text += fromCharCode(Number(`0x${value.slice(i, i + 4)}`));
      return text;
    }
    case "null":
      return null;
    case "undefined":
      return undefined;
    default:
      throw new Error(`Unknown type of an input: ${type}`);
  }
}

function numberDigits(value) {
  // One NaN: its bits are not read, because JavaScript cannot tell one NaN from another.
  if (Number.isNaN(value)) return "7ff8000000000000";
  view.setFloat64(0, value);
  return view.getBigUint64(0).toString(16).padStart(16, "0");
}

// Four hex digits for each UTF-16 code unit, unit by unit, so that a lone surrogate stays as it is.
function stringDigits(value) {
  let text = "";
  for (let i = 0; i < value.length; i++) text += Reflect.apply(charCodeAt, value, [i]).toString(16).padStart(4, "0");
  return text;
}

function encode(value) {
  if (typeof value === "bigint") return { type: "bigint", value: String(value) };
  if (typeof value === "boolean") return { type: "boolean", value };
  if (typeof value === "number") return { type: "number", value: numberDigits(value) };
  if (typeof value === "string") return { type: "string", value: stringDigits(value) };
  if (value === null) return { type: "null" };
  if (value === undefined) return { type: "undefined" };
  return { type: "other" };
}

// A thrown value can be anything, also one whose name or message cannot be read
// as text. The fixed name is not RangeError, which could count as a violation.
function describe(error) {
  try {
    return { name: String(error?.name), message: String(error?.message) };
  } catch {
    return { name: "Error", message: "The thrown value cannot be described" };
  }
}

// An own data property like one of an object literal.
function define(object, name, value) {
  defineProperty(object, name, { value, writable: true, enumerable: true, configurable: true });
}

// A proxy that notes what is done with the object and then does it on the object. A target of the subset only
// reads and writes fields, elements and `length`, so everything else is "other".
function watch(id, object, note) {
  const access = (operation, property) => note(typeof property === "string" ? operation : "other", id, String(property));
  const other = (operation, named) => (target, key, ...rest) => {
    note("other", id, named ? String(key) : "");
    return operation(target, key, ...rest);
  };
  return new RealProxy(object, {
    // Without the receiver, which would send the operation through the proxy again.
    get: (target, property) => (access("read", property), get(target, property)),
    set: (target, property, value) => (access("write", property), set(target, property, value)),
    has: other(has, true),
    deleteProperty: other(deleteProperty, true),
    defineProperty: other(reflectDefineProperty, true),
    getOwnPropertyDescriptor: other(getOwnPropertyDescriptor, true),
    ownKeys: other(ownKeys),
    getPrototypeOf: other(getPrototypeOf),
    setPrototypeOf: other(setPrototypeOf),
    isExtensible: other(isExtensible),
    preventExtensions: other(preventExtensions),
  });
}

// The fields of each object after the call, read through their descriptors, so that no getter runs. Of an array:
// its length, and the values at the indexes below it that are own keys.
const heapOf = (objects, ids) => [...objects].map(([id, object]) => {
  if (isArray(object)) {
    const { length } = object;
    const elements = {};
    for (const key of ownKeys(object)) {
      const index = typeof key === "string" ? key >>> 0 : length;
      if (index >= length || `${index}` !== key) continue;
      const value = getOwnPropertyDescriptor(object, key).value;
      const ref = ids.get(value);
      define(elements, key, ref === undefined ? encode(value) : { type: "record", ref });
    }
    return { id, length, elements };
  }
  const fields = {};
  for (const key of ownKeys(object)) define(fields, String(key), encode(getOwnPropertyDescriptor(object, key).value));
  return { id, fields };
});

function call(name, args) {
  try {
    return { returned: encode(module[name](...args)) };
  } catch (error) {
    return { threw: describe(error) };
  }
}

// One run of an input with objects, on new objects. `seen` gives what the function gets for each of them.
function runOnObjects(name, input, seen) {
  const objects = new Map(input.objects.map(({ id, elements }) => [id, elements ? [] : {}]));
  const given = new Map([...objects].map(([id, object]) => [id, seen(id, object)]));
  const ids = new Map([...given].map(([id, object]) => [object, id]));
  const resolve = (value) => value.type === "record" ? given.get(value.ref) : decode(value);
  // Fill the raw objects after creating every alias, before the target can make a recorded access.
  for (const { id, fields, elements } of input.objects) {
    const object = objects.get(id);
    if (elements) for (let i = 0; i < elements.length; i++) define(object, i, resolve(elements[i]));
    else for (const name of ownKeys(fields)) define(object, name, decode(fields[name]));
  }
  // Outside call(): an input that cannot be read is not an error that the target threw.
  const args = input.arguments.map(resolve);
  return { ...call(name, args), heap: heapOf(objects, ids) };
}

// Two runs: one with plain objects, which gives the result and the final heap, and one with proxies, which gives
// the accesses. The second is there for the accesses alone, so it must do the same as the first.
function withObjects(name, input) {
  const plain = runOnObjects(name, input, (id, object) => object);
  // Each operation, object and field once, in the order of its first time.
  const accesses = new Map();
  const note = (operation, object, field) => accesses.set(JSON.stringify([operation, object, field]), { operation, object, field });
  const watched = runOnObjects(name, input, (id, object) => watch(id, object, note));
  return { ...plain, accesses: [...accesses.values()], agree: JSON.stringify(plain) === JSON.stringify(watched) };
}

// One input at a time. A list is an input without objects. Its values are read outside call().
parentPort.on("message", (input) => {
  const { export: name } = workerData;
  parentPort.postMessage(Array.isArray(input) ? call(name, input.map(decode)) : withObjects(name, input));
});
parentPort.postMessage("ready");
