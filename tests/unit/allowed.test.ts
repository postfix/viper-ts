// The allow lists: every name and module that the pinned Node has is judged, and every way in that is on none of
// them refuses a target that takes something from another file.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { test, type TestContext } from "node:test";
import { HARMLESS_BUILTINS, HARMLESS_GLOBALS, LIMITED_BUILTINS, REFUSED_BUILTINS, RESTRICTED_GLOBALS } from "../../src/frontend/allowed.ts";
import { run, setup, standIn } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const B = "export function twice(x: bigint): bigint { return x + x; }\n";
const F = 'import { twice } from "./b.js";\nexport function f(): bigint { return twice(2n); }\n';

async function verdict(t: TestContext, files: Record<string, string>) {
  const s = setup(t, {
    files: { "package.json": '{"type":"commonjs"}', "tsconfig.json": JSON.stringify({ compilerOptions: { outDir: "dist", rootDir: "src" }, files: ["src/b.ts", "src/f.ts"] }), "src/b.ts": B, "src/f.ts": F, ...files },
    targets: [{ file: "src/b.ts", symbol: "twice", ensures: [] }, { file: "src/f.ts", symbol: "f", ensures: [] }],
  });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  return { ...output.targets[1]!, claim: receipt?.targets[1]?.claim };
}

test("every global name of a script in this Node is judged", (t) => {
  const s = setup(t, { files: {}, targets: [] });
  const script = s.at("names.cjs");
  writeFileSync(script, "console.log(JSON.stringify(Object.getOwnPropertyNames(globalThis)))");
  const all: string[] = JSON.parse(execFileSync(process.execPath, [script]).toString());
  assert.deepEqual(all.filter((name) => !(name in HARMLESS_GLOBALS) && !RESTRICTED_GLOBALS.has(name)), []);
  assert.deepEqual(Object.keys(HARMLESS_GLOBALS).filter((name) => RESTRICTED_GLOBALS.has(name)), []);
});

test("every module of this Node is judged", () => {
  const judged = (name: string) => [name in HARMLESS_BUILTINS, name in LIMITED_BUILTINS, REFUSED_BUILTINS.has(name)].filter(Boolean).length;
  assert.deepEqual(builtinModules.filter((name) => !name.startsWith("_") && judged(name) !== 1), []);
});

const WRITE = ".twice = () => 0n;\n";
const PATH = "require.resolve('../src/b.js')";
const EXPRESSIONS: Record<string, string> = {
  main_module_made: `process[['main', 'Module'].join('')].require(${PATH})`,
  main_module_reflect: `Reflect.get(process, 'mainModule').require(${PATH})`,
  process_alias: `((p) => p[['main', 'Module'].join('')])(process).require(${PATH})`,
  process_global: `globalThis.process[['main', 'Module'].join('')].require(${PATH})`,
  process_required: `require('node:process')[['main', 'Module'].join('')].require(${PATH})`,
  the_global_object_reflected: `Reflect.get(globalThis, 'pro' + 'cess').mainModule.require(${PATH})`,
  a_constructor_of_an_arrow: "(() => 0).constructor('return process')()",
  a_constructor_of_a_constructor: "[].constructor.constructor('return process')()",
  a_constructor_of_an_async_function: "Object.getPrototypeOf(async function () {}).constructor('return process')",
  a_constructor_of_a_stream: "process.stdout.constructor.constructor('return process')()",
  a_constructor_reflected: "Reflect.get(() => 0, 'constructor')('return process')()",
  a_constructor_described: "Object.getOwnPropertyDescriptor(Function.prototype, 'constructor').value('return process')()",
  a_constructor_by_a_made_key: "(() => 0)[['construc', 'tor'].join('')]('return process')()",
  a_constructor_taken_apart: "(() => { const { constructor: F } = () => 0; return F('return process')(); })()",
};
Object.assign(EXPRESSIONS, {
  the_module_require: `module.require('node:process')[['main', 'Module'].join('')].require(${PATH})`,
  a_constructor_by_a_template: "[][`con${'structor'}`][`con${'structor'}`]('return process')()",
  a_constructor_among_descriptors: "Object.getOwnPropertyDescriptors(Object.getPrototypeOf(() => 0))[['construc', 'tor'].join('')].value('return process')()",
  a_constructor_taken_by_a_computed_name: "(() => { const { [['construc', 'tor'].join('')]: F } = () => 0; return F('return process')(); })()",
});
const SCRIPTS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(EXPRESSIONS).map(([name, get]) => [name, `const M = ${get};\nM${WRITE}`])),
  a_free_function_this: "function g() { return this; }\ng().process.mainModule;\n",
  call_sites: "Error.prepareStackTrace = (e, sites) => sites;\n",
  a_module_of_node_that_is_not_listed: "const vm = require('node:vm');\n",
  a_channel_of_the_loader: "require('node:diagnostics_channel');\n",
  a_hook_of_all_resources: "const { createHook } = require('node:async_hooks');\n",
  a_name_that_no_list_has: "somethingNew.open();\n",
  web_assembly: "WebAssembly.compile;\nconst w = WebAssembly;\n",
};
Object.assign(EXPRESSIONS, {
  a_constructor_by_a_counter_given_a_name: "(() => { let i = 0; i = JSON.parse('\"constructor\"'); return ([] as any)[i][i]('return process')(); })()",
  a_constructor_by_a_key_typed_number: "(() => { const k: number = JSON.parse('\"constructor\"'); return ([] as any)[k][k]('return process')(); })()",
});
Object.assign(SCRIPTS, {
  the_result_of_on: "const p = process.on('x', () => 0);\n",
  error_under_another_name: "const E = Error;\n",
  error_by_a_made_key: "Error[['prepare', 'StackTrace'].join('')] = () => 0;\n",
  error_defined_on: "Object.defineProperty(Error, 'prepare' + 'StackTrace', { value: () => 0 });\n",
  error_as_a_prototype: "class E extends TypeError {}\nconst held = Object.getPrototypeOf(E);\n",
  error_by_the_global_object: "const E = globalThis.Error;\n",
  an_engine_of_crypto: "const { setEngine } = require('node:crypto');\n",
  hooks_of_resources: "const { AsyncLocalStorage } = require('node:async_hooks');\n",
});
const BY_A_RUN_TIME_NAME = new Set(["a_constructor_by_a_made_key", "a_constructor_by_a_template", "a_constructor_among_descriptors",
  "a_constructor_taken_by_a_computed_name", "error_as_a_prototype"]);
