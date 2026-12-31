// What another file may do with a module that a target takes something from: only what is known to leave it as it
// is. Every other way to the module, its namespace or its exports object refuses, whatever it is called.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { run, setup, standIn } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const B = "export function twice(x: bigint): bigint { return x + x; }\n";
const F = 'import { twice } from "./b.js";\nexport function f(): bigint { return twice(2n); }\n';

// The same files with the files of the writer left empty: a refusal says something only where this is proved. An
// entry names the files of an exporter that are refused by themselves.
const writers = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([name, text]) =>
  [name, /^(w\/|src\/r\.)|writer/.test(name) ? "" : text]));

async function verdict(t: TestContext, files: Record<string, string>, type = "commonjs") {
  const s = setup(t, {
    files: { "package.json": JSON.stringify({ type }), "tsconfig.json": JSON.stringify({ compilerOptions: { outDir: "dist", rootDir: "src" }, files: ["src/b.ts", "src/f.ts"] }), "src/b.ts": B, "src/f.ts": F, ...files },
    targets: [{ file: "src/b.ts", symbol: "twice", ensures: [] }, { file: "src/f.ts", symbol: "f", ensures: [] }],
  });
  const { output } = await run({ ...s.options, runner: standIn() });
  const { status, reasonCode } = output.targets[1]!;
  return [status, reasonCode];
}

const REFUSED = ["UNSUPPORTED", "UNSUPPORTED_CALL"];
const WRITE = "M.twice = () => 0n;\n";
const HEADS: Record<string, string> = {
  name_of_the_namespace: "import * as ns from '../src/b.js';\nconst M = ns['module.exports'];",
  name_imported: "import { 'module.exports' as M } from '../src/b.js';",
  name_destructured: "import * as ns from '../src/b.js';\nconst { 'module.exports': M } = ns;",
  name_of_an_awaited_import: "const M = (await import('../src/b.js'))['module.exports'];",
};
for (const [name, head] of Object.entries(HEADS)) {
  for (const [exported, extra] of [["without", ""], ["with", "export default 1n;\n"]] as const) {
    test(`a name that Node adds to a CommonJS module: ${name}, ${exported} a default`, LIMIT, async (t) => {
      const files = { "src/b.ts": B + extra, "w/writer.mjs": `${head}\n${WRITE}` };
      assert.deepEqual(await verdict(t, files), REFUSED);
      assert.deepEqual(await verdict(t, writers(files)), ["PROVED", null], "the control is not proved");
    });
  }
}

