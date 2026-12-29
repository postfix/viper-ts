// A clean build of the runner JAR from the tree has the hash of the lock. It takes minutes and downloads what
// the build needs, so it runs where VIPER_TS_SBT names sbt 1.13.2.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hostTools } from "./helpers/tools.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sbt = process.env.VIPER_TS_SBT;

// What an earlier build left could get into this one.
function clean(folder: string): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = join(folder, entry.name);
    if (entry.name === "target" || entry.name === ".bsp") rmSync(path, { recursive: true, force: true });
    else clean(path);
  }
}

test("the lock pins the runner JAR that the sources build to", {
  timeout: 3_600_000,
  skip: sbt ? false : "VIPER_TS_SBT names no sbt, so the runner JAR is not built (doc/toolchain.md)",
}, () => {
  const { javaPath, z3Path } = hostTools();
  const runner = join(root, "runner");
  clean(runner);
  execFileSync(sbt!, ["--batch", "Compile / managedResources", "assembly"], {
    cwd: runner, timeout: 3_500_000, stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, PATH: `${dirname(javaPath)}${delimiter}${process.env.PATH}`, JAVA_HOME: dirname(dirname(javaPath)), Z3_EXE: z3Path },
  });
  const jar = readFileSync(join(runner, "target/scala-2.13/viper-ts-runner.jar"));
  const lock = JSON.parse(readFileSync(join(root, "toolchain.lock.json"), "utf8"));
  assert.equal(createHash("sha256").update(jar).digest("hex"), lock.tools.runner.sha256,
    "the sources, Silicon or Java are not what tools.runner.sha256 was made from");
});
