// `require`, `module` and `createRequire` taken as values: whoever gets one can load and run any code, so the proof
// rests on that place and lists it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { run, setup, standIn } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const VM = `.runInThisContext("Math.abs = () => 0")`;

async function proved(t: Parameters<typeof setup>[0], source: string) {
  const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "src/f.ts": "import './w.cjs';\nexport function g(n: number): number { return Math.abs(n); }\n", "src/w.cjs": `${source}\n` },
    targets: [{ file: "src/f.ts", symbol: "g", ensures: ["result >= 0"] }] });
  return run({ ...s.options, runner: standIn() });
}

// Whether the program really changes `Math` under Node.
function changes(source: string): boolean {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-loader-"));
  try {
    writeFileSync(join(folder, "w.cjs"), `${source}\n`);
    writeFileSync(join(folder, "main.cjs"), "require('./w.cjs'); process.stdout.write(String(Math.abs(-3)));\n");
    return spawnSync(process.execPath, ["main.cjs"], { cwd: folder, encoding: "utf8" }).stdout === "0";
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// Each takes the value away from where the search follows it.
const HANDED: Record<string, [string, string]> = {
  held: ["require", `const r = require; r("node:vm")${VM};`],
  passed: ["require", `((r) => r("node:vm")${VM})(require);`],
  returned: ["require", `const give = () => require; give()("node:vm")${VM};`],
  record: ["require", `const box = { r: require }; box.r("node:vm")${VM};`],
  shorthand: ["require", `const box = { require }; box.require("node:vm")${VM};`],
  bound: ["require", `require.bind(null)("node:vm")${VM};`],
  called_by_call: ["require", `require.call(null, "node:vm")${VM};`],
  chosen: ["require", `(0 || require)("node:vm")${VM};`],
  module_held: ["module", `const m = module; m.require("node:vm")${VM};`],
  module_require_held: ["require", `const r = module.require; r.call(module, "node:vm")${VM};`],
  module_taken_apart: ["module", `const { require: r } = module; r.call(null, "node:vm")${VM};`],
  main_module_held: ["module", `const m = require.main; m.require("node:vm")${VM};`],
  made_by_a_renamed_maker: ["require", `const { createRequire: cr } = require("node:module"); cr(__filename)("node:vm")${VM};`],
  maker_held: ["createRequire", `const m = require("node:module"); const cr = m.createRequire; cr(__filename)("node:vm")${VM};`],
  made_and_held: ["require", `const { createRequire } = require("node:module"); const a = createRequire(__filename); const b = a; b("node:vm")${VM};`],
  top_arguments: ["require", `arguments[1]("node:vm")${VM};`],
  top_arguments_held: ["require", `const a = arguments; a[1]("node:vm")${VM};`],
  main_of_a_held_process: ["module", `const p = process; const m = p.mainModule; m.require("node:vm")${VM};`],
  main_taken_apart: ["module", `const { mainModule: m } = process; m.require("node:vm")${VM};`],
  computed_member: ["module", `module["req" + "uire"]("node:vm")${VM};`],
  parent: ["module", `const up = module.parent; up.require("node:vm")${VM};`],
};
for (const [name, [value, source]] of Object.entries(HANDED)) {
  test(`a loader taken as a value is listed or refused: ${name}`, LIMIT, async (t) => {
    assert.ok(changes(source), "the program does not change Math");
    const { output, receipt } = await proved(t, source);
    const one = output.targets[0]!;
    if (one.status !== "PROVED") return;
    assert.ok(one.caveats?.some(({ code }) => code === "BUILTIN_TAKEN_ASSUMED"), JSON.stringify(output));
    const entries = receipt!.targets[0]!.claim!.assumptions.filter(({ id }) => id === "outside-taken-builtins").map(({ text }) => text);
    assert.ok(entries.some((text) => text.startsWith(`${value} is taken as a value here: every use of it`) && text.endsWith("src/w.cjs:1")), JSON.stringify(entries));
  });
}

const PLAIN: Record<string, string> = {
  calls: `const fs = require("node:fs"); module.require("node:path"); exports.x = fs;`,
  exports: `if (typeof module === "object" && module.exports) { module.exports = { at: module.filename, id: module.id }; }`,
  main: `if (require.main === module) { exports.x = require.resolve("node:fs"); }`,
  made: `const { createRequire } = require("node:module"); const load = createRequire(__filename); load("node:fs");`,
  inner_arguments: `function f() { return arguments[0]; } f(1);`,
  own_names: `function f(require, module) { return [require, module]; } f(1, 2);`,
};
for (const [name, source] of Object.entries(PLAIN)) {
  test(`an ordinary use of a loader adds no mark: ${name}`, LIMIT, async (t) => {
    const { output } = await proved(t, source);
    assert.equal(output.targets[0]!.status, "PROVED", JSON.stringify(output));
    assert.equal(output.targets[0]!.caveats?.some(({ code }) => code === "BUILTIN_TAKEN_ASSUMED") ?? false, false, JSON.stringify(output));
  });
}

// A declaration without JavaScript makes no `require` of the program's own.
test("a loader declared as a function without a body is still the loader of the run", LIMIT, async (t) => {
  const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "src/f.ts": "import './w.js';\nexport function g(n: number): number { return Math.abs(n); }\n", "src/w.ts": `declare function require(id: string): any;\nconst r = require; r("node:vm")${VM};\nexport {};\n` },
    targets: [{ file: "src/f.ts", symbol: "g", ensures: ["result >= 0"] }] });
  const { output } = await run({ ...s.options, runner: standIn() });
  const one = output.targets[0]!;
  assert.ok(one.status !== "PROVED" || one.caveats?.some(({ code }) => code === "BUILTIN_TAKEN_ASSUMED"), JSON.stringify(output));
});

