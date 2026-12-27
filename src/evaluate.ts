// Evaluates a contract clause on concrete values, as Node would (design "Contract clauses").
// undefined means that the clause has no value: it divides a bigint by zero, or a bigint passes the size limit.
// An expression over numbers always has a value.
import type { HeapObject, Input, InputObject, Reference } from "./evidence/input.ts";
import type { BinaryOperator, Clause, Expression, Variable } from "./lower/ir.ts";
import { integralConstant } from "./lower/lengths.ts";
import { quantifiersOf, type Quantified } from "./lower/quantifiers.ts";
import { baseOf, isArray, isTagged, numberOf, stringOf, type ScalarType, type Value } from "./values.ts";

// An object of an input: its fields at entry, and those that "current" means, which are the same in requires
// and the final ones in ensures. Two references to one object of an input are one RecordObject, so === on them
// is JavaScript's.
export interface RecordObject {
  entry: ReadonlyMap<string, Concrete>;
  current: ReadonlyMap<string, Concrete>;
}
/** An array of an input, in the same two states. An index without a value is a hole. */
export interface ArrayObject {
  entry: readonly (Concrete | RecordObject | undefined)[];
  current: readonly (Concrete | RecordObject | undefined)[];
}
// `null` and `undefined` of the program. `undefined` alone means here that there is no value, and typeof gives
// "object" for `null`, so both have markers of their own.
export const JS_NULL: unique symbol = Symbol("null");
export const JS_UNDEFINED: unique symbol = Symbol("undefined");

// A scalar, and what a variable or an expression can be.
export type Concrete = bigint | boolean | number | string | typeof JS_NULL | typeof JS_UNDEFINED;
export type Operand = Concrete | RecordObject | ArrayObject;

// Of the errors that a replayed function can throw, only this one is a violation (design "Replay"):
// others, such as Node's limit on the size of a bigint, are not modeled by the proof.
export const isDivisionByZero = ({ name, message }: { name: string; message: string }) =>
  name === "RangeError" && message === "Division by zero";

// What Node says for `**` on bigint with a negative exponent. It names no operator, so replay also asks the trace.
export const isNegativeExponent = ({ name, message }: { name: string; message: string }) =>
  name === "RangeError" && message === "undefined must be positive";

// The functions of Math as they are when the verifier starts: a replayed function can replace them.
const { abs, sqrt, floor, ceil, trunc, round, sign, max, min } = Math;
const { is: sameValue } = Object;
const { isNaN: isNaNumber, isFinite: isFiniteNumber, isInteger, isSafeInteger } = Number;
const MATH: Record<string, (x: number) => number> = {
  "Math.abs": abs, "Math.sqrt": sqrt, "Math.floor": floor, "Math.ceil": ceil, "Math.trunc": trunc, "Math.round": round, "Math.sign": sign,
};

// The predicates of Number, taken at the same time. They do not convert: of `null` or `undefined` they are false.
const PREDICATES: Record<string, (x: unknown) => boolean> = {
  "Number.isNaN": isNaNumber, "Number.isFinite": isFiniteNumber, "Number.isInteger": isInteger, "Number.isSafeInteger": isSafeInteger,
};

const MAX_BITS = 1_048_576;
const BOUND = 1n << BigInt(MAX_BITS);

// Both ends are made once: each is 128 KiB.
const LOW = -BOUND;

const bounded = (value: bigint) => (value < BOUND && value > LOW ? value : undefined);

// The limit of evaluation work for one source of inputs of one target (design "Work of evaluation"). Work is a
// count and no time, so an input is within the limit on every computer or on none. Each argument and field of
// an input costs 1, each clause CLAUSE_WORK, each evaluated node 1, and an operation on long bigints more.
export const WORK_BUDGET = 50_000_000;
// What the turn of the event loop before a clause takes.
export const CLAUSE_WORK = 50;

export class OutOfWork extends Error {
  constructor() {
    super("the limit of evaluation work is used up");
  }
}

export class Work {
  used = 0;
  readonly limit: number;

  constructor(limit = WORK_BUDGET) {
    this.limit = limit;
  }

