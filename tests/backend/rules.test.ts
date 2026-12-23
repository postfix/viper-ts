import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runRunner } from "../../src/backend/runner.ts";
import { fixture, hostTools, temporaryFolder } from "./helpers/tools.ts";

const folder = temporaryFolder();

// Every contract in `rejected` must be false and every other one true.
async function prove(programPath: string, members: string[], rejected: string[]): Promise<void> {
  const got = await runRunner({ ...hostTools(), programPath, workDir: folder, timeoutMs: 600_000, usesNumber: false });
  assert.equal(got.outcome, "verification_failure", got.log.toString() + JSON.stringify(got.result?.errors));
  for (const member of members) assert.ok(got.result!.checkedMembers.includes(member), member);
  const failed = new Set(got.result!.errors.map((error) => `${error.member}: ${error.kind}`));
  assert.deepEqual([...failed].sort(), rejected.map((member) => `${member}: postcondition.violated`).sort());
}

const fixtures = ["bigint-division", "number-mapping", "alias-2", "alias-3", "alias-4", "alias-5", "alias-6", "alias-7"];
for (const name of fixtures) {
  test(`${name}: the true contract is accepted and the false one rejected`, async () => {
    await prove(fixture(`${name}.vpr`), ["good", "bad"], ["bad"]);
  });
}

const semantics = readFileSync(fileURLToPath(new URL("../../semantics/bigint.vpr", import.meta.url)), "utf8");
const functions = (text: string) => text.match(/^function [^]*?^}$/gm);

test("bigint-division.vpr has the functions of semantics/bigint.vpr", () => {
  assert.equal(functions(semantics)?.length, 2);
  assert.deepEqual(functions(readFileSync(fixture("bigint-division.vpr"), "utf8")), functions(semantics));
});

test("semantics/bigint.vpr divides as Node does", async () => {
  // All four sign combinations, with exact and inexact divisions.
  const claims = [-12n, -7n, -1n, 0n, 1n, 7n, 12n].flatMap((l) =>
    [-7n, -3n, -2n, -1n, 1n, 2n, 3n, 7n].flatMap((r) => [
      `ensures js_bigint_div(${l}, ${r}) == ${l / r}`,
      `ensures js_bigint_mod(${l}, ${r}) == ${l % r}`,
    ]));
  // One wrong result for each sign combination, to show that the claims can fail.
  const wrong = [[7n, 2n], [7n, -2n], [-7n, 2n], [-7n, -2n]].map(([l, r], n) =>
    `method bad${n}()\n  ensures js_bigint_div(${l}, ${r}) == ${l / r + 1n}\n{\n}\n`);
  const path = join(folder, "node-values.vpr");
  writeFileSync(path, `${semantics}\nmethod good()\n  ${claims.join("\n  ")}\n{\n}\n\n${wrong.join("\n")}`);
  const bad = wrong.map((_, n) => `bad${n}`);
  await prove(path, ["good", ...bad], bad);
});
