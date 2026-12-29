// Code that runs where the text shows a read, a write, an operator or a declaration: getters, classes, iterators,
// conversions, Proxy, defaults, destructuring and tags. Each claim here is false, as the test shows by running the
// function; the real prover may refuse it or fail to prove it, never prove it.
import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup, run } from "../unit/helpers/run.ts";
import { hostTools } from "./helpers/tools.ts";

interface Case {
  /** What comes before the function, in the module. */
  before?: string;
  params?: string;
  returns: string;
  body: string;
  ensures: string;
  /** Arguments for which `ensures` is false. */
  args?: () => unknown[];
  effects?: { root: string; field: string; mode: "write" }[];
}

const V = "const o = { valueOf() { return 7; } }; ";
const CASES: Record<string, Case> = {
  getter: { returns: "number", body: "const o = { get v() { return 2; } }; return o.v;", ensures: "result === 0" },
  getter_counts: { returns: "number", body: "let n = 0; const o = { get v() { n++; return 1; } }; o.v; return n;", ensures: "result === 0" },
  setter: { returns: "number", body: "let n = 0; const o = { set v(x: number) { n = x; } }; o.v = 5; return n;", ensures: "result === 0" },
  getter_of_module: { before: "const box = { get v() { return 1; } };", returns: "number", body: "return box.v;", ensures: "result === 0" },
  class_field: { before: "class C { v = 3; }", returns: "number", body: "return new C().v;", ensures: "result === 0" },
  field_initialiser: { returns: "number", body: "let n = 0; class C { v = n++; } new C(); return n;", ensures: "result === 0" },
  static_block: { returns: "number", body: "let n = 0; class C { static { n = 1; } } return n;", ensures: "result === 0" },
  static_block_of_module: { before: "let m = 0; class S { static { m = 1; } }", returns: "number", body: "return m;", ensures: "result === 0" },
  static_field: { before: "let k = 0; class T { static v = ++k; }", returns: "number", body: "return k;", ensures: "result === 0" },
  iterator_loop: { returns: "number", body: "const o = { *[Symbol.iterator]() { yield 5; } }; let s = 0; for (const x of o) { s += x; } return s;", ensures: "result === 0" },
  iterator_pattern: { returns: "number", body: "const o = { *[Symbol.iterator]() { yield 5; } }; const [a] = o; return a!;", ensures: "result === 0" },
  value_of_sum: { returns: "number", body: `${V}return +o + 1;`, ensures: "result === 1" },
  value_of_compare: { returns: "boolean", body: `${V}return (o as unknown as number) < 5;`, ensures: "result === true" },
  value_of_equals: { returns: "boolean", body: `${V}return (o as any) == 7;`, ensures: "result === false" },
  value_of_argument: {
    params: "o: { valueOf(): number }", returns: "boolean", body: "return +o === +o;", ensures: "result === true",
    args: () => { let n = 0; return [{ valueOf: () => n++ }]; },
  },
  to_string_template: { returns: "string", body: "const o = { toString() { return 'x'; } }; return `${o}`;", ensures: "result === ''" },
  to_string_sum: { returns: "string", body: "const o = { toString() { return 'x'; } }; return '' + o;", ensures: "result === ''" },
  to_primitive: { returns: "number", body: "const o = { [Symbol.toPrimitive]() { return 4; } }; return +o;", ensures: "result === 0" },
  has_instance: { returns: "boolean", body: "const o = { [Symbol.hasInstance]() { return true; } }; return (1 as any) instanceof (o as any);", ensures: "result === false" },
  proxy_made: { returns: "number", body: "const q = new Proxy({ v: 1 }, { get: () => 9 }); return q.v;", ensures: "result === 1" },
  proxy_as_argument: {
    params: "p: ProxyConstructor", returns: "number", body: "const q = new p({ v: 1 }, { get: () => 9 }); return q.v;",
    ensures: "result === 1", args: () => [Proxy],
  },
  reflect_get: { returns: "number", body: "const o = { v: 1 }; return Reflect.get(o, 'v');", ensures: "result === 0" },
  reflect_as_argument: {
    params: "r: typeof Reflect, o: { v: number }", returns: "number", body: "o.v = 1; r.set(o, 'v', 5); return o.v;",
    ensures: "result === 1", args: () => [Reflect, { v: 0 }], effects: [{ root: "o", field: "v", mode: "write" }],
  },
  default_counts: { before: "let d = 0; function next(x: number = ++d): number { return x; }", returns: "number", body: "next(); return d;", ensures: "result === 0" },
  default_of_parameter: { params: "a: bigint, b: bigint = a + 1n", returns: "bigint", body: "return b - a;", ensures: "result === 0n", args: () => [1n] },
  default_in_pattern: { returns: "number", body: "let n = 0; const o: { v?: number } = {}; const { v = ++n } = o; return n;", ensures: "result === 0" },
  pattern_reads_getter: { returns: "number", body: "let n = 0; const o = { get v() { n++; return 1; } }; const { v } = o; return n;", ensures: "result === 0" },
  spread_reads_getter: { returns: "number", body: "let n = 0; const o = { get v() { n++; return 1; } }; const p = { ...o }; return n;", ensures: "result === 0" },
  pattern_swap: { returns: "bigint", body: "let a = 1n; let b = 2n; [a, b] = [b, a]; return a;", ensures: "result === 1n" },
  pattern_parameter: { params: "{ v }: { v: bigint }", returns: "bigint", body: "return v;", ensures: "result === 0n", args: () => [{ v: 1n }] },
  tagged: { before: "function tag(s: TemplateStringsArray): number { return 9; }", returns: "number", body: "return tag`x`;", ensures: "result === 0" },
  tag_counts: { returns: "number", body: "let n = 0; const tag = (s: TemplateStringsArray) => { n++; return ''; }; tag`x`; return n;", ensures: "result === 0" },
};

