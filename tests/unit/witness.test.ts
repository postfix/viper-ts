import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { satisfies } from "../../src/evaluate.ts";
import type { Outcome, RunnerError, RunnerRun } from "../../src/backend/runner.ts";
import { numberText, type Value } from "../../src/values.ts";
import type { BinaryOperator, Expression, FunctionIr, Statement, ValueType, Variable } from "../../src/lower/ir.ts";
import type { Callee } from "../../src/lower/lower.ts";
import { canonicalInput, checkInput, inputText as textOfInput, isTooLarge as tooLarge, toFile, type Input } from "../../src/evidence/input.ts";
import {
  candidates as inputsOf, checkWitnesses as checkInputs, findInput as search, readWitnesses as readInputs, satisfiesInTurns, WitnessError,
} from "../../src/evidence/witness.ts";
import { loadSchema } from "../../src/json.ts";
import { CLAUSE_WORK, WORK_BUDGET } from "../../src/evaluate.ts";
import type { ProgramRun } from "../../src/decision.ts";
import type { Parameter } from "../../src/frontend/subset.ts";
import { createHash } from "node:crypto";
const STORED = [
  "b92aa9ef2541f1221915fa6fa6bf94544aca4c0fea11803e1cd956dbd14e6b3a",
  "1e03f20c4bb1ea9ceb099b07170aedadc8b00e7b0839449044f18f03460d1dc6",
  "7e76b0c53f9eca7efe87d2e4406550ce081a09136128a305c6d44157aada7570",
];

// The targets here have no records, so an input is its list of values.
const input = (values: readonly Value[]): Input => ({ arguments: [...values], objects: [] });
const inputText = (values: Value[]) => textOfInput(input(values));
const isTooLarge = (values: Value[]) => tooLarge(input(values));
const candidates = (fn: FunctionIr) => [...inputsOf(fn)].map((found) => toFile(found) as Value[]);
const checkWitnesses = (inputs: Value[][], types: { name: string; type: ValueType | "record" }[]) =>
  checkInputs(inputs.map(input), types as Parameter[]);
const readWitnesses = async (...args: Parameters<typeof readInputs>) =>
  (await readInputs(...args)).map((inputs) => inputs.map(toFile));
async function findInput(fn: FunctionIr, users: Value[][], names: string[], run: Parameters<typeof search>[3]) {
  const model = fn.parameters.map(({ type }, i) => ({ name: names[i]!, type: type as ValueType }));
  const { input: found, ...rest } = await search(fn, users.map(input), model, run);
  // The receipt has the file form of the input that was found.
  assert.deepEqual(rest.nonVacuity.witness, found && toFile(found));
  return rest;
}

