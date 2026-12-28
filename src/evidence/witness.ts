// Finds an input that satisfies the preconditions (design "Witness search" and "Witness file").
import { baseOf, domainType, elementOf, isArray, MAX_RECORD_PARAMETERS, type Nullish, type ScalarType, type ValueType } from "../values.ts";
import { setImmediate } from "node:timers/promises";
import { readPrecondition, type ProgramRun } from "../decision.ts";
import { argumentsOf, clauseValue, concrete, JS_NULL, JS_UNDEFINED, OutOfWork, Work, WORK_BUDGET, type Concrete, type Operand, type RecordObject } from "../evaluate.ts";
import { JsonInputError, loadSchema, parseProjectJson } from "../json.ts";
import type { Parameter } from "../frontend/subset.ts";
import type { Clause, Expression, FunctionIr, Statement, Type } from "../lower/ir.ts";
import { nextHigher, nextLower, numberText, stringText, type Value } from "../values.ts";
import { checkInput, fromFile, isTooLarge, MAX_ELEMENTS, toFile, type FileInput, type Input } from "./input.ts";
import { integralConstant } from "../lower/lengths.ts";
import { readCounterexample, type ModelParameter } from "./model.ts";
import type { NonVacuity } from "./receipt.ts";

export class WitnessError extends Error {
  readonly reasonCode: "INVALID_WITNESS_FILE" | "INPUT_TOO_LARGE";

  constructor(reasonCode: WitnessError["reasonCode"], message: string) {
    super(`witness file: ${message}`);
    this.reasonCode = reasonCode;
  }
}

const validate = loadSchema("witnesses");

interface Entry { file: string; symbol: string; inputs: FileInput[] }

// The format is checked for the whole run. The result has the inputs of each target, in the order of `targets`.
export async function readWitnesses(bytes: Uint8Array, targets: readonly { file: string; symbol: string }[]): Promise<Input[][]> {
  let entries: Entry[];
  try {
    ({ targets: entries } = await parseProjectJson<{ targets: Entry[] }>(bytes, { maxBytes: 1 << 20, validate }));
  } catch (error) {
    if (!(error instanceof JsonInputError)) throw error;
    throw new WitnessError(error.kind === "too_large" ? "INPUT_TOO_LARGE" : "INVALID_WITNESS_FILE", error.message);
  }
  const key = ({ file, symbol }: { file: string; symbol: string }) => JSON.stringify([file, symbol]);
  const places = new Map(targets.map((target, i) => [key(target), i]));
  const inputs: (Input[] | undefined)[] = targets.map(() => undefined);
  for (const entry of entries) {
    const place = places.get(key(entry));
    if (place === undefined) throw new WitnessError("INVALID_WITNESS_FILE", `${key(entry)} is not a target of the contracts`);
    if (inputs[place]) throw new WitnessError("INVALID_WITNESS_FILE", `${key(entry)} is listed twice`);
    inputs[place] = entry.inputs.map(fromFile);
  }
  return inputs.map((list) => list ?? []);
}

// The values of one target: null, or why it ends with INVALID_WITNESS_FILE.
export function checkWitnesses(inputs: readonly Input[], parameters: readonly Parameter[]): string | null {
  for (const [i, input] of inputs.entries()) {
    const problem = isTooLarge(input) ? "is longer than 128 KiB" : checkInput(input, parameters);
    if (problem !== null) return `witness file: inputs[${i}] ${problem}`;
  }
  return null;
}

const MAX_CANDIDATES = 1000;

// The bigint, number and string literals of the expressions, from left to right. A minus before a literal
// belongs to it.
function literals(expression: Expression, found: (bigint | number | string)[]): void {
  switch (expression.kind) {
    case "literal":
      if (typeof expression.value !== "boolean" && expression.value !== null && expression.value !== undefined) found.push(expression.value);
      return;
    // A field that is read has no literal.
    case "variable":
    case "field":
      return;
    case "unary":
      if (expression.operator === "-" && expression.operand.kind === "literal") {
        // The minus of a bigint and of a number; TypeScript has no type for "either of the two".
        found.push(-(expression.operand.value as number));
      } else literals(expression.operand, found);
      return;
    case "length":
    case "wrap":
    case "narrow":
    case "array-length":
      literals(expression.operand, found);
      return;
    case "element-field":
      literals(expression.object, found);
      return;
    case "element":
      literals(expression.index, found);
      return;
    case "binary":
      literals(expression.left, found);
      literals(expression.right, found);
      return;
    case "conditional":
      for (const part of [expression.condition, expression.whenTrue, expression.whenFalse]) literals(part, found);
      return;
    case "array-literal":
      for (const value of expression.elements) literals(value, found);
      return;
    case "allocate":
      for (const { value } of expression.fields) literals(value, found);
      return;
    case "call":
      for (const argument of expression.arguments) literals(argument, found);
      return;
  }
}

function bodyLiterals(statements: readonly Statement[], found: (bigint | number | string)[]): void {
  for (const statement of statements) {
    if (statement.kind === "loop") {
      bodyLiterals(statement.test, found);
      literals(statement.condition, found);
      bodyLiterals(statement.body, found);
      bodyLiterals(statement.update, found);
    } else if (statement.kind === "if") {
      literals(statement.condition, found);
      bodyLiterals(statement.thenBody, found);
      bodyLiterals(statement.elseBody, found);
    } else literals(statement.value, found);
  }
}