  // Called before the work is done. After the limit, every further call throws too.
  charge(units: number): void {
    this.used += units;
    if (this.used > this.limit) throw new OutOfWork();
  }
}

const unlimited = () => new Work(Infinity);

// 2 to the power of 64, 128, and so on to MAX_BITS, each with its negative, made once.
const ENDS = Array.from({ length: 15 }, (_, k) => {
  const end = 1n << BigInt(64 << k);
  return [end, -end] as const;
});

// The length of a bigint in words of 64 bits, up to the next power of two. Comparisons alone find it: they do
// not look at the digits of a number whose length differs.
function words(value: bigint): number {
  let k = 0;
  while (k < ENDS.length - 1 && (value >= ENDS[k]![0] || value <= ENDS[k]![1])) k++;
  return 1 << k;
}

// Whether a product of numbers of these lengths in words can be longer than MAX_BITS.
const nearLimit = (a: number, b: number) => (a + b) * 64 > MAX_BITS;

// The cost of an operation on two bigints beyond the 1 of its node, after what V8 needs for each: linear for a
// sum and a comparison, and with the root of the shorter length more for a product and a division.
function operationWork(operator: string, x: bigint, y: bigint): number {
  const [a, b] = [words(x), words(y)];
  const root = Math.floor(Math.sqrt(Math.min(a, b)));
  switch (operator) {
    case "*": return Math.floor((Math.max(a, b) * root) / 8) + (nearLimit(a, b) ? a + b : 0);
    case "/":
    case "%": return Math.floor((a * root) / 4);
    // The result is as long as `y` copies of `x`, and costs about as much as one product of that length.
    // Also a power that is answered without a product reads its operands, as `bits` writes `x` out.
    case "**": {
      const read = Math.floor(Math.max(a, b) / 8);
      if (y <= 1n || (x >= -1n && x <= 1n) || y > BigInt(MAX_BITS)) return read;
      const length = Math.min(bits(x) * Number(y), MAX_BITS) / 64;
      return read + Math.floor((length * Math.sqrt(length)) / 8);
    }
    // A left shift writes the result, which a count of one word can make long.
    case "<<": return y > 0n && y <= BigInt(MAX_BITS) ? a + Number(y / 64n) : a;
    case ">>": return y < 0n && -y <= BigInt(MAX_BITS) ? a + Number(-y / 64n) : a;
    default: return Math.floor(Math.max(a, b) / 8);
  }
}

function bits(value: bigint): number {
  const hex = (value < 0n ? -value : value).toString(16);
  return (hex.length - 1) * 4 + 32 - Math.clz32(parseInt(hex[0]!, 16));
}

// `x * 2 ** n`, rounded down where `n` is negative. A result over the size limit is not computed; a small result of
// a huge count is, without asking Node to shift by it.
function shifted(x: bigint, n: bigint): bigint | undefined {
  if (x === 0n) return 0n;
  if (n > BigInt(MAX_BITS)) return undefined;
  if (-n >= BigInt(bits(x))) return x < 0n ? -1n : 0n;
  return bounded(n < 0n ? x >> -n : x << n);
}

// A longer string is not built: its code units take as much room as the largest bigint. Then there is no value.
const MAX_UNITS = MAX_BITS / 16;

// `x ** e` for `e` of at least 0, with a small result of a huge exponent answered without computing it.
function power(x: bigint, e: bigint): bigint | undefined {
  if (e === 0n) return 1n;
  if (x === 0n || x === 1n) return x;
  if (x === -1n) return e % 2n === 0n ? 1n : -1n;
  // With |x| of at least 2, the result has more than (bits(x) - 1) * e bits.
  if (BigInt(bits(x) - 1) * e >= BigInt(MAX_BITS)) return undefined;
  return bounded(x ** e);
}

