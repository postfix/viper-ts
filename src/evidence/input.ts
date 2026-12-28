// The one internal form of an input, the two forms that files hold, and the sizes that have a limit (design
// "Inputs"). It imports nothing that loads the typescript package.
import { isDeepStrictEqual } from "node:util";
import { stableStringify } from "../json.ts";
import type { ArrayType } from "../frontend/records.ts";
import type { Parameter } from "../frontend/subset.ts";
import { domainType, MAX_RECORD_PARAMETERS, type Nullish, type Value, type ValueType } from "../values.ts";

export interface Reference { type: "record"; ref: string }
export interface FieldObject { id: string; fields: Record<string, Value>; elements?: never }
/** An array: in an input, one value or record reference for each element. */
export type ElementValue = Value | Reference;
export interface ElementObject { id: string; elements: ElementValue[]; fields?: never }
export type InputObject = FieldObject | ElementObject;
/** An array after a call: its length, and the values or references at its own indexes. */
export interface ElementHeap { id: string; length: number; elements: Record<string, ElementValue>; fields?: never }
export type HeapObject = FieldObject | ElementHeap;
export interface Input { arguments: (Value | Reference)[]; objects: InputObject[] }
// The form in files, receipts and the harness: a list of values when no argument is a record.
export type FileInput = Value[] | Input;

export const fromFile = (file: FileInput): Input => (Array.isArray(file) ? { arguments: file, objects: [] } : file);

export const toFile = (input: Input): FileInput =>
  (input.arguments.some(({ type }) => type === "record") ? input : (input.arguments as Value[]));

// Sorted keys and no spaces, so that equal inputs have one text, also for the witness digest of a receipt.
export const canonicalInput = (input: Input): string => stableStringify(toFile(input));

// What the objects of one parameter are: a record, or an array of one element type.
const representation = (parameter: Parameter) => (parameter.type === "array" ? domainType(`${parameter.element}[]`, parameter.literals, parameter.nullable) : parameter.type);

// A value outside a declared domain is no input of the target.
const outside = (value: Value | Reference, literals?: readonly string[]) =>
  literals !== undefined && value.type === "string" && !literals.includes(value.value);

export type ElementDomain = Pick<ArrayType, "element" | "literals" | "nullable">;
type RecordElementField = Extract<Parameter, { type: "array"; element: "record" }>['fields'][number];
export interface RecordElementDomain { element: "record"; fields: readonly (readonly RecordElementField[])[] }
export type InputElementDomain = ElementDomain | RecordElementDomain;
type ElementDomainParameter = Omit<Partial<ElementDomain>, "element"> & {
  type: string; element?: ValueType | "record"; fields?: readonly RecordElementField[];
};