// The loops of a body, also those inside others, in the order of their numbers, which is that of the source.
function loopsOf(body: readonly Statement[]): Extract<Statement, { kind: "loop" }>[] {
  const found: Extract<Statement, { kind: "loop" }>[] = [];
  const walk = (statements: readonly Statement[]): void => {
    for (const statement of statements) {
      if (statement.kind === "loop") {
        found.push(statement);
        walk(statement.body);
      } else if (statement.kind === "if") {
        walk(statement.thenBody);
        walk(statement.elseBody);
      }
    }
  };
  walk(body);
  return found.sort((a, b) => a.index - b.index);
}

const FIXED = [0n, ...[1n, 2n, 2n ** 31n, 2n ** 53n, 2n ** 64n].flatMap((n) => [n, -n])];

// 0.5 to the greatest subnormal, each followed by its negation.
const FIXED_NUMBERS = [
  0, -0, 1, -1, NaN, Infinity, -Infinity,
  ...[0.5, 2, 0.1, 2 ** 31, 2 ** 53, 5e-324, Number.MAX_VALUE, 2 ** -1022, 2 ** -1022 - 2 ** -1074].flatMap((n) => [n, -n]),
];

function bigintValues(found: readonly (bigint | number | string)[]): Value[] {
  const own = found.filter((n) => typeof n === "bigint");
  const values = new Set([...own.flatMap((n) => [n, n - 1n, n + 1n]), ...FIXED]);
  // No parameter can use more values than there are combinations.
  return [...values].slice(0, MAX_CANDIDATES).map((value) => ({ type: "bigint", value: String(value) }));
}

// For a target with Math: the ties of round, and the number below the first of them.
const MATH_NUMBERS = [1.5, -1.5, 2.5, -2.5, 0.49999999999999994];

// For a target with a bitwise operator or a shift on numbers: the edges of the 32 bits of a conversion. They come
// behind all other values, without neighbors: in front, they would push the small values that meet preconditions on
// several parameters out of the first inputs.
const BIT_EDGES = [2 ** 31 - 1, 2 ** 32, 2 ** 32 + 1];
const BIT_OPERATORS: ReadonlySet<unknown> = new Set(["&", "|", "^", "~", "<<", ">>", ">>>"]);

// Whether a node of the function is one of these operators on numbers, in the body or in a clause.
function hasBits(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  const { operator, type } = node as { operator?: unknown; type?: unknown };
  return (type === "number" && BIT_OPERATORS.has(operator)) || Object.values(node).some(hasBits);
}

function numberValues(found: readonly (bigint | number | string)[], math: boolean, bits: boolean): Value[] {
  const own = found.filter((n) => typeof n === "number");
  const values = [...own.flatMap((n) => [n, n - 1, n + 1, nextLower(n), nextHigher(n)]), ...FIXED_NUMBERS, ...(math ? MATH_NUMBERS : []), ...(bits ? BIT_EDGES : [])];
  // Repeats are told by the bits: a set of numbers would take 0 and -0 as one value.
  const texts = new Set(values.map(numberText));
  return [...texts].slice(0, MAX_CANDIDATES).map((value) => ({ type: "number", value }));
}

// The empty string, one letter and a lone surrogate.
const FIXED_STRINGS = ["", "a", "\ud800"];

function stringValues(found: readonly (bigint | number | string)[]): Value[] {
  const values = new Set([...found.filter((n) => typeof n === "string"), ...FIXED_STRINGS]);
  return [...values].slice(0, MAX_CANDIDATES).map((value) => ({ type: "string", value: stringText(value) }));
}

const BOOLEANS: Value[] = [{ type: "boolean", value: true }, { type: "boolean", value: false }];

// The invariants have the bounds of the loops, and the callees' preconditions what their arguments need.
const clausesOf = ({ requires, ensures, body, callees }: Pick<FunctionIr, "requires" | "ensures" | "body" | "callees">) => [
  ...requires, ...ensures, ...loopsOf(body).flatMap(({ invariants }) => invariants),
  ...callees.flatMap(({ fn }) => fn.requires),
];

// The values that a parameter of each type takes, in their order.
// The types that have a list of their own.
type Listed = ValueType | "record";
function valueLists({ requires, ensures, body, callees, math }: FunctionIr): Record<Listed, Value[]> {
  const found: (bigint | number | string)[] = [];
  for (const { expression } of clausesOf({ requires, ensures, body, callees })) literals(expression, found);
  bodyLiterals(body, found);
  // A record has no list: its slots are its fields, see candidates().
  return { bigint: bigintValues(found), boolean: BOOLEANS, number: numberValues(found, math === true, hasBits([clausesOf({ requires, ensures, body, callees }), body])), string: stringValues(found), record: [] };
}

// The list of a parameter or field: that of its type, or the strings of its literal union, one list for one union.
function listsOf(fn: FunctionIr): (type: Type, literals?: readonly string[], nullable?: readonly Nullish[]) => Value[] {
  const values = valueLists(fn);
  const domains = new Map<string, Value[]>();
  return (type, literals, nullable) => {
    const base = type === "record" || type === "nullish" ? type : baseOf(type as ScalarType) as ValueType;
    if (!literals && !nullable) return values[base as Listed];
    const key = `${base} ${literals?.join() ?? "*"} ${nullable?.join() ?? ""}`;
    let list = domains.get(key);
    if (!list) {
      const own = literals ? literals.map((value): Value => ({ type: "string", value })) : values[base as Listed];
      domains.set(key, (list = [...own, ...(nullable ?? []).map((nullish): Value => ({ type: nullish }))]));
    }
    return list;
  };
}