function binary(operator: Exclude<BinaryOperator, "&&" | "||">, a: Operand, b: Operand): Concrete | undefined {
  if (operator === "===") return a === b;
  // Records, `null` and `undefined` are the values that `===` compares here.
  if (operator === "Object.is") return sameValue(a, b);
  if (operator === "!==") return a !== b;
  if (typeof a === "number") return numberBinary(operator, a, b as number);
  // `+` is the only operator left on two strings.
  if (typeof a === "string") return a.length + (b as string).length > MAX_UNITS ? undefined : a + (b as string);
  const x = a as bigint;
  const y = b as bigint;
  switch (operator) {
    case "+": return bounded(x + y);
    case "-": return bounded(x - y);
    // A product has at least bits(x) + bits(y) - 1 bits, so one that is surely too long is never computed.
    // The exact lengths are asked only near the limit, because they take as long as the numbers are.
    case "*": return nearLimit(words(x), words(y)) && bits(x) + bits(y) - 1 > MAX_BITS ? undefined : bounded(x * y);
    case "/": return y === 0n ? undefined : x / y;
    case "%": return y === 0n ? undefined : x % y;
    case "&": return x & y;
    case "**": return y < 0n ? undefined : power(x, y);
    case "<<": return shifted(x, y);
    case ">>": return shifted(x, -y);
    // TypeScript refuses `>>>` on bigint, and the front end refuses `|` and `^`.
    case ">>>": case "|": case "^": throw new TypeError(`${operator} on bigint values has no rule`);
    case "<": return x < y;
    case "<=": return x <= y;
    case ">": return x > y;
    case ">=": return x >= y;
  }
}

function numberBinary(operator: string, x: number, y: number): number | boolean {
  switch (operator) {
    case "%": return x % y;
    case "+": return x + y;
    case "-": return x - y;
    case "*": return x * y;
    case "/": return x / y;
    case "<": return x < y;
    case "<=": return x <= y;
    case ">": return x > y;
    case ">=": return x >= y;
    case "&": return x & y;
    case "|": return x | y;
    case "^": return x ^ y;
    case "<<": return x << y;
    case ">>": return x >> y;
    case ">>>": return x >>> y;
    case "Math.max": return max(x, y);
    case "Math.min": return min(x, y);
  }
  // No rule accepts another operator on numbers.
  throw new Error(`No operator ${operator} on numbers`);
}

// What the variables of an expression are, and what a body can do that a clause cannot.
export interface Environment {
  fieldAllowed?: (object: RecordObject, field: string) => boolean;
  element?: (read: Expression) => RecordObject | undefined;
  /** undefined: a bigint over the size limit. */
  variable(variable: Variable): Operand | undefined;
  /** A call of the function with this index in `fn.callees`. */
  call?(callee: number, args: Operand[]): Concrete;
  allocate?(fields: ReadonlyMap<string, Concrete>): RecordObject;
  /** Told why an expression has no value. Left out, the expression is undefined. */
  noValue?(why: "division-by-zero" | "negative-exponent" | "too-large" | "no-value"): never;
  /** Inside a quantifier: its keys, by the index of the bound variable. */
  keys?: readonly bigint[];
}

// A clause reads only parameters and the result: `inputs` are the arguments in parameter order, `result` the
// returned value for an ensures clause.
export const clauseEnvironment = (inputs: readonly Operand[], result?: Concrete): Environment =>
  ({ variable: (variable) => lookup(variable, inputs, result) });

