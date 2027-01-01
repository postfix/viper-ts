// A PROVED target says so plainly only when its contract says something and every call returns: else the
// receipt marks it (`caveats`). The stand-in gives the answers of the probes; tests/backend/caveats.test.ts has
// those of Silicon.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { describe, test } from "node:test";
import { validateReceipt, type Caveat } from "../../src/evidence/receipt.ts";
import { reproduce } from "../../src/reproduce.ts";
import { membersOf, refuseEnsures, run, setup, standIn, type Answer, type Target } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };

const SOURCE = `export function id(x: bigint): bigint { return x; }
export function count(n: bigint): bigint { let i = 0n; while (i !== n) { i = i + 1n; } return i; }
export function twice(n: bigint): bigint { return count(n); }
export function top(n: bigint): bigint { return id(n); }
`;

const loop = () => {
  const startByte = SOURCE.indexOf("while");
  return { startByte, endByte: SOURCE.indexOf("} return i") + 1 };
};
const counting = { symbol: "count", invariants: [{ loop: loop(), clauses: ["i >= 0n"] }] };
const target = (symbol: string, more: Target = {}): Target => ({ file: "src/f.ts", symbol, ensures: ["result === result"], ...more });
// A result shows that this one can be false, so only `false` is probed.
const loud = { ensures: ["result >= 0n"] };

// The answers of the probes: those of `refused` are refused at their postcondition, the others are proved.
const answering = (refused: (member: string) => Partial<Answer> | boolean, seen: string[] = []) => standIn((program) => {
  const probes = membersOf(program).filter((name) => name.startsWith("p_"));
  if (probes.length === 0) return {};
  seen.push(...probes);
  const errors = probes.flatMap((member) => {
    const given = refused(member);
    return given === false ? [] : refuseEnsures(program, typeof given === "object" ? given.errors![0] : {}, 1, member);
  });
  return { errors };
});

type Runner = ReturnType<typeof standIn>;

async function proved(t: Parameters<typeof setup>[0], targets: Target[], runner = answering(() => true)) {
  const s = setup(t, { files: { "src/f.ts": SOURCE }, targets });
  const result = await run({ ...s.options, runner });
  assert.equal(result.output.status, "PROVED", JSON.stringify(result.output));
  return result;
}

const marks = (caveats: readonly Caveat[] | undefined) =>
  (caveats ?? []).map(({ code, clauseId, callee }) => [code, clauseId ?? callee ?? null]);

