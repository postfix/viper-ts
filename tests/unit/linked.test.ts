// What the search of the project does not reach refuses the targets that rest on the search: source files
// behind a link, and a replacement of an imported function through require().
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { symlinkSync } from "node:fs";
import { describe, test } from "node:test";
import { reproduce } from "../../src/reproduce.ts";
import { run, setup, standIn, type Target } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const MODULE = { "package.json": JSON.stringify({ type: "module" }) };
const MAX = "export function f(x: number): number { return Math.max(x, 1); }\n";
const PLAIN = "export function g(x: bigint): bigint { return x; }\n";
const PATCH = "Math.max = () => 0;\n";
const TARGETS = [{ file: "src/f.ts", symbol: "f", ensures: [] }, { file: "src/g.ts", symbol: "g", ensures: [] }];

function project(t: Parameters<typeof setup>[0], files: Record<string, string>, targets: Target[] = TARGETS) {
  // Only the targets are loaded, so the rest of the folder is what the search has to find.
  return setup(t, { files: { ...MODULE, "tsconfig.json": JSON.stringify({ files: ["src/f.ts", "src/g.ts"] }), "src/f.ts": MAX, "src/g.ts": PLAIN, ...files }, targets });
}

const judged = async (s: ReturnType<typeof setup>) => {
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  return { output, receipt: receipt!, found: output.targets.map((one) =>
    [one.symbol, one.reasonCode, one.diagnostics?.[0]?.message ?? null]) };
};

describe("linked", { concurrency: 4 }, () => {

for (const [name, link, target] of [
  ["a folder beside the project", "app/shared", "../beside"],
  ["a single file beside the project", "app/src/patch.ts", "../../beside/patch.ts"],
  ["a package folder", "app/vendor", "node_modules/dep"],
] as const) {
  test(`a link to ${name} refuses the targets that rest on the search`, LIMIT, async (t) => {
    const s = project(t, { "src/main.js": "import '../shared/patch.ts';\n", "node_modules/dep/patch.ts": PATCH });
    s.write("beside/patch.ts", PATCH);
    symlinkSync(target, s.at(link));
    const { found, output } = await judged(s);
    const written = link.slice("app/".length);
    assert.deepEqual(found, [["f", "BUILTIN_MAY_CHANGE", `Math may be changed, as ${written} is a link that leads to source files which are not searched`],
      ["g", null, null]], JSON.stringify(output));
    // The bundle keeps what the repeat cannot meet again.
    const { lockPath, host, workDir, configPath, out } = s.options;
    const repeat = await reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: s.options.openCapabilities, runner: standIn() });
    assert.deepEqual(repeat.output, { result: "match", differences: [] });
  });
}

test("links that lead to no source file, or to one that is searched by its own path, refuse nothing", LIMIT, async (t) => {
  const s = project(t, { "shared/helper.ts": "export const one = 1;\n" });
  s.write("beside/page.html", "<p></p>");
  symlinkSync("../shared", s.at("app/src/shared"));
  symlinkSync("../beside/page.html", s.at("app/page.html"));
  symlinkSync("nowhere", s.at("app/broken"));
  const { found } = await judged(s);
  assert.deepEqual(found, [["f", null, null], ["g", null, null]]);
});

// ---- require() ----

const B = "export function twice(x: bigint): bigint { return x + x; }\n";
const CALLER = "import { twice } from './b.js';\nexport function f(x: bigint): bigint { return twice(x); }\n";
const CALLED = [{ file: "src/b.ts", symbol: "twice", ensures: [] }, { file: "src/f.ts", symbol: "f", ensures: [] },
  { file: "src/g.ts", symbol: "g", ensures: [] }];

for (const [name, file, text] of [
  ["require().name =", "test/a.cjs", "require('../src/b.js').twice = () => 0n;\n"],
  ["a variable that holds require()", "test/a.cjs", "const b = require('../src/b');\nb.twice = () => 0n;\n"],
  ["import = require()", "test/a.cts", "import b = require('../src/b.js');\n(b as any).twice = () => 0n;\n"],
  ["Object.assign", "test/a.cjs", "Object.assign(require('../src/b.js'), { twice: () => 0n });\n"],
  ["Reflect.set", "test/a.cjs", "const b = require('../src/b.js');\nReflect.set(b, 'twice', () => 0n);\n"],
  ["a module that is not named by a literal", "test/a.cjs", "const which = '../src/b.js';\nrequire(which).twice = () => 0n;\n"],
] as const) {
  test(`an import is replaced through ${name}: its callers are refused, and the place is named`, LIMIT, async (t) => {
    // `import =` gives the namespace of the module, which cannot be written where it is surely an ES module.
    const format: Record<string, string> = name === "import = require()" ? { "package.json": '{"type":"commonjs"}' } : {};
    const { found, output } = await judged(project(t, { "src/b.ts": B, "src/f.ts": CALLER, [file]: text, ...format }, CALLED));
    const line = text.split("\n").findIndex((one) => /=\s*\(\)|assign|Reflect/.test(one)) + 1;
    assert.deepEqual(found.map(([symbol, code]) => [symbol, code]),
      [["twice", null], ["f", "UNSUPPORTED_CALL"], ["g", null]], JSON.stringify(output));
    assert.match(String(found[1]![2]), new RegExp(`${file}:${line} can replace what is imported`));
  });
}

test("require() of another module, or without a write, refuses nothing, and the claim lists the files", LIMIT, async (t) => {
  const other = "const b = require('../src/b.js');\nconst o = require('../src/other.js');\no.twice = () => 0n;\nb.twice(1n);\n";
  const { found, receipt } = await judged(project(t, { "src/b.ts": B, "src/f.ts": CALLER, "src/other.ts": B, "test/a.cjs": other }, CALLED));
  assert.deepEqual(found, [["twice", null, null], ["f", null, null], ["g", null, null]]);
  const listed = receipt.targets[1]!.claim!.searchedFiles!.map(({ path }) => path);
  assert.ok(listed.includes("test/a.cjs"), JSON.stringify(listed));
});

// ---- a function value that nothing calls ----

test("a function value lists its file, also when nothing is searched for it", LIMIT, async (t) => {
  const arrow = "export const f = (x: bigint): bigint => x;\n";
  const unnamed = "export default function g(x: bigint): bigint { return x; }\n";
  const { receipt, found } = await judged(project(t, { "src/f.ts": arrow, "src/g.ts": unnamed }));
  assert.deepEqual(found.map(([, code]) => code), [null, null]);
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  assert.deepEqual(receipt.targets.map(({ claim }) => claim!.searchedFiles),
    [[{ path: "src/f.ts", sha256: hash(arrow) }], [{ path: "src/g.ts", sha256: hash(unnamed) }]]);
});

});
