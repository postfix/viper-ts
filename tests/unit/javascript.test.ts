// The searches that a proof relies on cover the JavaScript of the project, loaded by the compiler or not.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

test("a bundle whose search read JavaScript repeats", LIMIT, async (t) => {
  const s = setup(t, {
    files: { "package.json": JSON.stringify({ type: "module" }), "src/f.ts": MAX, "src/helper.js": "export const one = 1;\n", "tools/x.cjs": "module.exports = 1;\n" },
    targets: [target],
  });
  const first = await run({ ...s.options, runner: standIn() });
  assert.equal(first.output.status, "PROVED", JSON.stringify(first.output));
  const again = await reproduce({ bundle: s.options.out, lockPath: s.options.lockPath, host: s.options.host,
    workDir: s.options.workDir, configPath: s.options.configPath, compiler: s.options.compiler, runner: standIn() });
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