// The recursion is as deep as the nesting, which the syntax check limits to 200 levels. Calls, arguments and
// the values of a literal are computed from left to right, each once, as JavaScript does it.
export function evaluate(expression: Expression, environment: Environment, work: Work = unlimited()): Operand | undefined {
  const value = (part: Expression) => evaluate(part, environment, work);
  // A value that is missing from here on. A part without a value only passes on what it was told.
  const none = (why: "division-by-zero" | "negative-exponent" | "too-large" | "no-value") => {
    environment.noValue?.(why);
    return undefined;
  };
  const sized = (found: Operand | undefined) => (found === undefined ? none("too-large") : found);
  work.charge(1);
  switch (expression.kind) {
    case "literal":
      if (expression.value === null) return JS_NULL;
      if (expression.value === undefined) return JS_UNDEFINED;
      return sized(typeof expression.value === "bigint" ? bounded(expression.value) : expression.value);
    case "wrap":
      return value(expression.operand);
    case "array-length": {
      const array = value(expression.operand) as ArrayObject | undefined;
      return array?.[expression.state].length;
    }
    case "element": {
      const held = environment.element?.(expression);
      if (held) return held;
      const array = value(expression.array) as ArrayObject | undefined;
      const index = value(expression.index) as number | undefined;
      if (array === undefined || index === undefined) return undefined;
      const list = array[expression.state];
      // Outside the array and at a hole JavaScript reads `undefined`, which is no element. -0 is the key 0.
      if (!Number.isInteger(index) || index < 0 || index >= list.length || !(index in list)) return none("no-value");
      return sized(list[index]);
    }
    case "length": {
      const found = value(expression.operand);
      return found === undefined ? undefined : (found as string).length;
    }
    case "narrow": {
      const found = value(expression.operand);
      // The program proves that there is a value here; without one nothing is said.
      return found === JS_NULL || found === JS_UNDEFINED ? none("no-value") : found;
    }
    case "variable":
      return sized(environment.variable(expression.variable));
    case "unary": {
      const operand = value(expression.operand);
      if (operand === undefined) return undefined;
      if (typeof operand === "bigint") work.charge(Math.floor(words(operand) / 8));
      // The minus of a bigint and of a number; TypeScript has no type for "either of the two".
      if (expression.operator === "!") return !operand;
      if (expression.operator === "~") return ~(operand as number);
      const predicate = PREDICATES[expression.operator];
      if (predicate) return predicate(operand);
      return expression.operator === "-" ? -(operand as number) : MATH[expression.operator]!(operand as number);
    }
    case "conditional": {
      const condition = value(expression.condition);
      return condition === undefined ? undefined : value(condition ? expression.whenTrue : expression.whenFalse);
    }
    case "binary": {
      const { operator } = expression;
      // With a bound name both sides are integers, as they are in the proof.
      if (ORDER[operator] && (isBound(expression.left) || isBound(expression.right))) {
        const one = integer(expression.left, environment, work);
        const other = integer(expression.right, environment, work);
        return one === undefined || other === undefined ? undefined : ORDER[operator](one, other);
      }
      const left = value(expression.left);
      if (left === undefined) return undefined;
      // The right side is read only when JavaScript would read it.
      if (operator === "&&") return left ? value(expression.right) : false;
      if (operator === "||") return left ? true : value(expression.right);
      const right = value(expression.right);
      if (right === undefined) return undefined;
      if (typeof left === "bigint" && typeof right === "bigint") work.charge(operationWork(operator, left, right));
      // Comparing reads at most the shorter string, concatenating reads both.
      if (typeof left === "string" && typeof right === "string") {
        const read = operator === "+" ? left.length + right.length : Math.min(left.length, right.length);
        work.charge(Math.floor(read / 64));
      }
      const found = binary(operator, left, right);
      if (found !== undefined) return found;
      if (operator === "**" && (right as bigint) < 0n) return none("negative-exponent");
      return none((operator === "/" || operator === "%") && right === 0n ? "division-by-zero" : "too-large");
    }
    case "field":
    case "element-field": {
      const object = (expression.kind === "field" ? environment.variable(expression.object) : value(expression.object)) as RecordObject | undefined;
      if (object === undefined) return undefined;
      if (expression.kind === "element-field" && environment.fieldAllowed?.(object, expression.field) === false) return none("no-value");
      const read = object[expression.state].get(expression.field);
      // A clause may read only fields that the contract's effects name (D7), and every input and final heap has
      // those, so another one is a defect.
      if (!fitsType(read, expression.type)) throw new Error(`No ${expression.type} field ${expression.field} in a clause`);
      return sized(typeof read === "bigint" ? bounded(read) : read);
    }
    case "quantifier": return quantified(expression, environment, work);
    case "array-literal": {
      // A clause cannot create an object.
      if (!environment.allocate) throw new TypeError("A clause creates an object");
      const list = expression.elements.map(value) as (Concrete | RecordObject | undefined)[];
      return list.includes(undefined) ? undefined : { entry: [], current: list };
    }
    case "allocate": {
      // A clause cannot create an object.
      if (!environment.allocate) throw new TypeError("A clause creates an object");
      const fields = new Map<string, Concrete>();
      for (const field of expression.fields) {
        const found = value(field.value);
        if (found === undefined) return undefined;
        // A field holds a scalar.
        fields.set(field.name, found as Concrete);
      }
      work.charge(fields.size);
      return environment.allocate(fields);
    }
    case "call": {
      // Nor call a function.
      if (!environment.call) throw new TypeError("A clause calls a function");
      const args: Operand[] = [];
      for (const argument of expression.arguments) {
        const found = value(argument);
        if (found === undefined) return undefined;
        args.push(found);
      }
      return environment.call(expression.callee, args);
    }
  }
}