// The values that a search tries for a part of this type.
export const valuesFor = (fn: FunctionIr, type: Type, literals?: readonly string[], nullable?: readonly Nullish[]): Value[] =>
  listsOf(fn)(type, literals, nullable);

const unwrapped = (e: Expression): Expression => (e.kind === "wrap" || e.kind === "narrow" ? unwrapped(e.operand) : e);

// The name of the parameter or field that the expression reads: its index among the parameters, and the field.
function slotOf(e: Expression): string | undefined {
  const read = unwrapped(e);
  if (read.kind === "variable") return read.variable.kind === "parameter" ? `${read.variable.index}` : undefined;
  if (read.kind === "element-field") {
    const object = slotOf(read.object);
    return object === undefined ? undefined : `${object}.${read.field}`;
  }
  if (read.kind === "array-length" || read.kind === "element") {
    const array = unwrapped(read.kind === "element" ? read.array : read.operand);
    if (array.kind !== "variable" || array.variable.kind !== "parameter") return undefined;
    if (read.kind === "array-length") return `${array.variable.index}.length`;
    // An element at a constant index has a slot of its own.
    const index = integralConstant(read.index);
    return index === undefined || index < 0n ? undefined : `${array.variable.index}[${index}]`;
  }
  return read.kind === "field" ? `${read.object.index}.${read.field}` : undefined;
}

// The value of a literal, also of one with a minus before it.
function constantOf(e: Expression): { value: unknown } | undefined {
  const read = unwrapped(e);
  if (read.kind === "literal") return { value: read.value };
  if (read.kind !== "unary" || read.operator !== "-" || read.operand.kind !== "literal") return undefined;
  // The minus of a bigint and of a number; TypeScript has no type for "either of the two".
  return { value: -(read.operand.value as number) };
}

// The value of a literal as concrete() gives that of a candidate.
const operand = (value: unknown): unknown => (value === null ? JS_NULL : value === undefined ? JS_UNDEFINED : value);

// The literals that the preconditions say a parameter or field is, and those that they say it is not.
interface Facts { is: Set<unknown>; isNot: Set<unknown> }

/**
 * Takes from a list of values those that the preconditions rule out by themselves: each parameter or field that a
 * precondition, or a part of a `&&` in one, compares with a literal, or reads as a condition. An input with such a
 * value does not satisfy the preconditions, so no input that does is lost. A list that would be left empty stays,
 * and so does a list that loses nothing: it is the same array, so the order of the inputs does not change.
 *
 * Each value is looked up in sets, so the time does not grow with the number of preconditions times that of values.
 */
export function narrowing(requires: readonly Clause[]): (list: Value[], slot: string) => Value[] {
  const facts = new Map<string, Facts>();
  const add = (slot: string | undefined, equal: boolean, literal: unknown) => {
    if (slot === undefined) return;
    let found = facts.get(slot);
    if (!found) facts.set(slot, (found = { is: new Set(), isNot: new Set() }));
    // Nothing is `!==` to NaN by being it, and a set would say so.
    if (equal) found.is.add(literal);
    else if (literal === literal) found.isNot.add(literal);
  };
  const walk = (e: Expression): void => {
    if (e.kind === "binary" && e.operator === "&&") {
      walk(e.left);
      walk(e.right);
    } else if (e.kind === "binary" && (e.operator === "===" || e.operator === "!==")) {
      for (const [read, other] of [[e.left, e.right], [e.right, e.left]] as const) {
        const constant = constantOf(other);
        if (constant) add(slotOf(read), e.operator === "===", operand(constant.value));
      }
    } else if (e.kind === "unary" && e.operator === "!") add(slotOf(e.operand), true, false);
    else add(slotOf(e), true, true);
  };
  for (const { expression } of requires) walk(expression);
  return (list, slot) => {
    const found = facts.get(slot);
    if (!found) return list;
    const { is, isNot } = found;
    // A value is one literal at most, so with two different ones nothing fits; `===` takes 0 and -0 as one.
    const [only] = is;
    const left = list.filter((value) => {
      const read: unknown = concrete(value);
      return (is.size === 0 || (is.size === 1 && read === only)) && !isNot.has(read);
    });
    return left.length === 0 || left.length === list.length ? list : left;
  };
}

// The lengths of the arrays among the candidates (M6 design "Inputs"): these, and those that a clause compares an
// array's length with, each with its neighbours, up to the most elements of an input.
const LENGTHS = [0, 1, 2, 3];
const lengthValue = (length: number): Value => ({ type: "number", value: numberText(length) });
const lengthOf = (value: Value) => concrete(value) as number;

function lengthValues(fn: FunctionIr): Value[] {
  const found = new Set(LENGTHS);
  const walk = (e: Expression): void => {
    if (e.kind === "binary") {
      for (const [read, other] of [[e.left, e.right], [e.right, e.left]] as const) {
        const constant = unwrapped(read).kind === "array-length" ? integralConstant(unwrapped(other)) : undefined;
        if (constant === undefined) continue;
        for (const length of [constant - 1n, constant, constant + 1n]) {
          if (length >= 0n && length <= BigInt(MAX_ELEMENTS)) found.add(Number(length));
        }
      }
      walk(e.left);
      walk(e.right);
    } else if (e.kind === "unary" || e.kind === "wrap" || e.kind === "narrow") walk(e.operand);
    else if (e.kind === "conditional") for (const part of [e.condition, e.whenTrue, e.whenFalse]) walk(part);
  };
  for (const { expression } of clausesOf(fn)) walk(expression);
  return [...found].sort((a, b) => a - b).map(lengthValue);
}