describe("caveats", { concurrency: 4 }, () => {

test("a contract that says something and has no loop is PROVED without a mark", LIMIT, async (t) => {
  const seen: string[] = [];
  const { output, receipt, bundle } = await proved(t, [target("id", { ensures: ["result === x"] })], answering(() => true, seen));
  assert.equal("caveats" in receipt!.targets[0]!, false);
  assert.equal("caveats" in output.targets[0]!, false);
  // A result for which the clause is false answers it, and without a loop every call returns: nothing to ask Silicon.
  assert.deepEqual(seen, []);
  assert.equal(bundle!.files.has("targets/0/probe.vpr"), false);
  const [{ clauseId, answer, witness }] = receipt!.targets[0]!.clauseAnswers!;
  assert.deepEqual([clauseId, answer], ["ensures[0]", "meaningful"]);
  assert.notDeepEqual(witness!.result, (witness!.input as { value: string }[])[0]);
});

test("meaningful takes a result for which the clause is false, never a refused probe", LIMIT, async (t) => {
  const source = `export function seven(x: bigint): number { return 7.5; }
export function write(a: { value: bigint }): bigint { a.value = a.value; return a.value; }
`;
  const s = setup(t, {
    files: { "src/f.ts": source },
    targets: [
      // True for every number, and `false` is all that a refused probe would say.
      { symbol: "seven", ensures: ["result !== 7.5 || result % 2 === 1.5", "result === result", "x >= 0n || x < 0n"] },
      { symbol: "write", ensures: ["a.value === old(a.value)"], effects: [{ root: "a", field: "value", mode: "write" }] },
    ],
  });
  const seen: string[] = [];
  const { receipt, output } = await run({ ...s.options, runner: answering(() => true, seen) });
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  const [seven, write] = receipt!.targets;
  assert.deepEqual(seven!.clauseAnswers!.map(({ answer }) => answer), ["unknown", "meaningful", "unknown"]);
  assert.deepEqual(seen, ["p_ensures_0", "p_ensures_2"]);
  assert.deepEqual(marks(seven!.caveats), [["CLAUSE_UNCHECKED", "ensures[0]"], ["CLAUSE_UNCHECKED", "ensures[2]"]]);
  assert.deepEqual(seven!.clauseAnswers![1]!.witness!.result, { type: "number", value: "7ff8000000000000" });
  // A frame clause of a function that may write the field is not empty.
  assert.equal(write!.clauseAnswers![0]!.answer, "meaningful");
  const { witness } = write!.clauseAnswers![0]!;
  const entry = (witness!.input as { objects: { fields: object }[] }).objects[0]!.fields;
  assert.notDeepEqual(witness!.final![0]!.fields, entry);
});

// Each clause here is false for no input that meets requires and no result of the declared type, so no witness
// stands for it: not for an input that requires refuses, not for a result of another type, and not for an input at
// which the clause has no value.
test("meaningful needs an input that meets requires, a result of the type and a computed false", LIMIT, async (t) => {
  const source = `export function one(x: bigint): bigint { return x; }
export function far(x: bigint): bigint { return x; }
export function yes(x: bigint): boolean { return x > 0n; }
export function either(x: bigint): "a" | "b" { return x > 0n ? "a" : "b"; }
export function quotient(x: bigint): bigint { return x; }
export function first(a: bigint[]): bigint { return 0n; }
`;
  const s = setup(t, {
    files: { "src/f.ts": source },
    targets: [
      { symbol: "one", requires: ["x === 1n"], ensures: ["x === 1n"] },
      // No candidate input meets this.
      { symbol: "far", requires: ["x * x === 2n"], ensures: ["result === 5n"] },
      { symbol: "yes", ensures: ["result === true || result === false"] },
      { symbol: "either", ensures: ['result === "a" || result === "b"'] },
      { symbol: "quotient", ensures: ["x / x === 1n"] },
      { symbol: "first", ensures: ["a[0] === a[0]"], effects: [{ root: "a", elements: true, mode: "read" }] },
    ],
  });
  // Effects on elements need version 2 of the contract file.
  const contracts = JSON.parse(readFileSync(s.options.contracts, "utf8"));
  writeFileSync(s.options.contracts, JSON.stringify({ ...contracts, schemaVersion: 2 }));
  const { receipt, output } = await run({ ...s.options, runner: answering(() => true) });
  // `far` is inconclusive: no input is found, and none is judged.
  assert.deepEqual(output.diagnostics, [], JSON.stringify(output));
  assert.deepEqual(receipt!.targets.map(({ target, clauseAnswers }) => [target.symbol, clauseAnswers?.map(({ answer }) => answer) ?? []]),
    ["one", "far", "yes", "either", "quotient", "first"].map((symbol) => [symbol, symbol === "far" ? [] : ["unknown"]]));
});

test("a clause whose probe is proved holds for any result and is marked, in the output too", LIMIT, async (t) => {
  const { output, exitCode, receipt } = await proved(t, [target("id", { ensures: ["result === result", "result === x"] })],
    answering((member) => member !== "p_ensures_0"));
  assert.equal(exitCode, 0);
  assert.deepEqual(marks(receipt!.targets[0]!.caveats), [["CLAUSE_ALWAYS_TRUE", "ensures[0]"]]);
  assert.deepEqual(receipt!.targets[0]!.clauseAnswers!.map(({ clauseId, answer }) => [clauseId, answer]),
    [["ensures[0]", "empty"], ["ensures[1]", "meaningful"]]);
  assert.deepEqual(output.targets[0]!.caveats, receipt!.targets[0]!.caveats);
  assert.equal(receipt!.targets[0]!.caveats![0]!.span.file, "contracts.json");
});

test("a probe without an answer is a mark, never a plain proof", LIMIT, async (t) => {
  // Z3 gives up, a timeout of the whole program, and an error before the postcondition.
  const gaveUp = answering(() => ({ errors: [{ reasonUnknown: "canceled" } as never] }));
  const late = standIn((program) => (membersOf(program).some((name) => name.startsWith("p_")) ? { outcome: "timeout" } : {}));
  const earlier = answering(() => ({ errors: [{ kind: "assert.failed" } as never] }));
  for (const runner of [gaveUp, late, earlier]) {
    const { receipt } = await proved(t, [target("id")], runner);
    assert.deepEqual(marks(receipt!.targets[0]!.caveats), [["CLAUSE_UNCHECKED", "ensures[0]"]]);
  }
});

test("a loop marks its function and each caller, and false is probed for both", LIMIT, async (t) => {
  const seen: string[] = [];
  const { receipt } = await proved(t, [target("count", { ...counting, ...loud }), target("twice", loud)], answering(() => true, seen));
  const [count, twice] = receipt!.targets;
  assert.deepEqual(marks(count!.caveats), [["MAY_NOT_END", null]]);
  assert.equal(count!.caveats![0]!.span.startByte, loop().startByte);
  assert.deepEqual(marks(twice!.caveats), [["MAY_NOT_END", 0]]);
  assert.equal(seen.filter((name) => name === "p_never").length, 2);
});

test("false that proves is a mark, which a caller inherits also where its own probe is refused", LIMIT, async (t) => {
  let probed = 0;
  // The first probe program is that of the callee.
  const runner = answering((member) => member !== "p_never" || probed++ > 0);
  const { receipt } = await proved(t, [target("count", { ...counting, ...loud }), target("twice", loud)], runner);
  assert.deepEqual(marks(receipt!.targets[0]!.caveats), [["MAY_NOT_END", null], ["PROVES_FALSE", null]]);
  assert.deepEqual(marks(receipt!.targets[1]!.caveats), [["MAY_NOT_END", 0], ["PROVES_FALSE", 0]]);
});

test("a caller does not inherit the clauses of its callee, and a safety-only target has no probe", LIMIT, async (t) => {
  const seen: string[] = [];
  const { receipt } = await proved(t, [target("id"), target("top", { ensures: [] })], answering(() => false, seen));
  assert.deepEqual(receipt!.targets.map((one) => marks(one.caveats)), [[["CLAUSE_ALWAYS_TRUE", "ensures[0]"]], []]);
  assert.deepEqual(seen, ["p_ensures_0"]);
});

test("a target that is not PROVED has no probe and no mark", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/f.ts": SOURCE }, targets: [target("id")] });
  const refusing = standIn((program) => (program.includes("assert false") ? {} : { errors: refuseEnsures(program) }));
  const { output, receipt, bundle } = await run({ ...s.options, runner: refusing });
  assert.equal(output.status, "NOT_PROVED");
  assert.equal("caveats" in receipt!.targets[0]!, false);
  assert.equal(bundle!.files.has("targets/0/probe.vpr"), false);
});

test("reproduce finds a mark that was taken out, and takes a probe without an answer for a limit", LIMIT, async (t) => {
  const repeated = async (targets: Target[], first: Runner, second: Runner[]) => {
    const s = setup(t, { files: { "src/f.ts": SOURCE }, targets });
    await run({ ...s.options, runner: first });
    const found = [];
    for (const runner of second) {
      const { output } = await reproduce({ ...s.options, bundle: s.options.out, runner });
      assert.ok("result" in output, JSON.stringify(output));
      found.push([output.result, [...new Set(output.differences.map(({ item }) => item))]]);
    }
    return found;
  };
  const proving = answering(() => false);
  const refusing = answering(() => true);
  const gaveUp = answering(() => ({ errors: [{ reasonUnknown: "canceled" } as never] }));
  assert.deepEqual(await repeated([target("id")], proving, [proving, gaveUp]), [["match", []], ["undecided", ["resource_limit"]]]);
  assert.deepEqual(await repeated([target("count", { ...counting, ...loud })], proving, [refusing]), [["mismatch", ["receipt"]]]);
});

test("a version 2 bundle is repeated without probes", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/f.ts": SOURCE }, targets: [target("id")] });
  const { receipt, bundle } = await run({ ...s.options, receiptVersion: 2 });
  assert.equal("caveats" in receipt!.targets[0]!, false);
  assert.equal(bundle!.files.has("targets/0/probe.vpr"), false);
});

test("a receipt takes marks only on a PROVED target, for its clauses and callees", LIMIT, async (t) => {
  const { receipt } = await proved(t, [target("id")], answering(() => false));
  assert.equal(validateReceipt(receipt), null);
  for (const change of [{ clauseId: "ensures[1]" }, { callee: 0, clauseId: undefined }]) {
    const copy = structuredClone(receipt!);
    Object.assign(copy.targets[0]!.caveats![0]!, change);
    if (change.clauseId === undefined) delete copy.targets[0]!.caveats![0]!.clauseId;
    assert.match(validateReceipt(copy) ?? "", /caveat/);
  }
});

});
