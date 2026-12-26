// Finds an input that satisfies the preconditions (design "Witness search" and "Witness file").
import { baseOf, elementOf, isArray, type Nullish, type ScalarType, type ValueType } from "../values.ts";
import { setImmediate } from "node:timers/promises";
import { readPrecondition, type ProgramRun } from "../decision.ts";
import { argumentsOf, clauseValue, OutOfWork, Work, WORK_BUDGET } from "../evaluate.ts";
import { JsonInputError, loadSchema, parseProjectJson } from "../json.ts";
import type { Parameter } from "../frontend/subset.ts";
import type { Clause, Expression, FunctionIr, Statement, Type } from "../lower/ir.ts";
import { nextHigher, nextLower, numberText, stringText, type Value } from "../values.ts";
import { checkInput, fromFile, isTooLarge, toFile, type FileInput, type Input } from "./input.ts";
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
    const problem = checkInput(input, parameters) ?? (isTooLarge(input) ? "is longer than 128 KiB" : null);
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
    case "array-length":
      literals(expression.operand, found);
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

function numberValues(found: readonly (bigint | number | string)[], math: boolean): Value[] {
  const own = found.filter((n) => typeof n === "number");
  const values = [...own.flatMap((n) => [n, n - 1, n + 1, nextLower(n), nextHigher(n)]), ...FIXED_NUMBERS, ...(math ? MATH_NUMBERS : [])];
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

// The values that a parameter of each type takes, in their order.
// The types that have a list of their own.
type Listed = ValueType | "record";
function valueLists({ requires, ensures, body, callees, math }: FunctionIr): Record<Listed, Value[]> {
  const found: (bigint | number | string)[] = [];
  // The invariants have the bounds of the loops, and the callees' preconditions what their arguments need.
  const clauses = [
    ...requires, ...ensures, ...loopsOf(body).flatMap(({ invariants }) => invariants),
    ...callees.flatMap(({ fn }) => fn.requires),
  ];
  for (const { expression } of clauses) literals(expression, found);
  bodyLiterals(body, found);
  // A record has no list: its slots are its fields, see candidates().
  return { bigint: bigintValues(found), boolean: BOOLEANS, number: numberValues(found, math === true), string: stringValues(found), record: [] };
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

// Every way in which `count` reference parameters can be the same object: the first gets 0, and each next one a
// number from 0 to one more than the greatest before it. The greatest list comes first. It gives the same array
// each time, and it does not recurse, because a function can have thousands of parameters.
function* aliasCases(count: number): Generator<readonly number[]> {
  const objects = Array.from({ length: count }, (_, i) => i);
  for (;;) {
    yield objects;
    let at = count - 1;
    while (at > 0 && objects[at] === 0) at--;
    if (at <= 0) return;
    objects[at]! -= 1;
    let greatest = 0;
    for (let i = 0; i <= at; i++) greatest = Math.max(greatest, objects[i]!);
    for (let i = at + 1; i < count; i++) objects[i] = ++greatest;
  }
}

// The lengths of the arrays among the candidates (M6 design "Inputs").
const LENGTHS = [0, 1, 2, 3];

// The inputs of a target with record or array parameters. A slot is a scalar parameter, one modeled field of a
// record parameter, or the length or one element of an array parameter. An input that was already given is left out.
function* objectCandidates(fn: FunctionIr): Generator<Input> {
  const listOf = listsOf(fn);
  const declared = new Map(fn.fields.map((field) => [field.name, field]));
  const tuples = new Map<number, number[]>();
  const lists: (Value | number)[][] = fn.parameters.flatMap((parameter): (Value | number)[][] => {
    const { type, fields, literals, nullable, length } = parameter;
    if (type === "record") {
      return fields!.map((name) => listOf(declared.get(name)!.type, declared.get(name)!.literals, declared.get(name)!.nullable));
    }
    if (!isArray(type)) return [listOf(type, literals, nullable)];
    let lengths = LENGTHS;
    if (length !== undefined) tuples.set(length, (lengths = tuples.get(length) ?? [length]));
    // A slot for each element that the array can have.
    return [lengths, ...Array<Value[]>(lengths.at(-1)!).fill(listOf(elementOf(type)))];
  });
  // What the objects of each reference parameter are: two parameters can be one object only of one representation.
  const shapes = fn.parameters.filter(({ type }) => type === "record" || isArray(type)).map(({ type }) => type);
  const given = new Set<string>();

  // The input of one choice of values and one alias case, or nothing when it was given before or when the two
  // parameters of one array differ in their length.
  function* input(at: readonly number[], cases: readonly number[]): Generator<Input> {
    if (cases.some((number, i) => shapes[i] !== shapes[cases.indexOf(number)])) return;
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
        const own = lists[slot]!.at(-1) as number;
        const first = objects[number] === undefined;
        const object = (objects[number] ??= { length: take() as number, elements: [] }) as { length: number; elements: Value[] };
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

  // First different values: each slot takes the value that counts the earlier slots of its list.
  const seen = new Map<(Value | number)[], number>();
  const different = lists.map((list) => {
    const earlier = seen.get(list) ?? 0;
    seen.set(list, earlier + 1);
    return earlier % list.length;
  });
  for (const cases of aliasCases(shapes.length)) yield* input(different, cases);
  for (const at of choices(lists.map((list) => list.length))) {
    for (const cases of aliasCases(shapes.length)) yield* input(at, cases);
  }
}

function* scalarCandidates(fn: FunctionIr): Generator<Input> {
  const listOf = listsOf(fn);
  const lists = fn.parameters.map(({ type, literals, nullable }) => listOf(type, literals, nullable));
  for (const at of choices(lists.map((list) => list.length))) {
    yield { arguments: lists.map((list, i) => list[at[i]!]!), objects: [] };
  }
}

// The first 1,000 inputs in the design's order. The witness search and replay share it.
export function* candidates(fn: FunctionIr): Generator<Input> {
  const all = fn.parameters.some(({ type }) => type === "record" || isArray(type)) ? objectCandidates(fn) : scalarCandidates(fn);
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
): Promise<InputSearch> {
  let tried = 0;
  let candidatesCut = false;
  const problems: string[] = [];
  const told = () => (problems.length > 0 ? { problem: problems.join(". ") } : {});
  const found = (method: "user" | "candidate" | "silicon", input: Input): InputSearch => ({
    input,
    nonVacuity: { method, status: "witness_found", witness: toFile(input), limitReached: candidatesCut || tried === MAX_CANDIDATES },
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
  const counted = function* () {
    for (const input of candidates(fn)) {
      tried += 1;
      yield input;
    }
  };
  const candidate = await first(counted(), () => { candidatesCut = true; });
  if (candidate) return found("candidate", candidate);

  const precondition = await runPrecondition();
  const read = readPrecondition(precondition);
  if (read.kind === "not_shown") {
    const suggested = read.counterexamples.flatMap((counterexample) => readCounterexample(counterexample, model) ?? []);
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
      limitReached: candidatesCut || tried === MAX_CANDIDATES,
    },
    precondition,
    proveMain: !impossible && read.kind !== "tool_error",
    ...told(),
  };
}
