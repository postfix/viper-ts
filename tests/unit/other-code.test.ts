// Code that the program starts, and code that a package hands out: neither is searched.
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateReceipt } from "../../src/evidence/receipt.ts";
import { run, setup, standIn } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const B = "export function twice(x: bigint): bigint { return x + x; }\n";
const F = "import './w.cjs';\nimport { twice } from './b.js';\nexport function f(): bigint { return twice(2n); }\n";
const STARTED: Record<string, string> = {
  worker_text: `const { Worker } = require("node:worker_threads"); new Worker("x = 1", { eval: true });`,
  worker_file: `const { Worker } = require("node:worker_threads"); new Worker(__dirname + "/x.data");`,
  child_text: `const { execFileSync } = require("node:child_process"); execFileSync(process.execPath, ["-e", "1"]);`,
  child_file: `const { fork } = require("node:child_process"); fork(__dirname + "/x.data");`,
  cluster: `const cluster = require("node:cluster"); cluster.fork();`,
};
for (const [name, source] of Object.entries(STARTED)) {
  test(`a file that can start other code is refused for a proof that rests on a module or a built-in: ${name}`, LIMIT, async (t) => {
    for (const [f, ensures] of [[F, "result === 4n"], ["import './w.cjs';\nexport function f(): number { return Math.abs(-4); }\n", "result === 4"]] as const) {
      const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "src/b.ts": B, "src/f.ts": f, "src/w.cjs": `${source}\n` },
        targets: [{ file: "src/f.ts", symbol: "f", ensures: [ensures] }, { file: "src/b.ts", symbol: "twice", ensures: ["result === x + x"] }] });
      const { output } = await run({ ...s.options, runner: standIn() });
      assert.equal(output.targets[0]!.status, "UNSUPPORTED", JSON.stringify(output));
    }
  });
}

// A package is not searched: what it hands out and does with what it is given is that assumption.
test("a proof beside a package says that packages are not searched", LIMIT, async (t) => {
  const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "node_modules/pkg/package.json": '{"name":"pkg","version":"1.0.0","main":"index.js"}', "node_modules/pkg/index.js": "module.exports = require;\n", "node_modules/pkg/index.d.ts": "declare const all: any;\nexport = all;\n",
    "src/f.ts": "import './w.cjs';\nexport function f(): number { return Math.abs(-4); }\n", "src/w.cjs": `const load = require("pkg"); load("node:path");\n` }, targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  assert.equal(output.targets[0]!.status, "PROVED", JSON.stringify(output));
  assert.match(receipt!.targets[0]!.claim!.assumptions.find(({ id }) => id === "search.not-searched")!.text, /folders named node_modules/);
});

// The assumption is said in words, and the printed result names it with the number of packages that the program uses.
test("a proof beside packages prints how many are trusted", LIMIT, async (t) => {
  const dep = (name: string) => ({ [`node_modules/${name}/package.json`]: `{"name":"${name}","version":"1.0.0","main":"index.js","types":"index.d.ts"}`,
    [`node_modules/${name}/index.js`]: "module.exports = 1;\n", [`node_modules/${name}/index.d.ts`]: "declare const all: any;\nexport = all;\n" });
  const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', ...dep("pkg"), ...dep("@s/more"), ...dep("typed"), "node_modules/pkg/sub.js": "", "node_modules/pkg/sub.d.ts": "export {};\n", "node_modules/@s/more/deep.js": "", "node_modules/@s/more/deep.d.ts": "export {};\n", "src/g.ts": "export const g = 1;\n",
    "src/f.ts": "import './w.cjs';\nimport './g.js';\nimport type T from 'typed';\nexport function f(): number { return Math.abs(-4); }\n",
    "src/w.cjs": `require("pkg"); require("@s/more/deep"); require("pkg/sub"); require("node:path"); import("./g.js");\n` },
    targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  assert.equal(output.targets[0]!.status, "PROVED", JSON.stringify(output));
  assert.equal(validateReceipt(receipt), null);
  const claim = receipt!.targets[0]!.claim!;
  assert.deepEqual(claim.packages, ["@s/more", "pkg"]);
  assert.match(claim.assumptions.find(({ id }) => id === "search.not-searched")!.text,
    /Packages in node_modules are not searched; what they do, and what they hand to the program, such as a function that loads or runs code, is assumed to leave the built-ins and this module alone/);
  assert.equal(output.targets[0]!.assumed, "search.not-searched, 2 packages in node_modules: what they do, and what they hand to the program, is assumed to leave the built-ins and this module alone");
  assert.equal(output.targets[0]!.caveats, undefined);
});

test("a proof beside no package prints no such line", LIMIT, async (t) => {
  const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "src/f.ts": "import './w.cjs';\nexport function f(): number { return Math.abs(-4); }\n", "src/w.cjs": `require("node:path");\n` },
    targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  assert.equal(output.targets[0]!.status, "PROVED", JSON.stringify(output));
  assert.equal(output.targets[0]!.assumed, undefined);
  assert.equal(receipt!.targets[0]!.claim!.packages, undefined);
});
