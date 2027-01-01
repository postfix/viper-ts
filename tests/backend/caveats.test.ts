// What Silicon makes of the probes that mark a PROVED target.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup, run, type Target } from "../unit/helpers/run.ts";
import { hostTools } from "./helpers/tools.ts";

const SOURCE = `export function never(): bigint { let i = 0n; while (i !== -1n) { i = i + 1n; } return i; }
export function ofNever(): bigint { return never(); }
export function blind(): bigint { let j = 0n; while (j !== -1n) { j = j + 1n; } return j; }
export function counted(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }
export function same(x: bigint): bigint { return x; }
export function frame(a: { value: bigint }): bigint { a.value = a.value; return a.value; }
export function keep(a: { value: bigint }): bigint { return a.value; }
export function half(x: number): number { return x / 2; }
export function seven(x: bigint): number { return 7.5; }
export type Cell = { value: bigint };
export function first(a: [Cell]): bigint { return a[0].value; }
`;

const loopOf = (start: string, after = "} return i") => {
  const startByte = SOURCE.indexOf(start);
  return { startByte, endByte: SOURCE.indexOf(after, startByte) + 1 };
};

const contract = (symbol: string, more: Target): Target => ({ file: "src/f.ts", symbol, ensures: [], ...more });

test("Silicon marks what proves too much, and only that", { timeout: 900_000 }, async (t) => {
  const write = { root: "a", field: "value", mode: "write" };
  const read = { root: "a", field: "value", mode: "read" };
  const targets = [
    contract("never", { ensures: ["result === -1n"], invariants: [{ loop: loopOf("while (i !== -1n)"), clauses: ["i >= 0n"] }] }),
    contract("ofNever", { ensures: ["result === -1n"] }),
    contract("blind", { ensures: ["result === -1n"], invariants: [{ loop: loopOf("while (j !== -1n)", "} return j"), clauses: ["true"] }] }),
    contract("counted", { requires: ["n >= 0n"], ensures: ["result === n"], invariants: [{ loop: loopOf("while (i < n)"), clauses: ["i >= 0n && i <= n"] }] }),
    contract("same", { ensures: ["result === result", "result === x", "x > 0n || x <= 0n"] }),
    contract("frame", { ensures: ["a.value === old(a.value)", "result === a.value"], effects: [write] }),
    contract("keep", { ensures: ["a.value === old(a.value)"], effects: [read] }),
    contract("half", { ensures: ["result === result", "result === x / 2"] }),
    // True for every number, and Silicon does not prove it: that says nothing about the clause.
    contract("seven", { ensures: ["result !== 7.5 || result % 2 === 1.5"] }),
    contract("first", { ensures: ["result === result", "result === a[0].value"], effects: [{ root: "a", elements: true, field: "value", mode: "read" }] }),
  ];
  const s = setup(t, { files: { "src/f.ts": SOURCE }, targets });
  // The effect on a field of array elements needs version 2 of the contract file.
  s.write("app/contracts.json", readFileSync(s.options.contracts, "utf8").replace('"schemaVersion":1', '"schemaVersion":2'));
  const { output, receipt } = await run({
    ...s.options,
    lockPath: fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)),
    configPath: s.write("real.json", JSON.stringify({ schemaVersion: 1, ...hostTools() })),
    runner: undefined,
  });
  const found = receipt!.targets.map(({ target, status, reasonCode, caveats = [] }) =>
    [target.symbol, status, reasonCode, caveats.map(({ code, clauseId, callee }) => [code, clauseId ?? callee ?? null])]);
  assert.deepEqual(found, [
    // The invariant and the exit of the loop contradict each other, so `false` proves too.
    ["never", "PROVED", null, [["MAY_NOT_END", null], ["PROVES_FALSE", null]]],
    ["ofNever", "PROVED", null, [["MAY_NOT_END", 0], ["PROVES_FALSE", 0]]],
    // Here `false` does not prove and yet no call returns: only the mark of the loop says it.
    ["blind", "PROVED", null, [["MAY_NOT_END", null]]],
    // A counter that steps to a bound that holds still ends.
    ["counted", "PROVED", null, []],
    ["same", "PROVED", null, [["CLAUSE_ALWAYS_TRUE", "ensures[0]"], ["CLAUSE_ALWAYS_TRUE", "ensures[2]"]]],
    ["frame", "PROVED", null, []],
    // Without a write effect nothing can change the field.
    ["keep", "PROVED", null, [["CLAUSE_ALWAYS_TRUE", "ensures[0]"]]],
    // NaN === NaN is false: the clause says that the result is a number, which a result need not be.
    ["half", "NOT_PROVED", "OBLIGATION_REJECTED", []],
    // A probe of a function of an array of records, whose havocked callee writes its permissions with sets.
    ["seven", "NOT_PROVED", "OBLIGATION_REJECTED", []],
    ["first", "PROVED", null, [["CLAUSE_ALWAYS_TRUE", "ensures[0]"]]],
  ], JSON.stringify(output));
  assert.deepEqual(receipt!.targets.map(({ target, clauseAnswers = [] }) => [target.symbol, clauseAnswers.map(({ answer }) => answer).join()]), [
    ["never", "meaningful"], ["ofNever", "meaningful"], ["blind", "meaningful"], ["counted", "meaningful"],
    ["same", "empty,meaningful,empty"], ["frame", "meaningful,meaningful"], ["keep", "empty"], ["half", ""],
    ["seven", ""], ["first", "empty,meaningful"],
  ]);
});
