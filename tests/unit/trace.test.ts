// The trace runs the typed form of a target on one input and evaluates the clauses of its invariants and of
// its callees' preconditions where they stand (M4 design "What a rejected invariant means"). The typed forms
// are built by hand. The expected values are what Node itself computes for the same function.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Work } from "../../src/evaluate.ts";
import type { Outcome } from "../../src/evidence/container.ts";
import type { Input } from "../../src/evidence/input.ts";
import { traceFunction, traceTarget, type Trace } from "../../src/evidence/trace.ts";
import type { BinaryOperator, Clause, Expression, FunctionIr, Statement, Type, ValueType, Variable } from "../../src/lower/ir.ts";
import { numberText, type Value } from "../../src/values.ts";

const span = { file: "src/f.ts", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const at = (start: number) => ({ ...span, startByte: start, endByte: start + 1 });

const typeOf = (value: bigint | boolean | number) => typeof value as ValueType;
const lit = (value: bigint | boolean | number): Expression => ({ kind: "literal", value, type: typeOf(value), span });
const param = (index: number, name: string, type: Type = "bigint"): Variable => ({ kind: "parameter", index, name, type });
const local = (index: number, name: string, type: Type = "bigint"): Variable => ({ kind: "local", index, name, type });
const read = (variable: Variable): Expression => ({ kind: "variable", variable, type: variable.type, span });
const ARITHMETIC: BinaryOperator[] = ["+", "-", "*", "/", "%"];
const bin = (operator: BinaryOperator, left: Expression, right: Expression): Expression => ({
  kind: "binary", operator, left, right, span, type: ARITHMETIC.includes(operator) ? left.type : "boolean",
});
const field = (object: Variable, name = "value", state: "entry" | "current" = "current"): Expression =>
  ({ kind: "field", object, field: name, type: "bigint", state, span });
const assign = (variable: Variable, value: Expression): Statement => ({ kind: "assign", variable, value, span });
const write = (object: Variable, value: Expression, name = "value"): Statement =>
  ({ kind: "write", object, field: name, value, span, targetSpan: span });
const ret = (value: Expression): Statement => ({ kind: "return", value, span });
const when = (condition: Expression, thenBody: Statement[], elseBody: Statement[] = []): Statement =>
  ({ kind: "if", condition, thenBody, elseBody, span });
const clause = (id: string, expression: Expression): Clause => ({ id, expression, span });
const loop = (index: number, condition: Expression, body: Statement[], invariants: Expression[] = [], update: Statement[] = []): Statement => ({
  kind: "loop", index, form: update.length > 0 ? "for" : "while", test: [], condition, body, update, scope: [], span: at(10 + index),
  invariants: invariants.map((expression, j) => clause(`invariants[${index}].clauses[${j}]`, expression)),
});
const call = (callee: number, args: Expression[], start = 30) =>
  ({ kind: "call" as const, callee, arguments: args, type: "bigint" as const, span: at(start) });
const evaluated = (value: ReturnType<typeof call>): Statement => ({ kind: "evaluate", value, span });

function func(parameters: Variable[], body: Statement[], extra: Partial<FunctionIr> = {}): FunctionIr {
  return {
    name: "f", span, parameters, locals: [], returnType: "bigint", requires: [], ensures: [], fields: [], effects: [],
    callees: [], body, ...extra,
  };
}
const callee = (fn: FunctionIr) => ({ file: "src/g.ts", symbol: fn.name, target: 0, fn });

const big = (value: bigint): Value => ({ type: "bigint", value: String(value) });
const double = (value: number): Value => ({ type: "number", value: numberText(value) });
const scalars = (...values: (bigint | number | boolean)[]): Input => ({
  arguments: values.map((value) => (typeof value === "bigint" ? big(value) : typeof value === "number" ? double(value) : { type: "boolean", value })),
  objects: [],
});
const record = (...refs: [string, ...bigint[]]): Input => {
  const [order, ...values] = refs;
  return {
    arguments: order.split(",").map((ref) => ({ type: "record", ref })),
    objects: values.map((value, n) => ({ id: `o${n}`, fields: { value: big(value) } })),
  };
};
const trace = (fn: FunctionIr, input: Input, limit?: number): Trace => traceFunction(fn, input, new Work(limit));
const returned = (value: bigint, extra: object = {}) => ({ end: "returned", value: big(value), heap: [], ...extra });

const n = param(0, "n");
const i = local(1, "i");
const s = local(2, "s");

// let s = 0n; for (let i = 0n; i < n; i = i + 1n) { s = s + i; } return s;
const sum = (...invariants: Expression[]) => func([n], [
  assign(s, lit(0n)), assign(i, lit(0n)),
  loop(0, bin("<", read(i), read(n)), [assign(s, bin("+", read(s), read(i)))], invariants, [assign(i, bin("+", read(i), lit(1n)))]),
  ret(read(s)),
]);

test("a loop runs as in Node, and a true invariant gives no false clause", () => {
  const node = (top: bigint) => {
    let total = 0n;
    for (let k = 0n; k < top; k = k + 1n) total = total + k;
    return total;
  };
  const invariant = bin("===", bin("*", read(s), lit(2n)), bin("*", read(i), bin("-", read(i), lit(1n))));
  for (const top of [-3n, 0n, 1n, 5n, 100n]) assert.deepEqual(trace(sum(invariant), scalars(top)), returned(node(top)), `${top}`);
});

test("the first false clause has its loop, its round and the scalar variables of that moment", () => {
  // count(n) with i < 3n: false at the fourth test of the condition.
  const fn = func([n], [
    assign(i, lit(0n)),
    loop(0, bin("<", read(i), read(n)), [assign(i, bin("+", read(i), lit(1n)))], [bin(">=", read(i), lit(0n)), bin("<", read(i), lit(3n))]),
    ret(read(i)),
  ]);
  assert.deepEqual(trace(fn, scalars(8n)), returned(8n, {
    first: {
      kind: "invariant", clauseId: "invariants[0].clauses[1]", span: at(10), iteration: 3,
      state: [{ name: "n", value: big(8n) }, { name: "i", value: big(3n) }],
    },
  }));
  assert.deepEqual(trace(fn, scalars(2n)), returned(2n));
});

test("the clauses are evaluated before the condition, also when the loop has no round", () => {
  const fn = func([n], [loop(0, lit(false), [], [bin(">", read(n), lit(0n))]), ret(read(n))]);
  assert.equal(trace(fn, scalars(0n)).first?.iteration, 0);
});

test("a clause without a value is neither true nor false, and the clauses after it are evaluated", () => {
  const fn = func([n], [
    loop(0, lit(false), [], [bin(">", bin("/", lit(10n), read(n)), lit(0n)), bin(">", read(n), lit(0n))]),
    ret(read(n)),
  ]);
  assert.equal(trace(fn, scalars(0n)).first?.clauseId, "invariants[0].clauses[1]");
  assert.equal(trace(fn, scalars(0n)).end, "returned");
  assert.equal(trace(fn, scalars(1n)).first, undefined);
});

test("in an invariant an assigned parameter is its copy, and old() reads the entry value and field", () => {
  const a = param(1, "a", "record");
  const copy: Variable = { kind: "copy", index: 0, name: "n", type: "bigint" };
  const holds = bin("===", bin("+", field(a), read(copy)), bin("+", field(a, "value", "entry"), read(n)));
  const body = [
    assign(copy, read(n)),
    loop(0, bin(">", read(copy), lit(0n)), [write(a, bin("+", field(a), lit(1n))), assign(copy, bin("-", read(copy), lit(1n)))], [holds]),
    ret(read(copy)),
  ];
  const input: Input = { arguments: [big(3n), { type: "record", ref: "o0" }], objects: [{ id: "o0", fields: { value: big(5n) } }] };
  const expected = { end: "returned", value: big(0n), heap: [{ id: "o0", fields: { value: big(8n) } }] };
  assert.deepEqual(trace(func([n, a], body), input), expected);
  // The wrong one: the parameter in place of its copy.
  const wrong = [body[0]!, loop(0, bin(">", read(copy), lit(0n)), [assign(copy, bin("-", read(copy), lit(1n)))], [bin("===", read(n), read(copy))]), body[2]!];
  const first = trace(func([n, a], wrong), input).first!;
  assert.equal(first.iteration, 1);
  assert.deepEqual(first.state, [{ name: "n", value: big(2n) }]);
});

test("two arguments that are one object are one object, two objects are two", () => {
  const a = param(0, "a", "record");
  const b = param(1, "b", "record");
  const fn = func([a, b], [write(a, bin("+", field(a), lit(1n))), ret(field(b))]);
  assert.deepEqual(trace(fn, record("o0,o0", 7n)), { end: "returned", value: big(8n), heap: [{ id: "o0", fields: { value: big(8n) } }] });
  assert.deepEqual(trace(fn, record("o0,o1", 7n, 2n)), {
    end: "returned", value: big(2n), heap: [{ id: "o0", fields: { value: big(8n) } }, { id: "o1", fields: { value: big(2n) } }],
  });
});

test("each new object is a new one, and a variable keeps the one that it was given", () => {
  const c = local(1, "c", "record");
  const d = local(2, "d", "record");
  const make = (value: Expression): Expression => ({ kind: "allocate", type: "record", fields: [{ name: "value", value }], span });
  const fn = func([n], [
    assign(c, make(read(n))), assign(d, read(c)), write(d, lit(5n)),
    assign(d, make(lit(1n))),
    ret(bin("+", bin("*", field(c), lit(10n)), field(d))),
  ]);
  assert.deepEqual(trace(fn, scalars(2n)), returned(51n));
});

test("if takes one branch, and a variable of a branch or a body is new each time", () => {
  const t = local(2, "t");
  const fn = func([n], [
    assign(i, lit(0n)),
    loop(0, bin("<", read(i), read(n)), [
      when(bin("===", read(i), lit(1n)), [assign(t, lit(10n)), assign(i, bin("+", read(i), read(t)))],
        [assign(t, lit(1n)), assign(i, bin("+", read(i), read(t)))]),
    ], [bin("<", read(i), lit(5n))]),
    ret(read(i)),
  ]);
  const got = trace(fn, scalars(3n));
  assert.deepEqual(got.first, {
    kind: "invariant", clauseId: "invariants[0].clauses[0]", span: at(10), iteration: 2,
    state: [{ name: "n", value: big(3n) }, { name: "i", value: big(11n) }],
  });
  assert.equal(got.end === "returned" && (got.value as { value: unknown }).value, "11");
});

test("an inner loop counts its rounds from the start of the loop each time it is entered", () => {
  const j = local(2, "j");
  const fn = func([n], [
    assign(i, lit(0n)),
    loop(0, bin("<", read(i), read(n)), [
      assign(j, lit(0n)),
      loop(1, bin("<", read(j), lit(2n)), [assign(j, bin("+", read(j), lit(1n)))], [bin("||", bin("<", read(i), lit(1n)), bin("<", read(j), lit(1n)))]),
      assign(i, bin("+", read(i), lit(1n))),
    ]),
    ret(read(i)),
  ]);
  const got = trace(fn, scalars(3n));
  assert.equal(got.first?.clauseId, "invariants[1].clauses[0]");
  assert.equal(got.first?.iteration, 1);
});

test("a division by zero ends the trace, and the false clause before it stays", () => {
  const fn = func([n], [loop(0, lit(false), [], [bin(">", read(n), lit(0n))]), ret(bin("/", lit(1n), read(n)))]);
  const got = trace(fn, scalars(0n));
  assert.equal(got.end, "division-by-zero");
  assert.equal(got.first?.iteration, 0);
  assert.equal(trace(fn, scalars(1n)).end, "returned");
});

test("a bigint over the size limit ends the trace as too large", () => {
  const x = local(1, "x");
  const fn = func([n], [assign(x, lit(3n)), loop(0, lit(true), [assign(x, bin("*", read(x), read(x)))]), ret(read(x))]);
  assert.equal(trace(fn, scalars(0n)).end, "too-large");
});

test("an endless loop ends as work, at the same point each time", () => {
  for (const body of [[], [assign(i, read(n))]]) {
    const fn = func([n], [loop(0, lit(true), body, [bin(">=", read(n), lit(0n))]), ret(read(n))]);
    const work = new Work(10_000);
    assert.equal(traceFunction(fn, scalars(0n), work).end, "work");
    const again = new Work(10_000);
    traceFunction(fn, scalars(0n), again);
    assert.equal(work.used, again.used);
  }
});

test("a callee runs with its own variables, its writes show in the caller, and a result can be dropped", () => {
  // bump(a) { a.value = a.value + 1n; return a.value; }   f(a) { bump(a); return a.value - bump(a) * 10n; }
  const p = param(0, "p", "record");
  const bump = func([p], [write(p, bin("+", field(p), lit(1n))), ret(field(p))], { name: "bump" });
  const a = param(0, "a", "record");
  const fn = func([a], [evaluated(call(0, [read(a)])), ret(bin("-", field(a), bin("*", call(0, [read(a)]), lit(10n))))], { callees: [callee(bump)] });
  // The field is read before the second call.
  assert.deepEqual(trace(fn, record("o0", 0n)), { end: "returned", value: big(-19n), heap: [{ id: "o0", fields: { value: big(2n) } }] });
});

test("a requires clause of a callee is false at a call: the call, the callee and the scalar arguments", () => {
  const m = param(0, "m");
  const q = param(1, "q", "record");
  const g = func([m, q], [ret(read(m))], {
    name: "g", requires: [clause("requires[0]", bin(">=", read(m), lit(0n))), clause("requires[1]", bin(">", field(q), read(m)))],
  });
  const a = param(1, "a", "record");
  const fn = func([n, a], [ret(bin("+", call(0, [read(n), read(a)], 40), call(0, [bin("-", read(n), lit(5n)), read(a)], 50)))], { callees: [callee(g)] });
  const input: Input = { arguments: [big(3n), { type: "record", ref: "o0" }], objects: [{ id: "o0", fields: { value: big(4n) } }] };
  assert.deepEqual(trace(fn, input).first, {
    kind: "call_requires", clauseId: "requires[0]", callee: 0, span: at(50), iteration: null, state: [{ name: "m", value: big(-2n) }],
  });
  // The same object through the caller: the callee sees its present field.
  const written = func([n, a], [write(a, lit(0n)), ret(call(0, [read(n), read(a)]))], { callees: [callee(g)] });
  assert.equal(trace(written, input).first?.clauseId, "requires[1]");
});

test("the clauses of a callee's loops and of the callees of a callee are not evaluated", () => {
  const m = param(0, "m");
  const inner = func([m], [ret(read(m))], { name: "h", requires: [clause("requires[0]", lit(false))] });
  const g = func([m], [loop(0, lit(false), [], [lit(false)]), ret(call(0, [read(m)]))], { name: "g", callees: [callee(inner)] });
  const fn = func([n], [ret(call(0, [read(n)]))], { callees: [callee(g)] });
  assert.deepEqual(trace(fn, scalars(1n)), returned(1n));
});

test("-0 and NaN are compared as JavaScript compares them, and keep their bits", () => {
  const x = param(0, "x", "number");
  const holds = bin("===", read(x), read(x));
  const fn = func([x], [loop(0, lit(false), [], [holds]), ret(read(x))], { returnType: "number" });
  const nan = trace(fn, scalars(NaN));
  assert.equal(nan.first?.iteration, 0);
  assert.deepEqual(nan.first?.state, [{ name: "x", value: double(NaN) }]);
  assert.deepEqual(trace(fn, scalars(-0)), { end: "returned", value: double(-0), heap: [] });
  // -0 === 0 is true.
  const zero = func([x], [loop(0, lit(false), [], [bin("===", read(x), lit(0))]), ret(read(x))], { returnType: "number" });
  assert.equal(trace(zero, scalars(-0)).first, undefined);
});

test("a chain of 100 functions with calls at 200 levels ends as work, without a full stack", () => {
  const m = param(0, "m");
  let next = func([m], [ret(read(m))], { name: "g0" });
  for (let k = 1; k < 100; k++) {
    let value: Expression = call(0, [read(m)]);
    for (let level = 0; level < 198; level++) value = bin("+", lit(0n), value);
    next = func([m], [ret(value)], { name: `g${k}`, callees: [callee(next)] });
  }
  assert.equal(trace(next, scalars(1n)).end, "work");
  // Few levels do run through.
  let short = func([m], [ret(read(m))], { name: "h0" });
  for (let k = 1; k < 100; k++) short = func([m], [ret(call(0, [read(m)]))], { name: `h${k}`, callees: [callee(short)] });
  assert.deepEqual(trace(short, scalars(1n)), returned(1n));
});

// The comparison with Node, one row each (design "A check of Viper-TS itself").
const divide = func([n], [ret(bin("/", lit(12n), read(n)))]);
const gave = (value: bigint): Outcome => ({ returned: big(value) });
const threw = (name: string, message: string): Outcome => ({ threw: { name, message } });
const byZero = threw("RangeError", "Division by zero");

test("what Node did is compared with the trace of the same input", async () => {
  const same = { status: "nothing_found" };
  const rows: [bigint, Outcome | null, "same" | "different"][] = [
    [3n, gave(4n), "same"],
    [3n, gave(5n), "different"],
    [0n, byZero, "same"],
    [0n, gave(0n), "different"],
    [3n, byZero, "different"],
    [3n, threw("RangeError", "Maximum BigInt size exceeded"), "same"],
    [0n, threw("TypeError", "Division by zero"), "same"],
    [3n, null, "same"],
    // Replay cannot judge another type.
    [3n, { returned: { type: "boolean", value: true } }, "same"],
    [3n, { returned: { type: "other" } }, "same"],
  ];
  for (const [value, outcome, expected] of rows) {
    const got = await traceTarget(divide, [scalars(value)], [outcome]);
    if (expected === "same") assert.deepEqual(got, same, `${value} ${JSON.stringify(outcome)}`);
    else assert.ok("inconsistent" in got && got.inconsistent !== "", `${value} ${JSON.stringify(outcome)}`);
  }
});

test("a negative exponent of Node is compared with that of the trace", async () => {
  const raised = func([n], [ret(bin("**", lit(2n), read(n)))]);
  const negative = threw("RangeError", "undefined must be positive");
  assert.deepEqual(await traceTarget(raised, [scalars(-1n)], [negative]), { status: "nothing_found" });
  const differs = await traceTarget(raised, [scalars(3n)], [negative]);
  assert.ok("inconsistent" in differs && differs.inconsistent !== "");
});

test("the final objects are compared too", async () => {
  const a = param(0, "a", "record");
  const fn = func([a], [write(a, lit(9n)), ret(lit(0n))]);
  const outcome = (value: bigint): Outcome => ({
    returned: big(0n), heap: [{ id: "o0", fields: { value: big(value) } }],
    accesses: [{ operation: "write", object: "o0", field: "value" }], agree: true,
  });
  assert.deepEqual(await traceTarget(fn, [record("o0", 1n)], [outcome(9n)]), { status: "nothing_found" });
  assert.ok("inconsistent" in (await traceTarget(fn, [record("o0", 1n)], [outcome(1n)])));
});

test("each input is compared with its own outcome", async () => {
  const inputs = [scalars(3n), scalars(4n)];
  assert.deepEqual(await traceTarget(divide, inputs, [gave(4n), gave(3n)]), { status: "nothing_found" });
  assert.ok("inconsistent" in (await traceTarget(divide, inputs, [gave(3n), gave(4n)])));
  await assert.rejects(traceTarget(divide, inputs, [gave(4n)]), TypeError);
});

test("the report has the first input with a false clause, and a later difference still counts", async () => {
  const fn = func([n], [loop(0, lit(false), [], [bin(">", read(n), lit(0n))]), ret(read(n))]);
  const inputs = [scalars(1n), scalars(-1n), scalars(-2n), scalars(2n)];
  assert.deepEqual(await traceTarget(fn, inputs, [null, null, null, null]), {
    status: "clause_false", input: [big(-1n)],
    first: { kind: "invariant", clauseId: "invariants[0].clauses[0]", span: at(10), iteration: 0, state: [{ name: "n", value: big(-1n) }] },
  });
  assert.ok("inconsistent" in (await traceTarget(fn, inputs, [null, null, null, gave(7n)])));
});

test("an input without an end within its work leaves the others theirs, and the report says so", async () => {
  // while (n === 0n) { }
  const fn = func([n], [loop(0, bin("===", read(n), lit(0n)), [], [bin("<", read(n), lit(5n))]), ret(read(n))]);
  const only = await traceTarget(fn, [scalars(0n), scalars(1n)], [null, null]);
  assert.deepEqual(only, { status: "not_finished" });
  const later = await traceTarget(fn, [scalars(0n), scalars(9n)], [null, null]);
  assert.ok("status" in later && later.status === "clause_false");
  // Ten endless inputs use up the work of the target: the eleventh is not traced.
  const all = [...Array.from({ length: 10 }, () => scalars(0n)), scalars(9n)];
  assert.deepEqual(await traceTarget(fn, all, all.map(() => null)), { status: "not_finished" });
  assert.equal((await traceTarget(fn, all.slice(1), all.slice(1).map(() => null)) as { status: string }).status, "clause_false");
});

test("no input gives nothing found", async () => {
  assert.deepEqual(await traceTarget(divide, [], []), { status: "nothing_found" });
});

// The trace numbers each call of an expression, so one in every place of an expression must still be found.
test("a call is made and judged in every place of an expression, in JavaScript's order", () => {
  // g(x) { return x; } requires x >= 0n
  const x = param(0, "x");
  const g = func([x], [ret(read(x))], { name: "g", requires: [clause("requires[0]", bin(">=", read(x), lit(0n)))] });
  const c = local(1, "c", "record");
  const g_ = (value: Expression, start: number) => call(0, [value], start);
  // const c = { value: g(g(n) - 1n) }; return c.value > 0n ? -g(c.value - 1n) : g(n - 9n);
  const fn = func([n], [
    assign(c, { kind: "allocate", type: "record", fields: [{ name: "value", value: g_(bin("-", g_(read(n), 31), lit(1n)), 30) }], span }),
    ret({
      kind: "conditional", type: "bigint", span, condition: bin(">", field(c), lit(0n)),
      whenTrue: { kind: "unary", operator: "-", type: "bigint", span, operand: g_(bin("-", field(c), lit(1n)), 40) },
      whenFalse: g_(bin("-", read(n), lit(9n)), 50),
    }),
  ], { callees: [callee(g)] });
  assert.deepEqual(trace(fn, scalars(5n)), returned(-3n));
  const inner = trace(fn, scalars(0n));
  assert.deepEqual(inner.first?.span, at(30));
  assert.deepEqual(inner.first?.state, [{ name: "x", value: big(-1n) }]);
  assert.deepEqual(trace(fn, scalars(1n)).first?.span, at(50));
});
