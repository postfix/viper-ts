// The one internal form of an input, the two forms that files hold, and the sizes that have a limit (design
// "Inputs"). It imports nothing that loads the typescript package.
import { stableStringify } from "../json.ts";
import type { Parameter } from "../frontend/subset.ts";
import type { Nullish, Value, ValueType } from "../values.ts";

export interface Reference { type: "record"; ref: string }
export interface InputObject { id: string; fields: Record<string, Value> }
export interface Input { arguments: (Value | Reference)[]; objects: InputObject[] }
// The form in files, receipts and the harness: a list of values when no argument is a record.
export type FileInput = Value[] | Input;

export const fromFile = (file: FileInput): Input => (Array.isArray(file) ? { arguments: file, objects: [] } : file);

export const toFile = (input: Input): FileInput =>
  (input.arguments.some(({ type }) => type === "record") ? input : (input.arguments as Value[]));

// Sorted keys and no spaces, so that equal inputs have one text, also for the witness digest of a receipt.
export const canonicalInput = (input: Input): string => stableStringify(toFile(input));

// null, or what is wrong: the number and types of the arguments, the IDs, that each reference and each object is
// used, and the exact fields of each object with their types. The sizes are checked apart, see isTooLarge.
export function checkInput(input: Input, parameters: readonly Parameter[]): string | null {
  const { arguments: values, objects } = input;
  if (values.length !== parameters.length) return `needs ${parameters.length} values`;
  const wrong = parameters.find((parameter, i) => values[i]!.type !== parameter.type &&
    !(parameter.type !== "record" && parameter.nullable?.includes(values[i]!.type as Nullish)));
  if (wrong) return `needs a ${wrong.type} for ${wrong.name}`;
  // A value outside a declared domain is no input of the target.
  const outside = (value: Value, literals?: readonly string[]) =>
    literals !== undefined && value.type === "string" && !literals.includes(value.value);
  const stray = parameters.find((parameter, i) => parameter.type !== "record" && outside(values[i] as Value, parameter.literals));
  if (stray) return `needs one of the strings of its type for ${stray.name}`;
  if (objects.some(({ id }, n) => id !== `o${n}`)) return "needs objects with the IDs o0, o1 and so on, in this order";
  const places = new Map(objects.map(({ id }, n) => [id, n]));
  // The fields that the types of the parameters of each used object declare, together.
  const expected: Map<string, ValueType>[] = [];
  // By object and field.
  const domains = new Map<string, readonly string[]>();
  const absent = new Map<string, readonly Nullish[]>();
  const sizes: number[] = [];
  for (const [i, parameter] of parameters.entries()) {
    if (parameter.type !== "record") continue;
    const { ref } = values[i] as Reference;
    const place = places.get(ref);
    if (place === undefined) return `refers to the unknown object ${ref}`;
    if (place > expected.length) return "needs the IDs of the objects in the order in which the arguments first use them";
    // An object with fewer fields than the parameter declares lacks one of them. It is refused before the walk
    // over all of them, because a caller checks many inputs against one list.
    const given = objects[place]!.fields;
    if ((sizes[place] ??= Object.keys(given).length) < parameter.fields.length) {
      const missing = parameter.fields.find(({ name }) => !Object.hasOwn(given, name));
      if (missing) return `needs the field ${missing.name} in ${ref}`;
    }
    const fields = (expected[place] ??= new Map());
    for (const { name, type, literals, nullable } of parameter.fields) {
      fields.set(name, type);
      if (literals) domains.set(`${place} ${name}`, literals);
      if (nullable) absent.set(`${place} ${name}`, nullable);
    }
  }
  if (expected.length !== objects.length) return `has the unused object ${objects[expected.length]!.id}`;
  for (const [n, { id, fields }] of objects.entries()) {
    const extra = Object.keys(fields).find((name) => !expected[n]!.has(name));
    if (extra !== undefined) return `has the extra field ${extra} in ${id}`;
    for (const [name, type] of expected[n]!) {
      if (!Object.hasOwn(fields, name)) return `needs the field ${name} in ${id}`;
      if (fields[name]!.type !== type && !absent.get(`${n} ${name}`)?.includes(fields[name]!.type as Nullish)) return `needs a ${type} for the field ${name} of ${id}`;
      if (outside(fields[name]!, domains.get(`${n} ${name}`))) return `needs one of the strings of its type for the field ${name} of ${id}`;
    }
  }
  return null;
}

// Design "Limits" and "Size": the text of a value and 100 bytes for it, for each reference and each object.
const PART = 100;
const valueText = (value: Value) => ("value" in value ? String(value.value).length : 0) + PART;

/** Of a final heap, which is written into the receipt. */
export const heapText = (heap: readonly InputObject[]): number => heap.reduce((sum, { fields }) =>
  Object.entries(fields).reduce((inner, [name, value]) => inner + name.length + valueText(value), sum + PART), 0);

export const inputText = (input: Input): number =>
  input.arguments.reduce((sum, value) => sum + (value.type === "record" ? PART : valueText(value)), heapText(input.objects));

// An input that was found is written into the receipt, so one input has a limit.
export const isTooLarge = (input: Input): boolean => inputText(input) > 128 * 1024;
