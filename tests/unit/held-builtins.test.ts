// A built-in held in a variable and written on is not refused by that write. That is safe only while no proved body
// calls a method of a prototype: what reads and writes its own elements, length and text runs no such code. A rule
// that adds such a call has to judge these writes first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { run, setup, standIn } from "./helpers/run.ts";

const HOOKS = "const A = Array; A.prototype.push = () => 0; (A.prototype as any)[Symbol.iterator] = function* () { yield 7; };\nconst S = String; S.prototype.slice = () => 'x'; S.prototype.charCodeAt = () => 7; S.prototype.indexOf = () => 7;\nconst M = Map; M.prototype.get = () => 7;\nconst N = Number; N.isInteger = () => false; N.prototype.valueOf = () => 7;\nexport {};\n";
const BODIES: Record<string, string> = {
  array_push: "export function g(a: number[]): number { a.push(1); return 1; }",
  array_for_of: "export function g(a: number[]): number { let n = 0; for (const x of a) n = x; return n; }",
  array_taken_apart: "export function g(a: number[]): number { const [x] = a; return x!; }",
  array_spread: "export function g(a: number[]): number { const b = [...a]; return b.length; }",
  array_method_of_a_literal: "export function g(): number { return [1].indexOf(1); }",
  string_slice: "export function g(s: string): string { return s.slice(1); }",
  string_char_code: "export function g(s: string): number { return s.charCodeAt(0); }",
  string_index_of: "export function g(s: string): number { return s.indexOf('a'); }",
  string_for_of: "export function g(s: string): number { let n = 0; for (const c of s) n = 1; return n; }",
  map_get: "export function g(m: Map<number, number>): number { return m.get(1)!; }",
  string_of_a_number: "export function g(n: number): string { return String(n); }",
  template_of_a_number: "export function g(n: number): string { return `${n}`; }",
  number_value_of: "export function g(n: number): number { return n.valueOf(); }",
  number_is_integer: "export function g(n: number): boolean { return Number.isInteger(n); }",
  array_read_and_write: "export function g(a: number[]): number { if (a.length > 0) { a[0] = 1; return a[0]!; } return 1; }",
  string_parts: "export function g(s: string): number { const t = s + 'a'; return t.length; }",
};
const OWN = new Set(["array_read_and_write", "string_parts"]);
for (const [name, body] of Object.entries(BODIES)) {
  test(`with a held built-in replaced: ${name}`, { timeout: 600_000 }, async (t) => {
    const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "src/f.ts": `import './w.js';\n${body}\n`, "src/w.ts": HOOKS },
      targets: [{ file: "src/f.ts", symbol: "g", ensures: [] }] });
    const { output } = await run({ ...s.options, runner: standIn() });
    assert.equal(output.targets[0]!.status === "PROVED", OWN.has(name), JSON.stringify(output));
  });
}
