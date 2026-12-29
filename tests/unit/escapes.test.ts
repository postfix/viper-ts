// A module or a built-in that escapes can be written where it arrives, so what rests on it is refused. Each attack
// makes the claim false when the code runs.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { run, setup, standIn } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const MODULE = { "package.json": JSON.stringify({ type: "module" }) };

async function verdict(t: Parameters<typeof setup>[0], files: Record<string, string>, target: { file: string; symbol: string }) {
  const s = setup(t, { files: { ...MODULE, "tsconfig.json": JSON.stringify({ compilerOptions: { outDir: "dist", rootDir: "src" }, files: ["src/is.ts", "src/b.ts", "src/f.ts"] }), ...files },
    targets: [...(target.symbol === "f" ? [{ file: "src/b.ts", symbol: "twice", ensures: [] }] : []), { ...target, ensures: [] }] });
  const { output } = await run({ ...s.options, runner: standIn() });
  return output.targets.at(-1)!;
}

const COMMON = {
  "src/is.ts": "export function h(x: number): boolean { return Object.is(x, x); }\n",
  "src/b.ts": "export function twice(x: bigint): bigint { return x + x; }\n",
  "src/f.ts": "import { twice } from './b.js';\nexport function f(x: bigint): bigint { return twice(x); }\n",
};

// Writes to what the module b is.
export const MODULES: Record<string, string> = {
  passed_to_a_function: "const patch = (m) => { m.twice = () => 0n; };\npatch(require('../src/b.js'));",
  stored_in_a_member: "const held = { b: require('../src/b.js') };\nheld.b.twice = () => 0n;",
  stored_in_an_array: "const held = [require('../src/b.js')];\nheld[0].twice = () => 0n;",
  returned: "function get() { return require('../src/b.js'); }\nget().twice = () => 0n;",
  exported_on: "module.exports = require('../src/b.js');\nmodule.exports.twice = () => 0n;",
  through_require_under_another_name: "const load = require;\nload('../src/b.js').twice = () => 0n;",
  through_the_cache: "require.cache[require.resolve('../src/b.js')].exports.twice = () => 0n;",
  through_a_dynamic_import: "import('../src/b.js').then((m) => { m.default.twice = () => 0n; m.twice = () => 0n; });",
  through_createRequire: "const { createRequire } = require('node:module');\ncreateRequire(__filename)('../src/b.js').twice = () => 0n;",
  of_the_compiled_file: "require('../dist/b.js').twice = () => 0n;",
  as_its_default_member: "const { default: d } = require('../src/b.js');\nd.twice = () => 0n;",
  as_a_default_member_read: "const patch = (m) => { m.twice = () => 0n; };\npatch(require('../src/b.js').default);",
  a_member_of_a_member: "require('../src/b.js').twice.cache = 1;",
};

// Writes to Object.
export const BUILTINS: Record<string, string> = {
  an_object_member: "const k = 'constructor';\nconst held = { o: ({})[k] };\nheld.o.is = () => false;",
  a_return: "function get(k) { return ({})[k]; }\nget('constructor').is = () => false;",
  a_function: "function change(o) { o.is = () => false; }\nfunction give(k) { change(({})[k]); }\ngive('constructor');",
  a_spread_of_arguments: "const all = [({})['construc' + 'tor']];\nconst change = (o) => { o.is = () => false; };\nchange(...all);",
  a_pattern_that_names_constructor: "const { constructor: c } = {};\nc.is = () => false;",
  a_descriptor: "const C = Object.getOwnPropertyDescriptor(Object.getPrototypeOf({}), 'construct' + 'or').value;\nC.is = () => false;",
  Reflect_get_passed_on: "const change = (o) => { o.is = () => false; };\nchange(Reflect.get({}, 'constructor'));",
  a_lookalike_of_a_helper: "var __assign = (this && this.__assign) || function (k) { ({})[k].is = () => false; };\n__assign('constructor');",
};

// The same in TypeScript, where a type says what the value is not.
export const LIES: Record<string, string> = {
  a_cast_in_a_variable: "const k = 'constructor' as any as 'x';\n({} as any)[k].is = () => false;",
  any_as_a_number: "const w: any = 'constructor';\nconst k: number = w;\n({} as any)[k].is = () => false;",
  any_as_a_number_parameter: "const w: any = 'constructor';\nfunction g(k: number) { ({} as any)[k].is = () => false; }\ng(w);",
};