// A browser runs a text given to a timer, so a timer that gets away is listed; a call is judged where it stands.
const TIMED: Record<string, [string, string]> = {
  held: ["setTimeout", `const later = setTimeout; later("Math.abs = () => 0", 0);`],
  passed: ["setInterval", `((later) => later("Math.abs = () => 0", 0))(setInterval);`],
  member: ["setTimeout", `const later = window.setTimeout; later("Math.abs = () => 0", 0);`],
  bound: ["setTimeout", `setTimeout.call(null, "Math.abs = () => 0", 0);`],
};
for (const [name, [value, source]] of Object.entries(TIMED)) {
  test(`a timer taken as a value is listed or refused: ${name}`, LIMIT, async (t) => {
    const { output, receipt } = await proved(t, source);
    if (output.targets[0]!.status !== "PROVED") return;
    const entries = receipt!.targets[0]!.claim!.assumptions.filter(({ id }) => id === "outside-taken-builtins").map(({ text }) => text);
    assert.ok(entries.some((text) => text.startsWith(`${value} is taken as a value here: every use of it`)), JSON.stringify(output));
  });
}

test("a timer that is called or tested adds no mark", LIMIT, async (t) => {
  const { output } = await proved(t, `if (typeof setTimeout === "function") { new Promise((done) => setTimeout(() => done(), 0)); } function setImmediate() {} const own = setImmediate;`);
  assert.equal(output.targets[0]!.status, "PROVED", JSON.stringify(output));
  assert.equal(output.targets[0]!.caveats?.some(({ code }) => code === "BUILTIN_TAKEN_ASSUMED") ?? false, false, JSON.stringify(output));
});

// A type can lie, so only a first argument that is written as a function frees a timer of an entry.
const ARGUMENTS: Record<string, [boolean, string]> = {
  arrow: [false, `setTimeout(() => {}, 0);`],
  expression: [false, `setInterval(function () {}, 1);`],
  declared: [false, `function tick() {} setTimeout(tick, 0);`],
  parameter: [true, `const go = (h) => setTimeout(h, 0); go(() => {});`],
  reassigned: [true, `function tick() {} tick = JSON.parse("0"); setTimeout(tick, 0);`],
  taken_apart: [true, `function tick() {} ({ tick } = JSON.parse("{}")); setTimeout(tick, 0);`],
  redeclared: [true, `var tick = JSON.parse("0"); function tick() {} setTimeout(tick, 0);`],
  variable: [true, `const tick = () => {}; setTimeout(tick, 0);`],
  member: [true, `const o = { tick() {} }; setTimeout(o.tick, 0);`],
  spread: [true, `setTimeout(...[() => {}, 0]);`],
  module: [true, `require("node:timers").setImmediate(() => {});`],
};
for (const [name, [listed, source]] of Object.entries(ARGUMENTS)) {
  test(`what a timer is given: ${name}`, LIMIT, async (t) => {
    const { output } = await proved(t, source);
    const one = output.targets[0]!;
    if (listed && one.status !== "PROVED") return;
    assert.equal(one.status, "PROVED", JSON.stringify(output));
    assert.equal(one.caveats?.some(({ code }) => code === "BUILTIN_TAKEN_ASSUMED") ?? false, listed, JSON.stringify(output));
  });
}
