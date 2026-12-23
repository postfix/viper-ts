// Finds an input that satisfies the preconditions (design "Witness search" and "Witness file").
import { setImmediate } from "node:timers/promises";
import { readPrecondition, type ProgramRun } from "../decision.ts";
import { satisfies } from "../evaluate.ts";
import { JsonInputError, loadSchema, parseProjectJson } from "../json.ts";
import type { Clause, Expression, FunctionIr, Statement, ValueType, Variable } from "../lower/ir.ts";
import { nextHigher, nextLower, numberText, type Value } from "../values.ts";
import { readCounterexample } from "./model.ts";
import type { NonVacuity } from "./receipt.ts";

export class WitnessError extends Error {
  readonly reasonCode: "INVALID_WITNESS_FILE" | "INPUT_TOO_LARGE";

  constructor(reasonCode: WitnessError["reasonCode"], message: string) {
    super(`witness file: ${message}`);
    this.reasonCode = reasonCode;
  }
}

const validate = loadSchema("witnesses");

interface Entry { file: string; symbol: string; inputs: Value[][] }

// The format is checked for the whole run. The result has the inputs of each target, in the order of `targets`.
export async function readWitnesses(bytes: Uint8Array, targets: readonly { file: string; symbol: string }[]): Promise<Value[][][]> {
  let entries: Entry[];
  try {
    ({ targets: entries } = await parseProjectJson<{ targets: Entry[] }>(bytes, { maxBytes: 1 << 20, validate }));
  } catch (error) {
    if (!(error instanceof JsonInputError)) throw error;
    throw new WitnessError(error.kind === "too_large" ? "INPUT_TOO_LARGE" : "INVALID_WITNESS_FILE", error.message);
  }
  const key = ({ file, symbol }: { file: string; symbol: string }) => JSON.stringify([file, symbol]);
  const places = new Map(targets.map((target, i) => [key(target), i]));
  const inputs: (Value[][] | undefined)[] = targets.map(() => undefined);
  for (const entry of entries) {
    const place = places.get(key(entry));
    if (place === undefined) throw new WitnessError("INVALID_WITNESS_FILE", `${key(entry)} is not a target of the contracts`);
    if (inputs[place]) throw new WitnessError("INVALID_WITNESS_FILE", `${key(entry)} is listed twice`);
    inputs[place] = entry.inputs;
  }
  return inputs.map((list) => list ?? []);
}

// Design "Limits": the text of an input is that of its values and 100 bytes for each. An input that was found
// is written into the receipt, so one input has a limit. replay.ts counts in the same way.
export const inputText = (input: readonly Value[]): number => input.reduce((sum, { value }) => sum + String(value).length + 100, 0);
export const isTooLarge = (input: readonly Value[]): boolean => inputText(input) > 128 * 1024;

// The values of one target: null, or why it ends with INVALID_WITNESS_FILE.
export function checkWitnesses(inputs: readonly Value[][], parameters: readonly Pick<Variable, "name" | "type">[]): string | null {
  for (const [i, input] of inputs.entries()) {
    if (input.length !== parameters.length) return `witness file: inputs[${i}] needs ${parameters.length} values`;
    const wrong = parameters.find(({ type }, n) => input[n]!.type !== type);
    if (wrong) return `witness file: inputs[${i}] needs a ${wrong.type} for ${wrong.name}`;
    if (isTooLarge(input)) return `witness file: inputs[${i}] is longer than 128 KiB`;
  }
  return null;
}

const MAX_CANDIDATES = 1000;

// The bigint and number literals of the expressions, from left to right. A minus before a literal belongs to it.
function literals(expression: Expression, found: (bigint | number)[]): void {
  switch (expression.kind) {
    case "literal":
      if (typeof expression.value !== "boolean") found.push(expression.value);
      return;
    case "variable":
      return;
    case "unary":
      if (expression.operator === "-" && expression.operand.kind === "literal") {
        // The minus of a bigint and of a number; TypeScript has no type for "either of the two".
        found.push(-(expression.operand.value as number));
      } else literals(expression.operand, found);
      return;
    case "binary":
      literals(expression.left, found);
      literals(expression.right, found);
      return;
    case "conditional":
      for (const part of [expression.condition, expression.whenTrue, expression.whenFalse]) literals(part, found);
  }
}

function bodyLiterals(statements: readonly Statement[], found: (bigint | number)[]): void {
  for (const statement of statements) {
    if (statement.kind === "if") {
      literals(statement.condition, found);
      bodyLiterals(statement.thenBody, found);
      bodyLiterals(statement.elseBody, found);
    } else literals(statement.value, found);
  }
}

const FIXED = [0n, ...[1n, 2n, 2n ** 31n, 2n ** 53n, 2n ** 64n].flatMap((n) => [n, -n])];

// 0.5 to the greatest subnormal, each followed by its negation.
const FIXED_NUMBERS = [
  0, -0, 1, -1, NaN, Infinity, -Infinity,
  ...[0.5, 2, 0.1, 2 ** 31, 2 ** 53, 5e-324, Number.MAX_VALUE, 2 ** -1022, 2 ** -1022 - 2 ** -1074].flatMap((n) => [n, -n]),
];