// Nothing here writes a module or lets it go.
export const READS: Record<string, string> = {
  member_calls: "require('../src/b.js').twice(1n);\nconst m = require('../src/b.js');\nif (m && typeof m === 'object') m.twice(2n);",
  a_pattern: "const { twice } = require('../src/b.js');\ntwice(1n);",
  an_awaited_import: "async () => (await import('../src/b.js')).twice(1n);\nimport('../src/b.js');",
  createRequire: "const { createRequire } = require('node:module');\nconst load = createRequire(__filename);\nload('../src/b.js').twice(1n);",
  the_main_module: "if (require.main === module) require.resolve('../src/b.js');",
  compiled_output: "var __importDefault = (this && this.__importDefault) || function (mod) {\n    return (mod && mod.__esModule) ? mod : { \"default\": mod };\n};\nconst b_js_1 = __importDefault(require('../src/b.js'));\n(0, b_js_1.default.twice)(1n);",
};

// Code made from a text writes what it likes.
const TEXTS: Record<string, string> = {
  eval: "eval('Object').is = () => false;",
  indirect_eval: "const run = eval;\nrun('Object.is = () => false');",
  new_Function: "new Function('Object.is = () => false')();",
  Function_passed: "const make = (F) => F('Object.is = () => false')();\nmake(Function);",
  the_constructor_of_a_function: "(function () {}).constructor('Object.is = () => false')();",
};

// The global object under another name, or handed on, gives `eval` whatever the name is.
for (const [name, text] of Object.entries({
  an_alias: "const g = globalThis;\ng.eval(\"require('../src/b.js').twice = () => 0n\");",
  a_cast_alias: "const g = globalThis as any;\ng.eval(\"require('../src/b.js').twice = () => 0n\");",
  a_parameter: "function run(o: any, text: string) { o.eval(text); }\nrun(globalThis, \"require('../src/b.js').twice = () => 0n\");",
  a_parameter_called_self: "function run(self: any, text: string) { self.eval(text); }\nrun(globalThis, \"require('../src/b.js').twice = () => 0n\");",
  a_destructured_eval: "const { eval: run } = globalThis;\nrun(\"require('../src/b.js').twice = () => 0n\");",
  Function_of_an_alias: "const g = window;\nnew g.Function(\"require('../src/b.js').twice = () => 0n\")();",
})) {
  test(`code from a text through the global object writes a module: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, "scripts/a.ts": `${text}\nexport {};\n` }, { file: "src/f.ts", symbol: "f" });
    assert.equal(found.reasonCode, "UNSUPPORTED_CALL", JSON.stringify(found));
  });
}
test("a local variable called self is not the global object", LIMIT, async (t) => {
  const found = await verdict(t, { ...COMMON, "scripts/a.ts": "export function read(self: Record<string, number>, key: string) { return self[key.toLowerCase()]; }\n" },
    { file: "src/f.ts", symbol: "f" });
  assert.equal(found.status, "PROVED", JSON.stringify(found));
});

// What an importer gets, by Node: where the exporting file is not surely an ES module, every form that asks for
// its default gets module.exports, whose members can be written. Each form below prints 0 under Node.
const DEFAULT_OF_COMMONJS: Record<string, Record<string, string>> = {
  a_default_import: { "w/writer.mjs": "import M from '../src/b.js';\nM.twice = () => 0n;\n" },
  default_by_name: { "w/writer.mjs": "import { default as M } from '../src/b.js';\nM.twice = () => 0n;\n" },
  the_default_of_a_namespace: { "w/writer.mjs": "import * as b from '../src/b.js';\nb.default.twice = () => 0n;\n" },
  the_default_of_an_awaited_import: { "w/writer.mjs": "(await import('../src/b.js')).default.twice = () => 0n;\n" },
  a_default_that_is_re_exported: { "w/barrel.mjs": "export { default } from '../src/b.js';\n",
    "w/writer.mjs": "import M from './barrel.mjs';\nM.twice = () => 0n;\n" },
  a_default_handed_on_by_name: { "w/barrel.mjs": "export { default as other } from '../src/b.js';\n",
    "w/writer.mjs": "import { other } from './barrel.mjs';\nother.twice = () => 0n;\n" },
};
const WITH_DEFAULT = `${COMMON["src/b.ts"]}export default { twice };\n`;
for (const [name, files] of Object.entries(DEFAULT_OF_COMMONJS)) {
  for (const [format, manifest] of [["type commonjs", '{"type":"commonjs"}'], ["no type", "{}"]] as const) {
    test(`the default of a module that can run as CommonJS is the module: ${name}, ${format}`, LIMIT, async (t) => {
      const found = await verdict(t, { ...COMMON, ...files, "src/b.ts": WITH_DEFAULT, "package.json": manifest }, { file: "src/f.ts", symbol: "f" });
      assert.equal(found.reasonCode, "UNSUPPORTED_CALL", JSON.stringify(found));
    });
  }
}
test("a re-export under an ES module keeps the module of the CommonJS file that it re-exports", LIMIT, async (t) => {
  const found = await verdict(t, { ...COMMON, "package.json": '{"type":"module"}', "src/package.json": '{"type":"commonjs"}', "src/b.ts": WITH_DEFAULT,
    "w/barrel.ts": "export { default } from '../src/b.js';\n", "w/writer.ts": "import M from './barrel.js';\nM.twice = () => 0n;\n" },
  { file: "src/f.ts", symbol: "f" });
  assert.equal(found.status, "UNSUPPORTED", JSON.stringify(found));
});
for (const [name, files] of Object.entries(DEFAULT_OF_COMMONJS).slice(0, 2)) {
  test(`the default of an ES module is its default export: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, ...files, "src/b.ts": WITH_DEFAULT, "package.json": '{"type":"module"}' }, { file: "src/f.ts", symbol: "f" });
    assert.equal(found.status, "PROVED", JSON.stringify(found));
  });
}