// Whether `e` reads no parameter or field but the ones that it adds to `slots`, and calls and makes nothing.
function reads(e: Expression, slots: Set<string>): boolean {
  switch (e.kind) {
    case "literal": return true;
    case "variable":
    case "field":
    case "element-field":
    case "array-length":
    case "element": {
      const slot = e.type === "record" || (typeof e.type === "string" && isArray(e.type)) ? undefined : slotOf(e);
      if (slot !== undefined) slots.add(slot);
      return slot !== undefined;
    }
    case "unary":
    case "wrap":
    case "narrow":
    case "length": return reads(e.operand, slots);
    case "binary": return reads(e.left, slots) && reads(e.right, slots);
    case "conditional": return reads(e.condition, slots) && reads(e.whenTrue, slots) && reads(e.whenFalse, slots);
    case "quantifier":
    case "allocate":
    case "array-literal":
    case "call": return false;
  }
}

// The parts of the preconditions, split at `&&`, that read one parameter or field alone, by its name. Those that
// narrowing() reads off are left out.
function judgeable(requires: readonly Clause[]): Map<string, Clause[]> {
  const parts = new Map<string, Clause[]>();
  const walk = (clause: Clause, e: Expression): void => {
    if (e.kind === "binary" && e.operator === "&&") {
      walk(clause, e.left);
      walk(clause, e.right);
      return;
    }
    const literal = e.kind === "binary" && (e.operator === "===" || e.operator === "!==") &&
      ((slotOf(e.left) !== undefined && constantOf(e.right)) || (slotOf(e.right) !== undefined && constantOf(e.left)));
    if (literal || slotOf(e.kind === "unary" && e.operator === "!" ? e.operand : e) !== undefined) return;
    const slots = new Set<string>();
    if (!reads(e, slots) || slots.size !== 1) return;
    const slot = [...slots][0]!;
    const found = parts.get(slot);
    const part = { ...clause, expression: e };
    if (found) found.push(part);
    else parts.set(slot, [part]);
  };
  for (const clause of requires) walk(clause, clause.expression);
  return parts;
}

// What evaluate() reads for the one parameter or field of a slot, with this value.
function onlyValue(slot: string, value: Value, arrays: ReadonlySet<number>): Operand[] {
  const [, index, field, element, elementField] = /^(\d+)(?:\.(.*)|\[(\d+)\](?:\.(.+))?)?$/s.exec(slot)!;
  const values: Operand[] = [];
  if (arrays.has(Number(index))) {
    // The part reads the length or this one element alone.
    const list: (Concrete | RecordObject)[] = [];
    if (element === undefined) list.length = lengthOf(value);
    else if (elementField === undefined) list[Number(element)] = concrete(value);
    else {
      const fields = new Map<string, Concrete>([[elementField, concrete(value)]]);
      list[Number(element)] = { entry: fields, current: fields };
    }
    values[Number(index)] = { entry: list, current: list };
    return values;
  }
  if (field === undefined) values[Number(index)] = concrete(value);
  else {
    const fields = new Map<string, Concrete>([[field, concrete(value)]]);
    values[Number(index)] = { entry: fields, current: fields };
  }
  return values;
}

// The work between two turns of the event loop.
const WORK_BETWEEN_TURNS = 5_000;

interface Slot { slot: string; all: Value[]; list: Value[] }

/**
 * The lists of the parameters and fields, in order: that of its type (`all`), and without the values that its
 * preconditions rule out by themselves (`list`). A part that reads one parameter or field alone is judged for
 * each value, and a value for which it is false goes. The judging has `limit` units of work: what it did not
 * reach keeps its values. It yields from time to time, for a turn of the event loop.
 */
function* judged(fn: FunctionIr, limit: number): Generator<undefined, Slot[]> {
  const listOf = listsOf(fn);
  const declared = new Map(fn.fields.map((field) => [field.name, field]));
  const arrays = new Set(fn.parameters.flatMap(({ type }, i) => (isArray(type) ? [i] : [])));
  const narrowed = narrowing(fn.requires);
  const parts = judgeable(fn.requires);
  const work = new Work(limit);
  let turned = 0;
  let over = false;
  const result: Slot[] = [];
  // Adds the slot and returns its list.
  function* add(slot: string, all: Value[]): Generator<undefined, Value[]> {
    let list = narrowed(all, slot);
    const own = parts.get(slot);
    if (own && !over) {
      const left: Value[] = [];
      for (const value of list) {
        let ruledOut = false;
        if (!over) {
          try {
            const values = onlyValue(slot, value, arrays);
            for (const part of own) {
              if (work.used - turned >= WORK_BETWEEN_TURNS) {
                turned = work.used;
                yield;
              }
              if (clauseValue(part, values, work) === false) {
                ruledOut = true;
                break;
              }
            }
          } catch (error) {
            if (!(error instanceof OutOfWork)) throw error;
            over = true;
          }
        }
        if (!ruledOut) left.push(value);
      }
      if (left.length > 0 && left.length < list.length) list = left;
    }
    result.push({ slot, all, list });
    return list;
  }
  // One list for the arrays of every length and one for each length of a tuple.
  const lengths = lengthValues(fn);
  const tuples = new Map<number, Value[]>();
  for (const [i, { type, fields, literals, nullable, length }] of fn.parameters.entries()) {
    if (type === "record") {
      for (const name of fields!) {
        const field = declared.get(name)!;
        yield* add(`${i}.${name}`, listOf(field.type, field.literals, field.nullable));
      }
    } else if (!isArray(type)) yield* add(`${i}`, listOf(type, literals, nullable));
    else {
      // Elements of a record[] can share one record object, so one array needs room for its references plus
      // at most one shared record's fields.
      const limit = type === "record[]" ? Math.max(0, MAX_ELEMENTS - (fields?.length ?? 0)) : MAX_ELEMENTS;
      let all = type === "record[]" ? lengths.filter((item) => lengthOf(item) <= limit) : lengths;
      if (length !== undefined) {
        all = tuples.get(length) ?? [lengthValue(length)];
        tuples.set(length, all);
      }
      // A slot for each element that the array can have.
      const most = lengthOf((yield* add(`${i}.length`, all)).at(-1)!);
      if (elementOf(type) === "record") {
        for (let k = 0; k < most; k++) {
          for (const name of fields!) {
            const field = declared.get(name)!;
            yield* add(`${i}[${k}].${name}`, listOf(field.type, field.literals, field.nullable));
          }
        }
      } else {
        const element = listOf(elementOf(type), literals, nullable);
        for (let k = 0; k < most; k++) yield* add(`${i}[${k}]`, element);
      }
    }
  }
  return result;
}

