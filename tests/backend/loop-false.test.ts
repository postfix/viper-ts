// Loops whose ensures is false for some input: what a loop leaves in a variable or in the heap must not be
// taken for what it held before. Each is checked by the real prover and none may be PROVED.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup, run } from "../unit/helpers/run.ts";
import { hostTools } from "./helpers/tools.ts";

interface Effect { root: string; field?: string; elements?: true; mode: "read" | "write" }
interface Case {
  source: string;
  ensures: string[];
  effects?: Effect[];
  invariants?: string[][];
  helpers?: { symbol: string; ensures: string[]; effects: Effect[] }[];
}
const c = (source: string, ensures: string[], more: Partial<Case> = {}): Case => ({ source: "export " + source, ensures, ...more });

const CASES: Record<string, Case> = {
  negzero: c("function negzero(): number { let i = -0; while (i < 0) { i++; } return 1 / i; }", ["result > 0"]),
  above53: c("function above53(): number { let i = 9007199254740991; let n = 0; while (n < 3) { i++; n++; } return i; }", ["result === 9007199254740994"], { invariants: [["n >= 0 && n <= 3"]] }),
  nanloop: c("function nanloop(x: number): number { let i = 0; while (i < 3) { i++; } return x; }", ["result === result"]),
  nested: c("function nested(): bigint { let i = 0n; while (i < 3n) { while (i < 10n) { i++; } i++; } return i; }", ["result === 3n"], { invariants: [["i >= 0n"], ["i >= 0n"]] }),
  param_old: c("function param_old(n: bigint): bigint { let i = 0n; while (i < 2n) { n = n + 1n; i++; } return n; }", ["result === n"]),
  rebound_record: c("function rebound_record(a: { value: bigint }, b: { value: bigint }): bigint { let cur = a; let i = 0n; while (i < 1n) { cur = b; i++; } cur.value = 5n; return a.value; }", ["a.value === 5n"], { effects: [{ root: "a", field: "value", mode: "write" }, { root: "b", field: "value", mode: "write" }] }),
  field_in_loop: c("function field_in_loop(a: { value: bigint }): bigint { let i = 0n; while (i < 2n) { a.value = a.value + 1n; i++; } return a.value; }", ["a.value === old(a.value)"], { effects: [{ root: "a", field: "value", mode: "write" }] }),
  alias: c("function alias(a: { value: bigint }, b: { value: bigint }): bigint { a.value = 1n; let i = 0n; while (i < 1n) { b.value = 2n; i++; } return a.value; }", ["result === 1n"], { effects: [{ root: "a", field: "value", mode: "write" }, { root: "b", field: "value", mode: "write" }] }),
  call_in_cond: c("function bump(a: { value: bigint }): bigint { a.value = a.value + 1n; return a.value; }\nexport function call_in_cond(a: { value: bigint }): bigint { let i = 0n; while (bump(a) < 0n && i < 3n) { i++; } return a.value; }", ["a.value === old(a.value)"], { effects: [{ root: "a", field: "value", mode: "write" }], helpers: [{ symbol: "bump", ensures: ["a.value === old(a.value) + 1n", "result === a.value"], effects: [{ root: "a", field: "value", mode: "write" }] }] }),
  and_call: c("function setTo(a: { value: bigint }): boolean { a.value = 7n; return false; }\nexport function and_call(a: { value: bigint }): bigint { let i = 0n; while (i < 2n && setTo(a)) { i++; } return a.value; }", ["a.value === old(a.value)"], { effects: [{ root: "a", field: "value", mode: "write" }], helpers: [{ symbol: "setTo", ensures: ["a.value === 7n", "result === false"], effects: [{ root: "a", field: "value", mode: "write" }] }] }),
  shadow: c("function shadow(): bigint { let x = 0n; let i = 0n; while (i < 2n) { let x = 5n; x = x + 1n; i++; } return x; }", ["result === 6n"]),
  update_other: c("function update_other(): bigint { let s = 0n; let i = 0n; for (i = 0n; i < 3n; i++) { s = s + 1n; } return s; }", ["result === 0n"]),
  tagged_loop: c("function tagged_loop(x: bigint | null): bigint { let y = x; let i = 0n; while (i < 1n) { y = null; i++; } if (y === null) { return 0n; } return y; }", ["result !== 0n"]),
  bool_flag: c("function bool_flag(): boolean { let done = false; let i = 0n; while (!done) { done = true; i++; } return done; }", ["result === false"]),
  invariant_false: c("function invariant_false(n: bigint): bigint { let i = 0n; while (i < n) { i++; } return i; }", ["result === 0n"], { invariants: [["i === 0n"]] }),
  literal_union: c("function literal_union(): string { let m: 'a' | 'b' = 'a'; let i = 0n; while (i < 1n) { m = 'b'; i++; } return m; }", ["result === 'a'"]),
  array_write: c("function array_write(a: bigint[]): bigint { let i = 0; while (i < a.length) { a[i] = 1n; i++; } return 0n; }", ["a.length === 0 || a[0] === old(a[0])"], { effects: [{ root: "a", elements: true, mode: "write" }] }),
  string_len: c("function string_len(s: string): number { let t = s; let i = 0; while (i < 2) { t = t + 'a'; i++; } return t.length; }", ["result === s.length"]),
};

const loops = (source: string, from: number) => [...source.slice(from).matchAll(/(?:while|for) \(/g)].map((match) => {
  const start = from + match.index;
  let depth = 0;
  let end = source.indexOf("{", start);
  for (; ; end++) {
    if (source[end] === "{") depth++;
    if (source[end] === "}" && --depth === 0) break;
  }
  return { startByte: start, endByte: end + 1 };
});

test("no loop with a false ensures is proved", { timeout: 1_800_000 }, async (t) => {
  let source = "";
  const targets = Object.entries(CASES).flatMap(([name, { source: text, ensures, effects = [], invariants = [], helpers = [] }]) => {
    source += `${text}\n`;
    const own = loops(source, source.lastIndexOf(`function ${name}(`));
    return [
      { file: "src/f.ts", symbol: name, ensures, effects, invariants: own.map((loop, i) => ({ loop, clauses: invariants[i] ?? ["true"] })) },
      ...helpers.map((helper) => ({ file: "src/f.ts", ...helper, invariants: [] })),
    ];
  });
  const s = setup(t, { files: { "src/f.ts": source }, targets });
  // The effect on array elements needs version 2 of the contract file.
  s.write("app/contracts.json", readFileSync(s.options.contracts, "utf8").replace('"schemaVersion":1', '"schemaVersion":2'));
  const { output, receipt } = await run({
    ...s.options,
    timeoutMs: 120_000,
    lockPath: fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)),
    configPath: s.write("real.json", JSON.stringify({ schemaVersion: 1, ...hostTools() })),
    runner: undefined,
  });
  const found = Object.fromEntries(receipt!.targets.filter(({ target }) => CASES[target.symbol]).map(({ target, status }) => [target.symbol, status]));
  assert.deepEqual(found, Object.fromEntries(Object.keys(CASES).map((name) => [name, "NOT_PROVED"])), JSON.stringify(output));
});