function bigintValues(found: readonly (bigint | number)[]): Value[] {
  const own = found.filter((n) => typeof n === "bigint");
  const values = new Set([...own.flatMap((n) => [n, n - 1n, n + 1n]), ...FIXED]);
  // No parameter can use more values than there are combinations.
  return [...values].slice(0, MAX_CANDIDATES).map((value) => ({ type: "bigint", value: String(value) }));
}

function numberValues(found: readonly (bigint | number)[]): Value[] {
  const own = found.filter((n) => typeof n === "number");
  const values = [...own.flatMap((n) => [n, n - 1, n + 1, nextLower(n), nextHigher(n)]), ...FIXED_NUMBERS];
  // Repeats are told by the bits: a set of numbers would take 0 and -0 as one value.
  const texts = new Set(values.map(numberText));
  return [...texts].slice(0, MAX_CANDIDATES).map((value) => ({ type: "number", value }));
}

const BOOLEANS: Value[] = [{ type: "boolean", value: true }, { type: "boolean", value: false }];

// The values that a parameter of each type takes, in their order.
function valueLists({ requires, ensures, body }: FunctionIr): Record<ValueType, Value[]> {
  const found: (bigint | number)[] = [];
  for (const { expression } of [...requires, ...ensures]) literals(expression, found);
  bodyLiterals(body, found);
  return { bigint: bigintValues(found), boolean: BOOLEANS, number: numberValues(found) };
}

// The first 1,000 inputs in the design's order: by the sum of the positions in the parameters' value
// lists, then by the first parameter's position, then the second's. The witness search and replay share it.
export function* candidates(fn: FunctionIr): Generator<Value[]> {
  const values = valueLists(fn);
  const lists = fn.parameters.map(({ type }) => values[type]);
  const at = lists.map(() => 0);
  // Puts `sum` as far to the right as it fits, from parameter `from` on: the smallest such positions.
  const place = (from: number, sum: number) => {
    for (let i = lists.length - 1; i >= from; i--) {
      at[i] = Math.min(sum, lists[i]!.length - 1);
      sum -= at[i]!;
    }
  };
  // The next positions with the same sum: the rightmost parameter that can take one from those after it.
  const step = () => {
    let after = 0;
    for (let i = lists.length - 1; i >= 0; i--) {
      if (after > 0 && at[i]! < lists[i]!.length - 1) {
        at[i]! += 1;
        place(i + 1, after - 1);
        return true;
      }
      after += at[i]!;
    }
    return false;
  };
  const largest = lists.reduce((sum, list) => sum + list.length - 1, 0);
  let count = 0;
  for (let sum = 0; sum <= largest; sum++) {
    place(0, sum);
    do {
      yield lists.map((list, i) => list[at[i]!]!);
      if (++count === MAX_CANDIDATES) return;
    } while (step());
  }
}

// satisfies() with a turn of the event loop before each clause, and at least one for each input: a signal is
// handled from the event loop. A turn costs microseconds; one clause on very long numbers still blocks for
// as long as it takes. replay.ts uses it too.
export async function satisfiesInTurns(requires: readonly Clause[], input: readonly Value[]): Promise<boolean> {
  await setImmediate();
  for (const [i, clause] of requires.entries()) {
    if (i > 0) await setImmediate();
    if (!satisfies([clause], input)) return false;
  }
  return true;
}

export interface InputSearch {
  nonVacuity: NonVacuity;
  // The run of the precondition program, when it was needed. decide() takes it.
  precondition?: ProgramRun;
  // false when the target ends here: no input exists, or the precondition program failed.
  proveMain: boolean;
}

// `userInputs` have passed checkWitnesses. `viperNames` are the parameters' names in the precondition
// program, in parameter order. `runPrecondition` runs that program, and only when no input was found.
export async function findInput(
  fn: FunctionIr,
  userInputs: readonly Value[][],
  viperNames: readonly string[],
  runPrecondition: () => Promise<ProgramRun>,
): Promise<InputSearch> {
  let tried = 0;
  const found = (method: "user" | "candidate" | "silicon", witness: Value[]): InputSearch => ({
    nonVacuity: { method, status: "witness_found", witness, limitReached: tried === MAX_CANDIDATES },
    proveMain: true,
  });
  const fits = async (input: Value[]) => !isTooLarge(input) && satisfiesInTurns(fn.requires, input);

  for (const input of userInputs) if (await fits(input)) return found("user", input);
  for (const input of candidates(fn)) {
    tried += 1;
    if (await fits(input)) return found("candidate", input);
  }

  const precondition = await runPrecondition();
  const read = readPrecondition(precondition);
  if (read.kind === "not_shown") {
    const model = fn.parameters.map(({ type }, i) => ({ name: viperNames[i]!, type }));
    for (const counterexample of read.counterexamples) {
      const input = readCounterexample(counterexample, model);
      if (input && (await fits(input))) return { ...found("silicon", input), precondition };
    }
  }
  const impossible = read.kind === "impossible";
  return {
    nonVacuity: {
      method: impossible ? "silicon" : "none",
      status: impossible ? "impossible" : "unknown",
      limitReached: tried === MAX_CANDIDATES,
    },
    precondition,
    proveMain: !impossible && read.kind !== "tool_error",
  };
}