const prepared = new WeakMap<FunctionIr, Slot[]>();

// Whether the tuples of the parameters have more elements than an input can, also where all that can be one
// array are one and all record[] elements share one record: then no candidate could be used, and none is built.
// Two tuples can be one array when they have one type and one length.
const tooLong = ({ parameters }: FunctionIr) => {
  const tupleElements = [...new Map(parameters.map(({ type, length, literals, nullable }) =>
    [`${domainType(type, literals, nullable)} ${length}`, length ?? 0])).values()]
    .reduce((sum, length) => sum + length, 0);
  const sharedRecordFields = parameters.reduce((max, { type, length, fields }) =>
    (type === "record[]" && (length ?? 0) > 0 ? Math.max(max, fields?.length ?? 0) : max), 0);
  return tupleElements + sharedRecordFields > MAX_ELEMENTS;
};

// judged() with a turn of the event loop at each yield: a signal is handled from the event loop. candidates()
// then takes these lists. Without this call it makes the same ones in one go.
export async function prepareCandidates(fn: FunctionIr, limit = WORK_BUDGET): Promise<void> {
  if (prepared.has(fn) || tooLong(fn)) return;
  const steps = judged(fn, limit);
  let step = steps.next();
  for (; !step.done; step = steps.next()) await setImmediate();
  prepared.set(fn, step.value);
}

function slotsOf(fn: FunctionIr): Slot[] {
  let found = prepared.get(fn);
  if (!found) {
    const steps = judged(fn, WORK_BUDGET);
    let step = steps.next();
    while (!step.done) step = steps.next();
    prepared.set(fn, (found = step.value));
  }
  return found;
}

// Every choice of one position in each list, by the sum of the positions, then by the first list's position,
// then the second's. It gives the same array each time.
function* choices(lengths: readonly number[]): Generator<readonly number[]> {
  const at = lengths.map(() => 0);
  // Puts `sum` as far to the right as it fits, from list `from` on: the smallest such positions.
  const place = (from: number, sum: number) => {
    for (let i = lengths.length - 1; i >= from; i--) {
      at[i] = Math.min(sum, lengths[i]! - 1);
      sum -= at[i]!;
    }
  };
  // The next positions with the same sum: the rightmost list that can take one from those after it.
  const step = () => {
    let after = 0;
    for (let i = lengths.length - 1; i >= 0; i--) {
      if (after > 0 && at[i]! < lengths[i]! - 1) {
        at[i]! += 1;
        place(i + 1, after - 1);
        return true;
      }
      after += at[i]!;
    }
    return false;
  };
  const largest = lengths.reduce((sum, length) => sum + length - 1, 0);
  for (let sum = 0; sum <= largest; sum++) {
    place(0, sum);
    do yield at;
    while (step());
  }
}

// What the objects of a reference parameter are: two parameters can be one object only of one representation,
// and two tuples only of one length. An array of any length and a tuple can be one.
interface Shape { type: string; length?: number }

// Every way in which the reference parameters can be the same object: the first gets 0, and each next one a
// number from 0 to one more than the greatest before it, of an object that it can be. The greatest list comes
// first. It gives the same array each time, and it does not recurse, because a function can have thousands of
// parameters.
export function* aliasCases(shapes: readonly Shape[]): Generator<readonly number[]> {
  const count = shapes.length;
  const objects = Array.from({ length: count }, (_, i) => i);
  // Whether the parameter can be the object with those before it that are. A wrong beginning is left at once:
  // made and refused afterwards, such cases would neither count to the limit of candidates nor end in time.
  const joins = (at: number, object: number) => shapes.every(({ type, length }, i) => i >= at || objects[i] !== object ||
    (type === shapes[at]!.type && (length === undefined || shapes[at]!.length === undefined || length === shapes[at]!.length)));
  for (;;) {
    yield objects;
    let at = count - 1;
    let next = -1;
    for (; at > 0; at--) {
      for (next = objects[at]! - 1; next >= 0 && !joins(at, next); next--);
      if (next >= 0) break;
    }
    if (at <= 0) return;
    objects[at] = next;
    let greatest = 0;
    for (let i = 0; i <= at; i++) greatest = Math.max(greatest, objects[i]!);
    for (let i = at + 1; i < count; i++) objects[i] = ++greatest;
  }
}

