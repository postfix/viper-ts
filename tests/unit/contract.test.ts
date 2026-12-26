// targets/<n>/resolved-contract.json (evidence design "Resolved contract", R-EVD-01).
import assert from "node:assert/strict";
import { test } from "node:test";
import { contractProblem, resolvedExpression, type ResolvedContract } from "../../src/evidence/contract.ts";
import type { Claim } from "../../src/evidence/receipt.ts";
import { lowerControl } from "./fixtures/controlled.ts";
import { lower } from "./fixtures/lowered.ts";

const LIMIT = { timeout: 600_000 };

test("a resolved clause says the types, the operators and the state of each read", LIMIT, async () => {
  const [fn, record] = await lower(`export function f(x: bigint, p: boolean, n: number): bigint { return x; }
export interface C { value: bigint }
export function g(a: C): bigint { a.value = 1n; return 0n; }`, [
    { symbol: "f", ensures: ["result >= 0n", "!p || -x !== (p ? x : 1n)", "n === 1.5"] },
    { symbol: "g", effects: ["w a.value"], ensures: ["a.value === old(a.value)"] },
  ]);
  assert.deepEqual([...fn!.ensures, ...record!.ensures].map(({ expression }) => resolvedExpression(expression)), [
    "(>= result:bigint 0:bigint)",
    "(|| (! p:boolean) (!== (- x:bigint) (if p:boolean x:bigint 1:bigint)))",
    "(=== n:number 3ff8000000000000:number)",
    "(=== (a).value:bigint entry:(a).value:bigint)",
  ]);
});

test("a resolved clause says strings, their length and each use of a value that can be null or undefined", LIMIT, async () => {
  const [fn] = await lower(`export function f(s: string, x: bigint | undefined, t: string | null): number { return s.length; }`, [{
    symbol: "f",
    requires: ['s === "a\\"b\\ud800"', "s.length === 1", "t !== null", "x === undefined || x > 0n", "x === 1n"],
  }]);
  assert.deepEqual(fn!.requires.map(({ expression }) => resolvedExpression(expression)), [
    "(=== s:string 006100220062d800:string)",
    "(=== (length s:string) 3ff0000000000000:number)",
    "(!== t:string? null:string?)",
    "(|| (=== x:bigint? undefined:bigint?) (> (narrow x:bigint?):bigint 0:bigint))",
    "(=== x:bigint? (wrap 1:bigint):bigint?)",
  ]);
});

test("a resolved contract that says something else than the claim is refused, field by field", () => {
  const span = { file: "contracts.json", startByte: 1, endByte: 2, startUtf16: 1, endUtf16: 2 };
  const clause = (id: string) => ({ id, span, text: id, expression: "true:boolean" });
  const claim = {
    preconditions: [{ id: "requires[0]", text: "requires[0]" }], postconditions: [], features: ["return"], assumptions: [],
    inputDomain: [{ name: "x", type: "bigint" }], effects: [{ id: "effects[0]", root: "a", field: "v", mode: "read" }],
  } as unknown as Claim;
  const target = { file: "src/abs.ts", symbol: "f" };
  const resolved: ResolvedContract = {
    schemaVersion: 1, target, contractSha256: "a", clauses: [clause("requires[0]")], loops: [], inputDomain: claim.inputDomain,
    effects: [{ ...claim.effects[0]!, span }], features: ["return"], assumptions: [], callees: [],
  };
  const of = (change: object) => contractProblem({ ...resolved, ...change }, target, claim, "a", 10);
  assert.equal(of({}), null);
  for (const [name, change] of Object.entries({
    target: { target: { ...target, symbol: "g" } }, contractSha256: { contractSha256: "b" }, clauses: { clauses: [] },
    loops: { loops: [{ id: "invariants[0]", loop: span, clauses: [] }] }, inputDomain: { inputDomain: [] }, effects: { effects: [] },
    features: { features: [] }, assumptions: { assumptions: [{ id: "x", text: "y" }] },
    callees: { callees: [{ file: "a", symbol: "b", target: 0, contractSha256: "c" }] },
  })) assert.equal(of(change), `the ${name} are not those of the claim`);
  for (const wrong of [{ file: "src/abs.ts" }, { startByte: 3 }, { endByte: 11 }]) {
    assert.equal(of({ clauses: [{ ...clause("requires[0]"), span: { ...span, ...wrong } }] }), "a span is not a part of contracts.json");
  }
});

// A parameter that the body assigns has two values, and two loops can each have a local of one name.
test("a resolved clause tells the value at entry from the present one, and two locals of a name apart", LIMIT, async () => {
  const [fn] = await lowerControl("export function h(n: bigint, m: bigint): bigint { while (n < m) { n = n + 1n; } return n; }",
    [{ symbol: "h", ensures: ["result >= n"], invariants: [["n >= old(n)", "m === old(m)"]] }]);
  const assigned = new Set([0]);
  const loop = fn!.body.find((statement) => statement.kind === "loop")!;
  const printed = [...loop.invariants, ...fn!.ensures].map(({ expression }) => resolvedExpression(expression, assigned));
  // In ensures a parameter is its value at entry.
  assert.deepEqual(printed,
    ["(>= n:bigint entry:n:bigint)", "(=== m:bigint m:bigint)", "(>= result:bigint entry:n:bigint)"]);
  const span = fn!.ensures[0]!.span;
  const local = (index: number) =>
    ({ kind: "variable" as const, span, type: "bigint" as const, variable: { kind: "local" as const, index, name: "i", type: "bigint" as const } });
  assert.deepEqual([2, 3].map((index) => resolvedExpression(local(index), assigned)), ["i#2:bigint", "i#3:bigint"]);
});

// A field read names its object as any other read does, so that two clauses of one text stay two.
test("a resolved field tells which object it reads: at entry or present, parameter or local", LIMIT, async () => {
  const functions = await lowerControl(`export interface C { value: bigint }
export function k(a: C, b: C, n: bigint): bigint { while (n > 0n) { a = b; n = n - 1n; } return 0n; }
export function m(c: C, n: bigint): bigint { if (n > 0n) { const c = { value: 5n }; while (n > 0n) { n = n - 1n; } } return n; }`, [
    { symbol: "k", effects: ["r a.value", "r b.value"], ensures: ["a.value > 0n", "old(a.value) > 0n"], invariants: [["a.value > 0n"]] },
    { symbol: "m", effects: ["r c.value"], ensures: ["c.value > 0n"], invariants: [["c.value > 0n"]] },
  ]);
  const printed = functions.map((fn) => {
    const find = (statements: typeof fn.body): Extract<(typeof fn.body)[number], { kind: "loop" }> | undefined => statements
      .flatMap((one) => (one.kind === "loop" ? [one] : one.kind === "if" ? [find(one.thenBody)] : [])).find((one) => one !== undefined);
    const assigned = new Set(fn.name === "k" ? [0, 2] : [1]);
    return [...fn.ensures, ...find(fn.body)!.invariants].map(({ expression }) => resolvedExpression(expression, assigned));
  });
  assert.deepEqual(printed[0], [
    "(> (entry:a).value:bigint 0:bigint)", "(> entry:(entry:a).value:bigint 0:bigint)", "(> (a).value:bigint 0:bigint)",
  ]);
  assert.equal(printed[1]![0], "(> (c).value:bigint 0:bigint)");
  assert.match(printed[1]![1]!, /^\(> \(c#\d+\)\.value:bigint 0:bigint\)$/);
});