// null, or what is wrong: the number and types of the arguments, the IDs, that each reference and each object is
// used, that two arguments with one object have one representation, and the exact fields of each record and the
// elements of each array with their types. The sizes are checked apart, see isTooLarge.
export function checkInput(input: Input, parameters: readonly Parameter[]): string | null {
  const { arguments: values, objects } = input;
  if (values.length !== parameters.length) return `needs ${parameters.length} values`;
  const wrong = parameters.find((parameter, i) => values[i]!.type !== (parameter.type === "array" ? "record" : parameter.type) &&
    !(parameter.type !== "array" && "nullable" in parameter && parameter.nullable?.includes(values[i]!.type as Nullish)));
  if (wrong) return `needs a ${wrong.type} for ${wrong.name}`;
  const stray = parameters.find((parameter, i) => "literals" in parameter && outside(values[i] as Value, parameter.literals));
  if (stray) return `needs one of the strings of its type for ${stray.name}`;
  if (objects.length > MAX_RECORD_PARAMETERS) return `has more than ${MAX_RECORD_PARAMETERS} objects`;
  if (objects.some(({ id }, n) => id !== `o${n}`)) return "needs objects with the IDs o0, o1 and so on, in this order";
  const places = new Map(objects.map(({ id }, n) => [id, n]));
  // Of each used object, in the order of the objects.
  const shapes: string[] = [];
  // The fields that the types of the parameters of each used record declare, together.
  const expected: Map<string, { type: ValueType; literals?: readonly string[]; nullable?: readonly Nullish[] }[]>[] = [];
  const arrays: Extract<Parameter, { type: "array" }>[][] = [];
  const sizes: number[] = [];
  const requirementsAdded = new Map<number, Set<Extract<Parameter, { type: "array" }>>>();
  const requireFields = (place: number, ref: string, fields: readonly { name: string; type: ValueType; literals?: readonly string[]; nullable?: readonly Nullish[] }[]): string | null => {
    const given = objects[place]!.fields;
    if (!given) return `needs the fields of ${ref}`;
    if ((sizes[place] ??= Object.keys(given).length) < fields.length) {
      const missing = fields.find(({ name }) => !Object.hasOwn(given, name));
      if (missing) return `needs the field ${missing.name} in ${ref}`;
    }
    const required = (expected[place] ??= new Map());
    for (const { name, type, literals, nullable } of fields) {
      const one = required.get(name) ?? [];
      one.push({ type, ...(literals && { literals }), ...(nullable && { nullable }) });
      required.set(name, one);
    }
    return null;
  };
  for (const [i, parameter] of parameters.entries()) {
    if (parameter.type !== "record" && parameter.type !== "array") continue;
    const { ref } = values[i] as Reference;
    const place = places.get(ref);
    if (place === undefined) return `refers to the unknown object ${ref}`;
    if (place > shapes.length) return "needs the IDs of the objects in order of first use by arguments and array elements";
    const shape = representation(parameter);
    if ((shapes[place] ??= shape) !== shape) return `gives ${ref} to ${parameter.name}, whose objects have another representation`;
    const object = objects[place]!;
    if (parameter.type === "array") {
      if (!object.elements) return `needs the elements in ${ref}`;
      (arrays[place] ??= []).push(parameter);
      const { length } = parameter;
      if (length !== undefined && object.elements.length !== length) return `needs ${length} elements in ${ref}`;
      continue;
    }
    // An object with fewer fields than the parameter declares lacks one of them. It is refused before the walk
    // over all of them, because a caller checks many inputs against one list.
    const error = requireFields(place, ref, parameter.fields);
    if (error) return error;
  }
  // Array elements introduce record objects only after every argument object, in array object/index order.
  for (const [n, object] of objects.entries()) {
    if (!object.elements) continue;
    const recordArrays = arrays[n]?.filter((parameter) => parameter.element === "record") ?? [];
    if (recordArrays.length === 0) continue;
    for (const [index, element] of object.elements.entries()) {
      if (element.type !== "record") return `needs a record for element ${index} of ${object.id}`;
      const place = places.get(element.ref);
      if (place === undefined) return `refers to the unknown object ${element.ref}`;
      if (place > shapes.length) return "needs the IDs of the objects in order of first use by arguments and array elements";
      if (shapes[place] !== undefined && shapes[place] !== "record") return `an array cannot be an element of ${object.id}`;
      const target = objects[place]!;
      if (!target.fields) return `an array cannot be an element of ${object.id}`;
      shapes[place] ??= "record";
      for (const parameter of recordArrays) {
        const seen = requirementsAdded.get(place) ?? new Set<Extract<Parameter, { type: "array" }>>();
        requirementsAdded.set(place, seen);
        if (seen.has(parameter)) continue;
        const error = requireFields(place, element.ref, parameter.fields);
        if (error) return error;
        seen.add(parameter);
      }
    }
  }
  if (shapes.length !== objects.length) return `has the unused object ${objects[shapes.length]!.id}`;
  for (const [n, { id, fields, elements }] of objects.entries()) {
    if (elements) {
      const parametersForArray = arrays[n]!;
      if (parametersForArray.some((parameter) => parameter.element === "record")) continue;
      const { element, nullable, literals } = parametersForArray[0]!;
      const other = elements.findIndex(({ type }) => type !== element && !nullable?.includes(type as Nullish));
      if (other >= 0) return `needs a ${element} for element ${other} of ${id}`;
      if (literals) {
        const stray = elements.findIndex((value) => value.type !== "record" && outside(value, literals));
        if (stray >= 0) return `needs one of the strings of its type for element ${stray} of ${id}`;
      }
      continue;
    }
    const extra = Object.keys(fields).find((name) => !expected[n]!.has(name));
    if (extra !== undefined) return `has the extra field ${extra} in ${id}`;
    for (const [name, requirements] of expected[n] ?? []) {
      if (!Object.hasOwn(fields, name)) return `needs the field ${name} in ${id}`;
      for (const { type, literals, nullable } of requirements) {
        if (fields[name]!.type !== type && !nullable?.includes(fields[name]!.type as Nullish)) return `needs a ${type} for the field ${name} of ${id}`;
        if (outside(fields[name]!, literals)) return `needs one of the strings of its type for the field ${name} of ${id}`;
      }
    }
  }
  return null;
}