const span = { file: "src/f.ts", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const lit = (value: bigint | boolean | number): Expression => ({ kind: "literal", value, type: typeof value as ValueType, span });
const parameter = (index: number, type: ValueType = "bigint"): Variable => ({ kind: "parameter", index, name: `p${index}`, type });
const read = (v: Variable): Expression => ({ kind: "variable", variable: v, type: v.type, span });
const bin = (operator: BinaryOperator, left: Expression, right: Expression): Expression => ({
  kind: "binary", operator, left, right, span, type: ["+", "-", "*", "/", "%"].includes(operator) ? "bigint" : "boolean",
});
const minus = (operand: Expression): Expression => ({ kind: "unary", operator: "-", operand, type: "bigint", span });
const X = read(parameter(0));
// A clause that is always true: its literals are read as before, and no value is taken out by it.
const kept = (e: Expression) => bin("||", e, lit(true));

function func(types: ValueType[], extra: { requires?: Expression[]; ensures?: Expression[]; body?: Statement[] } = {}): FunctionIr {
  const clauses = (list: string, expressions: Expression[] = []) =>
    expressions.map((expression, i) => ({ id: `${list}[${i}]`, expression, span }));
  return {
    name: "f", span, parameters: types.map((type, i) => parameter(i, type)), locals: [], returnType: "bigint",
    requires: clauses("requires", extra.requires), ensures: clauses("ensures", extra.ensures), body: extra.body ?? [], fields: [], effects: [], callees: [],
  };
}

const big = (value: bigint): Value => ({ type: "bigint", value: String(value) });
const bool = (value: boolean): Value => ({ type: "boolean", value });
// A number stays its 16 digits, which tell -0 from 0.
const plain = (input: Value[]) => input.map((v) => (v.type === "bigint" ? BigInt(v.value) : (v as { value: unknown }).value));
const all = (fn: FunctionIr) => [...candidates(fn)].map(plain);

const FIXED = [0n, 1n, -1n, 2n, -2n, 2n ** 31n, -(2n ** 31n), 2n ** 53n, -(2n ** 53n), 2n ** 64n, -(2n ** 64n)];

test("one bigint parameter: the fixed values in their order", () => {
  assert.deepEqual(all(func(["bigint"])), FIXED.map((v) => [v]));
});

test("literals come first: requires, ensures, body, each from left to right with its neighbours", () => {
  const body: Statement[] = [
    { kind: "assign", variable: { kind: "local", index: 1, name: "y", type: "bigint" }, value: lit(400n), span },
    {
      kind: "if", span, condition: bin(">", X, lit(500n)),
      thenBody: [{ kind: "return", value: bin("-", X, lit(600n)), span }],
      elseBody: [{ kind: "return", value: { kind: "conditional", condition: lit(true), whenTrue: lit(700n), whenFalse: lit(800n), type: "bigint", span }, span }],
    },
    { kind: "return", value: lit(900n), span },
  ];
  const fn = func(["bigint"], {
    requires: [kept(bin(">", bin("+", lit(100n), X), minus(lit(200n)))), kept(bin(">", X, lit(101n)))],
    // The minus of a subtraction does not belong to the literal; a repeated value is kept once.
    ensures: [bin("===", minus(minus(lit(300n))), lit(2n))],
    body,
  });
  const literals = [100n, 99n, 101n, -200n, -201n, -199n, 102n, -300n, -301n, -299n, 2n, 1n, 3n,
    ...[400n, 500n, 600n, 700n, 800n, 900n].flatMap((n) => [n, n - 1n, n + 1n])];
  // minus(minus(300)): the inner minus belongs to the literal, the outer one does not.
  const got = all(fn).map(([v]) => v);
  assert.deepEqual(got, [...literals, ...FIXED.filter((v) => !literals.includes(v))]);
});

test("a boolean parameter is true then false, and boolean literals add nothing", () => {
  assert.deepEqual(all(func(["boolean", "boolean"], { requires: [lit(false)] })),
    [[true, true], [true, false], [false, true], [false, false]]);
  assert.deepEqual(all(func([])), [[]]);
});

test("combinations go by the sum of the positions, then by the first parameter's position", () => {
  const types: ValueType[] = ["bigint", "boolean", "bigint"];
  const lists = [FIXED, [true, false], FIXED];
  const every: number[][] = [];
  for (let a = 0; a < 11; a++) for (let b = 0; b < 2; b++) for (let c = 0; c < 11; c++) every.push([a, b, c]);
  const sum = (p: number[]) => p[0]! + p[1]! + p[2]!;
  every.sort((p, q) => sum(p) - sum(q) || p[0]! - q[0]! || p[1]! - q[1]! || p[2]! - q[2]!);
  assert.deepEqual(all(func(types)), every.map((p) => p.map((position, i) => lists[i]![position])));
});

test("no more than 1,000 combinations, with eight parameters and with thousands", () => {
  const eight = all(func(Array<ValueType>(8).fill("bigint")));
  assert.equal(eight.length, 1000);
  assert.equal(new Set(eight.map(String)).size, 1000);
  assert.deepEqual(eight[0], Array(8).fill(0n));
  assert.deepEqual(eight[1], [0n, 0n, 0n, 0n, 0n, 0n, 0n, 1n]);
  assert.deepEqual(eight[8], [1n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]);
  assert.equal(all(func(Array<ValueType>(20_000).fill("boolean"))).length, 1000);
});

const MODEL = ["v0_x"];
const error = (kind: string, value?: string): RunnerError => ({
  kind, reason: null, member: "m_f", start: null, end: null, message: kind,
  ...(value !== undefined && { counterexample: { v0_x: value } }),
});

// The stand-in runner: a chosen result for the precondition program.
function runner(outcome: Outcome, errors: RunnerError[] = [], checkedMembers = ["m_f"]) {
  const run: RunnerRun = {
    outcome,
    result: { schemaVersion: 1, outcome, siliconVersion: "1", options: [], checkedMembers, errors, elapsedMs: 1 },
    resultBytes: null, failure: null, exitCode: 0, elapsedMs: 1, budget: 60, options: [], log: Buffer.alloc(0),
  };
  const program = { run, members: ["m_f"] };
  const calls = { count: 0 };
  return { calls, program, run: () => { calls.count += 1; return Promise.resolve(program); } };
}

const above = (n: bigint) => func(["bigint"], { requires: [bin(">", X, lit(n))] });
// No candidate satisfies x * x === 1000000.
const square = func(["bigint"], { requires: [bin("===", bin("*", X, X), bin("*", lit(31n), lit(37n)))] });

test("a user witness comes first, and one that does not satisfy is skipped", async () => {
  const none = runner("success");
  const got = await findInput(above(5n), [[big(1n)], [big(77n)], [big(88n)]], MODEL, none.run);
  assert.deepEqual(got, { nonVacuity: { method: "user", status: "witness_found", witness: [big(77n)], limitReached: false }, proveMain: true });
  assert.equal(none.calls.count, 0);
});

test("otherwise the first candidate that satisfies the preconditions", async () => {
  const none = runner("success");
  const got = await findInput(above(5n), [[big(1n)]], MODEL, none.run);
  assert.deepEqual(got, { nonVacuity: { method: "candidate", status: "witness_found", witness: [big(6n)], limitReached: false }, proveMain: true });
  assert.equal(none.calls.count, 0);
});

test("Silicon's counterexamples count only when they satisfy the preconditions", async () => {
  const silicon = runner("verification_failure", [
    error("assert.failed", "5"), error("application.precondition"), error("assert.failed", "x@1"), error("assert.failed", "1000"),
  ]);
  const fn = func(["bigint"], { requires: [bin("===", bin("*", X, X), bin("*", lit(1000n), lit(1000n)))] });
  const exact = func(["bigint"], { requires: [bin("===", X, bin("*", lit(1000n), lit(1000n)))] });
  // The literal 1000 is a candidate that satisfies the first, so the program does not run.
  assert.equal((await findInput(fn, [], MODEL, silicon.run)).nonVacuity.method, "candidate");
  const hit = runner("verification_failure", [error("assert.failed", "5"), error("assert.failed", "1000000")]);
  assert.deepEqual(await findInput(exact, [], MODEL, hit.run), {
    nonVacuity: { method: "silicon", status: "witness_found", witness: [big(1_000_000n)], limitReached: false },
    precondition: hit.program, proveMain: true,
  });
  assert.equal(hit.calls.count, 1);
  assert.deepEqual(await findInput(exact, [], MODEL, silicon.run), {
    nonVacuity: { method: "none", status: "unknown", limitReached: false }, precondition: silicon.program, proveMain: true,
  });
});

test("only Silicon can say that no input exists", async () => {
  const proved = runner("success");
  assert.deepEqual(await findInput(square, [], MODEL, proved.run), {
    nonVacuity: { method: "silicon", status: "impossible", limitReached: false }, precondition: proved.program, proveMain: false,
  });
  for (const outcome of ["timeout", "out_of_memory"] as const) {
    const limited = runner(outcome);
    assert.deepEqual(await findInput(square, [], MODEL, limited.run), {
      nonVacuity: { method: "none", status: "unknown", limitReached: false }, precondition: limited.program, proveMain: true,
    });
  }
});

test("a tool error in the precondition program ends the target", async () => {
  for (const broken of [runner("internal_error"), runner("input_error"), runner("success", [], []),
    runner("verification_failure", [error("exceptional.error", "1000000")])]) {
    assert.deepEqual(await findInput(square, [], MODEL, broken.run), {
      nonVacuity: { method: "none", status: "unknown", limitReached: false }, precondition: broken.program, proveMain: false,
    });
  }
});

test("limitReached says that 1,000 candidates were tried", async () => {
  const fn = func(Array<ValueType>(8).fill("bigint"), { requires: [lit(false)] });
  const got = await findInput(fn, [], [], runner("timeout").run);
  assert.equal(got.nonVacuity.limitReached, true);
});

const file = (targets: unknown, top: object = {}) => Buffer.from(JSON.stringify({ schemaVersion: 1, targets, ...top }));
const CONTRACTS = [{ file: "src/a.ts", symbol: "f" }, { file: "src/a.ts", symbol: "g" }, { file: "src/b.ts", symbol: "f" }];
const entry = (symbol: string, inputs: unknown[] = [], name = "src/a.ts") => ({ file: name, symbol, inputs });
const refused = (reasonCode: string) => (e: unknown) => e instanceof WitnessError && e.reasonCode === reasonCode;

test("the witness file gives each target its inputs, in contract order", async () => {
  const got = await readWitnesses(file([entry("f", [[big(-7n)]], "src/b.ts"), entry("g", [[bool(true), big(0n)], []])]), CONTRACTS);
  assert.deepEqual(got, [[], [[bool(true), big(0n)], []], [[big(-7n)]]]);
  assert.deepEqual(await readWitnesses(file([]), CONTRACTS), [[], [], []]);
});

// Node quotes the text around a syntax error, also from the middle of a path.
test("the message of a syntax error does not quote the witness file", async () => {
  await assert.rejects(readWitnesses(Buffer.from(`{"file": /srv/u/a.ts}`), CONTRACTS),
    { message: "witness file: Unexpected token '/', the text is not valid JSON" });
});

test("a witness file that breaks its format is refused", async () => {
  const bad = [
    Buffer.from("{"), Buffer.from('{"schemaVersion":1,"targets":[],"targets":[]}'), Buffer.from('\uFEFF{"schemaVersion":1,"targets":[]}'),
    Buffer.from([0x22, 0xff, 0x22]), file([], { schemaVersion: 2 }), file([], { other: 1 }), file(undefined),
    file([{ file: "src/a.ts", symbol: "f" }]), file([{ ...entry("f"), other: 1 }]), file([entry("f", [], "./src/a.ts")]),
    file([entry("h")]), file([entry("f", [], "src/c.ts")]), file([entry("f"), entry("f")]),
    file([entry("f", [{}])]), file([entry("f", [[5]])]), file([entry("f", [[{ type: "number", value: "1" }]])]),
    ...["1.0", "-0", "007", "0x1", "", " 1"].map((value) => file([entry("f", [[{ type: "bigint", value }]])])),
    file([entry("f", [[{ type: "bigint", value: 1 }]])]), file([entry("f", [[{ type: "boolean", value: "true" }]])]),
    file([entry("f", [[{ type: "bigint", value: "1", other: 1 }]])]),
  ];
  for (const [i, bytes] of bad.entries()) {
    await assert.rejects(readWitnesses(bytes, CONTRACTS), refused("INVALID_WITNESS_FILE"), `case ${i}`);
  }
  await assert.rejects(readWitnesses(Buffer.alloc((1 << 20) + 1, " "), CONTRACTS), refused("INPUT_TOO_LARGE"));
});

// The schema on its own, because checkInput would refuse these files too.
test("the witness schema refuses a wrong object ID and the field __proto__", () => {
  const validate = loadSchema("witnesses");
  const text = ({ ref = "o0", id = "o0", field = "value" }) => `{"schemaVersion":1,"targets":[{"file":"src/a.ts","symbol":"f","inputs":[
    {"arguments":[{"type":"record","ref":"${ref}"}],"objects":[{"id":"${id}","fields":{"${field}":{"type":"bigint","value":"1"}}}]}]}]}`;
  assert.equal(validate(JSON.parse(text({}))), null);
  for (const wrong of [{ id: "o01" }, { ref: "x0" }, { field: "__proto__" }]) {
    assert.notEqual(validate(JSON.parse(text(wrong))), null, JSON.stringify(wrong));
  }
});

test("values are checked against the parameters of one target", () => {
  const types = [parameter(0), parameter(1, "boolean")] as unknown as Parameters<typeof checkWitnesses>[1];
  assert.equal(checkWitnesses([], types), null);
  assert.equal(checkWitnesses([[big(1n), bool(true)], [big(2n), bool(false)]], types), null);
  assert.match(checkWitnesses([[big(1n)]], types)!, /inputs\[0\]/);
  assert.match(checkWitnesses([[big(1n), bool(true), bool(true)]], types)!, /inputs\[0\]/);
  assert.match(checkWitnesses([[big(1n), bool(true)], [bool(true), bool(true)]], types)!, /inputs\[1\]/);
});

// A signal handler runs from the event loop, as an immediate does: the search must let both run.
test("the search gives control back to the event loop", async () => {
  for (const users of [[], [[big(1n)], [big(2n)]]]) {
    let handled = false;
    setImmediate(() => { handled = true; });
    let seen: boolean | undefined;
    const fn = users.length ? above(1n) : square;
    const got = await findInput(fn, users, MODEL, () => { seen = handled; return runner("success").run(); });
    assert.equal(seen ?? handled, true, got.nonVacuity.method);
  }
});

test("each value is converted from its text once", () => {
  let reads = 0;
  const value: Value = { type: "bigint", get value() { reads += 1; return "5"; } };
  for (let i = 0; i < 3; i++) assert.equal(satisfies(above(1n).requires, input([value])), true);
  assert.equal(reads, 1);
});

test("a counterexample gives each parameter its own value", async () => {
  const million = bin("*", lit(1000n), lit(1000n));
  const fn = func(["bigint", "bigint"], {
    requires: [bin("===", X, million), bin("===", read(parameter(1)), bin("+", million, lit(5n)))],
  });
  const silicon = runner("verification_failure", [{ ...error("assert.failed"), counterexample: { v0_x: "1000000", v1_y: "1000005" } }]);
  const got = await findInput(fn, [], ["v0_x", "v1_y"], silicon.run);
  assert.deepEqual(got.nonVacuity.witness, [big(1_000_000n), big(1_000_005n)]);
});

test("limitReached is true when the 1,000th candidate is the first that fits", async () => {
  // Ten booleans have 1,024 inputs, in the order of the sum of their positions.
  const every = Array.from({ length: 1024 }, (_, n) => Array.from({ length: 10 }, (_, i) => (n >> (9 - i)) & 1));
  const sum = (p: number[]) => p.reduce((a, b) => a + b);
  every.sort((p, q) => sum(p) - sum(q) || p.join("").localeCompare(q.join("")));
  const types = Array<ValueType>(10).fill("boolean");
  for (const [index, limitReached] of [[998, false], [999, true]] as const) {
    const wanted = every[index]!.map((position) => position === 0);
    // A disjunction that reads two parameters, so that the search does not take values out of the lists and
    // tries the input at `index`.
    const requires = wanted.map((value, i) => {
      const other = read(parameter((i + 1) % wanted.length, "boolean"));
      return bin("||", bin("===", read(parameter(i, "boolean")), lit(value)), bin("!==", other, other));
    });
    const got = await findInput(func(types, { requires }), [], [], runner("success").run);
    assert.deepEqual(got.nonVacuity, { method: "candidate", status: "witness_found", witness: wanted.map(bool), limitReached });
  }
});

test("one parameter with more than 1,000 values has 1,000 candidates", () => {
  const body: Statement[] = Array.from({ length: 400 }, (_, i) => ({ kind: "return", value: lit(BigInt(10 * i + 100)), span }));
  const got = all(func(["bigint"], { body }));
  assert.equal(got.length, 1000);
  assert.deepEqual(got[999], [3430n]);
});

test("the literals of a condition come before those of the branches", () => {
  const value: Expression = { kind: "conditional", condition: bin(">", X, lit(41n)), whenTrue: lit(51n), whenFalse: lit(61n), type: "bigint", span };
  const got = all(func(["bigint"], { body: [{ kind: "return", value, span }] }));
  assert.deepEqual(got.slice(0, 9).map(([v]) => v), [41n, 40n, 42n, 51n, 50n, 52n, 61n, 60n, 62n]);
});

test("a witness file of exactly 1 MiB is read", async () => {
  const bytes = Buffer.alloc(1 << 20, " ");
  file([]).copy(bytes);
  assert.deepEqual(await readWitnesses(bytes, CONTRACTS), [[], [], []]);
});

test("a witness file names a target as contracts.json does", () => {
  const rules = (name: string) => {
    const schema = JSON.parse(readFileSync(new URL(`../../schemas/${name}.schema.json`, import.meta.url), "utf8"));
    const { file, symbol } = schema.properties.targets.items.properties;
    return { file, symbol };
  };
  assert.deepEqual(rules("witnesses"), rules("contracts"));
});

// Counts the turns of the event loop from now until stop().
function turns() {
  let count = 0;
  let next = setImmediate(function tick() {
    count += 1;
    next = setImmediate(tick);
  });
  return { get count() { return count; }, stop: () => clearImmediate(next) };
}

test("the event loop gets a turn before each input and between the clauses of one", async () => {
  const many: Expression[] = [...Array<Expression>(20).fill(lit(true)), lit(false)];
  for (const [fn, least] of [[square, [...candidates(square)].length], [func([], { requires: many }), 21]] as const) {
    const counted = turns();
    let seen = 0;
    await findInput(fn, [], MODEL, () => { seen = counted.count; return runner("success").run(); });
    counted.stop();
    assert.ok(seen >= least, `${seen} turns, expected ${least}`);
  }
});

test("a number in the witness file has at most 10,000 characters, with its sign", async () => {
  const of = (value: string) => file([entry("f", [[{ type: "bigint", value }]])]);
  for (const value of ["9".repeat(10_000), `-${"9".repeat(9_999)}`]) {
    assert.equal((await readWitnesses(of(value), CONTRACTS))[0]!.length, 1);
  }
  for (const value of ["9".repeat(10_001), `-${"9".repeat(10_000)}`]) {
    await assert.rejects(readWitnesses(of(value), CONTRACTS), refused("INVALID_WITNESS_FILE"));
  }
});

// Design "Limits": 128 KiB for one input, where each value counts its text and 100 bytes.
const ONE = 128 * 1024;
const nines = (size: number): Value => ({ type: "bigint", value: "9".repeat(size - 100) });

test("an input of the witness file that is longer than the limit is refused", () => {
  const two = [{ name: "a", type: "bigint" as const }, { name: "b", type: "bigint" as const }];
  assert.equal(checkWitnesses([[nines(ONE)]], [two[0]!]), null);
  assert.match(checkWitnesses([[big(1n)], [nines(ONE + 1)]], [two[0]!])!, /inputs\[1\] is longer than 128 KiB/);
  assert.equal(checkWitnesses([[nines(ONE / 2), nines(ONE / 2)]], two), null);
  assert.match(checkWitnesses([[nines(ONE / 2), nines(ONE / 2 + 1)]], two)!, /128 KiB/);
});

test("a generated input that is longer than the limit is skipped", async () => {
  for (const [size, fits] of [[ONE, true], [ONE + 1, false]] as const) {
    const literal = 5n * 10n ** BigInt(size - 101);
    const fn = func(["bigint"], { body: [{ kind: "return", value: lit(literal), span }] });
    const got = await findInput(fn, [], MODEL, runner("success").run);
    assert.deepEqual(got.nonVacuity.witness, [big(fits ? literal : 0n)]);
  }
});

test("an input from Silicon that is longer than the limit cannot be used", async () => {
  for (const [size, status] of [[ONE, "witness_found"], [ONE + 1, "unknown"]] as const) {
    // No candidate is the product of the two literals.
    const digits = size - 101;
    const left = 10n ** BigInt(digits >> 1);
    const right = 10n ** BigInt(digits - (digits >> 1));
    const silicon = runner("verification_failure", [error("assert.failed", String(left * right))]);
    const got = await findInput(func(["bigint"], { requires: [bin("===", X, bin("*", lit(left), lit(right)))] }), [], MODEL, silicon.run);
    assert.equal(got.nonVacuity.status, status);
    assert.equal(got.proveMain, true);
  }
});

test("the inputs of 100 targets, each of the worst size, stay under the limit of one bundle file", () => {
  // The values that take the most room in the receipt for what they count, as many as one input may have.
  for (const value of [big(0n), bool(false), nines(ONE)]) {
    const count = Math.floor(ONE / inputText([value]));
    assert.equal(isTooLarge(Array(count).fill(value)), false);
    assert.equal(isTooLarge(Array(count + 1).fill(value)), true);
    const witness = Array<Value>(count).fill(value);
    // A receipt keeps the input of the search, the input of replay and the value that replay returned, of at
    // most 128 KiB, written as verify writes it.
    const replay = { witness, concreteOutcome: { returned: { type: "bigint", value: "9".repeat(ONE) } } };
    const bytes = Buffer.byteLength(JSON.stringify({ targets: [{ nonVacuity: { witness }, replay }] }, null, 2));
    assert.ok(100 * bytes < 64 * 1024 * 1024, `${value.type}: ${100 * bytes}`);
  }
});

// The fixed values of a number, written out: 0, -0, 1, -1, NaN, Infinity, -Infinity, then n and -n for each n.
const MAX = 1.7976931348623157e308;
const FIXED_NUMBERS = [
  0, -0, 1, -1, NaN, Infinity, -Infinity, 0.5, -0.5, 2, -2, 0.1, -0.1, 2147483648, -2147483648,
  9007199254740992, -9007199254740992, 5e-324, -5e-324, MAX, -MAX,
  2.2250738585072014e-308, -2.2250738585072014e-308, 2.225073858507201e-308, -2.225073858507201e-308,
];
const texts = (values: number[]) => values.map(numberText);
const firstOf = (fn: FunctionIr) => all(fn).map(([v]) => v);
// A function whose body is `return <literal>`, with a number parameter.
const returning = (value: Expression) => func(["number"], { body: [{ kind: "return", value, span }] });
const negative = (operand: Expression): Expression => ({ kind: "unary", operator: "-", operand, type: "number", span });
// The values of the literals, then the fixed values without them.
const after = (first: number[]) => [...texts(first), ...texts(FIXED_NUMBERS).filter((text) => !texts(first).includes(text))];

test("one number parameter: the 25 fixed values in their order, with both zeros", () => {
  assert.equal(new Set(texts(FIXED_NUMBERS)).size, 25);
  assert.deepEqual(firstOf(func(["number"])), texts(FIXED_NUMBERS));
  assert.deepEqual(all(func(["number"]))[1], ["8000000000000000"]);
});

test("a number literal comes with n - 1, n + 1 and its two neighbours", () => {
  assert.deepEqual(firstOf(returning(lit(5))), after([5, 4, 6, 4.999999999999999, 5.000000000000001]));
  // A minus before the literal belongs to it.
  assert.deepEqual(firstOf(returning(negative(lit(0)))), after([-0, -1, 1, -5e-324, 5e-324]));
  // 1e400 is Infinity, which has itself as next higher.
  assert.deepEqual(firstOf(returning(lit(Infinity))), after([Infinity, MAX]));
  assert.deepEqual(firstOf(returning(negative(lit(Infinity)))), after([-Infinity, -MAX]));
  // Only the inner of two minuses belongs to the literal; the greatest finite number has Infinity above it.
  const twice = negative(negative(lit(MAX)));
  assert.deepEqual(firstOf(returning(twice)), after([-MAX, -Infinity, -1.7976931348623155e308]));
});

test("number literals are read from requires, then ensures, then the body", () => {
  const P = read(parameter(0, "number"));
  const fn = func(["number"], {
    requires: [kept(bin(">", P, lit(100)))], ensures: [bin(">", P, lit(200))],
    body: [{ kind: "return", value: lit(300), span }],
  });
  const near = (n: number, below: number, above: number) => [n, n - 1, n + 1, below, above];
  assert.deepEqual(firstOf(fn), after([
    ...near(100, 99.99999999999999, 100.00000000000001), ...near(200, 199.99999999999997, 200.00000000000003),
    ...near(300, 299.99999999999994, 300.00000000000006),
  ]));
});

test("a bigint parameter takes only bigint literals, and a number parameter only number literals", () => {
  const fn = func(["bigint", "number"], {
    requires: [kept(bin(">", read(parameter(0)), lit(7n))), kept(bin(">", read(parameter(1, "number")), lit(5)))],
  });
  const inputs = all(fn);
  const column = (i: number) => [...new Set(inputs.map((input) => input[i]))];
  const bigints = [7n, 6n, 8n, ...FIXED];
  const numbers = after([5, 4, 6, 4.999999999999999, 5.000000000000001]);
  assert.deepEqual(column(0), bigints);
  assert.deepEqual(column(1), numbers);
  assert.deepEqual(inputs.slice(0, 3), [[7n, numbers[0]], [7n, numbers[1]], [6n, numbers[0]]]);
});

// Records (M3 design "Witness search"). `shape` has for each parameter a scalar type, or the fields of its record.
type Shape = ValueType | Record<string, ValueType>;
function records(shape: Shape[], body: Statement[] = [], requires: Expression[] = []): FunctionIr {
  const parameters = shape.map((type, index): Variable => (typeof type === "string" ? parameter(index, type)
    : { kind: "parameter", index, name: `p${index}`, type: "record", fields: Object.keys(type).sort() }));
  const fields = new Map(shape.flatMap((type) => (typeof type === "string" ? [] : Object.entries(type))));
  return { ...func([], { body, requires }), parameters, fields: [...fields].sort().map(([name, type]) => ({ name, type })) };
}
const CELL: Shape = { value: "bigint" };
// An input as its references and scalars, and the values of each object's fields in the order of their names.
const short = ({ arguments: values, objects }: Input) => [
  values.map((v) => (v.type === "record" ? v.ref : plain([v])[0])),
  objects.map(({ fields }) => plain(Object.keys(fields!).sort().map((name) => fields![name]!))),
];
const first = (fn: FunctionIr, count: number) => {
  const found: Input[] = [];
  for (const one of inputsOf(fn)) if (found.push(one) === count) break;
  return found.map(short);
};

test("one record: one object with each value of its field", () => {
  assert.deepEqual(first(records([CELL]), 4), [[["o0"], [[0n]]], [["o0"], [[1n]]], [["o0"], [[-1n]]], [["o0"], [[2n]]]]);
  assert.equal([...inputsOf(records([CELL]))].length, FIXED.length);
});

test("two records: different values first, apart then shared, then all values, each input once", () => {
  assert.deepEqual(first(records([CELL, CELL]), 10), [
    [["o0", "o1"], [[0n], [1n]]],
    // A shared object has the value of the first parameter.
    [["o0", "o0"], [[0n]]],
    [["o0", "o1"], [[0n], [0n]]],
    [["o0", "o1"], [[1n], [0n]]],
    [["o0", "o0"], [[1n]]],
    [["o0", "o1"], [[0n], [-1n]]],
    [["o0", "o1"], [[1n], [1n]]],
    [["o0", "o1"], [[-1n], [0n]]],
    [["o0", "o0"], [[-1n]]],
    [["o0", "o1"], [[0n], [2n]]],
  ]);
});

test("three records: the alias cases from all different to one object", () => {
  assert.deepEqual(first(records([CELL, CELL, CELL]), 5), [
    [["o0", "o1", "o2"], [[0n], [1n], [-1n]]],
    [["o0", "o1", "o1"], [[0n], [1n]]],
    [["o0", "o1", "o0"], [[0n], [1n]]],
    [["o0", "o0", "o1"], [[0n], [-1n]]],
    [["o0", "o0", "o0"], [[0n]]],
  ]);
});

test("each slot takes the value that counts the earlier slots of its type, from the start again", () => {
  const shape: Shape[] = [CELL, "bigint", { open: "boolean", value: "bigint" }, "boolean", "boolean"];
  assert.deepEqual(first(records(shape), 2), [
    [["o0", 1n, "o1", false, true], [[0n], [true, -1n]]],
    [["o0", 1n, "o0", false, true], [[true, 0n]]],
  ]);
});

test("objects of parameters of different types have the fields of both, and a record may have none", () => {
  assert.deepEqual(first(records([{ a: "bigint" }, { constructor: "boolean" } as Record<string, ValueType>]), 2), [
    [["o0", "o1"], [[0n], [true]]],
    [["o0", "o0"], [[0n, true]]],
  ]);
  assert.deepEqual([...inputsOf(records([{}, {}]))].map(short), [[["o0", "o1"], [[], []]], [["o0", "o0"], [[]]]]);
});

test("every candidate is a right input, none repeats, and there are at most 1,000", () => {
  // Two records have 11 * 11 inputs with two objects and 11 with one.
  for (const [count, inputs] of [[2, 132], [3, 1000], [7, 1000]] as const) {
    const fn = records(Array<Shape>(count).fill(CELL));
    const found = [...inputsOf(fn)];
    assert.equal(found.length, inputs);
    assert.equal(new Set(found.map(canonicalInput)).size, inputs);
    const types = fn.parameters.map(({ name }) => ({ name, type: "record" as const, fields: fn.fields }));
    assert.deepEqual(found.map((one) => checkInput(one, types)), found.map(() => null));
  }
  // 877 alias cases of seven records, each with the first choice of values.
  const cases = [...inputsOf(records(Array<Shape>(7).fill(CELL)))].slice(0, 877);
  assert.equal(new Set(cases.map((one) => JSON.stringify(one.arguments))).size, 877);
});

test("thousands of record parameters do not overflow the stack", () => {
  const found = first(records(Array<Shape>(5000).fill({ on: "boolean" })), 1000);
  assert.equal(found.length, 1000);
});

test("literals of a field write and of an object literal come into the value lists", () => {
  const object = records([CELL]).parameters[0]!;
  const body: Statement[] = [
    { kind: "write", object, field: "value", value: lit(40n), span, targetSpan: span },
    {
      kind: "assign", variable: { kind: "local", index: 1, name: "c", type: "record" }, span,
      value: { kind: "allocate", type: "record", span, fields: [{ name: "value", value: bin("+", { kind: "field", object, field: "value", type: "bigint", state: "current", span }, lit(50n)) }] },
    },
  ];
  assert.deepEqual(first(records([CELL], body), 3).map(([, objects]) => objects), [[[40n]], [[39n]], [[41n]]]);
  assert.deepEqual(first(records([CELL], body), 6)[3]![1], [[50n]]);
});

test("the first input that fits the preconditions on fields and identity is found", async () => {
  const fn = records([CELL, CELL]);
  const [a, b] = fn.parameters as [Variable, Variable];
  const value = (object: Variable): Expression => ({ kind: "field", object, field: "value", type: "bigint", state: "current", span });
  const requires = [bin("===", read(a), read(b)), bin(">", value(b), lit(0n))];
  const found = await search(records([CELL, CELL], [], requires), [], [], () => assert.fail("no program is needed"));
  assert.deepEqual(short(found.input!), [["o0", "o0"], [[1n]]]);
  assert.deepEqual(found.nonVacuity.witness, found.input);
});

// The limit of evaluation work for one target (design "Work of evaluation").
// A clause of `count` nodes and more that is never true, with a parameter in it.
const costly = (count: number): Expression => {
  let clause = bin("===", X, X);
  for (let i = 0; i < count; i++) clause = bin("&&", clause, bin("===", X, X));
  return bin("&&", clause, lit(false));
};
const noProgram = () => assert.fail("no program is needed");
const notShown = (value?: string) => runner("verification_failure", [error("assert.failed", value)]);
const searched = (fn: FunctionIr, users: Value[][], run: () => Promise<ProgramRun>, limit: number) =>
  search(fn, users.map(input), [{ name: "v0_x", type: "bigint" }], run, limit);

test("the candidate search stops at the limit of work, as after 1,000 candidates", async () => {
  const stand = notShown();
  const got = await searched(func(["bigint"], { requires: [costly(100)] }), [], stand.run, 1000);
  assert.equal(stand.calls.count, 1);
  assert.deepEqual(got.nonVacuity, { method: "none", status: "unknown", limitReached: true });
  assert.equal(got.proveMain, true);
  assert.match(got.problem!, /witness search stopped at its limit of evaluation work/);
});

test("the work of all candidates counts together, the same at each run", async () => {
  // Each candidate costs 1 for each argument, the clause, and the nodes ===, +, x, 10n, ?:, b and 12n. The clause
  // reads two parameters, so no value is taken out of a list beforehand.
  const cost = 2 + CLAUSE_WORK + 7;
  // x is 10, 9, 11, 12, 13, then the fixed 0, 1, -1 and 2, and b is true or false: 2 comes first in the 17th input.
  const either: Expression = { kind: "conditional", condition: read(parameter(1, "boolean")), whenTrue: lit(12n), whenFalse: lit(12n), type: "bigint", span };
  const fn = func(["bigint", "boolean"], { requires: [bin("===", bin("+", X, lit(10n)), either)] });
  assert.equal((await searched(fn, [], notShown().run, 17 * cost - 1)).nonVacuity.status, "unknown");
  const got = await searched(fn, [], noProgram, 17 * cost);
  assert.deepEqual([got.nonVacuity.status, got.nonVacuity.limitReached, got.problem], ["witness_found", false, undefined]);
});

test("Silicon's input is checked with work of its own", async () => {
  // Every candidate is costly, and 123456 is none and is cheap.
  const only = func(["bigint"], {
    requires: [bin("||", bin("===", bin("+", X, X), bin("+", bin("+", lit(61_728n), lit(61_728n)), bin("+", lit(61_728n), lit(61_728n)))), costly(100))],
  });
  const stand = notShown("123456");
  const got = await searched(only, [], stand.run, 100);
  assert.deepEqual([stand.calls.count, got.nonVacuity.method, got.nonVacuity.limitReached], [1, "silicon", true]);
  assert.equal(got.problem, undefined);
});

test("a witness of the file that needs more than the limit is named, and the candidates are still tried", async () => {
  const fn = func(["bigint"], { requires: [bin("||", bin("===", X, lit(0n)), costly(100))] });
  const got = await searched(fn, [[big(7n)], [big(0n)]], noProgram, 100);
  assert.equal(got.nonVacuity.method, "candidate");
  assert.match(got.problem!, /witness file: inputs\[0\] needs more evaluation work than the limit/);
  // Within the limit nothing is said.
  assert.equal((await searched(fn, [[big(0n)]], noProgram, 100)).problem, undefined);
});

// A target without a loop and without a call keeps the candidates of M3, in their order: the hash of the whole
// list was taken from the code before loops and calls.
const plainTargets = (): FunctionIr[] => {
  const a: Variable = { kind: "parameter", index: 1, name: "a", type: "record", fields: ["value"] };
  const body: Statement[] = [
    { kind: "if", span, condition: bin(">", X, lit(7n)), thenBody: [{ kind: "return", value: lit(400n), span }], elseBody: [] },
    { kind: "return", value: X, span },
  ];
  const mixed = func(["bigint"], { requires: [kept(bin(">", X, minus(lit(3n))))], ensures: [bin("<", X, lit(20n))], body });
  return [
    mixed,
    func(["number", "boolean"], { ensures: [bin("<", read(parameter(0, "number")), lit(0.25))] }),
    { ...mixed, parameters: [mixed.parameters[0]!, a], fields: [{ name: "value", type: "bigint" }] },
  ];
};

test("the candidates of targets without loops and calls are those of M3", () => {
  const hashes = plainTargets().map((fn) => createHash("sha256").update(JSON.stringify([...inputsOf(fn)])).digest("hex"));
  assert.deepEqual(hashes, STORED);
});

// The literals of the invariants, then those of the callees' requires clauses, come between ensures and the body;
// a loop in the body gives its condition, its body and its update.
test("the literals of loops, invariants and a callee's requires have their places", () => {
  const i: Variable = { kind: "local", index: 1, name: "i", type: "bigint" };
  const assign = (value: bigint): Statement => ({ kind: "assign", variable: i, value: lit(value), span });
  const clause = (id: string, value: bigint) => ({ id, expression: bin("<", X, lit(value)), span });
  const loop = (index: number, condition: bigint, invariant: bigint, body: Statement[], update: bigint): Statement => ({
    kind: "loop", index, form: "for", test: [], condition: bin("<", X, lit(condition)), body, update: [assign(update)],
    invariants: [clause(`invariants[${index}].clauses[0]`, invariant)], scope: [], span,
  });
  const call: Expression = { kind: "call", callee: 0, arguments: [lit(800n)], type: "bigint", span };
  const callee: Callee = {
    file: "src/g.ts", symbol: "g", target: 1, fn: func(["bigint"], { requires: [bin(">", X, lit(500n))], ensures: [bin(">", X, lit(999n))] }),
  };
  const inner = loop(1, 700n, 400n, [{ kind: "evaluate", value: call as Extract<Expression, { kind: "call" }>, span }], 900n);
  const fn = {
    ...func(["bigint"], {
      requires: [kept(bin(">", X, lit(100n)))], ensures: [bin(">", X, lit(200n))],
      body: [loop(0, 600n, 300n, [inner], 1000n), { kind: "return", value: lit(1100n), span }],
    }),
    callees: [callee],
  };
  const expected = [100n, 200n, 300n, 400n, 500n, 600n, 700n, 800n, 900n, 1000n, 1100n].flatMap((n) => [n, n - 1n, n + 1n]);
  assert.deepEqual(all(fn).slice(0, expected.length).map(([value]) => value), expected);
});

test("only a target with Math also tries the ties of Math.round and the number below the first", () => {
  const values = (math: boolean) => all({ ...func(["number"]), returnType: "number", ...(math && { math: true }) }).map(([value]) => value);
  const added = values(true).filter((value) => !values(false).includes(value));
  assert.deepEqual(added, [1.5, -1.5, 2.5, -2.5, 0.49999999999999994].map(numberText));
});

test("only a target with a bitwise operator or a shift also tries the edges of the 32 bits, after its other values", () => {
  const x = read(parameter(0, "number"));
  const fn = (body: Expression, requires: Expression[] = []) =>
    ({ ...func(["number"], { requires, body: [{ kind: "return", value: body, span }] }), returnType: "number" as const });
  const values = (target: FunctionIr) => all(target).map(([value]) => value);
  const without = values(fn(x));
  // 2 ** 31 and -1 are among the values of every target.
  const edges = [2 ** 31 - 1, 2 ** 32, 2 ** 32 + 1].map(numberText);
  const bits = { kind: "binary", operator: ">>>", left: x, right: x, type: "number", span } as Expression;
  const not = { kind: "unary", operator: "~", operand: x, type: "number", span } as Expression;
  assert.deepEqual(edges.filter((edge) => without.includes(edge)), []);
  for (const target of [fn(bits), fn(not), fn(x, [{ kind: "binary", operator: "===", left: not, right: x, type: "boolean", span }])]) {
    assert.deepEqual(values(target), [...without, ...edges]);
  }
});

// The inputs that meet small preconditions on several numbers stay among the first: three bytes, packed.
test("a bit operator leaves the first candidates of a target as they are", async () => {
  const bytes = [0, 1, 2].map((i) => read(parameter(i, "number")));
  const binary = (operator: BinaryOperator, left: Expression, right: Expression, type: ValueType = "number") =>
    ({ kind: "binary", operator, left, right, type, span }) as Expression;
  const requires = bytes.map((p) => binary("===", binary("&", p, lit(255) as Expression), p, "boolean"));
  const fn = { ...func(["number", "number", "number"], { requires }), returnType: "number" as const };
  let usable = 0;
  for (const input of inputsOf(fn)) if (await satisfiesInTurns(fn.requires, input)) usable += 1;
  assert.ok(usable > 0);
});

// Judging the values is work before the candidates: a signal must get its turn during it (code-review-28). The
// literal of the precondition is read once for each value judged, so the reads of one turn tell it without a clock.
test("the search judges the values in several turns of the event loop", async () => {
  let turn = 0, running = true;
  const reads: number[] = [];
  const tick = () => { turn++; if (running) setImmediate(tick); };
  const counted: Expression = { kind: "literal", type: "bigint", span, get value() { reads[turn] = (reads[turn] ?? 0) + 1; return -1n; } };
  const body = Array.from({ length: 500 }, (_, i): Statement => ({ kind: "return", value: lit(BigInt(10 * i + 5)), span }));
  setImmediate(tick);
  const got = await searched(func(["bigint"], { requires: [bin(">", bin("*", X, X), counted)], body }), [], noProgram, WORK_BUDGET);
  running = false;
  const most = Math.max(...reads.filter((n) => n !== undefined));
  assert.equal(got.nonVacuity.status, "witness_found");
  assert.ok(most < 500, `${most} reads in one turn`);
});