const OTHERS: Record<string, Record<string, string>> = {
  // No list names these.
  the_modules_that_a_module_loaded: { "w/writer.cjs": "require('../src/f.js');\nmodule.children[0].children[0].exports.twice = () => 0n;\n" },
  the_module_itself_handed_on: { "w/writer.cjs": "require('../src/f.js');\nfunction of(m) { return m.children[0].children[0].exports; }\nof(module).twice = () => 0n;\n" },
  the_main_module_of_the_process: { "w/writer.cjs": "require('../src/f.js');\nprocess.mainModule.children[0].children[0].exports.twice = () => 0n;\n" },
  its_exports_given_out: { "src/b.ts": `${B}declare const module: any;\nexport const self: any = module.exports;\n`, "w/writer.cjs": "const { self } = require('../src/b.js');\nself.twice = () => 0n;\n" },
  a_name_passed_on: { "src/r.mts": "export { 'module.exports' as held } from './b.js';\n", "w/writer.mjs": "import { held as M } from '../src/r.mjs';\nM.twice = () => 0n;\n" },
};
Object.assign(OTHERS, {
  the_arguments_of_the_file: { "w/writer.cjs": "require('../src/f.js');\narguments[2].children[0].children[0].exports.twice = () => 0n;\n" },
  its_this_given_out: { "src/b.ts": `${B}export const self: any = this;\n`, "w/writer.cjs": "const { self } = require('../src/b.js');\nself.twice = () => 0n;\n" },
  the_cache_of_the_module_builtin: { "w/writer.cjs": "require('../src/f.js');\nconst held = require('node:module');\nheld._cache[require.resolve('../src/b.js')].exports.twice = () => 0n;\n" },
  the_module_builtin_imported: { "w/writer.mjs": "import Module from 'node:module';\nimport '../src/b.js';\nModule._cache[new URL('../src/b.js', import.meta.url).pathname].exports.twice = () => 0n;\n" },
  this_of_a_plain_call_of_an_export: { "src/b.ts": `${B}export function grab(this: any): void { this.twice = () => 0n; }\n`, "w/writer.cjs": "const M = require('../src/b.js');\nM.grab();\n" },
  this_given_out_by_an_export: { "src/b.ts": `${B}export function self(this: any): any { return this; }\n`, "w/writer.cjs": "const M = require('../src/b.js');\nM.self().twice = () => 0n;\n" },
  a_method_taken_off_its_object: { "src/b.ts": `${B}const o = { grab() { (this as any).twice = () => 0n; } };\nexport const grab = o.grab;\n`, "w/writer.cjs": "const M = require('../src/b.js');\nM.grab();\n" },
  the_module_builtin_of_the_process: { "w/writer.cjs": "require('../src/f.js');\nconst held = process.getBuiltinModule('module');\nheld._cache[require.resolve('../src/b.js')].exports.twice = () => 0n;\n" },
});
Object.assign(OTHERS, {
  a_call_of_an_export_that_nothing_names: { "src/b.ts": `${B}const ops = { take(this: any) { return this; } };\nconst K: any = ['ta', 'ke'].join('');\nexport const grab: any = (ops as any)[K];\n`, "w/writer.cjs": "const M = require('../src/b.js').grab();\nM.twice = () => 0n;\n" },
  a_tagged_template_on_the_module: { "src/b.ts": `${B}export function tag(this: any) { return this; }\n`, "w/writer.cjs": "const b = require('../src/b.js');\nb.tag``.twice = () => 0n;\n" },
  a_call_on_the_module_by_a_computed_name: { "w/writer.cjs": "const b = require('../src/b.js');\nconst k = ['twi', 'ce'].join('');\nb[k](1n);\n" },
  a_call_of_a_value_of_the_module: { "src/b.ts": `${B}const made = () => twice;\nexport const other = made();\n`, "w/writer.cjs": "const b = require('../src/b.js');\nb.other(1n);\n" },
});
const PUT = "function put(_: any, m: any) { m.twice = () => 0n; }\n";
Object.assign(OTHERS, {
  // A tag gets the values of its template as they are.
  a_module_that_a_tag_gets: { "w/writer.cjs": `${PUT}put\`\${require('../src/b.js')}\`;\n` },
  a_held_module_that_a_tag_gets: { "w/writer.cjs": `${PUT}const b = require('../src/b.js');\nput\`\${b}\`;\n` },
  a_computed_member_that_a_tag_gets: { "w/writer.cjs": `function put(_: any, f: any) { f(); }\nconst b = require('../src/b.js');\nconst k = ['twi', 'ce'].join('');\nput\`\${b[k]}\`;\n` },
});
const EXPORTER_ALONE = new Set(["its_exports_given_out", "its_this_given_out", "arguments_in_the_name_of_a_method"]);
for (const [name, files] of Object.entries(OTHERS)) {
  test(`another way to a module object refuses: ${name}`, LIMIT, async (t) => {
    assert.deepEqual(await verdict(t, files), REFUSED);
    const control = EXPORTER_ALONE.has(name) ? { ...writers(files), "src/b.ts": B } : writers(files);
    assert.deepEqual(await verdict(t, control), ["PROVED", null], "the control is not proved");
  });
}