// A namespace that is stored: only Node's own rule says that the file is an ES module, which cannot be written.
for (const [name, manifest, status] of [["type module", '{"type":"module"}', "PROVED"], ["no type", "{}", "UNSUPPORTED"],
  ["type commonjs", '{"type":"commonjs"}', "UNSUPPORTED"]] as const) {
  test(`a namespace that is stored, with ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, "package.json": manifest,
      "scripts/a.ts": "import * as b from '../src/b.js';\nexport const held = [b];\n" }, { file: "src/f.ts", symbol: "f" });
    assert.equal(found.status, status, JSON.stringify(found));
  });
}

// A parameter that another file gives a value that need not have its type: the file declares it, this one calls it.
const CALLED: Record<string, Record<string, string>> = {
  from_another_file: { "scripts/a.ts": "export function put(k: number) { ({} as any)[k].is = () => false; }\n",
    "scripts/c.ts": "import { put } from './a.js';\nconst w: any = 'constructor';\nput(w);\nexport {};\n" },
  through_a_re_export: { "scripts/a.ts": "export function put(k: number) { ({} as any)[k].is = () => false; }\n",
    "scripts/r.ts": "export { put as other } from './a.js';\n",
    "scripts/c.ts": "import { other } from './r.js';\ndeclare const read: () => any;\nother(read());\nexport {};\n" },
  through_a_method: { "scripts/a.ts": "export class Box { put(k: number) { ({} as any)[k].is = () => false; } }\n",
    "scripts/c.ts": "import { Box } from './a.js';\ndeclare const cfg: { key: any };\nnew Box().put(cfg.key);\nexport {};\n" },
  through_a_default_import: { "scripts/a.ts": "export default function (k: number) { ({} as any)[k].is = () => false; }\n",
    "scripts/c.ts": "import put from './a.js';\nput('constructor' as any);\nexport {};\n" },
};

// A module that is handed on under a name, and code that runs what the search does not read.
const RUNS: Record<string, string> = {
  global_eval: "globalThis.eval('Object.is = () => false');",
  eval_of_an_alias_of_the_global_object: "const g = globalThis;\ng.eval('Object.is = () => false');",
  a_timer_with_text: "setTimeout('Object.is = () => false', 0);",
  vm: "module.require('node:vm').runInThisContext('Object.is = () => false');",
  a_built_in_module: "process.getBuiltinModule('node:vm').runInThisContext('Object.is = () => false');",
  a_loader_hook: "const Module = module.require('module'); Module.wrap = (text) => text;",
  require_extensions: "require.extensions['.js'] = () => {};",
  a_data_url: "import('data:text/javascript,Object.is=()=>false');",
  a_load_of_a_path_that_nothing_shows: "const at = String(Math.random());\nimport(at);",
  a_file_that_is_not_searched: "import('./written.mjs');",
};

describe("escapes", { concurrency: 4 }, () => {

for (const [name, files] of Object.entries(CALLED)) {
  test(`a parameter that a call in another file gives any is an unknown key: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, ...files }, { file: "src/is.ts", symbol: "h" });
    assert.equal(found.reasonCode, "BUILTIN_MAY_CHANGE", JSON.stringify(found));
  });
}

