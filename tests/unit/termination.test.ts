// A loop is marked MAY_NOT_END unless it has the one form that shows that it ends.
import assert from "node:assert/strict";
import { test } from "node:test";
import { run, setup, standIn } from "./helpers/run.ts";

// name: [parameters, body, result type]
const ENDS: Record<string, [string, string, string?]> = {
  up_bigint: ["n: bigint", "let i = 0n; while (i < n) { i = i + 1n; } return i;"],
  from_parameter: ["k: bigint, n: bigint", "let i = k; while (i <= n) { i++; } return i;"],
  down_bigint: ["n: bigint", "let i = n; while (i >= 0n) { i--; } return i;"],
  over_array: ["a: number[]", "let c = 0n; for (let i = 0; i < a.length; i++) { c++; } return c;"],
  down_array: ["a: number[]", "let c = 0n; for (let i = a.length - 1; i >= 0; i -= 1) { c++; } return c;"],
  past_length: ["a: number[]", "let c = 0n; for (let i = 0; i < a.length + 1000; i++) { c++; } return c;"],
  over_string: ["s: string", "let c = 0n; for (let i = 0; i < s.length; i++) { c++; } return c;"],
  safe_literal: ["n: bigint", "let i = 0; while (i <= 9007199254740991) { i = 1 + i; } return n;"],
  left_of_and: ["n: bigint, p: boolean", "let i = 0n; while (i < n && p) { i++; } return i;"],
  const_bound: ["x: bigint", "const n = x + 1n; let i = 0n; while (i < n) { i++; } return i;"],
  reset_to_literal: ["a: number[]", "let c = 0n; let i = 7; i = 0; while (i < a.length) { c++; i++; } return c;"],
};
const MAY_NOT_END: Record<string, [string, string, string?]> = {
  not_equal: ["n: bigint", "let i = 0n; while (i !== -1n) { i++; } return i;"],
  infinite_bound: ["n: number", "let c = 0n; for (let i = 0; i < n; i++) { c++; } return c;"],
  number_const: ["n: bigint", "const m = 10; let i = 0; while (i < m) { i++; } return n;"],
  number_from_parameter: ["k: number", "let c = 0n; for (let i = k; i < 10; i++) { c++; } return c;"],
  written_between: ["n: bigint", "let i = 0; i = -1 / 0; while (i < 10) { i++; } return n;"],
  outer_loop: ["n: bigint", "let i = 0; let j = 0n; while (j < n) { while (i < 10) { i++; } i = -1 / 0; j++; } return n;"],
  step_in_if: ["n: bigint, p: boolean", "let i = 0n; while (i < n) { if (p) { i++; } } return i;"],
  second_write: ["n: bigint", "let i = 0n; while (i < n) { i++; i = 0n; } return i;"],
  wrong_way: ["n: bigint", "let i = 0n; while (i < n) { i--; } return i;"],
  step_of_two: ["n: bigint", "let i = 0n; while (i < n) { i += 2n; } return i;"],
  bound_moves: ["n: bigint", "let m = n; let i = 0n; while (i < m) { m++; i++; } return i;"],
  past_safe: ["n: bigint", "let i = 0; while (i <= 9007199254740991 + 1) { i++; } return n;"],
  unsafe_literal: ["n: bigint", "let i = 0; while (i < 9007199254740992) { i++; } return n;"],
  far_past_length: ["a: number[]", "let c = 0n; for (let i = 0; i < a.length + 1001; i++) { c++; } return c;"],
  right_of_and: ["n: bigint, p: boolean", "let i = 0n; while (p && i < n) { i++; } return i;"],
};

function loopsOf(source: string, body: string) {
  const at = source.indexOf(body);
  const found = [];
  for (const match of body.matchAll(/(?:while|for) \(/g)) {
    let depth = 0;
    let end = body.indexOf("{", match.index);
    for (; ; end++) {
      if (body[end] === "{") depth++;
      if (body[end] === "}" && --depth === 0) break;
    }
    found.push({ loop: { startByte: at + match.index, endByte: at + end + 1 }, clauses: ["true"] });
  }
  return found;
}

test("only a loop whose counter steps to a bound that holds still is not marked", { timeout: 600_000 }, async (t) => {
  const all = { ...ENDS, ...MAY_NOT_END };
  const source = Object.entries(all).map(([name, [parameters, body]]) =>
    `export function ${name}(${parameters}): bigint { ${body} }\n`).join("");
  const targets = Object.entries(all).map(([name, [, body]]) =>
    ({ file: "src/f.ts", symbol: name, ensures: [], invariants: loopsOf(source, body) }));
  const s = setup(t, { files: { "src/f.ts": source }, targets });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  assert.deepEqual(receipt!.targets.filter((one) => one.status !== "PROVED").map((one) => [one.target.symbol, one.reasonCode, one.diagnostics[0]?.message]),
    [], JSON.stringify(output));
  const marked = receipt!.targets.filter((one) => one.caveats?.some(({ code }) => code === "MAY_NOT_END")).map((one) => one.target.symbol);
  assert.deepEqual(marked, Object.keys(MAY_NOT_END));
});