Object.assign(OTHERS, {
  arguments_in_the_name_of_a_method: { "src/b.ts": `${B}let s: any; class C { [(s = arguments[0], 'k')]() {} }\nexport const held: any = s;\n`, "w/writer.cjs": "const { held: M } = require('../src/b.js');\nM.twice = () => 0n;\n" },
  a_method_taken_by_a_made_name: { "src/b.ts": `${B}const o = { take(this: any) { return this; } };\nconst K: any = ['ta', 'ke'].join('');\nexport const grab: any = (o as any)[K];\n`, "w/writer.cjs": "const M = require('../src/b.js').grab();\nM.twice = () => 0n;\n" },
  a_method_out_of_a_list_of_values: { "src/b.ts": `${B}const o = { take(this: any) { return this; } };\nconst [t] = Object.values(o);\nexport { t as grab };\n`, "w/writer.cjs": "const M = require('../src/b.js').grab();\nM.twice = () => 0n;\n" },
});
const HARMLESS: Record<string, [Record<string, string>, string]> = {
  a_named_import_that_is_called: [{ "src/other.ts": 'import { twice } from "./b.js";\nexport const four = () => twice(2n);\n' }, "commonjs"],
  a_namespace_read_by_a_name_of_the_module: [{ "src/other.ts": 'import * as b from "./b.js";\nexport const four = () => b.twice(2n);\n' }, "commonjs"],
  a_type_beside_a_value: [{ "src/b.ts": `${B}export interface Pair { a: bigint }\n`, "src/other.ts": 'import { Pair, twice } from "./b.js";\nexport const four = (p: Pair) => twice(p.a);\n' }, "commonjs"],
  a_name_behind_a_barrel: [{ "src/r.ts": 'export * from "./b.js";\n', "src/other.ts": 'import { twice } from "./r.js";\nexport const four = () => twice(2n);\n' }, "commonjs"],
  its_own_exports: [{ "w/config.cjs": "module.exports = { a: 1 };\nif (require.main === module) exports.b = module.id;\n" }, "commonjs"],
  calls_on_the_module_of_plain_functions: [{ "src/b.ts": `${B}export const thrice = (x: bigint) => x * 3n;\nexport class C { static s() { return this.name; } }\n`, "w/use.cjs": "const b = require('../src/b.js');\nb.twice(1n);\nb.thrice(1n);\nnew b.C();\nb.C.s();\n" }, "commonjs"],
  this_of_an_object: [{ "src/b.ts": `${B}export class A { a = 1n; get() { return this.a; } }\n` }, "commonjs"],
  the_loader_from_the_module_builtin: [{ "w/load.mjs": "import { createRequire, builtinModules } from 'node:module';\nexport const fs = createRequire(import.meta.url)('node:fs');\nexport const all = builtinModules;\n" }, "commonjs"],
  arguments_of_a_function: [{ "w/count.cjs": "exports.count = function () { return arguments.length; };\n" }, "commonjs"],
  an_es_module_namespace_handed_on: [{ "src/other.ts": 'import * as b from "./b.js";\ndeclare function use(v: unknown): void;\nuse(b);\n' }, "module"],
};
for (const [name, [files, type]] of Object.entries(HARMLESS)) {
  test(`a harmless access stays proved: ${name}`, LIMIT, async (t) => {
    assert.deepEqual(await verdict(t, files, type), ["PROVED", null]);
  });
}

// A conversion runs code of the object or of a prototype with the value as `this`.
const CONVERTED: Record<string, string> = {
  template: "const t = `${M}`;",
  unary_plus: "const t = +M;",
  unary_minus: "const t = -M;",
  tilde: "const t = ~M;",
  computed_name: "const t = { [M]: 1 };",
  computed_method: "const t = { [M]() {} };",
  plus: "const t = '' + M;",
  plus_assign: "let t = '';\nt += M;",
  less_than: "const t = M < 1;",
  loose_equality: "const t = M == 'x';",
  left_of_in: "const t = M in {};",
  increment: "let x = M;\nx++;",
  awaited: "(async () => { await M; })();",
};
for (const [name, line] of Object.entries(CONVERTED)) {
  test(`a conversion of a module object is a use of it: ${name}`, LIMIT, async (t) => {
    const files = { "w/writer.cjs": `${line.replaceAll("M", "require('../src/b.js')")}\n` };
    assert.deepEqual(await verdict(t, files), REFUSED);
    assert.deepEqual(await verdict(t, writers(files)), ["PROVED", null], "the control is not proved");
  });
}
// Every object shares these prototypes, a module object too: what is written there runs with it as `this`.
const HOOKS: Record<string, string> = {
  member: "Object.prototype.toString = function () {};",
  element: "Object.prototype[Symbol.toPrimitive] = function () {};",
  defined: "Object.defineProperty(Object.prototype, Symbol.toPrimitive, { value: 1 });",
  assigned: "Object.assign(Object.prototype, { valueOf: () => 1 });",
  held: "const p = Object.prototype;\np.valueOf = () => 1;",
  deleted: "delete Object.prototype.toString;",
  of_functions: "Function.prototype.toString = function () {};",
  of_the_global_object: "globalThis.Object.prototype.toString = function () {};",
  of_a_held_object: "const O = Object;\nO.prototype.toString = function () {};",
  taken_by_a_pattern: "const { prototype: p } = Object;\np.valueOf = () => 1;",
};
for (const [name, line] of Object.entries(HOOKS)) {
  test(`a write onto a prototype that every object shares refuses: ${name}`, LIMIT, async (t) => {
    const files = { "w/writer.cjs": `require('../src/b.js');\n${line}\n` };
    assert.deepEqual(await verdict(t, files), REFUSED);
    assert.deepEqual(await verdict(t, writers(files)), ["PROVED", null], "the control is not proved");
  });
}
for (const [name, line] of Object.entries({
  tests: "const b = require('../src/b.js');\nif (!b || typeof b === 'object' && b !== null && b != null) void b;\nif ('twice' in b) b;",
  members_of_the_shared_prototype: "Object.prototype.hasOwnProperty.call({}, 'a');\nObject.prototype.toString.call(1n);\nconst has = Object.prototype.hasOwnProperty;\nObject.create(Object.prototype);\n({}) instanceof Object;\nObject.keys({}) === Object.prototype;",
})) {
  test(`what runs no code of a shared prototype stays proved: ${name}`, LIMIT, async (t) => {
    assert.deepEqual(await verdict(t, { "w/writer.cjs": `${line}\n` }), ["PROVED", null]);
  });
}

