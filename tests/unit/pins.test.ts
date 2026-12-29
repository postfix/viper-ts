// The lock must pin what the sources in the tree build. runner-jar.test.ts holds the sources of the runner JAR
// against the pin, and tests/backend/pins.test.ts builds it; here the launcher, which takes seconds, is built.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "./launcher.ts";

const lock = JSON.parse(readFileSync(new URL("../../toolchain.lock.json", import.meta.url), "utf8"));
const zig = process.env.VIPER_TS_ZIG;

test("the lock pins the launcher that confine.c builds to", {
  timeout: 600_000,
  skip: zig ? false : "VIPER_TS_ZIG names no zig, so the launcher is not built (doc/toolchain.md)",
}, (t) => {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-pins-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const built = createHash("sha256").update(readFileSync(build(zig!, folder))).digest("hex");
  assert.equal(built, lock.tools.confine.sha256, "confine/confine.c or zig is not what tools.confine.sha256 was made from");
});