const sourceOf = (name: string, { before = "", params = "", returns, body }: Case) =>
  `${before}\nexport function ${name}(${params}): ${returns} { ${body} }\n`;

test("every claim of the table is false", () => {
  for (const [name, one] of Object.entries(CASES)) {
    const script = stripTypeScriptTypes(sourceOf(name, one)).replace("export ", "");
    const result: unknown = new Function(`"use strict";${script}; return ${name};`)()(...(one.args?.() ?? []));
    assert.equal(new Function("result", `return ${one.ensures};`)(result), false, `${name}: ${String(result)}`);
  }
});

test("no false claim about code behind a getter, a class or a conversion is proved", { timeout: 1_800_000 }, async (t) => {
  const names = Object.keys(CASES);
  const s = setup(t, {
    files: Object.fromEntries(names.map((name) => [`src/${name}.ts`, sourceOf(name, CASES[name]!)])),
    targets: names.map((name) => ({ file: `src/${name}.ts`, symbol: name, ensures: [CASES[name]!.ensures], effects: CASES[name]!.effects ?? [] })),
  });
  const { output } = await run({
    ...s.options,
    timeoutMs: 120_000,
    lockPath: fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)),
    configPath: s.write("real.json", JSON.stringify({ schemaVersion: 1, ...hostTools() })),
    runner: undefined,
  });
  // Every target was looked at, and each got its own answer.
  assert.deepEqual(output.targets.map(({ symbol }) => symbol), names, JSON.stringify(output));
  for (const one of output.targets) console.log(`${one.symbol} -> ${one.status} ${one.reasonCode}`);
  // A project that does not type check is rejected as a whole, which would say nothing about these cases.
  assert.deepEqual(output.targets.filter(({ status }) => status !== "NOT_PROVED" && status !== "UNSUPPORTED" && status !== "PROVED")
    .map(({ symbol, diagnostics }) => `${symbol}: ${diagnostics?.map(({ message }) => message).join("; ")}`), []);
  assert.deepEqual(output.targets.filter(({ status }) => status === "PROVED").map(({ symbol }) => symbol), []);
});

// A caller can pass a getter or a Proxy where the type is an object. That is not refused: the proof is for plain
// data only, and the receipt says so.
test("a proof about an object parameter states that it is not for a getter or a proxy", { timeout: 900_000 }, async (t) => {
  const s = setup(t, {
    files: { "src/f.ts": "export function read_twice(o: { readonly v: bigint }): boolean { return o.v === o.v; }\n" },
    targets: [{ symbol: "read_twice", ensures: ["result === true"], effects: [{ root: "o", field: "v", mode: "read" }] }],
  });
  const { output, receipt } = await run({
    ...s.options,
    timeoutMs: 120_000,
    lockPath: fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)),
    configPath: s.write("real.json", JSON.stringify({ schemaVersion: 1, ...hostTools() })),
    runner: undefined,
  });
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  const assumed = JSON.stringify(receipt);
  assert.match(assumed, /o is an ordinary object: [^"]*a proxy or another exotic object/);
  assert.match(assumed, /o\.v is an own data property [^"]*not a getter/);
});
