// Evaluates a contract clause on concrete values, as Node would (design "Contract clauses").
// undefined means that the clause has no value: it divides a bigint by zero, or a bigint passes the size limit.
// An expression over numbers always has a value.
import type { Input, InputObject } from "./evidence/input.ts";
import type { BinaryOperator, Clause, Expression, Variable } from "./lower/ir.ts";
import { numberOf, type Value } from "./values.ts";

// An object of an input: its fields at entry, and those that "current" means, which are the same in requires
// and the final ones in ensures. Two references to one object of an input are one RecordObject, so === on them
// is JavaScript's.
export interface RecordObject {
  entry: ReadonlyMap<string, Concrete>;
  current: ReadonlyMap<string, Concrete>;
}
// A scalar, and what a variable or an expression can be.
export type Concrete = bigint | boolean | number;
export type Operand = Concrete | RecordObject;

// Of the errors that a replayed function can throw, only this one is a violation (design "Replay"):
// others, such as Node's limit on the size of a bigint, are not modeled by the proof.
export const isDivisionByZero = ({ name, message }: { name: string; message: string }) =>
  name === "RangeError" && message === "Division by zero";

const MAX_BITS = 1_048_576;
const BOUND = 1n << BigInt(MAX_BITS);

// Both ends are made once: each is 128 KiB.
const LOW = -BOUND;

const bounded = (value: bigint) => (value < BOUND && value > LOW ? value : undefined);

function bits(value: bigint): number {
  const hex = (value < 0n ? -value : value).toString(16);
  return (hex.length - 1) * 4 + 32 - Math.clz32(parseInt(hex[0]!, 16));
}

function binary(operator: Exclude<BinaryOperator, "&&" | "||">, a: Operand, b: Operand): Concrete | undefined {
  if (operator === "===") return a === b;
  if (operator === "!==") return a !== b;
  if (typeof a === "number") return numberBinary(operator, a, b as number);
  const x = a as bigint;
  const y = b as bigint;
  switch (operator) {
    case "+": return bounded(x + y);
    case "-": return bounded(x - y);
    // A product has at least bits(x) + bits(y) - 1 bits, so one that is surely too long is never computed.
    case "*": return bits(x) + bits(y) - 1 > MAX_BITS ? undefined : bounded(x * y);
    case "/": return y === 0n ? undefined : x / y;
    case "%": return y === 0n ? undefined : x % y;
    case "<": return x < y;
    case "<=": return x <= y;
    case ">": return x > y;
    case ">=": return x >= y;
  }
}

function numberBinary(operator: string, x: number, y: number): number | boolean {
  switch (operator) {
    case "+": return x + y;
    case "-": return x - y;
    case "*": return x * y;
    case "/": return x / y;
    case "<": return x < y;
    case "<=": return x <= y;
    case ">": return x > y;
    case ">=": return x >= y;
  }
  // No rule accepts another operator on numbers.
  throw new Error(`No operator ${operator} on numbers`);
}

// `inputs` are the arguments in parameter order, `result` the returned value for an ensures clause.
// The recursion is as deep as the nesting, which the syntax check limits to 200 levels.
export function evaluate(expression: Expression, inputs: readonly Operand[], result?: Concrete): Operand | undefined {
  const value = (part: Expression) => evaluate(part, inputs, result);
  switch (expression.kind) {
    case "literal":
      return typeof expression.value === "bigint" ? bounded(expression.value) : expression.value;
    case "variable":
      return lookup(expression.variable, inputs, result);
    case "unary": {
      const operand = value(expression.operand);
      if (operand === undefined) return undefined;
      // The minus of a bigint and of a number; TypeScript has no type for "either of the two".
      return expression.operator === "!" ? !operand : -(operand as number);
    }
    case "conditional": {
      const condition = value(expression.condition);
      return condition === undefined ? undefined : value(condition ? expression.whenTrue : expression.whenFalse);
    }
    case "binary": {
      const { operator } = expression;
      const left = value(expression.left);
      if (left === undefined) return undefined;
      // The right side is read only when JavaScript would read it.
      if (operator === "&&") return left ? value(expression.right) : false;
      if (operator === "||") return left ? true : value(expression.right);
      const right = value(expression.right);
      return right === undefined ? undefined : binary(operator, left, right);
    }
    case "field": {
      const object = lookup(expression.object, inputs, result) as RecordObject;
      const read = object[expression.state].get(expression.field);
      // A clause may read only fields that the contract's effects name (D7), and every input and final heap has
      // those, so another one is a defect.
      if (typeof read !== expression.type) throw new Error(`No ${expression.type} field ${expression.field} in a clause`);
      return typeof read === "bigint" ? bounded(read) : read;
    }
    // A clause cannot create an object.
    case "allocate":
      throw new TypeError("A clause creates an object");
  }
}

