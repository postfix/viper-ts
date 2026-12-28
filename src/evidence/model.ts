// Reads Silicon's `variables` counterexample. It is only a suggestion: replay checks what it says.
import { MAX_ELEMENTS } from "./input.ts";
import { isDeepStrictEqual } from "node:util";
import type { Parameter } from "../frontend/subset.ts";
import { baseOf, elementLiteralsOf, elementOf, isTagged, type ArrayKind, type ScalarType, type Value, type ValueType } from "../values.ts";
import type { Input, Reference } from "./input.ts";

// `name` is the Viper name of the parameter, such as v0_x. `entry` is null for a modeled field without an effect.
export interface ModelField { name: string; type: ScalarType; entry: string | null; literals?: readonly string[] }
export interface ModelRecordSlot { index: number; reference: string; fields: readonly ModelField[] }
type ScalarArrayKind = Exclude<ArrayKind, "record[]">;
export type ModelParameter =
  | { name: string; type: ScalarType }
  // `length` is the name under which the program keeps the array's length. Its elements are not listed.
  | { name: string; type: ScalarArrayKind; length: string; tupleLength?: number }
  // Each array slot has a named reference and the modeled fields of the record it points to.
  | { name: string; type: "record[]"; length: string; tupleLength?: number; slots: readonly ModelRecordSlot[] }
  | { name: string; type: "record"; fields: readonly ModelField[] };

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

const fieldDefault = (type: ScalarType, literals?: readonly string[]): Value =>
  (literals && literals.length > 0 ? { type: "string", value: literals[0]! } : UNLISTED[baseOf(type) as ValueType]);

// An object of the input that is read: a record with its fields, or an array with its length.
type Found = { id: string } & (
  | { fields: Map<string, { type: ScalarType; value: Value | null; literals?: readonly string[] }>; array?: never; length?: never; elements?: never }
  | { fields?: never; array: ArrayKind; length: number; elements?: (Value | Reference)[] }
);

