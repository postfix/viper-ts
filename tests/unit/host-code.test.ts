// R-SEC-01 of the spec: what Viper-TS runs on the host evaluates no text as code, loads no module by a computed
// name and downloads nothing. The check reads the syntax trees that the pinned compiler gives.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { forbidden } from "./helpers/host-code.ts";

const SOURCES = fileURLToPath(new URL("../../src", import.meta.url));

test("no file of src evaluates text as code, loads a module by a computed name, or starts a program by itself", async () => {
  const files = readdirSync(SOURCES, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.m?[jt]s$/.test(file)).map((file) => join(SOURCES, file));
  assert.ok(files.length > 20);
  assert.deepEqual(await forbidden(SOURCES, files), []);
});

test("the listed ways to run a text as code, to load another module or to start a program are found", async (t: TestContext) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-host-code-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lines: [name: string, text: string][] = [
    ["indirect-eval.ts", 'export const a = () => (0, eval)("1");'],
    ["function.ts", 'export const a = () => Function("1")();'],
    ["kept-eval.ts", "export const a = eval;"],
    ["global.ts", 'export const a = () => globalThis["eval"]("1");'],
    ["computed-import.ts", "export const a = (name: string) => import(name);"],
    ["project-typescript.ts", 'export const a = (root: string) => import(`${root}/node_modules/typescript/lib/typescript.js`);'],
    ["curl.ts", 'import { execFileSync } from "node:child_process";\nexport const a = () => execFileSync("curl", []);'],
    ["from.ts", 'export { execFileSync } from "node:child_process";'],
    ["require.mjs", 'import { createRequire } from "node:module";\nexport const a = createRequire(import.meta.url);'],
    ["builtin.ts", 'export const a = () => process.getBuiltinModule("node:child_process");'],
    ["fetch.ts", 'export const a = () => fetch("https://example.invalid/");'],
    ["vm.ts", 'export * from "node:vm";'],
    ["path.ts", 'export * from "/tmp/other.ts";'],
  ];
  for (const [name, text] of lines) writeFileSync(join(dir, name), `${text}\n`);
  writeFileSync(join(dir, "fine.ts"), [
    'import type { ChildProcess } from "node:child_process";',
    'import { join } from "node:path";',
    'export const a = async (f: Function): Promise<ChildProcess | undefined> => (await import("./other.ts"), join(String(f)), undefined);',
    "// eval and require in a comment are no code.",
  ].join("\n"));
  const found = await forbidden(dir, [...lines.map(([name]) => join(dir, name)), join(dir, "fine.ts")]);
  assert.deepEqual([...new Set(found.map((one) => one.split(":")[0]))].sort(), lines.map(([name]) => name).sort(), found.join("\n"));
});
