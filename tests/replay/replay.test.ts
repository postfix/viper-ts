// verify with the real proof tools and a real container: what replay reports.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { readBundle } from "../../src/evidence/bundle.ts";
import type { TargetResult } from "../../src/evidence/receipt.ts";
import type { HostEnvironment } from "../../src/process.ts";
import { verify } from "../../src/verify.ts";
import { hostTools } from "../backend/helpers/tools.ts";

const LIMIT = { timeout: 900_000 };
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
// CI runs this file once with each engine.
const containerEngine = process.env.VIPER_TS_CONTAINER_ENGINE ?? "podman";
const containerPath = process.env.VIPER_TS_CONTAINER_PATH ?? `/usr/bin/${containerEngine}`;

interface Case { source: string; symbol?: string; requires?: string[]; ensures: string[] }

// A project with one file for each case, and a run of verify over all of them.
async function run(t: TestContext, cases: Record<string, Case>, more: { z3Path?: string; timeoutMs?: number } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-replay-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
    return join(dir, path);
  };
  write("app/tsconfig.json", "{}");
  write("app/src/types.ts", "export type T = bigint;\n");
  for (const [name, { source }] of Object.entries(cases)) write(`app/src/${name}.ts`, `${source}\n`);
  const targets = Object.entries(cases).map(([name, { symbol = "f", requires = [], ensures }]) =>
    ({ file: `src/${name}.ts`, symbol, requires, ensures, effects: [], invariants: [] }));
  symlinkSync(join(REPOSITORY, "node_modules"), join(dir, "node_modules"));
  const tools = { ...hostTools(), ...(more.z3Path && { z3Path: more.z3Path }) };
  // The lock file of the project, with the runner that the tests were given: it is not published yet.
  const lock = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));
  const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
  lock.tools.runner = { version: "0.1.0", sha256: hash(tools.runnerJarPath), url: "https://example.invalid/runner" };
  if (more.z3Path) lock.tools.z3.sha256 = hash(more.z3Path);
  mkdirSync(join(dir, "work"));
  const { output } = await verify({
    projectFile: join(dir, "app/tsconfig.json"),
    contracts: write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets })),
    out: join(dir, "out"),
    timeoutMs: more.timeoutMs ?? 60_000,
    lockPath: write("lock.json", JSON.stringify(lock)),
    configPath: write("config.json", JSON.stringify({ schemaVersion: 1, ...tools, containerPath, containerEngine })),
    host: process.env as HostEnvironment,
    workDir: join(dir, "work"),
  });
  assert.notEqual(output.receipt, null, JSON.stringify(output));
  const { receipt, files } = await readBundle(join(dir, "out"));
  const results = new Map(receipt.targets.map((target) => [target.target.relativePath.slice(4, -3), target]));
  const replayed = (name: string) => {
    const bytes = files.get(`targets/${Object.keys(cases).indexOf(name)}/replay.json`);
    return bytes && JSON.parse(bytes.toString()).runs as { violates: string | null }[];
  };
  return { output, receipt, results, replayed };
}

const big = (value: bigint) => ({ type: "bigint", value: String(value) });
const ABS = "export function f(x: bigint): bigint { return x < 0n ? -x : x; }";

// The parts of a target that say how it ended.
const ended = ({ status, reasonCode, replay }: TargetResult) =>
  [status, reasonCode, replay?.status, replay?.witness?.map(({ value }) => String(value)), replay?.clauseId];

test("replay confirms a false contract on the compiled function, or says why it cannot run", LIMIT, async (t) => {
  const violation = (witness: string, clause = "ensures[0]") =>
    ["VIOLATION", "POSTCONDITION_VIOLATED", "violation_found", [witness], clause];
  const unavailable = ["NOT_PROVED", "OBLIGATION_REJECTED", "unavailable", undefined, undefined];
  const cases: Record<string, Case> = {
    positive: { source: ABS, ensures: ["result > 0n"] },
    unusual: {
      source: "export function f(x: bigint): bigint { return x * 2n === 246913578n ? 0n : x; }",
      ensures: ["result === x"],
    },
    both: { source: "export function f(x: bigint): bigint { return x; }", ensures: ["result > x", "result < x"] },
    renamed: { source: ABS.replace("export ", "") + "\nexport { f as positive };", ensures: ["result > 0n"] },
    // A dynamic import would call an export named `then` while it loads the module.
    then: { source: `${ABS}\nexport function then(x: bigint): bigint { return -1n; }`, ensures: ["result > 0n"] },
    division: { source: "export function f(x: bigint): bigint { return 1n / x; }", ensures: ["result === result"] },
    vacuous: { source: ABS, requires: ["x > 0n", "x < 0n"], ensures: ["result > 0n"] },
    variable: { source: `const one = 1n;\n${ABS}`, ensures: ["result > 0n"] },
    reexport: { source: `export type { T } from "./types.js";\n${ABS}`, ensures: ["result > 0n"] },
    typed: { source: `import { type T } from "./types.js";\n${ABS}`, ensures: ["result > 0n"] },
  };
  const { results, replayed } = await run(t, cases);
  assert.deepEqual(Object.fromEntries([...results].map(([name, target]) => [name, ended(target)])), {
    positive: violation("0"),
    unusual: violation("123456789"),
    both: violation("0"),
    renamed: violation("0"),
    then: violation("0"),
    division: ["VIOLATION", "RUNTIME_ERROR", "violation_found", ["0"], null],
    vacuous: ["INPUT_ERROR", "VACUOUS_CONTRACT", undefined, undefined, undefined],
    variable: unavailable,
    // The compiled JavaScript of these two has no import: the rule for the source refuses them.
    reexport: unavailable,
    typed: unavailable,
  });
  assert.deepEqual(results.get("positive")!.replay!.concreteOutcome, { returned: big(0n) });
  assert.equal(replayed("both")![0]!.violates, "ensures[0]");
  assert.equal(replayed("variable"), undefined);
  assert.equal(replayed("vacuous"), undefined);
});

test("a false contract whose proof runs out of time is still replayed", LIMIT, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-replay-z3-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // Never answers, so the runner is stopped at its time limit on any machine.
  const z3Path = join(folder, "z3");
  writeFileSync(z3Path, "#!/bin/sh\nexec sleep 600\n", { mode: 0o755 });
  const { results } = await run(t, { positive: { source: ABS, ensures: ["result > 0n"] } }, { z3Path, timeoutMs: 1000 });
  const target = results.get("positive")!;
  assert.equal(target.backend!.decision, "timeout");
  assert.deepEqual(ended(target), ["VIOLATION", "POSTCONDITION_VIOLATED", "violation_found", ["0"], "ensures[0]"]);
});