const ORDER: Partial<Record<BinaryOperator, (a: bigint, b: bigint) => boolean>> = {
  "===": (a, b) => a === b, "!==": (a, b) => a !== b,
  "<": (a, b) => a < b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, ">=": (a, b) => a >= b,
};

const isBound = (e: Expression) => e.kind === "variable" && e.variable.kind === "bound";

// The largest array index that a number variable can stand for.
const LARGEST = 4_294_967_295;

// The value of a range bound, or of a side that a bound name is compared with. It is computed with BigInt. A
// number variable must be a whole number from 0 to LARGEST, as the proof needs of it.
function integer(e: Expression, environment: Environment, work: Work): bigint | undefined {
  work.charge(1);
  const constant = integralConstant(e);
  if (constant !== undefined) return constant;
  if (e.kind === "binary") {
    const left = integer(e.left, environment, work);
    const right = integer(e.right, environment, work);
    if (left === undefined || right === undefined) return undefined;
    return e.operator === "+" ? left + right : left - right;
  }
  if (e.kind === "variable" && e.variable.kind === "bound") return environment.keys![e.variable.index];
  const value = evaluate(e, environment, work) as number | undefined;
  if (value === undefined) return undefined;
  if (e.kind === "variable" && !(Number.isInteger(value) && value >= 0 && value <= LARGEST)) {
    environment.noValue?.("no-value");
    return undefined;
  }
  return BigInt(value);
}

// Gives `tuple` each choice of keys of the ranges, in ascending order, as `environment.keys`. False when a bound
// has no value.
// Each key costs a unit of work, so that every walk over a range ends, also one that evaluates nothing for a key.
// A `tuple` that returns true ends the walk.
function eachKey({ ranges }: Quantified, environment: Environment, work: Work, tuple: (inner: Environment) => boolean | void): boolean {
  const keys: bigint[] = [];
  const inner: Environment = {
    ...environment,
    keys,
    variable: (v) => (v.kind === "bound" ? Number(keys[v.index]) : environment.variable(v)),
  };
  let known = true;
  // True to end the walk.
  const walk = (depth: number): boolean => {
    const range = ranges[depth];
    if (!range) return tuple(inner) === true;
    const start = integer(range.start, inner, work);
    const end = integer(range.end, inner, work);
    if (start === undefined || end === undefined) {
      known = false;
      return false;
    }
    for (let key = start; key < end; key++) {
      work.charge(1);
      keys[depth] = key;
      if (walk(depth + 1)) return true;
    }
    return false;
  };
  walk(0);
  return known;
}

// Every key is evaluated: with no value for one of them the quantifier has none, whatever the others give.
// `failing` gets the keys at which the condition of a forall is false first.
function quantified(e: Quantified, environment: Environment, work: Work, failing?: (keys: readonly bigint[]) => void): boolean | undefined {
  const all = e.quantifier === "forall";
  let holds = all;
  let known = true;
  const bounded = eachKey(e, environment, work, (inner) => {
    const found = evaluate(e.body, inner, work);
    if (found === undefined) known = false;
    else if (found !== all) {
      if (all && holds) failing?.(inner.keys!);
      holds = !all;
    }
  });
  return bounded && known ? holds : undefined;
}