// The inputs of a target with record or array parameters. A slot is a scalar parameter, one modeled field of a
// record parameter, or the length or one element of an array parameter. An input that was already given is left out.
function* objectCandidates(fn: FunctionIr, onCutoff?: () => void): Generator<Input> {
  if (tooLong(fn)) return;
  if (fn.parameters.some(({ type }) => isArray(type) && elementOf(type) === "record")) {
    yield* recordArrayCandidates(fn, onCutoff);
    return;
  }
  const slots = slotsOf(fn);
  const lists = slots.map(({ list }) => list);
  // What the objects of each reference parameter are: two parameters can be one object only of one representation.
  const shapes = fn.parameters.filter(({ type }) => type === "record" || isArray(type))
    .map(({ type, length, literals, nullable }): Shape => ({ type: domainType(type, literals, nullable), ...(length !== undefined && { length }) }));
  const given = new Set<string>();

  // The input of one choice of values and one alias case, or nothing when it was given before or when the two
  // parameters of one array differ in their length.
  function* input(at: readonly number[], cases: readonly number[]): Generator<Input> {
    const objects: ({ fields: Map<string, Value> } | { length: number; elements: Value[] })[] = [];
    // The positions that count: a shared object takes a part from the first parameter that has it.
    const used: number[] = [];
    let slot = 0;
    let reference = 0;
    let fits = true;
    const take = () => {
      used.push(at[slot]!);
      return lists[slot]![at[slot]!]!;
    };
    const args = fn.parameters.map(({ type, fields, length }): Input["arguments"][number] => {
      if (type !== "record" && !isArray(type)) {
        const value = take() as Value;
        slot++;
        return value;
      }
      const number = cases[reference++]!;
      if (isArray(type)) {
        // The most elements that this parameter has slots for.
        const own = lengthOf(lists[slot]!.at(-1)!);
        const first = objects[number] === undefined;
        const object = (objects[number] ??= { length: lengthOf(take() as Value), elements: [] }) as { length: number; elements: Value[] };
        slot++;
        if (length !== undefined && object.length !== length) fits = false;
        for (let i = 0; i < own; i++, slot++) {
          if (first && i < object.length) object.elements[i] = take() as Value;
        }
        return { type: "record", ref: `o${number}` };
      }
      const object = (objects[number] ??= { fields: new Map() }) as { fields: Map<string, Value> };
      for (const name of fields!) {
        if (!object.fields.has(name)) object.fields.set(name, take() as Value);
        slot++;
      }
      return { type: "record", ref: `o${number}` };
    });
    if (!fits) return;
    const key = `${cases.join()};${used.join()}`;
    if (given.has(key)) return;
    given.add(key);
    yield {
      arguments: args,
      objects: objects.map((object, n) => ("fields" in object
        ? { id: `o${n}`, fields: Object.fromEntries(object.fields) }
        : { id: `o${n}`, elements: object.elements })),
    };
  }

  for (const at of candidatePositions(slots)) for (const cases of aliasCases(shapes)) yield* input(at, cases);
}

function* candidatePositions(slots: Slot[]): Generator<readonly number[]> {
  // First different values: each slot takes the value that counts the earlier slots of its type.
  // Of its own list, which can have lost values, the first one that no earlier slot of the type took.
  const seen = new Map<Value[], { count: number; taken: Set<Value> }>();
  const different = slots.map(({ all }, i) => {
    let earlier = seen.get(all);
    if (!earlier) seen.set(all, (earlier = { count: 0, taken: new Set() }));
    const list = slots[i]!.list;
    const free = list.findIndex((value) => !earlier.taken.has(value));
    const at = free >= 0 ? free : earlier.count % list.length;
    earlier.count += 1;
    earlier.taken.add(list[at]!);
    return at;
  });
  yield different;
  yield* choices(slots.map(({ list }) => list.length));
}

