import { test } from "node:test";
import assert from "node:assert/strict";
import { GCProfiler } from "node:v8";
import type { Value } from "../../src/values.ts";
import type { BinaryOperator, Clause, Expression, Variable } from "../../src/lower/ir.ts";
import {
  brokenClause as brokenOfInput, CLAUSE_WORK, evaluate, isDivisionByZero, OutOfWork, satisfies as satisfiesInput, Work, clauseEnvironment, type Concrete, type Environment, type RecordObject,
} from "../../src/evaluate.ts";
import { numberText } from "../../src/values.ts";

// An input of scalar values has no objects, and a target without records has no final heap.
const input = (values: Value[]) => ({ arguments: values, objects: [] });
const satisfies = (requires: readonly Clause[], values: Value[]) => satisfiesInput(requires, input(values));
const brokenClause = (ensures: readonly Clause[], values: Value[], returned: Value) =>
  brokenOfInput(ensures, input(values), returned, []);

const span = { file: "contracts.json", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const typeOf = (value: Concrete) => typeof value as Variable["type"];
const lit = (value: Concrete): Expression => ({ kind: "literal", value: value as bigint, type: typeOf(value), span });
const variable = (kind: Variable["kind"], index: number, type: Variable["type"] = "bigint"): Variable => ({ kind, index, name: "v", type });
const read = (v: Variable): Expression => ({ kind: "variable", variable: v, type: v.type, span });
const X = read(variable("parameter", 0));
const Y = read(variable("parameter", 1));
const R = read(variable("result", -1));
const bin = (operator: BinaryOperator, left: Expression, right: Expression): Expression => ({
  kind: "binary", operator, left, right, span,
  type: ["+", "-", "*", "/", "%"].includes(operator) ? "bigint" : "boolean",
});
const not = (operand: Expression): Expression => ({ kind: "unary", operator: "!", operand, type: "boolean", span });
const minus = (operand: Expression): Expression => ({ kind: "unary", operator: "-", operand, type: "bigint", span });
const choose = (condition: Expression, whenTrue: Expression, whenFalse: Expression): Expression => ({
  kind: "conditional", condition, whenTrue, whenFalse, type: whenTrue.type, span,
});

const NUMBERS = [-(2n ** 70n) - 3n, -7n, -3n, -2n, -1n, 0n, 1n, 2n, 3n, 7n, 2n ** 64n + 5n];
const BOOLEANS = [true, false];
// Without parameters and without a result.
const NONE = clauseEnvironment([]);

// The expected values are what Node itself computes.
const bigintOperators: [BinaryOperator, (a: bigint, b: bigint) => Concrete][] = [
  ["+", (a, b) => a + b], ["-", (a, b) => a - b], ["*", (a, b) => a * b], ["/", (a, b) => a / b], ["%", (a, b) => a % b],
  ["<", (a, b) => a < b], ["<=", (a, b) => a <= b], [">", (a, b) => a > b], [">=", (a, b) => a >= b],
  ["===", (a, b) => a === b], ["!==", (a, b) => a !== b],
];
const booleanOperators: [BinaryOperator, (a: boolean, b: boolean) => boolean][] = [
  ["&&", (a, b) => a && b], ["||", (a, b) => a || b], ["===", (a, b) => a === b], ["!==", (a, b) => a !== b],
];

test("each bigint operator gives what Node gives, for every sign combination", () => {
  for (const [operator, node] of bigintOperators) {
    for (const a of NUMBERS) {
      for (const b of NUMBERS) {
        let expected: Concrete | undefined;
        try {
          expected = node(a, b);
        } catch (error) {
          assert.ok(error instanceof RangeError);
        }
        assert.equal(evaluate(bin(operator, X, Y), clauseEnvironment([a, b])), expected, `${a} ${operator} ${b}`);
      }
    }
  }
  for (const a of NUMBERS) assert.equal(evaluate(minus(X), clauseEnvironment([a])), -a);
  assert.equal(evaluate(lit(5n), NONE), 5n);
});

test("each boolean operator gives what Node gives", () => {
  for (const [operator, node] of booleanOperators) {
    for (const a of BOOLEANS) {
      for (const b of BOOLEANS) assert.equal(evaluate(bin(operator, lit(a), lit(b)), NONE), node(a, b), `${a} ${operator} ${b}`);
    }
  }
  for (const a of BOOLEANS) {
    assert.equal(evaluate(not(lit(a)), NONE), !a);
    assert.equal(evaluate(choose(lit(a), lit(1n), lit(2n)), NONE), a ? 1n : 2n);
  }
});

test("division by zero is undefined, and only where JavaScript would evaluate it", () => {
  const bad = bin("===", bin("/", lit(1n), lit(0n)), lit(1n));
  assert.equal(evaluate(bad, NONE), undefined);
  assert.equal(evaluate(bin("%", lit(1n), lit(0n)), NONE), undefined);
  assert.equal(evaluate(bin("&&", lit(false), bad), NONE), false);
  assert.equal(evaluate(bin("||", lit(true), bad), NONE), true);
  assert.equal(evaluate(choose(lit(true), lit(1n), bin("/", lit(1n), lit(0n))), NONE), 1n);
  assert.equal(evaluate(choose(lit(false), bin("/", lit(1n), lit(0n)), lit(2n)), NONE), 2n);
  for (const clause of [
    bin("&&", bad, lit(false)), bin("||", bad, lit(true)), bin("&&", lit(true), bad), bin("||", lit(false), bad),
    not(bad), choose(bad, lit(1n), lit(2n)), minus(bin("/", lit(1n), lit(0n))), bin("+", lit(1n), bin("%", lit(1n), lit(0n))),
  ]) {
    assert.equal(evaluate(clause, NONE), undefined);
  }
});

const LIMIT = 1_048_576n;

test("a value of more than 1,048,576 bits is undefined", () => {
  const largest = (1n << LIMIT) - 1n;
  assert.equal(evaluate(X, clauseEnvironment([largest])), largest);
  assert.equal(evaluate(X, clauseEnvironment([-largest])), -largest);
  assert.equal(evaluate(X, clauseEnvironment([largest + 1n])), undefined);
  assert.equal(evaluate(bin("-", X, lit(0n)), clauseEnvironment([-largest - 1n])), undefined);
  assert.equal(evaluate(bin("+", X, lit(1n)), clauseEnvironment([largest])), undefined);
  assert.equal(evaluate(bin("-", minus(X), lit(1n)), clauseEnvironment([largest])), undefined);
  assert.equal(evaluate(bin("<", bin("+", X, lit(1n)), lit(0n)), clauseEnvironment([largest])), undefined);
  const half = 1n << (LIMIT / 2n);
  assert.equal(evaluate(bin("*", X, Y), clauseEnvironment([half - 1n, half - 1n])), (half - 1n) * (half - 1n));
  assert.equal(evaluate(bin("*", X, Y), clauseEnvironment([-half, half])), undefined);
  assert.equal(evaluate(bin("*", X, Y), clauseEnvironment([0n, largest])), 0n);
  assert.equal(evaluate(bin("*", X, Y), clauseEnvironment([1n, -largest])), -largest);
});

// Each squaring doubles the length, so computing all of them would need more bits than any machine has.
test("a value over the limit is not computed", { timeout: 600_000 }, () => {
  let power: Expression = lit(2n ** 1000n);
  for (let level = 0; level < 60; level += 1) power = choose(lit(true), bin("*", power, power), lit(0n));
  assert.equal(evaluate(power, NONE), undefined);
});

test("200 nested levels do not overflow the stack", () => {
  let sum: Expression = lit(1n);
  for (let level = 0; level < 200; level += 1) sum = bin("+", sum, lit(1n));
  assert.equal(evaluate(sum, NONE), 201n);
});

const big = (value: bigint): Value => ({ type: "bigint", value: String(value) });
const clause = (id: string, expression: Expression): Clause => ({ id, expression, span });

test("preconditions hold only when every clause is true", () => {
  const requires = [clause("requires[0]", bin(">", X, lit(0n))), clause("requires[1]", bin(">", bin("/", lit(9n), Y), lit(0n)))];
  assert.equal(satisfies(requires, [big(1n), big(3n)]), true);
  assert.equal(satisfies(requires, [big(-1n), big(3n)]), false);
  assert.equal(satisfies(requires, [big(1n), big(0n)]), false);
  assert.equal(satisfies([], []), true);
  const flag = read(variable("parameter", 0, "boolean"));
  assert.equal(satisfies([clause("requires[0]", flag)], [{ type: "boolean", value: false }]), false);
});

test("the first false postcondition is named, and an undefined one is not false", () => {
  const ensures = [
    clause("ensures[0]", bin("===", bin("/", X, lit(0n)), lit(0n))),
    clause("ensures[1]", bin(">", R, lit(0n))),
    clause("ensures[2]", bin("===", R, X)),
  ];
  assert.equal(brokenClause(ensures, [big(-2n)], big(-2n)), "ensures[1]");
  assert.equal(brokenClause(ensures, [big(2n)], big(3n)), "ensures[2]");
  assert.equal(brokenClause(ensures, [big(2n)], big(2n)), null);
});

test("an input that does not fit the clause is a defect of the caller, not a value", () => {
  assert.throws(() => evaluate(X, NONE));
  assert.throws(() => evaluate(R, NONE));
  assert.throws(() => evaluate(read(variable("local", 1)), clauseEnvironment([1n, 1n])));
  assert.throws(() => evaluate(X, clauseEnvironment([true])));
  assert.throws(() => evaluate(read(variable("local", 1)), clauseEnvironment([1n, 1n], 1n)));
});

test("a literal over the limit is undefined", () => {
  assert.equal(evaluate(lit(1n << LIMIT), NONE), undefined);
});

// The bound has 128 KiB. Made again for each value, these evaluations would allocate 2 GiB, which
// takes many garbage collections; counting them does not depend on how fast the machine is.
test("evaluating small values allocates no large ones", () => {
  let sum: Expression = bin("<=", X, bin("+", X, lit(1n)));
  for (let level = 0; level < 3; level += 1) sum = bin("&&", sum, sum);
  const profiler = new GCProfiler();
  profiler.start();
  for (let i = 0n; i < 1_000n; i += 1n) assert.equal(evaluate(sum, clauseEnvironment([i])), true);
  const collections = profiler.stop().statistics.length;
  assert.ok(collections < 50, `${collections} garbage collections`);
});

test("only Node's own error for a division by zero is one", () => {
  let thrown: unknown;
  try {
    (1n / (0n as bigint));
  } catch (error) {
    thrown = error;
  }
  assert.equal(isDivisionByZero(thrown as Error), true);
  assert.equal(isDivisionByZero({ name: "RangeError", message: "Maximum BigInt size exceeded" }), false);
  assert.equal(isDivisionByZero({ name: "TypeError", message: "Division by zero" }), false);
});

// 2 ** 1,048,576 - 1, the largest value, has 315,653 digits.
test("a text that is too long for the size limit is not converted", (t) => {
  const largest = String((1n << LIMIT) - 1n);
  const above = String(1n << LIMIT);
  assert.equal(largest.length, 315_653);
  const positive = [clause("requires[0]", bin(">", X, lit(0n)))];
  const negative = [clause("requires[0]", bin("<", X, lit(0n)))];
  const longest = "9".repeat(315_653);
  const tooLong = `1${"0".repeat(315_653)}`;
  const convert = t.mock.method(globalThis, "BigInt");
  const of = (value: string): Value[] => [{ type: "bigint", value }];
  assert.equal(satisfies(positive, of(largest)), true);
  assert.equal(satisfies(negative, of(`-${largest}`)), true);
  assert.equal(satisfies(positive, of(above)), false);
  assert.equal(satisfies(negative, of(`-${above}`)), false);
  assert.equal(satisfies(positive, of(longest)), false);
  assert.equal(convert.mock.callCount(), 5);
  assert.equal(satisfies(positive, of(tooLong)), false);
  assert.equal(satisfies(negative, of(`-${tooLong}`)), false);
  assert.equal(brokenClause([clause("ensures[0]", bin("<", R, lit(0n)))], [], { type: "bigint", value: tooLong }), null);
  assert.equal(convert.mock.callCount(), 5);
});

// The 19 values of the design.
const DOUBLES = [
  NaN, 0, -0, 1, -1, 0.1, 0.2, 3, 5, 2 ** 53, 2 ** 53 + 2, Infinity, -Infinity, 5e-324, -5e-324,
  2 ** -1022, 2 ** -1022 - 2 ** -1074, 1.7976931348623157e308, -1.7976931348623157e308,
];
const numberOperators: [BinaryOperator, (a: number, b: number) => number | boolean][] = [
  ["+", (a, b) => a + b], ["-", (a, b) => a - b], ["*", (a, b) => a * b], ["/", (a, b) => a / b],
  ["<", (a, b) => a < b], ["<=", (a, b) => a <= b], [">", (a, b) => a > b], [">=", (a, b) => a >= b],
  ["===", (a, b) => a === b], ["!==", (a, b) => a !== b],
];
const P = read(variable("parameter", 0, "number"));
const Q = read(variable("parameter", 1, "number"));
const op = (operator: BinaryOperator, left: Expression, right: Expression): Expression => ({
  kind: "binary", operator, left, right, span,
  type: ["+", "-", "*", "/"].includes(operator) ? "number" : "boolean",
});
const negate = (operand: Expression): Expression => ({ kind: "unary", operator: "-", operand, type: "number", span });
// assert.equal compares with Object.is, which tells 0 from -0 and accepts NaN.
const same = (actual: unknown, expected: unknown, what: string) =>
  assert.ok(Object.is(actual, expected), `${what}: ${String(actual)} instead of ${String(expected)}`);

test("each number operator gives what Node gives, on all pairs of the 19 values", () => {
  assert.equal(new Set(DOUBLES.map(numberText)).size, 19);
  for (const a of DOUBLES) {
    for (const b of DOUBLES) {
      for (const [operator, node] of numberOperators) {
        same(evaluate(op(operator, P, Q), clauseEnvironment([a, b])), node(a, b), `${a} ${operator} ${b}`);
      }
      same(evaluate(choose(lit(true), P, Q), clauseEnvironment([a, b])), a, "the first branch");
      same(evaluate(choose(lit(false), P, Q), clauseEnvironment([a, b])), b, "the second branch");
    }
    same(evaluate(negate(P), clauseEnvironment([a])), -a, `-${a}`);
    same(evaluate(lit(a), NONE), a, `literal ${a}`);
    same(evaluate(read(variable("result", -1, "number")), clauseEnvironment([], a)), a, `result ${a}`);
  }
});

const double = (value: number): Value => ({ type: "number", value: numberText(value) });

test("a number is decoded from its bits, so -0, NaN and the infinities keep their meaning", () => {
  for (const a of DOUBLES) {
    // 1 / x tells the zeros apart, and x !== x finds NaN.
    const requires = [clause("requires[0]", op("===", op("/", lit(1), P), lit(1 / a)))];
    assert.equal(satisfies(requires, [double(a)]), !Number.isNaN(a), String(a));
    assert.equal(satisfies([clause("requires[0]", op("!==", P, P))], [double(a)]), Number.isNaN(a), String(a));
  }
  const ensures = [clause("ensures[0]", op(">=", read(variable("result", -1, "number")), lit(0)))];
  assert.equal(brokenClause(ensures, [], double(NaN)), "ensures[0]");
  assert.equal(brokenClause(ensures, [], double(-0)), null);
});

test("a number has no size limit, and a value of another type is a defect", () => {
  assert.equal(evaluate(op("*", P, P), clauseEnvironment([1e308])), Infinity);
  assert.throws(() => evaluate(P, clauseEnvironment([1n])), /No number value/);
  assert.throws(() => evaluate(X, clauseEnvironment([1])), /No bigint value/);
  assert.throws(() => evaluate(read(variable("parameter", 0, "boolean")), clauseEnvironment([1])), /No boolean value/);
});

// Records (M3 design "Evaluation").
const record = (index: number): Variable => variable("parameter", index, "record");
const [A, B] = [read(record(0)), read(record(1))];
const field = (index: number, name: string, state: "entry" | "current", type: "bigint" | "number" = "bigint"): Expression =>
  ({ kind: "field", object: record(index), field: name, state, type, span });
const reference = (ref: string) => ({ type: "record" as const, ref });
const num = (value: number): Value => ({ type: "number", value: numberText(value) });
const object = (id: string, value: Value) => ({ id, fields: { value } });
const shared = { arguments: [reference("o0"), reference("o0")], objects: [object("o0", big(1n))] };
const apart = { arguments: [reference("o0"), reference("o1")], objects: [object("o0", big(1n)), object("o1", big(1n))] };
const clauses = (...expressions: Expression[]): Clause[] => expressions.map((expression, i) => ({ id: `ensures[${i}]`, expression, span }));
const zero = read(variable("result", -1));

test("in ensures a field is read from the final heap, and old from the heap at entry", () => {
  const ensures = clauses(
    bin("===", field(0, "value", "current"), bin("+", field(0, "value", "entry"), lit(1n))),
    bin("===", field(0, "value", "current"), field(0, "value", "entry")),
  );
  assert.equal(brokenOfInput(ensures, apart, big(0n), [object("o0", big(2n)), object("o1", big(1n))]), "ensures[1]");
});

test("in requires a field is the value at entry", () => {
  assert.equal(satisfiesInput(clauses(bin("===", field(0, "value", "current"), lit(1n))), shared), true);
  assert.equal(satisfiesInput(clauses(bin("===", field(1, "value", "current"), lit(2n))), apart), false);
});

test("equal references are one object, and two objects with equal fields are not", () => {
  const same = clauses(bin("===", A, B));
  assert.equal(satisfiesInput(same, shared), true);
  assert.equal(satisfiesInput(same, apart), false);
  assert.equal(satisfiesInput(clauses(bin("!==", A, B)), apart), true);
  // p ? a : b is one of the two objects.
  assert.equal(satisfiesInput(clauses(bin("===", choose(lit(false), A, B), B)), apart), true);
});

test("a shared object has one final value under both names", () => {
  const ensures = clauses(bin("===", field(1, "value", "current"), field(1, "value", "entry")));
  assert.equal(brokenOfInput(ensures, shared, big(0n), [object("o0", big(2n))]), "ensures[0]");
  assert.equal(brokenOfInput(ensures, apart, big(0n), [object("o0", big(2n)), object("o1", big(1n))]), null);
});

test("-0 and NaN in fields keep their meaning", () => {
  const one = (value: number) => ({ arguments: [reference("o0")], objects: [object("o0", num(value))] });
  const value = field(0, "value", "current", "number");
  const reciprocal = bin("===", bin("/", lit(1), value), lit(-Infinity));
  assert.equal(satisfiesInput(clauses(reciprocal), one(-0)), true);
  assert.equal(satisfiesInput(clauses(reciprocal), one(0)), false);
  assert.equal(satisfiesInput(clauses(bin("!==", value, value)), one(NaN)), true);
});

test("a field that the object or the final heap does not have is a defect, never a value", () => {
  assert.throws(() => satisfiesInput(clauses(bin("===", field(0, "other", "current"), lit(1n))), shared));
  assert.throws(() => brokenOfInput(clauses(bin("===", field(0, "value", "current"), lit(1n))), shared, big(0n), []));
  assert.throws(() => satisfiesInput(clauses(bin("===", field(0, "value", "current", "number"), lit(1))), shared));
  assert.equal(brokenOfInput(clauses(bin("===", zero, lit(0n))), shared, big(0n), []), null);
});

test("a bigint in a field has the size limit of a bigint parameter", () => {
  const long = { arguments: [reference("o0")], objects: [object("o0", { type: "bigint", value: "1".repeat(400_000) })] };
  assert.equal(satisfiesInput(clauses(bin("===", field(0, "value", "current"), field(0, "value", "current"))), long), false);
});

// The limit of evaluation work (design "Work of evaluation"): a count, the same on every computer.
const workOf = (expression: Expression, values: Value[] = []) => {
  const work = new Work();
  satisfiesInput(clauses(expression), input(values), work);
  return work.used;
};
// A bigint of this many times 64 bits.
const limbs = (count: number): Value => ({ type: "bigint", value: String((1n << BigInt(64 * count)) - 1n) });
const x = read(variable("parameter", 0));

test("each argument, each clause and each evaluated node costs 1, or a fixed number", () => {
  const one = bin("===", x, lit(1n));
  // One argument, one clause, and the nodes: ===, x and 1n.
  assert.equal(workOf(one, [big(1n)]), 1 + CLAUSE_WORK + 3);
  // What JavaScript does not read costs nothing.
  assert.equal(workOf(bin("||", one, bin("===", x, lit(2n))), [big(1n)]), 1 + CLAUSE_WORK + 4);
  assert.equal(workOf(bin("&&", one, one), [big(2n)]), 1 + CLAUSE_WORK + 4);
  const record = new Work();
  satisfiesInput([], shared, record);
  // Two arguments and one field.
  assert.equal(record.used, 3);
});

test("an operation on long bigints costs by the lengths of its operands", () => {
  const nodes = (operator: BinaryOperator, count: number) => workOf(bin(operator, x, x), [limbs(count)]) - 1 - CLAUSE_WORK - 3;
  // Lengths are counted in words of 64 bits, up to the next power of two.
  for (const operator of ["+", "-", "<", "===", "!=="] as const) assert.equal(nodes(operator, 1024), 128, operator);
  assert.equal(nodes("*", 1024), 1024 * 32 / 8);
  assert.equal(nodes("/", 1024), 1024 * 32 / 4);
  assert.equal(nodes("%", 1024), 1024 * 32 / 4);
  assert.equal(nodes("*", 513), 1024 * 32 / 8);
  assert.equal(workOf(minus(x), [limbs(1024)]) - 1 - CLAUSE_WORK - 2, 128);
  // Short numbers cost their nodes only.
  for (const operator of ["+", "*", "/"] as const) assert.equal(nodes(operator, 2), 0, operator);
});

test("work past the limit stops the evaluation before the operation that passes it", () => {
  const square = bin("===", bin("*", x, x), lit(0n));
  const full = workOf(square, [limbs(1024)]);
  assert.equal(satisfiesInput(clauses(square), input([limbs(1024)]), new Work(full)), false);
  assert.throws(() => satisfiesInput(clauses(square), input([limbs(1024)]), new Work(full - 1)), OutOfWork);
  const work = new Work(200);
  assert.throws(() => satisfiesInput(clauses(square), input([limbs(1024)]), work), OutOfWork);
  // Once it is over, all that follows is refused.
  assert.throws(() => satisfiesInput(clauses(lit(true)), input([]), work), OutOfWork);
});

test("a product or sum over the size limit still has no value", () => {
  const half = limbs(8192);
  const square = bin("*", x, x);
  assert.equal(workOf(square, [half]) > 0, true);
  assert.equal(satisfiesInput(clauses(bin("===", bin("*", square, x), lit(0n))), input([half])), false);
});

test("a product near the size limit costs also the reading of its exact lengths", () => {
  const work = new Work();
  satisfiesInput(clauses(bin("===", bin("*", x, lit(3n)), lit(0n))), input([limbs(16384 - 1)]), work);
  // The product: 16384 / 8 for the operation and 16384 + 1 for the lengths. Its comparison: 16384 / 8.
  assert.equal(work.used, 1 + CLAUSE_WORK + 5 + 16384 / 8 + 16385 + 16384 / 8);
});

test("a clause environment has the parameters and the result, and a bigint over the limit is no value", () => {
  const result: Expression = { kind: "variable", type: "bigint", variable: { kind: "result", index: -1, name: "result", type: "bigint" }, span };
  assert.equal(evaluate(result, clauseEnvironment([], 7n)), 7n);
  assert.equal(evaluate(X, clauseEnvironment([1n << 1_048_576n])), undefined);
  assert.throws(() => evaluate(result, clauseEnvironment([])), /No bigint value for a result/);
});

test("evaluate asks its environment for each variable", () => {
  const asked: string[] = [];
  const environment: Environment = { variable: (variable) => (asked.push(variable.name), 3n) };
  assert.equal(evaluate(bin("+", X, Y), environment), 6n);
  assert.deepEqual(asked, [(X as Extract<Expression, { kind: "variable" }>).variable.name, (Y as Extract<Expression, { kind: "variable" }>).variable.name]);
});

// What a body can do that a clause cannot (M4 design "What a rejected invariant means").
const call = (callee: number, ...args: Expression[]): Expression => ({ kind: "call", callee, arguments: args, type: "bigint", span });
const literal = (...fields: [string, Expression][]): Expression =>
  ({ kind: "allocate", fields: fields.map(([name, value]) => ({ name, value })), type: "record", span });

// Every variable is asked, and every call and new object is noted, in the order in which they happen.
function recording(values: readonly (Concrete | undefined)[] = []) {
  const seen: unknown[] = [];
  const environment: Environment = {
    variable: ({ index }) => (seen.push(`read ${index}`), values[index]),
    call: (callee, args) => (seen.push([`call ${callee}`, ...args]), 100n + BigInt(callee)),
    allocate: (fields) => (seen.push(["new", ...fields]), { entry: new Map(), current: new Map(fields) }),
  };
  return { seen, environment };
}

test("the arguments of a call are computed from left to right, each once, before the call", () => {
  const { seen, environment } = recording([5n, 7n]);
  const expression = bin("+", call(0, X, call(1, Y)), call(2));
  assert.equal(evaluate(expression, environment), 202n);
  assert.deepEqual(seen, ["read 0", "read 1", ["call 1", 7n], ["call 0", 5n, 101n], ["call 2"]]);
});

test("the values of a literal are computed in source order before the object is made", () => {
  const { seen, environment } = recording([5n]);
  const made = evaluate(literal(["b", call(0)], ["a", X]), environment);
  assert.deepEqual(seen, [["call 0"], "read 0", ["new", ["b", 100n], ["a", 5n]]]);
  assert.deepEqual([...(made as RecordObject).current], [["b", 100n], ["a", 5n]]);
});

test("a call behind a false && or in the other branch is not made", () => {
  const { seen, environment } = recording();
  const no = lit(false);
  assert.equal(evaluate(bin("&&", no, call(0)), environment), false);
  assert.equal(evaluate(choose(no, call(1), call(2)), environment), 102n);
  assert.deepEqual(seen, [["call 2"]]);
});

test("a clause with a call or a new object throws", () => {
  assert.throws(() => evaluate(call(0), NONE), TypeError);
  assert.throws(() => evaluate(literal(["a", lit(1n)]), NONE), TypeError);
});

class Why extends Error {}
const telling = (values: readonly (Concrete | undefined)[] = []): Environment => ({
  variable: ({ index }) => values[index],
  noValue: (why) => { throw new Why(why); },
});

test("noValue is told why: a division by zero, or a bigint over the size limit", () => {
  const huge = lit(1n << 1_048_576n);
  const half = lit(1n << 524_288n);
  const why = (expression: Expression, values?: readonly (Concrete | undefined)[]) => {
    try {
      evaluate(expression, telling(values));
    } catch (error) {
      if (error instanceof Why) return error.message;
      throw error;
    }
    return "a value";
  };
  assert.equal(why(bin("/", lit(1n), lit(0n))), "division-by-zero");
  assert.equal(why(bin("%", lit(1n), lit(0n))), "division-by-zero");
  assert.equal(why(huge), "too-large");
  assert.equal(why(X, [undefined]), "too-large");
  assert.equal(why(bin("*", half, half)), "too-large");
  assert.equal(why(bin("+", not(bin("===", bin("/", lit(1n), lit(0n)), lit(1n))), lit(1n))), "division-by-zero");
  // A side that JavaScript does not reach has no fault.
  assert.equal(why(bin("||", lit(true), bin("===", bin("/", lit(1n), lit(0n)), lit(1n)))), "a value");
});
