// Receipts that `verify` writes for true programs, with every gate open and no prover: the receipt check, which
// the bundle writer runs, must refuse none of them. A refused one ends the whole run with INTERNAL_ERROR.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateReceipt } from "../../src/evidence/receipt.ts";
import { readBundle } from "../../src/evidence/bundle.ts";
import { verify } from "../../src/verify.ts";
import { createWorkspace } from "../corpus/harness.ts";
import { standIn, standInTools } from "./helpers/front.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";
import { HANG_MS } from "./helpers/hang.ts";

const workspace = createWorkspace(fileURLToPath(new URL("../../", import.meta.url)));
after(() => workspace.remove());
const tools = standInTools(mkdtempSync(join(workspace.dir, "tools-")));

const big = (name: string, body: string) => `export function ${name}(x: bigint): bigint { ${body} }`;
const G = big("g", "return x;");
const same = (result: string, body: string) =>
  `export function g(x: bigint): ${result} { ${body} }\nexport function f(x: bigint): ${result} { return g(x); }`;

// Each with the targets that it names, all of them in src.ts.
const PROGRAMS: Record<string, { files: Record<string, string>; targets: string[] }> = {
  "a call through an import of the same file": {
    files: { "src.ts": `import { g as h } from './src.js';\n${G}\n${big("f", "return h(x);")}` }, targets: ["g", "f"],
  },
  "a call through a file that exports the function of this file again": {
    files: {
      "src.ts": `import { k } from './b.js';\n${G}\n${big("f", "return k(x);")}`, "b.ts": "export { g as k } from './src.js';\n",
    },
    targets: ["g", "f"],
  },
  "a call under another name that the file itself exports": {
    files: { "src.ts": `import { k } from './src.js';\n${G}\nexport { g as k };\n${big("f", "return k(x);")}` }, targets: ["g", "f"],
  },
  "a result that is a string or null, from another function": {
    files: { "src.ts": same("string | null", "return x > 0n ? 'a' : null;") }, targets: ["g", "f"],
  },
  "a result that is a number or null, and only null": {
    files: { "src.ts": "export function f(x: bigint): number | null { return null; }" }, targets: ["f"],
  },
  "a result that is a boolean or undefined, from another function": {
    files: { "src.ts": same("boolean | undefined", "return x > 0n ? true : undefined;") }, targets: ["g", "f"],
  },
  "a result that is a bigint or null, from another function": {
    files: { "src.ts": same("bigint | null", "return null;") }, targets: ["g", "f"],
  },
  "locals that are null, of two base types": {
    files: { "src.ts": big("f", "let a: number | null = null; let b: string | null = null; return a === null && b === null ? x : 0n;") },
    targets: ["f"],
  },
  "a string that one call gives to the next": {
    files: {
      "src.ts": "export function g(x: bigint): string { return 'a'; }\n" +
        "export function h(s: string): bigint { return 1n; }\n" + big("f", "return h(g(x));"),
    },
    targets: ["g", "h", "f"],
  },
};

for (const [name, { files, targets }] of Object.entries(PROGRAMS)) {
  test(`verify writes the receipt of ${name}`, { timeout: HANG_MS }, async () => {
    const project = mkdtempSync(join(workspace.dir, "project-"));
    const out = join(mkdtempSync(join(workspace.dir, "out-")), "bundle");
    const write = (file: string, text: string) => writeFileSync(join(project, file), text);
    for (const [file, text] of Object.entries(files)) write(file, text);
    write("tsconfig.json", JSON.stringify({
      compilerOptions: { strict: true, target: "ES2022", module: "esnext", moduleResolution: "bundler" }, files: ["src.ts"],
    }));
    write("contracts.json", JSON.stringify({ schemaVersion: 1,
      targets: targets.map((symbol) => ({ file: "src.ts", symbol, requires: [], ensures: [], effects: [], invariants: [] })) }));
    const { output } = await verify({
      ...tools, projectFile: join(project, "tsconfig.json"), contracts: join(project, "contracts.json"), out, host: {},
      timeoutMs: 600_000, openCapabilities: ALL_CAPABILITIES, runner: standIn,
    });
    assert.deepEqual(output.targets.map(({ symbol, status, reasonCode }) => `${symbol} ${status} ${reasonCode}`),
      targets.map((symbol) => `${symbol} PROVED null`), JSON.stringify(output));
    assert.equal(validateReceipt((await readBundle(out)).receipt), null);
  });
}