// Record arrays add a second layer of references. Top-level argument objects keep their ordinary alias cases;
// each modeled element then either gets a new record object or aliases a direct record or an earlier element.
function* recordArrayCandidates(fn: FunctionIr, onCutoff?: () => void): Generator<Input> {
  const slots = slotsOf(fn);
  const lists = slots.map(({ list }) => list);
  const slotAt = new Map(slots.map(({ slot }, i) => [slot, i]));
  const shapes = fn.parameters.filter(({ type }) => type === "record" || isArray(type))
    .map(({ type, length, literals, nullable }): Shape => ({ type: domainType(type, literals, nullable), ...(length !== undefined && { length }) }));
  const given = new Set<string>();

  function* input(at: readonly number[], cases: readonly number[]): Generator<Input> {
    type Built = { fields: Map<string, Value> } | { length: number; elements: (Value | { type: "record"; ref: string })[] };
    const objects: Built[] = [];
    const used: number[] = [];
    let fits = true;
    const take = (name: string): Value => {
      const index = slotAt.get(name);
      if (index === undefined) throw new Error(`missing candidate slot ${name}`);
      used.push(at[index]!);
      return lists[index]![at[index]!]!;
    };
    let reference = 0;
    const arrayParameters: { parameter: number; object: number; length: number; fields: readonly string[] }[] = [];
    const args = fn.parameters.map(({ type, fields, length }, i): Input["arguments"][number] => {
      if (type !== "record" && !isArray(type)) return take(`${i}`);
      const object = cases[reference++]!;
      if (type === "record") {
        const record = (objects[object] ??= { fields: new Map() }) as { fields: Map<string, Value> };
        for (const name of fields!) if (!record.fields.has(name)) record.fields.set(name, take(`${i}.${name}`));
      } else {
        const count = lengthOf(take(`${i}.length`));
        const array = (objects[object] ??= { length: count, elements: [] }) as { length: number; elements: (Value | { type: "record"; ref: string })[] };
        if (array.length !== count || (length !== undefined && count !== length)) fits = false;
        if (type === "record[]") arrayParameters.push({ parameter: i, object, length: count, fields: fields ?? [] });
        else if (array.elements.length === 0) {
          for (let index = 0; index < count; index++) array.elements.push(take(`${i}[${index}]`));
        }
      }
      return { type: "record", ref: `o${object}` };
    });
    if (!fits || objects.length > MAX_RECORD_PARAMETERS) return;

    const unique = new Map(arrayParameters.map(({ object, length }) => [object, length]));
    if ([...unique.values()].reduce((sum, length) => sum + length, 0) > MAX_ELEMENTS) return;
    const positions: { array: number; index: number; fields: string[]; source: Map<string, number> }[] = [];
    const byPosition = new Map<string, typeof positions[number]>();
    for (const { object, length, fields, parameter } of arrayParameters) {
      const array = objects[object] as { length: number; elements: (Value | { type: "record"; ref: string })[] };
      for (let index = 0; index < length; index++) {
        const key = `${object}:${index}`;
        let position = byPosition.get(key);
        if (!position) {
          position = { array: object, index, fields: [], source: new Map() };
          byPosition.set(key, position);
          positions.push(position);
        }
        for (const name of fields) {
          if (!position.source.has(name)) {
            const slot = slotAt.get(`${parameter}[${index}].${name}`);
            if (slot !== undefined) position.source.set(name, slot);
            position.fields.push(name);
          }
        }
      }
      array.elements.length = length;
    }

    const directRecords = objects.flatMap((object, i) => (object && "fields" in object ? [i] : []));
    const MAX_INPUT_BYTES = 128 * 1024;
    const PART_BYTES = 100;
    const valueBytes = (value: Value | { type: "record"; ref: string }) => ("value" in value ? String(value.value).length : 0) + PART_BYTES;
    let baseBytes = args.reduce((sum, value) => sum + (value.type === "record" ? PART_BYTES : valueBytes(value)), 0);
    for (const object of objects) {
      if ("fields" in object) {
        baseBytes += PART_BYTES;
        for (const [name, value] of object.fields) baseBytes += name.length + valueBytes(value);
      } else {
        baseBytes += PART_BYTES;
        for (let i = 0; i < object.length; i++) {
          const value = object.elements[i];
          baseBytes += value === undefined ? PART_BYTES : valueBytes(value);
        }
      }
    }
    if (baseBytes > MAX_INPUT_BYTES) return;
    const fieldBytesFor = (position: typeof positions[number], name: string) => {
      const slot = position.source.get(name)!;
      return name.length + valueBytes(lists[slot]![at[slot]!]!);
    };
    const childBytesFor = (position: typeof positions[number]) =>
      position.fields.reduce((sum, name) => sum + fieldBytesFor(position, name), PART_BYTES);
    const objectFields = new Map<number, Set<string>>();
    for (const id of directRecords) {
      const object = objects[id]!;
      objectFields.set(id, new Set("fields" in object ? object.fields.keys() : []));
    }
    const refs: number[] = [];
    function* elementCases(index: number, children: number, bytes: number): Generator<Input> {
      if (index === positions.length) {
        const made = objects.map((object): Built => object && "fields" in object
          ? { fields: new Map(object.fields) }
          : { length: object!.length, elements: [...object.elements] });
        const childObjects = Array.from({ length: children }, () => ({ fields: new Map<string, Value>() }));
        const allObjects = [...made, ...childObjects];
        const childUsed: number[] = [];
        for (const [i, target] of refs.entries()) {
          const position = positions[i]!;
          const object = allObjects[target]!;
          if (!("fields" in object)) throw new Error("record array element aliases an array object");
          for (const name of position.fields) {
            if (object.fields.has(name)) continue;
            const slot = position.source.get(name)!;
            childUsed.push(at[slot]!);
            object.fields.set(name, lists[slot]![at[slot]!]!);
          }
          const array = allObjects[position.array]!;
          if (!("elements" in array)) throw new Error("record array position belongs to a record object");
          array.elements[position.index] = { type: "record", ref: `o${target}` };
        }
        const objectsOut = allObjects.map((object, n) => "fields" in object
          ? { id: `o${n}`, fields: Object.fromEntries(object.fields) }
          : { id: `o${n}`, elements: object.elements });
        const key = `${cases.join()};${refs.join()};${used.join()};${childUsed.join()}`;
        if (given.has(key)) return;
        given.add(key);
        yield { arguments: args, objects: objectsOut };
        return;
      }
      // New records come first, preserving the all-distinct candidate before aliases when within the size limit.
      const position = positions[index]!;
      const newId = objects.length + children;
      const nextBytes = bytes + childBytesFor(position);
      if (newId < MAX_RECORD_PARAMETERS && nextBytes <= MAX_INPUT_BYTES) {
        refs[index] = newId;
        objectFields.set(newId, new Set(position.fields));
        yield* elementCases(index + 1, children + 1, nextBytes);
        objectFields.delete(newId);
      }
      const aliases = [...directRecords, ...Array.from({ length: children }, (_, i) => objects.length + i)];
      for (const target of aliases) {
        const present = objectFields.get(target)!;
        const added = position.fields.filter((name) => !present.has(name));
        const extraBytes = added.reduce((sum, name) => sum + fieldBytesFor(position, name), 0);
        if (bytes + extraBytes > MAX_INPUT_BYTES) continue;
        refs[index] = target;
        for (const name of added) present.add(name);
        yield* elementCases(index + 1, children, bytes + extraBytes);
        for (const name of added) present.delete(name);
      }
    }
    // The first choice has pairwise distinct element objects. Then each position may alias a direct record
    // argument or any earlier element object, including one from a different array.
    yield* elementCases(0, 0, baseBytes);
  }

  let attempts = 0;
  for (const at of candidatePositions(slots)) {
    for (const cases of aliasCases(shapes)) {
      if (++attempts > MAX_CANDIDATES * 4) {
        onCutoff?.();
        return;
      }
      yield* input(at, cases);
    }
  }
}