// Why a part of a clause is false, when a quantifier is why. Only for a part that is false.
function causeOf(e: Expression, environment: Environment, work: Work): string | undefined {
  if (e.kind === "quantifier") {
    const names = e.ranges.map(({ variable }) => variable.name);
    if (e.quantifier === "forall") {
      let keys: readonly bigint[] = [];
      quantified(e, environment, work, (found) => { keys = [...found]; });
      return `for ${names.map((name, i) => `${name} = ${keys[i]}`).join(", ")}`;
    }
    const [first, second] = names;
    const [start, end] = [e.ranges[0]!.start, e.ranges[0]!.end].map((bound) => integer(bound, environment, work));
    return `for every ${first} from ${start} to below ${end}${second ? ` and every ${second} in its range` : ""}`;
  }
  const cause = (part: Expression) => causeOf(part, environment, work);
  const holds = (part: Expression) => evaluate(part, environment, work);
  if (e.kind === "conditional") return cause(holds(e.condition) ? e.whenTrue : e.whenFalse);
  if (e.kind !== "binary") return undefined;
  if (e.operator === "&&") return cause(holds(e.left) === false ? e.left : e.right);
  if (e.operator === "||") return cause(e.left) ?? cause(e.right);
  return undefined;
}

/**
 * `ensures[0] is false for i = 3`, for a clause that is false because of a quantifier. Nothing when `work` runs out:
 * the reason is found by evaluating parts again, which can be much more work than the clause itself.
 */
export function falseAt(
  { id, expression }: Clause, values: readonly Operand[], work: Work, result?: Concrete, fieldAllowed?: Environment["fieldAllowed"],
): string | undefined {
  if (quantifiersOf(expression).length === 0) return undefined;
  const environment = { ...clauseEnvironment(values, result), ...(fieldAllowed && { fieldAllowed }) };
  try {
    if (evaluate(expression, environment, work) !== false) return undefined;
    const cause = causeOf(expression, environment, work);
    return cause && `${id} is false ${cause}`;
  } catch (error) {
    if (error instanceof OutOfWork) return undefined;
    throw error;
  }
}

/** Whether some precondition has a quantifier and on this input every range of every one of them is empty. */
export function emptyPreconditions(requires: readonly Clause[], input: Input, work: Work = new Work()): boolean {
  const found = requires.flatMap(({ expression }) => quantifiersOf(expression));
  if (found.length === 0) return false;
  try {
    const environment = clauseEnvironment(argumentsOf(input, undefined, work), undefined);
    return found.every((one) => {
      let keys = false;
      return eachKey(one, environment, work, () => (keys = true)) && !keys;
    });
  } catch (error) {
    // Past the limit of work nothing is said.
    if (error instanceof OutOfWork) return false;
    throw error;
  }
}

// Whether a value is one of a type. The names of the value types are those that typeof gives.
function fitsType(value: unknown, type: string): boolean {
  const found = typeof value === "object" ? "record" : typeof value;
  if (isArray(type)) return found === "record";
  return isTagged(type) ? found === "symbol" || found === baseOf(type as ScalarType) : found === type;
}

// A clause reads only parameters and the result. Anything else is a defect in Viper-TS, so it throws.
function lookup({ kind, index, type }: Variable, inputs: readonly Operand[], result: Concrete | undefined): Operand | undefined {
  const value = kind === "parameter" ? inputs[index] : kind === "result" ? result : undefined;
  if (value === undefined || !fitsType(value, type)) throw new Error(`No ${type} value for a ${kind} in a clause`);
  return typeof value === "bigint" ? bounded(value) : value;
}

// The search and replay give the same Value objects to many inputs, and a long number or string takes long to
// read from its text. A Value is never changed, so what was read once is kept with it.
const bigints = new WeakMap<Value, bigint>();
const strings = new WeakMap<Value, string>();

// The largest value has this many decimal digits, so a longer text is over the limit without being read.
const MAX_DIGITS = Math.ceil(MAX_BITS * Math.log10(2));

