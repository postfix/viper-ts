import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hidingDirective } from "../../src/frontend/project.ts";
import { longFiles } from "./fixtures/directive/long.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { counting } from "./helpers/steps.ts";

// The expression that the search stands for. It takes quadratic time, so it judges short texts only.
const MEANT = /(?:^|\/\/|\/\*)[\s/*]*@ts-(ignore|expect-error|nocheck)/im;

test("the search for a hiding directive finds what its rule says", () => {
  const parts = ["\n", "\r", "\u2028", "\u2029", " ", "\t", "\u00a0", "/", "*", "a", "`", "@ts-ignore", "@TS-NoCheck", "@ts-expect-error"];
  let seed = 1;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const found = [0, 0];
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: next(8) }, () => parts[next(parts.length)]).join("");
    const meant = MEANT.exec(text)?.[1];
    assert.equal(hidingDirective(text), meant, JSON.stringify(text));
    found[meant === undefined ? 0 : 1]! += 1;
  }
  assert.ok(found[0]! > 1000 && found[1]! > 1000, String(found));
});

test("the search for a hiding directive takes linear time on a long file", { timeout: HANG_MS }, async (t) => {
  const project = new URL("../../src/frontend/project.ts", import.meta.url);
  const { loaded, steps, close } = await counting<typeof import("../../src/frontend/project.ts")>(project);
  t.after(close);
  for (const [text, found] of longFiles(1 << 16)) {
    const count = await steps(() => assert.equal(loaded.hidingDirective(text), found));
    // Each unit is looked at once at most, and each directive adds a few steps.
    assert.ok(count <= 2 * text.length, `${JSON.stringify(text.slice(0, 20))}: ${count} steps for ${text.length} units`);
  }
});

// The steps inside a regular expression cannot be counted. A search that takes quadratic time there needs days
// for files of 16 MiB, and this one seconds, so the guard against a hang tells them apart on any computer.
test("the search for a hiding directive does not backtrack over a long file", { timeout: HANG_MS }, () => {
  const program = fileURLToPath(new URL("fixtures/directive/long.ts", import.meta.url));
  const printed = execFileSync(process.execPath, [program, String(1 << 24)], { encoding: "utf8", timeout: HANG_MS, killSignal: "SIGKILL" });
  assert.deepEqual(JSON.parse(printed), longFiles(0).map(([, found]) => found ?? null));
});