for (const [name, text] of Object.entries(SCRIPTS)) {
  if (BY_A_RUN_TIME_NAME.has(name)) {
    // The way in is by a name that only the run knows: the claim says so at its line.
    test(`a way in by a run-time name is listed: ${name}`, LIMIT, async (t) => {
      const found = await verdict(t, { "w/writer.cjs": text });
      assert.equal(found.status, "PROVED");
      assert.ok(found.claim!.assumptions.some((one) => one.id === "outside-computed-reads" && one.text.includes("w/writer.cjs:")), "the place is not listed");
    });
    continue;
  }
  test(`a way in that is on no list refuses: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { "w/writer.cjs": text });
    assert.deepEqual([found.status, found.reasonCode], ["UNSUPPORTED", "UNSUPPORTED_CALL"]);
    assert.equal((await verdict(t, { "w/writer.cjs": "" })).status, "PROVED", "the control is not proved");
  });
}

const HARMLESS: Record<string, string> = {
  process_by_its_listed_members: "const { env } = process;\nif (process.platform === 'linux' && typeof process !== 'undefined') process.stdout.write(String(env.A ?? process.argv[2]));\nprocess.on('exit', () => 0);\n",
  the_global_object_by_a_name: "globalThis.setTimeout(() => 0, 1);\nif (globalThis.process) globalThis.console.log(globalThis.process.env.A);\n",
  the_usual_uses_of_errors: "class E extends TypeError {}\nfunction f(e) { if (e instanceof Error) return e.message; throw new RangeError('x'); }\nprocess.on('exit', () => 0);\n",
  listed_modules: "const { join } = require('node:path');\nrequire('node:events');\njoin(__dirname, 'a');\n",
  the_name_of_a_constructor: "class A { static n = 1; m() { return this.constructor.n + this.constructor.name; } }\nif (({}).constructor === Object) new A().m();\n",
  members_of_process_imported: "const { exit, env } = require('node:process');\nif (env.A) exit(1);\n",
  a_flag_that_nothing_declares: "if (__DEV__) 1;\n",
  a_pattern_that_leaves_one_out: "const [, b] = [1, 2];\nb;\n",
  a_record_that_starts_empty: "const out = {};\nfor (const k of ['a']) { (out[k] = out[k] || []).push(1); }\n",
  a_member_named_by_a_symbol: "const o = {};\nconst m = o[Symbol.iterator];\n",
  keys_made_by_arithmetic: "const data = JSON.parse('[[1]]');\nconst $get = Symbol('get');\nfor (let i = 0; i < 1; i++) { const a = data[i]; const b = data[3 * i]; const c = data[data.length - 1]; const d = data[$get]; }\n",
  a_key_that_is_a_number: "const xs = [1, 2];\nfor (let i = 0; i < 2; i += 1) xs[i] = xs[i] + 1;\n",
};
for (const [name, text] of Object.entries(HARMLESS)) {
  test(`a listed way stays proved: ${name}`, LIMIT, async (t) => {
    const found = await verdict(t, { "w/writer.cjs": text });
    assert.deepEqual([found.status, found.diagnostics?.[0]?.message], ["PROVED", undefined]);
  });
}

test("a proof across files says what it assumes of the code that was not read", LIMIT, async (t) => {
  const found = await verdict(t, {});
  assert.match(found.claim!.assumptions.find(({ id }) => id === "external-code-leaves-exports")!.text, /^the files at run time are the files read/);
});