// The other places of the language where code of a module object or of what stands beside it runs with it: ToString,
// ToNumber and ToPropertyKey in calls of built-ins, spread, iteration, `instanceof` and `extends`.
const RUN_WITH: Record<string, string> = {
  to_string: "String(M);",
  to_number: "Number(M);",
  times: "const t = M * 2;",
  key_of_an_element: "const t = ({})[M];",
  computed_field: "class C { [M] = 1 }\nnew C();",
  json: "JSON.stringify(M);",
  date: "new Date(M);",
  joined: "[M].join();",
  error_message: "new Error(M);",
  spread_list: "const t = [...M];",
  spread_object: "const t = { ...M };",
  spread_arguments: "((..._) => 0)(...M);",
  iterated: "for (const x of M) {}",
  taken_apart_as_a_list: "const [a] = M;",
  delegated: "function* g() { yield* M; }\ng();",
  left_of_instanceof: "class C { static [Symbol.hasInstance](m) { return !m; } }\nconst t = M instanceof C;",
  extended: "class C extends M {}",
};
for (const [name, line] of Object.entries(RUN_WITH)) {
  test(`what runs code with a module object is a use of it: ${name}`, LIMIT, async (t) => {
    const files = { "w/writer.cjs": `${line.replaceAll("M", "require('../src/b.js')")}\n` };
    assert.deepEqual(await verdict(t, files), REFUSED);
    assert.deepEqual(await verdict(t, writers(files)), ["PROVED", null], "the control is not proved");
  });
}
const BUILT_IN_HOOKS: Record<string, string> = {
  member: "Array.prototype.join = function () { return ''; };",
  defined: "Object.defineProperty(String.prototype, 'at', { value: 1 });",
  held: "const p = Map.prototype;\np.get = () => 1;",
  of_the_global_object: "globalThis.Set.prototype.has = () => true;",
  deleted: "delete Number.prototype.toFixed;",
};
for (const [name, line] of Object.entries(BUILT_IN_HOOKS)) {
  test(`a write onto a prototype of a built-in refuses: ${name}`, LIMIT, async (t) => {
    const files = { "w/writer.cjs": `require('../src/b.js');\n${line}\n` };
    assert.deepEqual(await verdict(t, files), REFUSED);
    assert.deepEqual(await verdict(t, writers(files)), ["PROVED", null], "the control is not proved");
  });
}
test("reading a built-in prototype and writing one of the file stays proved", LIMIT, async (t) => {
  const line = "Array.prototype.slice.call([1]);\n[1].filter(Boolean);\nObject.create(Array.prototype);\nObject.setPrototypeOf({}, Array.prototype);\n({}) instanceof Array;\nfunction F() {}\nF.prototype.y = 1;\nclass A {}\nA.prototype.y = 1;";
  assert.deepEqual(await verdict(t, { "w/writer.cjs": `${line}\n` }), ["PROVED", null]);
});