function* scalarCandidates(fn: FunctionIr): Generator<Input> {
  const lists = slotsOf(fn).map(({ list }) => list);
  for (const at of choices(lists.map((list) => list.length))) {
    yield { arguments: lists.map((list, i) => list[at[i]!]!), objects: [] };
  }
}

// The first 1,000 inputs in the design's order. The witness search and replay share it.
export function* candidates(fn: FunctionIr, onCutoff?: () => void): Generator<Input> {
  const all = fn.parameters.some(({ type }) => type === "record" || isArray(type)) ? objectCandidates(fn, onCutoff) : scalarCandidates(fn);
  let count = 0;
  for (const input of all) {
    yield input;
    if (++count === MAX_CANDIDATES) return;
  }
}

// satisfies() with a turn of the event loop before each clause, and at least one for each input: a signal is
// handled from the event loop. One clause blocks for as long as it takes, which the limit of work bounds. It
// throws OutOfWork when `work` is used up. replay.ts uses it too.
export async function satisfiesInTurns(requires: readonly Clause[], input: Input, work: Work = new Work()): Promise<boolean> {
  await setImmediate();
  const values = argumentsOf(input, undefined, work);
  for (const [i, clause] of requires.entries()) {
    if (i > 0) await setImmediate();
    if (clauseValue(clause, values, work) !== true) return false;
  }
  return true;
}

export interface InputSearch {
  nonVacuity: NonVacuity;
  // The found input itself. nonVacuity.witness is its form in files, which is another value.
  input?: Input;
  // The run of the precondition program, when it was needed. decide() takes it.
  precondition?: ProgramRun;
  // false when the target ends here: no input exists, or the precondition program failed.
  proveMain: boolean;
  // What the user should know about inputs that the limit of work left untried.
  problem?: string;
}

// `userInputs` have passed checkWitnesses. `model` has the parameters' names in the precondition program. `runPrecondition` runs that program, and only when no input was found.
// `limit` is the work that each of the three sources of inputs has: the witness file, the candidates and Silicon.
// Only tests pass another one. A source that uses it up ends there, as one that has no more inputs.
export async function findInput(
  fn: FunctionIr,
  userInputs: readonly Input[],
  model: readonly ModelParameter[],
  runPrecondition: () => Promise<ProgramRun>,
  limit = WORK_BUDGET,
  inputDomain?: readonly Parameter[],
): Promise<InputSearch> {
  let tried = 0;
  let candidatesCut = false;
  let candidatesLimit = false;
  const problems: string[] = [];
  const told = () => (problems.length > 0 ? { problem: problems.join(". ") } : {});
  const found = (method: "user" | "candidate" | "silicon", input: Input): InputSearch => ({
    input,
    nonVacuity: { method, status: "witness_found", witness: toFile(input), limitReached: candidatesCut || candidatesLimit || tried === MAX_CANDIDATES },
    proveMain: true,
    ...told(),
  });
  // The first of the inputs that satisfies the preconditions. `over` is told the place of the input that the
  // work of this source did not last for.
  const first = async (inputs: Iterable<Input>, over: (i: number) => void): Promise<Input | undefined> => {
    const work = new Work(limit);
    let i = 0;
    try {
      for (const input of inputs) {
        if (!isTooLarge(input) && (await satisfiesInTurns(fn.requires, input, work))) return input;
        i++;
      }
    } catch (error) {
      if (!(error instanceof OutOfWork)) throw error;
      over(i);
    }
    return undefined;
  };

  const user = await first(userInputs, (i) => problems.push(
    `witness file: inputs[${i}] needs more evaluation work than the limit of one target, so it and the inputs after it were not used`));
  if (user) return found("user", user);
  await prepareCandidates(fn);
  const counted = function* () {
    for (const input of candidates(fn, () => { candidatesLimit = true; })) {
      tried += 1;
      yield input;
    }
  };
  const candidate = await first(counted(), () => { candidatesCut = true; });
  if (candidate) return found("candidate", candidate);

  const precondition = await runPrecondition();
  const read = readPrecondition(precondition);
  if (read.kind === "not_shown") {
    const suggested = read.counterexamples.flatMap((counterexample) => {
      const input = readCounterexample(counterexample, model, inputDomain);
      return input !== null && !isTooLarge(input) && (!inputDomain || checkInput(input, inputDomain) === null) ? [input] : [];
    });
    const input = await first(suggested, () => problems.push("Silicon's input needs more evaluation work than the limit of one target"));
    if (input) return { ...found("silicon", input), precondition };
  }
  const impossible = read.kind === "impossible";
  if (candidatesCut && !impossible) {
    problems.push("The witness search stopped at its limit of evaluation work, so not all candidate inputs were tried");
  }
  return {
    nonVacuity: {
      method: impossible ? "silicon" : "none",
      status: impossible ? "impossible" : "unknown",
      limitReached: candidatesCut || candidatesLimit || tried === MAX_CANDIDATES,
    },
    precondition,
    proveMain: !impossible && read.kind !== "tool_error",
    ...told(),
  };
}