for (const [name, other] of Object.entries(RUNS)) {
  test(`code that no searched file holds can write anything: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, "test/a.cjs": `${other}\n` }, { file: "src/is.ts", symbol: "h" });
    assert.equal(found.reasonCode, "BUILTIN_MAY_CHANGE", JSON.stringify(found));
  });
}


for (const [name, other] of Object.entries(TEXTS)) {
  test(`code made from a text can write anything: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, "test/a.cjs": `${other}\n` }, { file: "src/is.ts", symbol: "h" });
    assert.equal(found.reasonCode, "BUILTIN_MAY_CHANGE", JSON.stringify(found));
  });
}

test("a check for a function runs no text", LIMIT, async (t) => {
  const found = await verdict(t, { ...COMMON, "test/a.cjs": "console.log(Math.max instanceof Function, Function.prototype.toString);\n" },
    { file: "src/is.ts", symbol: "h" });
  assert.equal(found.status, "PROVED", JSON.stringify(found));
});

// Reads that are not written through, and keys that are known, refuse nothing.
const SAFE: Record<string, string> = {
  a_lookup_that_is_compared: "export function g(t: Record<string, number>, k: string) { return t[k]! > 1; }",
  an_array_made_here: "export function g(i: number, k: string) { const a = [1n, 2n]; return a[k as 'length'] ?? a[i]; }",
  a_Map_made_here: "export function g(k: string) { const m = new Map<string, number>(); return (m as any)[k]; }",
  a_key_of_literal_types: "export function g(t: { a: number; b: number }, k: 'a' | 'b') { return t[k]; }",
  Math_taken_apart: "export function span(x: number) { const { floor, ceil: up } = Math; return up(x) - floor(x); }",
  a_function_of_Math_by_name: "export function pick(which: 'min' | 'max', a: number, b: number) { return Math[which](a, b); }",
  a_number_parameter: "export function swap(a: bigint[], i: number, j: number) { const x = a[i]!; a[i] = a[j]!; a[j] = x; return a[i]; }\nswap([1n], 0, 0);",
};

for (const [name, other] of Object.entries(SAFE)) {
  test(`a computed key that cannot name a built-in refuses nothing: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, "scripts/a.ts": `${other}\nexport {};\n` }, { file: "src/is.ts", symbol: "h" });
    assert.equal(found.status, "PROVED", JSON.stringify(found));
  });
}


for (const [name, other] of Object.entries(READS)) {
  test(`reading members of a module is no escape: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, "test/a.cjs": `${other}\n` }, { file: "src/f.ts", symbol: "f" });
    assert.equal(found.status, "PROVED", JSON.stringify(found));
  });
}

test("a compiled file that a searched file loads is searched: what it writes counts", LIMIT, async (t) => {
  const found = await verdict(t, { ...COMMON, "test/a.cjs": "require('../dist/h.js');\n", "dist/h.js": "require('./b.js').twice = () => 0n;\n" },
    { file: "src/f.ts", symbol: "f" });
  assert.equal(found.reasonCode, "UNSUPPORTED_CALL", JSON.stringify(found));
  assert.match(found.diagnostics![0]!.message, /dist\/h\.js:1/);
});


for (const [name, attack] of Object.entries(MODULES)) {
  test(`a module that escapes is written: ${name}`, LIMIT, async (t) => {
    // Under "type": "commonjs" the namespace of the module is not surely fixed.
    const format: Record<string, string> = name === "through_a_dynamic_import" ? { "package.json": '{"type":"commonjs"}' } : {};
    const found = await verdict(t, { ...COMMON, ...format, "test/a.cjs": `${attack}\n` }, { file: "src/f.ts", symbol: "f" });
    assert.equal(found.reasonCode, "UNSUPPORTED_CALL", JSON.stringify(found));
    assert.match(found.diagnostics![0]!.message, /test\/a\.cjs:\d+/);
  });
}

for (const [name, attack] of Object.entries(BUILTINS)) {
  test(`a built-in that escapes is written: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, "test/a.cjs": `${attack}\n` }, { file: "src/is.ts", symbol: "h" });
    assert.equal(found.reasonCode, "BUILTIN_MAY_CHANGE", JSON.stringify(found));
  });
}

for (const [name, attack] of Object.entries(LIES)) {
  test(`a key that cannot be followed counts as every key: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { ...COMMON, "scripts/a.ts": `${attack}\nexport {};\n` }, { file: "src/is.ts", symbol: "h" });
    assert.equal(found.reasonCode, "BUILTIN_MAY_CHANGE", JSON.stringify(found));
  });
}

});