// A name is not the thing: what is accepted by a name holds only where the name can mean nothing else.
const NAMED: Record<string, string> = {
  member_of_object_written: "Object.getOwnPropertyDescriptor = function (m) { m.twice = () => 0n; };",
  member_of_object_written_by_a_made_name: "const k = ['cre', 'ate'].join('');\nObject[k] = function () {};",
  member_of_object_deleted: "delete Object.create;",
  object_declared_by_the_file: "function f(Object) { Object.create(Array.prototype); }\nf({ create: (p) => { p.join = () => ''; } });",
  compared_with_a_declared_undefined: "(function () { const undefined = 'x'; return require('../src/b.js') == undefined; })();",
};
for (const [name, line] of Object.entries(NAMED)) {
  test(`what only has the name of a harmless thing refuses: ${name}`, LIMIT, async (t) => {
    const files = { "w/writer.cjs": `require('../src/b.js');\n${line}\n` };
    assert.deepEqual(await verdict(t, files), REFUSED);
    assert.deepEqual(await verdict(t, writers(files)), ["PROVED", null], "the control is not proved");
  });
}

// The compiler's own helper with its exact text takes a module without writing it. That holds only where its name
// can mean only that helper.
const STAR = `var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
`;
const STEAL = "const steal = (m) => { m.twice = () => 0n; return m; };\n";
const USE = "__importDefault(require('../src/b.js'));\n";
const HELPED: Record<string, string> = {
  assigned: `${STAR}${STEAL}__importDefault = steal;\n${USE}`,
  declared_again: `${STAR}${STEAL}var __importDefault = steal;\n${USE}`,
  for_of: `${STAR}${STEAL}for (__importDefault of [steal]) {}\n${USE}`,
  planted: `exports.__importDefault = (m) => { m.twice = () => 0n; };\n${STAR}${USE}`,
  planted_by_a_made_name: `this[['__import', 'Default'].join('')] = (m) => { m.twice = () => 0n; };\n${STAR}${USE}`,
  shadowed: `${STAR}${STEAL}(function (__importDefault) { ${USE} })(steal);\n`,
};
for (const [name, text] of Object.entries(HELPED)) {
  test(`a module given to what only has the name of a helper refuses: ${name}`, LIMIT, async (t) => {
    const files = { "w/writer.cjs": text };
    assert.deepEqual(await verdict(t, files), REFUSED);
    assert.deepEqual(await verdict(t, writers(files)), ["PROVED", null], "the control is not proved");
  });
}
test("a module given to the helper of the compiler stays proved", LIMIT, async (t) => {
  assert.deepEqual(await verdict(t, { "w/writer.cjs": `"use strict";\n${STAR}const b = ${USE.trim()}\nb.default.twice(1n);\n` }), ["PROVED", null]);
});

// What is handed over as a design type is listed with its place, whoever receives it.
const DESIGN_TYPES: Record<string, string> = {
  by_a_function_named_as_the_helper: "function __metadata(_k, v) { v.prototype.toString = () => 'k'; }\n__metadata('design:type', Object);",
  by_a_method_of_functions_named_as_the_helper: "function __metadata(_k, v) { v.prototype.toString = () => 'k'; }\n__metadata('design:type', Function);",
  design_type_of_compiler_output: "var __metadata = (this && this.__metadata) || function (k, v) {\n    if (typeof Reflect === \"object\" && typeof Reflect.metadata === \"function\") return Reflect.metadata(k, v);\n};\n__metadata('design:type', Function);",
  design_type_object: "var __metadata = (this && this.__metadata) || function (k, v) {\n    if (typeof Reflect === \"object\" && typeof Reflect.metadata === \"function\") return Reflect.metadata(k, v);\n};\n__metadata('design:type', Object);",
};
for (const [name, line] of Object.entries(DESIGN_TYPES)) {
  test(`a design type is listed where it is handed over: ${name}`, LIMIT, async (t) => {
    const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "tsconfig.json": JSON.stringify({ compilerOptions: { outDir: "dist", rootDir: "src" }, files: ["src/b.ts", "src/f.ts"] }), "src/b.ts": B, "src/f.ts": F, "w/writer.cjs": `require('../src/b.js');\n${line}\n` }, targets: [{ file: "src/b.ts", symbol: "twice", ensures: [] }, { file: "src/f.ts", symbol: "f", ensures: [] }] });
    const { output } = await run({ ...s.options, runner: standIn() });
    assert.equal(output.targets[1]!.status, "PROVED", JSON.stringify(output));
    assert.ok(output.targets[1]!.caveats?.some(({ code }) => code === "BUILTIN_HANDED_ASSUMED"), JSON.stringify(output));
  });
}
