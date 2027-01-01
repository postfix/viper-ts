// Programs that try to get a loop or a recursion that never returns past the mark MAY_NOT_END. Node runs each,
// with a time limit, so that the table cannot claim an end that is not there.
import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { run, setup, standIn } from "./helpers/run.ts";

// What the engine says of the function: PROVED without the mark, PROVED with it, or not proved at all.
type Answer = "plain" | "marked" | "refused";
// name: [parameters, body, arguments, does a call with them return, the answer, other functions of the program]
type Row = [string, string, unknown[], boolean, Answer, string?];

const FOREVER = "while (i < 10) { i++; }";
const ROWS: Record<string, Row> = {
  // The entry value on every path, not in the order of the text.
  if_without_else: ["c: boolean", `let i = -1e300; if (c) { i = 0; } ${FOREVER} return 0n;`, [false], false, "marked"],
  else_branch: ["c: boolean", `let i = 0; if (c) { i = 0; } else { i = -1e300; } ${FOREVER} return 0n;`, [false], false, "marked"],
  loop_in_branch: ["c: boolean", `let i = 0; if (c) { i = -1e300; ${FOREVER} } return 0n;`, [true], false, "marked"],
  set_before_branch: ["c: boolean", `let i = -1e300; if (c) { ${FOREVER} } return 0n;`, [true], false, "marked"],
  in_switch: ["c: boolean", `let i = -1e300; switch (c) { case true: i = 0; break; } ${FOREVER} return 0n;`, [false], false, "refused"],
  in_try: ["", `let i = 0; try { i = -1e300; } finally { } ${FOREVER} return 0n;`, [], false, "refused"],
  in_catch: ["", `let i = -1e300; try { } catch { i = 0; } ${FOREVER} return 0n;`, [], false, "refused"],
  and_assigns: ["c: boolean", `let i = -1e300; c && (i = 0); ${FOREVER} return 0n;`, [false], false, "refused"],
  nullish_assigns: ["", `let i: number | undefined = -1e300; i ??= 0; while (i < 10) { i++; } return 0n;`, [], false, "refused"],
  continue_outer: ["c: boolean", `let i = -1e300; for (let j = 0n; j < 2n; j++) { if (c) { continue; } i = 0; } ${FOREVER} return 0n;`, [true], false, "refused"],
  second_entry: ["", `let i = 0; for (let j = 0n; j < 2n; j++) { ${FOREVER} i = -1e300; } return 0n;`, [], false, "marked"],
  // A step that is too small, lost, or not taken.
  small_step: ["", "let i = 1e17; while (i < 1e18) { i += 0.1; } return 0n;", [], false, "marked"],
  huge_bound: ["", "let i = 0; while (i < 1e300) { i++; } return 0n;", [], false, "marked"],
  above_safe: ["", "let i = 9007199254740992; while (i < 9007199254740999) { i++; } return 0n;", [], false, "marked"],
  minus_infinity: ["", `let i = -Infinity; ${FOREVER} return 0n;`, [], false, "marked"],
  not_a_number: ["", "let i = NaN; while (!(i >= 10)) { i++; } return 0n;", [], false, "marked"],
  step_zero: ["n: bigint", "let i = 0n; while (i < n) { i += 0n; } return 0n;", [1n], false, "marked"],
  step_negative: ["n: bigint", "let i = 0n; while (i < n) { i += -1n; } return 0n;", [1n], false, "marked"],
  step_parameter: ["n: bigint, d: bigint", "let i = 0n; while (i < n) { i += d; } return 0n;", [1n, 0n], false, "marked"],
  up_and_down: ["n: bigint", "let i = 0n; while (i < n) { i++; i--; } return 0n;", [1n], false, "marked"],
  continue_skips: ["n: bigint, c: boolean", "let i = 0n; while (i < n) { if (c) { continue; } i++; } return 0n;", [1n, true], false, "refused"],
  step_in_try: ["n: bigint", "let i = 0n; while (i < n) { try { throw 1; } catch { } finally { } } return 0n;", [1n], false, "refused"],
  step_in_else: ["n: bigint, c: boolean", "let i = 0n; while (i < n) { if (c) { } else { i++; } } return 0n;", [1n, true], false, "marked"],
  step_after_return: ["n: bigint", "let i = 0n; while (i < n) { if (n > 0n) { return n; } i++; } return 0n;", [1n], true, "refused"],
  // A bound that moves.
  bound_in_body: ["n: bigint", "let m = n; let i = 0n; while (i < m) { m++; i++; } return 0n;", [1n], false, "marked"],
  bound_in_branch: ["n: bigint, c: boolean", "let m = n; let i = 0n; while (i < m) { if (c) { m = m + 1n; } i++; } return 0n;", [1n, true], false, "marked"],
  bound_once_late: ["n: bigint", "let m: bigint = 1n; let i = 0n; while (i < m) { m = i + 2n; i++; } return 0n;", [1n], false, "marked"],
  bound_by_closure: ["n: bigint", "let m = n; const grow = () => { m++; }; let i = 0n; while (i < m) { grow(); i++; } return 0n;", [1n], false, "refused"],
  bound_by_call: ["", "let i = 0n; while (i < next(i)) { i++; } return 0n;", [], false, "marked", "export function next(x: bigint): bigint { return x + 1n; }"],
  bound_parameter_changed: ["n: bigint", "let i = 0n; while (i < n) { n++; i++; } return 0n;", [1n], false, "marked"],
  bound_field: ["o: { n: bigint }", "let i = 0n; while (i < o.n) { o.n++; i++; } return 0n;", [{ n: 1n }], false, "marked"],
  bound_string_grows: ["s: string", `let t = s; let c = 0n; for (let i = 0; i < t.length; i++) { t = t + "x"; } return c;`, ["a"], false, "marked"],
  array_push: ["a: number[]", "let c = 0n; for (let i = 0; i < a.length; i++) { a.push(1); } return c;", [[1]], false, "refused"],
  step_over_bound: ["", "let i = 0n; while (i !== 1n) { i += 2n; } return 0n;", [], false, "marked"],
  last_safe: ["", "let i = 9007199254740980; while (i <= 9007199254740991) { i++; } return 0n;", [], true, "plain"],
  // Recursion has no measure in this engine, so it is not proved at all.
  recursion: ["n: bigint", "return recursion(n + 1n);", [0n], false, "refused"],
  measured_recursion: ["n: bigint", "return n > 0n ? measured_recursion(n - 1n) : 0n;", [1n], true, "refused"],
  mutual: ["n: bigint", "return other(n);", [0n], false, "refused", "export function other(n: bigint): bigint { return mutual(n + 1n); }"],
};