export function concrete(value: Value): Concrete {
  switch (value.type) {
    case "null": return JS_NULL;
    case "undefined": return JS_UNDEFINED;
    case "boolean": return value.value;
    case "number": return numberOf(value.value);
    case "string": {
      let found = strings.get(value);
      if (found === undefined) strings.set(value, (found = stringOf(value.value)));
      return found;
    }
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

const concreteFields = (fields: Record<string, Value>) =>
  new Map<string, Concrete>(Object.entries(fields).map(([name, value]) => [name, concrete(value)]));

// The elements of an array of an input, or of a heap, which has its own length and can have holes.
function concreteElements(object: InputObject | HeapObject, records: ReadonlyMap<string, RecordObject>): (Concrete | RecordObject | undefined)[] {
  const resolve = (value: Value | Reference) => value.type === "record" ? records.get(value.ref) : concrete(value);
  if (Array.isArray(object.elements)) return object.elements.map(resolve);
  const list: (Concrete | RecordObject | undefined)[] = [];
  // An index far behind the others makes the list sparse; the length alone would take 8 bytes for each index.
  if ("length" in object && object.length > 0) {
    list[object.length - 1] = JS_NULL;
    delete list[object.length - 1];
  }
  for (const [index, value] of Object.entries(object.elements ?? {})) list[Number(index)] = resolve(value);
  return list;
}

// The arguments as JavaScript values, with one object for each object of the input. `heap` is the final heap;
// without one, "current" means the state at entry. A record that the heap lacks has no current fields, so that
// reading one throws and never gives its value at entry, and such an array is empty. Each argument, field and
// element costs 1.
export function inputValues(
  { arguments: values, objects }: Input, heap?: readonly (InputObject | HeapObject)[], work: Work = unlimited(),
): { args: Operand[]; objects: Map<string, RecordObject | ArrayObject> } {
  const parts = (list: readonly (InputObject | HeapObject)[]) =>
    list.reduce((sum, object) => sum + Object.keys(object.fields ?? object.elements).length, 0);
  work.charge(values.length + parts(objects) + parts(heap ?? []));
  const final = new Map(heap?.map((object) => [object.id, object]));
  const records = new Map<string, RecordObject>();
  const all = new Map<string, RecordObject | ArrayObject>();
  for (const object of objects) {
    if (!object.fields) continue;
    const entry = concreteFields(object.fields);
    const now = final.get(object.id);
    const record = { entry, current: heap ? concreteFields(now?.fields ?? {}) : entry };
    records.set(object.id, record);
    all.set(object.id, record);
  }
  for (const object of objects) {
    if (!object.elements) continue;
    const entry = concreteElements(object, records);
    const now = final.get(object.id);
    const current = heap ? (now ? concreteElements(now, records) : []) : entry;
    all.set(object.id, { entry, current });
  }
  const args = values.map((value) => value.type === "record" ? all.get(value.ref)! : concrete(value));
  return { args, objects: all };
}

export function argumentsOf(input: Input, heap?: readonly (InputObject | HeapObject)[], work?: Work): Operand[] {
  return inputValues(input, heap, work).args;
}

// The value of one clause on the values of argumentsOf().
export function clauseValue(
  { expression }: Clause, values: readonly Operand[], work: Work, result?: Concrete, fieldAllowed?: Environment["fieldAllowed"],
): Operand | undefined {
  work.charge(CLAUSE_WORK);
  const environment = clauseEnvironment(values, result);
  return evaluate(expression, fieldAllowed ? { ...environment, fieldAllowed } : environment, work);
}

// Whether the input satisfies every requires clause. A clause without a value does not hold.
export function satisfies(requires: readonly Clause[], input: Input, work: Work = unlimited()): boolean {
  const values = argumentsOf(input, undefined, work);
  return requires.every((clause) => clauseValue(clause, values, work) === true);
}

// The ID of the first ensures clause that is false. A clause without a value is a fault of the contract, not a violation.
// `heap` has the objects of the input after the call, and is empty for a target without records.
export function brokenClause(
  ensures: readonly Clause[], input: Input, returned: Value, heap: readonly (InputObject | HeapObject)[], work: Work = unlimited(),
): string | null {
  const values = argumentsOf(input, heap, work);
  const result = concrete(returned);
  return ensures.find((clause) => clauseValue(clause, values, work, result) === false)?.id ?? null;
}

// A returned value, as a clause reads it.
export const resultOf: (value: Value) => Concrete = concrete;
