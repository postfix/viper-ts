// What `npm pack` puts into the package. It reads dist/, which `npm run build` writes before the tests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HANG_MS } from "./helpers/hang.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("the package has the three files that replay runs in the container, the command and no corpus", { timeout: HANG_MS }, () => {
  const [packed] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" }));
  const files: string[] = packed.files.map(({ path }: { path: string }) => path);
  for (const name of ["dist/cli.js", "dist/evidence/harness.mjs", "dist/evidence/harness-worker.mjs", "dist/evidence/hooks.mjs"]) {
    assert.ok(files.includes(name), name);
  }
  assert.deepEqual(files.filter((path) => /^(corpus|tests|src|runner)\//.test(path)), []);
});