// The input, or null when a parameter or a value at entry has no readable value, or when one field of one
// object has two different values.
export function readCounterexample(
  model: Record<string, string> | undefined,
  parameters: readonly ModelParameter[],
  inputDomain?: readonly Parameter[],
): Input | null {
  if (model === undefined) return null;
  const textOf = (name: string) => (Object.hasOwn(model, name) ? model[name]! : undefined);
  const domainLiteralsFor = (index: number): ReadonlyMap<string, readonly string[]> | undefined => {
    const parameter = inputDomain?.[index];
    if (!parameter || !("fields" in parameter)) return undefined;
    const map = new Map<string, readonly string[]>();
    for (const field of parameter.fields) if (field.literals) map.set(field.name, field.literals);
    return map.size > 0 ? map : undefined;
  };
  const values: Input["arguments"] = [];
  // By the text of the reference, in the order in which the arguments first use them. A field has null until
  // one of the parameters gives its value at entry.
  const objects = new Map<string, Found>();
  const recordFor = (reference: string): Extract<Found, { fields: Map<string, unknown> }> | undefined => {
    let object = objects.get(reference);
    if (!object) objects.set(reference, (object = { id: `o${objects.size}`, fields: new Map() }));
    return object.fields ? object as Extract<Found, { fields: Map<string, unknown> }> : undefined;
  };
  const addFields = (
    object: Extract<Found, { fields: Map<string, unknown> }>,
    fields: readonly ModelField[],
    domainLiterals?: ReadonlyMap<string, readonly string[]>,
  ): boolean => {
    const seen = new Set<string>();
    for (const { name, type, entry, literals } of fields) {
      if (seen.has(name)) return false;
      seen.add(name);
      const nextLiterals = literals ?? domainLiterals?.get(name);
      if (nextLiterals && nextLiterals.length === 0) return false;
      let field = object.fields.get(name);
      if (!field) object.fields.set(name, (field = { type, value: null, ...(nextLiterals && { literals: nextLiterals }) }));
      else {
        if (field.type !== type) return false;
        if (nextLiterals) {
          field.literals = field.literals
            ? field.literals.filter((literal) => nextLiterals.includes(literal))
            : nextLiterals;
          if (field.literals.length === 0) return false;
        }
      }
      if (entry === null) continue;
      // A tagged value is two variables of the program, which are not read: the search gives such inputs.
      if (isTagged(type)) return false;
      const given = textOf(entry);
      const value = given === undefined ? null : read(given, type as ValueType);
      if (value === null || (field.value !== null && !isDeepStrictEqual(field.value, value))) return false;
      field.value = value;
    }
    return true;
  };
  for (const [parameterIndex, parameter] of parameters.entries()) {
    const text = textOf(parameter.name);
    if (text === undefined) return null;
    if ("length" in parameter) {
      if (!REFERENCE.test(text)) return null;
      const found = read(textOf(parameter.length) ?? "", "bigint");
      // A longer array than this is no input of at most 128 KiB.
      const length = found?.type === "bigint" ? Number(found.value) : -1;
      if (length < 0 || length > MAX_ELEMENTS || (parameter.tupleLength !== undefined && length !== parameter.tupleLength)) return null;
      let object = objects.get(text);
      if (!object) objects.set(text, (object = { id: `o${objects.size}`, array: parameter.type, length }));
      if (object.array !== parameter.type || object.length !== length) return null;
      if (parameter.type === "record[]") {
        if (parameter.slots.length < length || parameter.slots.length > MAX_ELEMENTS) return null;
        const elements: Reference[] = Array(length);
        const indexes = new Set<number>();
        const domainLiterals = domainLiteralsFor(parameterIndex);
        let shape: string | undefined;
        for (const slot of parameter.slots) {
          if (!Number.isSafeInteger(slot.index) || slot.index < 0 || slot.index >= parameter.slots.length || indexes.has(slot.index)) return null;
          indexes.add(slot.index);
          if (slot.index >= length) continue;
          const slotShape = JSON.stringify([...slot.fields].map(({ name, type }) => [name, type])
            .sort(([a], [b]) => String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
          if (shape !== undefined && shape !== slotShape) return null;
          shape = slotShape;
          const reference = textOf(slot.reference);
          if (reference === undefined || !REFERENCE.test(reference)) return null;
          const record = recordFor(reference);
          if (!record || !addFields(record, slot.fields, domainLiterals)) return null;
          elements[slot.index] = { type: "record", ref: record.id };
        }
        if (indexes.size !== parameter.slots.length) return null;
        if (object.elements && !isDeepStrictEqual(object.elements, elements)) return null;
        object.elements = elements;
        values.push({ type: "record", ref: object.id });
        continue;
      }
      // One scalar array has one length and element type.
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
    const object = recordFor(text);
    if (!object || !addFields(object, parameter.fields, domainLiteralsFor(parameterIndex))) return null;
    values.push({ type: "record", ref: object.id });
  }
  // Canonical IDs follow argument references first, then references in array elements. Slot records may
  // have been discovered while reading the first array argument, before later direct record arguments.
  const byId = new Map([...objects.values()].map((object) => [object.id, object]));
  const ordered: Found[] = [];
  const orderedIds = new Set<string>();
  const add = (id: string): void => {
    if (orderedIds.has(id)) return;
    const object = byId.get(id);
    if (!object) return;
    orderedIds.add(id);
    ordered.push(object);
  };
  for (const value of values) if (value.type === "record") add(value.ref);
  for (const object of objects.values()) {
    if (object.elements) for (const element of object.elements) if (element.type === "record") add(element.ref);
  }
  if (ordered.length !== objects.size) return null;
  const canonicalIds = new Map(ordered.map((object, index) => [object.id, `o${index}`]));
  const reference = (value: Reference): Reference => ({ type: "record", ref: canonicalIds.get(value.ref)! });
  return {
    arguments: values.map((value) => value.type === "record" ? reference(value) : value),
    objects: ordered.map(({ id, fields, array, length, elements }) => {
      const canonicalId = canonicalIds.get(id)!;
      return fields
        ? { id: canonicalId, fields: Object.fromEntries([...fields].map(([name, { type, value, literals }]) => [name, value ?? fieldDefault(type, literals)])) }
        : { id: canonicalId, elements: elements
          ? elements.map((element) => element.type === "record" ? reference(element) : element)
          : Array<Value>(length).fill(arrayElementDefault(array)) };
    }),
  };
}
