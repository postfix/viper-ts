// Runs the five required runs on a clean commit and writes what they gave into
// semantics/qualification.json, then the rule entries: `node tests/record.ts <folder for the logs>`.
// It writes nothing when a test that semantics/traceability.json links did not run and pass.
// Only this step writes the evidence. It needs the host configuration of the real tools, and VIPER_TS_ZIG.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkContainerEngine, checkTools, hostConfigPath, loadHostConfig, loadLockFile, requireTools, toolchainUsed } from "../src/toolchain.ts";
import { testedHash } from "./unit/helpers/content.ts";
import { inputs, linkedOf, passedLinks, REQUIRED_RUNS, writeQualification, type Reference, type Run } from "./unit/helpers/qualification.ts";
import { readTraceability, unpassed, unpassedInRun } from "./unit/helpers/traceability.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
if (process.argv[2] === undefined) throw new Error("usage: node tests/record.ts <folder for the logs>");
// Without it the test of a real pack is skipped, and a recorded run may not skip it.
if (!process.env.VIPER_TS_ZIG) throw new Error("set VIPER_TS_ZIG to zig 0.17.1 (doc/toolchain.md) for a recorded run");
const logs = resolve(process.argv[2]);
mkdirSync(logs, { recursive: true });

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
// The file that this step writes cannot name its own commit, so it alone may differ from it.
const changed = git("status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude)semantics/qualification.json");
if (changed !== "") throw new Error(`commit these changes first:\n${changed}`);
const commit = git("rev-parse", "HEAD").trim();
const before = inputs();
const tested = testedHash(before.files, before.cases);
const { requirements, sentences } = readTraceability();
const traced = [...requirements, ...sentences].flatMap((entry) => entry.tests);

const host = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
const config = loadHostConfig(hostConfigPath(host));
const lock = loadLockFile(join(root, "toolchain.lock.json"));
const tools = await checkTools(lock, config);
requireTools(tools);
const found = await checkContainerEngine(config, host);
if ("reason" in found) throw new Error(`no container engine: ${found.reason}`);
const { schemaVersion: _, frontend: __, ...toolchain } = toolchainUsed({ lock, tools, engine: found.engine });

const totals = join(logs, "corpus-totals.json");
const runs: Run[] = [];
const passed: Reference[] = [];
const failed: Reference[] = [];
for (const command of REQUIRED_RUNS) {
  const name = command.split(" ").at(-1)!.replace(":", "-");
  const report = join(logs, `${name}.json`);
  const tests = name !== "build";
  const reporters = [
    "--test-reporter=spec --test-reporter-destination=stdout",
    `--test-reporter=${join(root, "tests/reporter.ts")} --test-reporter-destination=${report}`,
  ].join(" ");
  const log = openSync(join(logs, `${name}.log`), "w");
  console.log(`${new Date().toISOString()} ${command}`);
  const run = spawnSync(command.split(" ")[0]!, command.split(" ").slice(1), {
    cwd: root,
    env: { ...process.env, ...(tests ? { NODE_OPTIONS: reporters, VIPER_TS_CORPUS_TOTALS: totals } : {}) },
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  if (!tests) {
    if (run.status !== 0) throw new Error(`${command} failed, see ${logs}`);
    runs.push({ command, tests: 0, passed: 0, failed: 0, skipped: 0, skippedTests: [] });
    continue;
  }
  const { passedTests, failedTests, ...counts } = JSON.parse(readFileSync(report, "utf8"));
  if (run.status !== 0 && counts.failed === 0) throw new Error(`${command} ended with ${run.status ?? run.signal} and no failed test, see ${logs}`);
  runs.push({ command, ...counts });
  passed.push(...passedTests);
  failed.push(...failedTests);
  const suite = command.match(/^npm run test:(unit|backend|corpus|replay)$/)?.[1] as "unit" | "backend" | "corpus" | "replay" | undefined;
  if (suite !== undefined) {
    const missing = unpassedInRun(suite, traced, passedTests, counts.skippedTests, failedTests);
    if (missing.length > 0) {
      const names = missing.map(({ file, test }) => `${file}: ${test}`).join("\n");
      throw new Error(`these tests of semantics/traceability.json did not pass, failed or were skipped:\n${names}`);
    }
  }
  console.log(`${counts.tests} tests, ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`);
}

const after = inputs();
if (testedHash(after.files, after.cases) !== tested) throw new Error("the content changed during the runs");
const skippedTests = runs.flatMap((run) => run.skippedTests);
const missing = unpassed(traced, passed, skippedTests, failed);
if (missing.length > 0) {
  const names = missing.map(({ file, test }) => `${file}: ${test}`).join("\n");
  throw new Error(`these tests of semantics/traceability.json did not pass, failed or were skipped:\n${names}`);
}
const { cases, byMark, byStatus, byOrigin, allowed } = JSON.parse(readFileSync(totals, "utf8"));
after.qualification.evidence = {
  commit,
  tested,
  toolchain,
  runs,
  linked: passedLinks(linkedOf(after.rules), passed, skippedTests),
  corpus: { cases, byMark, byStatus, byOrigin, allowed },
};
writeQualification(after);
