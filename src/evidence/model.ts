// Reads Silicon's `variables` counterexample. It is only a suggestion: replay checks what it says.
import { MAX_ELEMENTS } from "./input.ts";
import { isDeepStrictEqual } from "node:util";
import { baseOf, elementLiteralsOf, elementOf, isTagged, type ArrayKind, type ScalarType, type Value, type ValueType } from "../values.ts";
import type { Input } from "./input.ts";

// `name` is the Viper name of the parameter, such as v0_x. `entry` is null for a modeled field without an effect.
export type ModelParameter =
  | { name: string; type: ScalarType }
  // `length` is the name under which the program keeps the array's length. Its elements are not listed.
  | { name: string; type: ArrayKind; length: string; tupleLength?: number }
  | { name: string; type: "record"; fields: { name: string; type: ScalarType; entry: string | null }[] };

// Z3 writes a negative number as (- 5), and Silicon writes a stored literal as -5.
const BIGINT = /^(?:(0|-?[1-9][0-9]*)|\(- ([1-9][0-9]*)\))$/;

// The values of a number that Z3 writes by name, as their bits.
const NAMED = new Map([
  ["(_ NaN 11 53)", "7ff8000000000000"],
  ["(_ +zero 11 53)", "0000000000000000"],
  ["(_ -zero 11 53)", "8000000000000000"],
  ["(_ +oo 11 53)", "7ff0000000000000"],
  ["(_ -oo 11 53)", "fff0000000000000"],
]);
// Every other number: its sign, exponent and fraction.
const FP = /^\(fp \(_ bv([01]) 1\) \(_ bv(0|[1-9][0-9]{0,3}) 11\) \(_ bv(0|[1-9][0-9]{0,15}) 52\)\)$/;

function numberDigits(text: string): string | undefined {
  const found = FP.exec(text);
  if (!found) return NAMED.get(text);
  const [sign, exponent, fraction] = [BigInt(found[1]!), BigInt(found[2]!), BigInt(found[3]!)];
  // An infinity, a NaN and a zero have their names, so these fields do not stand for them.
  if (exponent > 2046n || fraction >= 1n << 52n || (exponent === 0n && fraction === 0n)) return undefined;
  return ((sign << 63n) | (exponent << 52n) | fraction).toString(16).padStart(16, "0");
}

function read(text: string, type: ValueType): Value | null {
  switch (type) {
    case "boolean":
      return text === "true" || text === "false" ? { type, value: text === "true" } : null;
    case "number": {
      const value = numberDigits(text);
      return value === undefined ? null : { type, value };
    }
    case "bigint": {
      const found = BIGINT.exec(text);
      return found && { type, value: found[1] ?? `-${found[2]}` };
    }
    // A sequence of Silicon's counterexample is not decoded. The search and a witness file give such inputs.
    case "string":
      return null;
  }
}

const REFERENCE = /^\$Ref!val!(0|[1-9][0-9]*)$/;

// The first value of each type's fixed list in the witness search. A field without an effect is not in the
// model: no requires clause can read it under this name, so any value serves.
const UNLISTED: Record<ValueType, Value> = {
  bigint: { type: "bigint", value: "0" },
  boolean: { type: "boolean", value: true },
  number: { type: "number", value: "0000000000000000" },
  string: { type: "string", value: "" },
};


const arrayElementDefault = (array: ArrayKind): Value => {
  const literal = elementLiteralsOf(array)?.[0];
  return literal === undefined ? UNLISTED[elementOf(array) as ValueType] : { type: "string", value: literal };
};

// An object of the input that is read: a record with its fields, or an array with its length.
type Found = { id: string } & (
  | { fields: Map<string, { type: ScalarType; value: Value | null }>; array?: never; length?: never }
  | { fields?: never; array: ArrayKind; length: number }
);

// The input, or null when a parameter or a value at entry has no readable value, or when one field of one
// object has two different values.
export function readCounterexample(model: Record<string, string> | undefined, parameters: readonly ModelParameter[]): Input | null {
  if (model === undefined) return null;
  const textOf = (name: string) => (Object.hasOwn(model, name) ? model[name]! : undefined);
  const values: Input["arguments"] = [];
  // By the text of the reference, in the order in which the arguments first use them. A field has null until
  // one of the parameters gives its value at entry.
  const objects = new Map<string, Found>();
  for (const parameter of parameters) {
    const text = textOf(parameter.name);
    if (text === undefined) return null;
    if ("length" in parameter) {
      if (!REFERENCE.test(text) || parameter.type === "record[]") return null;
      const found = read(textOf(parameter.length) ?? "", "bigint");
      // A longer array than this is no input of at most 128 KiB.
      const length = found?.type === "bigint" ? Number(found.value) : -1;
      if (length < 0 || length > MAX_ELEMENTS || (parameter.tupleLength !== undefined && length !== parameter.tupleLength)) return null;
      let object = objects.get(text);
      if (!object) objects.set(text, (object = { id: `o${objects.size}`, array: parameter.type, length }));
      // One array has one length and one element type, and no record is an array.
      if (object.array !== parameter.type || object.length !== length) return null;
      values.push({ type: "record", ref: object.id });
      continue;
    }
    if (parameter.type !== "record") {
      // A tagged value is two variables of the program, which are not read: the search gives such inputs.
      if (isTagged(parameter.type)) return null;
      const value = read(text, parameter.type as ValueType);
      if (value === null) return null;
      values.push(value);
      continue;
    }
    if (!REFERENCE.test(text)) return null;
    let object = objects.get(text);
    if (!object) objects.set(text, (object = { id: `o${objects.size}`, fields: new Map() }));
    if (!object.fields) return null;
    values.push({ type: "record", ref: object.id });
    for (const { name, type, entry } of parameter.fields) {
      let field = object.fields.get(name);
      if (!field) object.fields.set(name, (field = { type, value: null }));
      if (entry === null) continue;
      // A tagged value is two variables of the program, which are not read: the search gives such inputs.
      if (isTagged(type)) return null;
      const given = textOf(entry);
      const value = given === undefined ? null : read(given, type as ValueType);
      if (value === null || (field.value !== null && !isDeepStrictEqual(field.value, value))) return null;
      field.value = value;
    }
  }
  return {
    arguments: values,
    objects: [...objects.values()].map(({ id, fields, array, length }) => (fields
      ? { id, fields: Object.fromEntries([...fields].map(([name, { type, value }]) => [name, value ?? UNLISTED[baseOf(type) as ValueType]])) }
      : { id, elements: Array<Value>(length).fill(arrayElementDefault(array)) })),
  };
}