const programOf = (name: string, [parameters, body, , , , others = ""]: Row) =>
  `export function ${name}(${parameters}): bigint { ${body} }\n${others}${others && "\n"}`;

function returns(name: string, row: Row): boolean {
  const javascript = stripTypeScriptTypes(programOf(name, row), { mode: "transform" }).replaceAll("export function", "function");
  try {
    runInNewContext(`${javascript}\n${name}(...args)`, { args: structuredClone(row[2]) }, { timeout: 200 });
    return true;
  } catch (error) {
    const { code, name: kind } = error as { code?: string; name: string };
    // A recursion without an end fills the stack.
    if (code === "ERR_SCRIPT_EXECUTION_TIMEOUT" || kind === "RangeError") return false;
    throw error;
  }
}

function loopsOf(source: string, from: number, to: number) {
  return [...source.slice(from, to).matchAll(/(?:while|for) \(/g)].map((match) => {
    const start = from + match.index;
    let depth = 0;
    let end = source.indexOf("{", start);
    for (; ; end++) {
      if (source[end] === "{") depth++;
      if (source[end] === "}" && --depth === 0) break;
    }
    return { loop: { startByte: start, endByte: end + 1 }, clauses: ["true"] };
  });
}

test("a function that may not return is marked or not proved, whatever its loop looks like", { timeout: 600_000 }, async (t) => {
  for (const [name, row] of Object.entries(ROWS)) assert.equal(returns(name, row), row[3], `Node: ${name}`);
  const files: Record<string, string> = {};
  const targets = Object.entries(ROWS).flatMap(([name, row]) => {
    const source = programOf(name, row);
    const file = `src/${name}.ts`;
    files[file] = source;
    const end = source.indexOf("\n");
    const record = row[0].startsWith("o:") ? { effects: [{ root: "o", field: "n", mode: "write" }] } : {};
    const others = [...(row[5] ?? "").matchAll(/function (\w+)/g)].map((match) => ({ file, symbol: match[1]!, ensures: [] }));
    return [{ file, symbol: name, ensures: [], invariants: loopsOf(source, 0, end), ...record }, ...others];
  });
  const s = setup(t, { files, targets });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  const found = Object.fromEntries(receipt!.targets.filter(({ target }) => ROWS[target.symbol]).map(({ target, status, caveats = [] }) =>
    [target.symbol, status !== "PROVED" ? "refused" : caveats.some(({ code }) => code === "MAY_NOT_END") ? "marked" : "plain"]));
  assert.deepEqual(Object.entries(ROWS).filter(([name, row]) => !row[3] && found[name] === "plain").map(([name]) => name), [], JSON.stringify(output));
  assert.deepEqual(found, Object.fromEntries(Object.entries(ROWS).map(([name, row]) => [name, row[4]])),
    JSON.stringify(receipt!.targets.filter((one) => one.status !== "PROVED").map((one) => [one.target.symbol, one.diagnostics[0]?.message])));
});
