import assert from "node:assert/strict";
import { test } from "node:test";
import { hidingDirective } from "../../src/frontend/project.ts";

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

test("the search for a hiding directive takes linear time on a long file", { timeout: 60_000 }, () => {
  const long = (part: string) => part.repeat(Math.ceil((1 << 20) / part.length));
  for (const [text, found] of [
    [long("\n"), undefined], [long("/"), undefined], [long(" "), undefined], [long("*"), undefined],
    [`x${long("    @ts-ignore")}`, undefined], [`x${long("@ts-ignore ")}`, undefined], [`x${long(" ")}@ts-ignore`, undefined],
    [`${long("\n")}@ts-ignore`, "ignore"], [`x${long("/")}@ts-nocheck`, "nocheck"],
  ] as const) {
    const start = performance.now();
    assert.equal(hidingDirective(text), found);
    const ms = performance.now() - start;
    assert.ok(ms < 1000, `${JSON.stringify(text.slice(0, 20))} took ${ms} ms`);
  }
});
