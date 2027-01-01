// The searches that a proof relies on cover the JavaScript of the project, loaded by the compiler or not.
import assert from "node:assert/strict";
import { validateReceipt } from "../../src/evidence/receipt.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "node:test";
import { reproduce } from "../../src/reproduce.ts";
import { run, setup, standIn, type Target } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const MAX = "export function f(a: number, b: number): number { return Math.max(a, b); }\n";
const REPLACED = "Math.max = () => 0;\n";
const target: Target = { file: "src/f.ts", symbol: "f", ensures: [] };

async function judged(t: Parameters<typeof setup>[0], files: Record<string, string>, tsconfig = {}, targets = [target]) {
  const s = setup(t, {
    files: { "package.json": JSON.stringify({ type: "module" }), "tsconfig.json": JSON.stringify(tsconfig), "src/f.ts": MAX, ...files },
    targets,
  });
  return run({ ...s.options, runner: standIn() });
}

const allowJs = { compilerOptions: { allowJs: true, noEmit: true } };

describe("javascript", { concurrency: 4 }, () => {

for (const [name, files, tsconfig, at] of [
  ["polyfill.js with allowJs", { "src/polyfill.js": REPLACED }, allowJs, "src/polyfill.js:1"],
  ["polyfill.js without allowJs", { "src/polyfill.js": REPLACED }, {}, "src/polyfill.js:1"],
  ["a .cjs file outside include", { "setup/polyfill.cjs": `\n${REPLACED}` }, {}, "setup/polyfill.cjs:2"],
  ["a .mjs file in a build folder", { "dist/polyfill.mjs": REPLACED }, {}, "dist/polyfill.mjs:1"],
  ["a .jsx file", { "web/polyfill.jsx": REPLACED }, {}, "web/polyfill.jsx:1"],
] as const) {
  test(`Math that ${name} replaces is BUILTIN_MAY_CHANGE`, LIMIT, async (t) => {
    const { output, exitCode } = await judged(t, files, tsconfig);
    assert.deepEqual([exitCode, output.status, output.reasonCode], [2, "UNSUPPORTED", "BUILTIN_MAY_CHANGE"], JSON.stringify(output));
    assert.equal(output.targets[0]!.diagnostics![0]!.message, `Math may be changed at ${at}`);
  });
}

test("harmless JavaScript does not refuse the proof, and the claim has each searched file with its hash", LIMIT, async (t) => {
  const files = {
    "src/helper.js": "export const twice = (x) => x * 2;\n",
    "scripts/build.cjs": "const fs = require('node:fs');\nmodule.exports = function build(out) { fs.writeFileSync(out, String(Math.max(1, 2))); };\n",
    "node_modules/dep/index.js": REPLACED,
  };
  const { output, receipt } = await judged(t, files);
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  const { claim } = receipt!.targets[0]!;
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  assert.deepEqual(claim!.searchedFiles, [
    { path: "scripts/build.cjs", sha256: hash(files["scripts/build.cjs"]) },
    { path: "src/f.ts", sha256: hash(MAX) },
    { path: "src/helper.js", sha256: hash(files["src/helper.js"]) },
  ]);
  assert.match(claim!.assumptions.find((one) => one.id === "search.not-searched")!.text, /node_modules/);
});

// The JavaScript that the pinned compiler writes as CommonJS for a source that needs many of its helpers.
function compiled(source: string, options: object): string {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-emit-"));
  try {
    mkdirSync(join(folder, "src"));
    writeFileSync(join(folder, "src/a.ts"), source);
    writeFileSync(join(folder, "src/b.ts"), "export default 1;\nexport const two = 2;\n");
    writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({ compilerOptions: { module: "commonjs", outDir: "out", rootDir: "src", ...options }, include: ["src"] }));
    const tsc = fileURLToPath(new URL("../../node_modules/typescript/bin/tsc", import.meta.url));
    spawnSync(process.execPath, [tsc, "-p", folder], { encoding: "utf8" });
    return readdirSync(join(folder, "out")).sort().map((name) => readFileSync(join(folder, "out", name), "utf8")).join("\n");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const NEEDS_HELPERS = `import one from "./b";
import * as all from "./b";
export * from "./b";
function seen(..._: any[]): any {}
@seen
export class C extends Array<number> {
  #n = 1;
  @seen m(@seen x: number) { const { a, ...rest } = { a: x, b: this.#n }; return [rest, ...[one, all.two]]; }
}
export const later = async () => { await null; return { ...all }; };
`;

for (const [name, options] of [
  ["ES5 helpers", { target: "es2015", experimentalDecorators: true, emitDecoratorMetadata: true, esModuleInterop: true }],
  ["standard decorators", { target: "es2022", esModuleInterop: true }],
] as const) {
  test(`compiler output with ${name} in a build folder does not refuse the proof`, LIMIT, async (t) => {
    const output_ = compiled(NEEDS_HELPERS, options);
    assert.match(output_, /\(this && this\.__\w+\) \|\|/);
    const files: Record<string, string> = {};
    output_.split('"use strict";').slice(1).forEach((text, i) => { files[`dist/out${i}.js`] = `"use strict";${text}`; });
    // What the first file loads.
    files["dist/b.js"] = "exports.default = 1;\n";
    const { output } = await judged(t, files);
    assert.equal(output.status, "PROVED", JSON.stringify(output));
  });
}

// What a service and an entity of a NestJS or TypeORM project compile to: every kind of design type.
const DECORATED = `function Mark(..._: any[]): any { return () => {}; }
export class Repo { find(id: number): number { return id; } }
export interface Settings { name: string }
@Mark()
export class User {
  @Mark() id!: number;
  @Mark() born!: Date;
  @Mark() tags!: string[];
  @Mark() settings!: Settings;
  @Mark() run!: () => void;
}
@Mark()
export class Users {
  constructor(private readonly repo: Repo, @Mark("s") private readonly settings: Settings) {}
  @Mark() get(id: number): Promise<User> { return Promise.resolve(new User()); }
}
`;
// The design type hands `Function` and `Object` to whatever receives them: the helper, one that replaces it, or
// what `Reflect.metadata` is. The proof rests on that place, and says so.
for (const [name, source] of [["a service and an entity", DECORATED], ["every helper", NEEDS_HELPERS]] as const) {
  test(`compiler output with design types lists where they are handed over: ${name}`, LIMIT, async (t) => {
    const output_ = compiled(source, { target: "es2022", experimentalDecorators: true, emitDecoratorMetadata: true, esModuleInterop: true });
    const files: Record<string, string> = {};
    output_.split('"use strict";').slice(1).forEach((text, i) => { files[`dist/out${i}.js`] = `"use strict";${text}`; });
    files["dist/b.js"] = "exports.default = 1;\n";
    const lines = (files["dist/out0.js"]!).split("\n");
    const handed = lines.flatMap((line, i) => [...line.matchAll(/__metadata\("design:\w+", .*?\b(Function|Object)\b/g)].map(() => `dist/out0.js:${i + 1}`));
    assert.ok(handed.length > 0);
    const { output, receipt } = await judged(t, files);
    assert.equal(output.status, "PROVED", JSON.stringify(output));
    assert.equal(validateReceipt(receipt), null);
    assert.ok(output.targets[0]!.caveats?.some(({ code }) => code === "BUILTIN_HANDED_ASSUMED"), JSON.stringify(output));
    const entries = receipt!.targets[0]!.claim!.assumptions.filter(({ id }) => id === "outside-handed-builtins").map(({ text }) => text);
    for (const place of handed) assert.ok(entries.some((one) => one.endsWith(place)), `${place}: ${JSON.stringify(entries)}`);
    assert.ok(entries.every((one) => /^(Function|Object) is handed to other code here, which could run any code/.test(one)), JSON.stringify(entries));
  });
}

test("a file that only looks like compiler output is refused", LIMIT, async (t) => {
  const helper = "var __importDefault = (this && this.__importDefault) || function (mod) { return mod; };\n";
  for (const [body, at] of [
    ["Math.max = () => 0;\n", "dist/x.js:2"],
    ["this.Math.max = () => 0;\n", "dist/x.js:2"],
    ["this.__importDefault.Math = 1; (this && this.__importDefault).max = () => 0;\n", "dist/x.js:2"],
    ["var g = (this && this.__importDefault) || this; g.Math.max = () => 0;\n", "dist/x.js:2"],
    ['var __assign = (this && this["__assign"]) || {};\n', "dist/x.js:2"],
    ["var __assign = (this && this.__rest) || {};\n", "dist/x.js:2"],
  ] as const) {
    const { output } = await judged(t, { "dist/x.js": helper + body });
    assert.equal(output.targets[0]!.diagnostics?.[0]?.message, `Math may be changed at ${at}`, body);
  }
});

test("Math that a TypeScript file outside include replaces is BUILTIN_MAY_CHANGE", LIMIT, async (t) => {
  for (const file of ["scripts/polyfill.ts", "scripts/polyfill.mts", "scripts/polyfill.cts", "web/polyfill.tsx"]) {
    const { output } = await judged(t, { [file]: REPLACED, "types/x.d.ts": "declare const y: number;\n" }, { include: ["src"] });
    assert.equal(output.targets[0]!.diagnostics?.[0]?.message, `Math may be changed at ${file}:1`, JSON.stringify(output));
  }
});

test("a search that is too large refuses only the targets that rest on it", LIMIT, async (t) => {
  const big = `export const s = "${"x".repeat(64 * 1024 * 1024)}";\n`;
  const s = setup(t, {
    files: { "package.json": JSON.stringify({ type: "module" }), "src/f.ts": MAX, "src/g.ts": "export function g(a: bigint): bigint { return a; }\n", "dist/big.js": big },
    targets: [target, { file: "src/g.ts", symbol: "g", ensures: [] }],
  });
  const { output } = await run({ ...s.options, runner: standIn() });
  assert.deepEqual(output.targets.map(({ status, reasonCode }) => [status, reasonCode]),
    [["UNSUPPORTED", "BUILTIN_MAY_CHANGE"], ["PROVED", null]], JSON.stringify(output));
});

test("every claim that rests on a search names what was not searched, with nothing of it there", LIMIT, async (t) => {
  const sources = {
    "src/f.ts": "export const K = 1n;\nexport function f(a: number): number { return Math.abs(a); }\n" +
      "export function n(a: number): boolean { return Number.isNaN(a); }\nexport function o(a: number): boolean { return Object.is(a, a); }\n" +
      "export function k(): bigint { return K; }\n",
  };
  const { output, receipt } = await judged(t, sources, {}, ["f", "n", "o", "k"].map((symbol) => ({ file: "src/f.ts", symbol, ensures: [] })));
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  for (const { target: { symbol }, claim } of receipt!.targets) {
    const text = claim!.assumptions.find((one) => one.id === "search.not-searched")?.text ?? "";
    for (const part of ["node_modules", "links", "outside the project folder"]) assert.ok(text.includes(part), `${symbol}: ${part}`);
    assert.ok(claim!.searchedFiles!.length > 0, symbol);
  }
});

test("a bundle whose search read JavaScript repeats", LIMIT, async (t) => {
  const s = setup(t, {
    files: { "package.json": JSON.stringify({ type: "module" }), "src/f.ts": MAX, "src/helper.js": "export const one = 1;\n", "tools/x.cjs": "module.exports = 1;\n" },
    targets: [target],
  });
  const first = await run({ ...s.options, runner: standIn() });
  assert.equal(first.output.status, "PROVED", JSON.stringify(first.output));
  const again = await reproduce({ bundle: s.options.out, lockPath: s.options.lockPath, host: s.options.host,
    workDir: s.options.workDir, configPath: s.options.configPath, compiler: s.options.compiler, openCapabilities: s.options.openCapabilities, runner: standIn() });
  assert.deepEqual(again.output, { result: "match", differences: [] });
});

test("a target that relies on no search has no list, and a replaced Math does not concern it", LIMIT, async (t) => {
  const { output, receipt } = await judged(t, { "src/f.ts": "export function f(a: bigint): bigint { return a; }\n", "src/polyfill.js": REPLACED });
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  assert.equal("searchedFiles" in receipt!.targets[0]!.claim!, false);
});

test("a call that may come before a function value exists is CALL_MAY_BE_EARLY", LIMIT, async (t) => {
  const { output } = await judged(t, {
    "src/a.ts": "import type {} from './e.js';\nimport { g } from './g.js';\nexport function f(): bigint { return g(); }\n",
    "src/g.ts": "export const g = (): bigint => 5n;\n",
    "src/e.ts": "import { f } from './a.js';\nimport './d.js';\nf();\n",
    "src/d.ts": "import './e.js';\n",
  }, {}, [{ file: "src/a.ts", symbol: "f", ensures: [] }, { file: "src/g.ts", symbol: "g", ensures: [] }]);
  assert.deepEqual([output.targets[0]!.status, output.targets[0]!.reasonCode], ["UNSUPPORTED", "CALL_MAY_BE_EARLY"], JSON.stringify(output));
});

});