/**
 * Whether what `after` says of an array of `type` values can follow from `before` and the writes that were seen, each
 * as a property name: the values have the type, each index that changed was written, and only a write at or behind the
 * end makes an array longer, to just behind it.
 */
export function followsFrom(
  before: ElementObject, after: ElementHeap, domain: InputElementDomain, written: ReadonlySet<string>,
  entry?: ReadonlyMap<string, InputObject>,
): boolean {
  const correct = new Map<string, boolean>();
  const fits = (value: ElementValue): boolean => {
    if (domain.element !== "record") {
      return (value.type === domain.element || !!domain.nullable?.includes(value.type as Nullish)) && !outside(value, domain.literals);
    }
    if (value.type !== "record") return false;
    const known = correct.get(value.ref);
    if (known !== undefined) return known;
    const fields = entry?.get(value.ref)?.fields;
    const matched = fields !== undefined && domain.fields.every((group) => group.every(({ name, type, literals, nullable }) => {
      const field = Object.hasOwn(fields, name) ? fields[name]! : undefined;
      return field !== undefined && (field.type === type || nullable?.includes(field.type as Nullish)) && !outside(field, literals);
    }));
    correct.set(value.ref, matched);
    return matched;
  };
  const { length, elements } = after;
  const was = before.elements.length;
  if (length < was || (length > was && (!written.has(String(length - 1)) || !Object.hasOwn(elements, String(length - 1))))) return false;
  const indexes = Object.keys(elements);
  return indexes.every((key) => {
    const value = elements[key]!;
    return Number(key) < length && fits(value) &&
      (written.has(key) || isDeepStrictEqual(value, before.elements[Number(key)]));
  }) &&
    // No target of the subset removes an element.
    before.elements.every((_, i) => Object.hasOwn(elements, i));
}

/** By array object, the element domain of its array parameters, keeping each record field set intact. */
export function elementDomainsOf(
  { arguments: values }: Input, parameters: readonly ElementDomainParameter[],
): ReadonlyMap<string, InputElementDomain> {
  const domains = new Map<string, InputElementDomain>();
  for (const [i, value] of values.entries()) {
    const parameter = parameters[i];
    if (value.type !== "record" || parameter?.element === undefined) continue;
    if (parameter.element === "record") {
      const fields = parameter.fields ?? [];
      const previous = domains.get(value.ref);
      const groups = previous?.element === "record" && previous.fields.some((group) => group === fields)
        ? previous.fields : [...(previous?.element === "record" ? previous.fields : []), fields];
      domains.set(value.ref, { element: "record", fields: groups });
      continue;
    }
    const { element, nullable, literals } = parameter;
    domains.set(value.ref, { element, ...(nullable && { nullable }), ...(literals && { literals }) });
  }
  return domains;
}

// Design "Limits" and "Size": the text of a value and 100 bytes for it, for each reference and each object.
const PART = 100;
// No input of at most 128 KiB has more elements than this, as each counts at least as one part.
export const MAX_ELEMENTS = Math.floor((128 * 1024) / PART);
const valueText = (value: ElementValue) => ("value" in value ? String(value.value).length : 0) + PART;

/** Of a final heap, which is written into the receipt. */
// An element counts as its value and 100, and a field also as its name.
export const heapText = (heap: readonly (InputObject | HeapObject)[]): number => heap.reduce((sum, { fields, elements }) =>
  (elements ? Object.values(elements).reduce((inner, value) => inner + valueText(value), sum + PART)
    : Object.entries(fields).reduce((inner, [name, value]) => inner + name.length + valueText(value), sum + PART)), 0);

export const inputText = (input: Input): number =>
  input.arguments.reduce((sum, value) => sum + (value.type === "record" ? PART : valueText(value)), heapText(input.objects));

// An input that was found is written into the receipt, so one input has a limit.
export const isTooLarge = (input: Input): boolean => inputText(input) > 128 * 1024;
