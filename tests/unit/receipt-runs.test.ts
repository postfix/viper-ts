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
  "a callee's nullable result that the caller only compares": {
    files: {
      "src.ts": "export function g(x: bigint): string | null { return x > 0n ? 'a' : null; }\n" +
        big("f", "return g(x) === null ? x : 0n;"),
    },
    targets: ["g", "f"],
  },
  "a record of the body with nullable fields that no input names": {
    files: {
      "src.ts": big("f", "const r: { a: string | null; b: number | undefined } = { a: null, b: undefined }; " +
        "return r.a === null && r.b === undefined ? x : 0n;"),
    },
    targets: ["f"],
  },
  "null and a value given to a parameter that may be null": {
    files: {
      "src.ts": "export function g(s: string | null): bigint { return s === null ? 1n : 2n; }\n" + big("f", "return g(null) + g('a') + x;"),
    },
    targets: ["g", "f"],
  },
  "a record parameter with a nullable field that goes to another function": {
    files: {
      "src.ts": "export interface R { a: string | null }\n" +
        "export function g(r: R): bigint { return r.a === null ? 1n : 2n; }\n" +
        "export function f(r: R): bigint { return g(r); }\n",
    },
    targets: ["g", "f"],
  },
  "locals that get a value on one path only": {
    files: {
      "src.ts": big("f", "let a: boolean | undefined = undefined; if (x > 0n) { a = true; } return a === undefined ? x : 0n;"),
    },
    targets: ["f"],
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