// A clause reads only parameters and the result. Anything else is a defect in Viper-TS, so it throws.
function lookup({ kind, index, type }: Variable, inputs: readonly Operand[], result: Concrete | undefined): Operand | undefined {
  const value = kind === "parameter" ? inputs[index] : kind === "result" ? result : undefined;
  // The names of the value types are those that typeof gives.
  if ((typeof value === "object" ? "record" : typeof value) !== type) throw new Error(`No ${type} value for a ${kind} in a clause`);
  return typeof value === "bigint" ? bounded(value) : value;
}

// The search and replay give the same Value objects to many inputs, and a long number takes long to read
// from its text. A Value is never changed, so what was read once is kept with it.
const bigints = new WeakMap<Value, bigint>();

// The largest value has this many decimal digits, so a longer text is over the limit without being read.
const MAX_DIGITS = Math.ceil(MAX_BITS * Math.log10(2));

function concrete(value: Value): Concrete {
  switch (value.type) {
    case "boolean": return value.value;
    case "number": return numberOf(value.value);
    case "bigint": {
      let found = bigints.get(value);
      if (found === undefined) {
        const text = value.value;
        // BOUND stands for every text that is too long: reading a variable that has it gives undefined.
        found = text.length - (text.startsWith("-") ? 1 : 0) > MAX_DIGITS ? BOUND : BigInt(text);
        bigints.set(value, found);
      }
      return found;
    }
  }
}

const concreteFields = (fields: InputObject["fields"]) =>
  new Map(Object.entries(fields).map(([name, value]) => [name, concrete(value)]));

// The arguments as JavaScript values, with one object for each object of the input. `heap` is the final heap;
// without one, "current" means the state at entry. An object that the heap lacks has no current fields, so that
// reading one throws and never gives its value at entry.
function argumentsOf({ arguments: values, objects }: Input, heap?: readonly InputObject[]): Operand[] {
  const final = new Map(heap?.map(({ id, fields }) => [id, concreteFields(fields)]));
  const records = new Map<string, RecordObject>(objects.map(({ id, fields }) => {
    const entry = concreteFields(fields);
    return [id, { entry, current: heap ? final.get(id) ?? new Map() : entry }];
  }));
  return values.map((value) => (value.type === "record" ? records.get(value.ref)! : concrete(value)));
}

// Whether the input satisfies every requires clause. A clause without a value does not hold.
export function satisfies(requires: readonly Clause[], input: Input): boolean {
  const values = argumentsOf(input);
  return requires.every(({ expression }) => evaluate(expression, values) === true);
}

// The ID of the first ensures clause that is false. A clause without a value is a fault of the contract, not a violation.
// `heap` has the objects of the input after the call, and is empty for a target without records.
export function brokenClause(
  ensures: readonly Clause[], input: Input, returned: Value, heap: readonly InputObject[],
): string | null {
  const values = argumentsOf(input, heap);
  const result = concrete(returned);
  return ensures.find(({ expression }) => evaluate(expression, values, result) === false)?.id ?? null;
}
