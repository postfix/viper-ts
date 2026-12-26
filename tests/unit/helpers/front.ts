// The front end of every corpus case, with every gate open and no prover: a case whose recorded refusal no longer
// holds, or whose accepted source is now refused, is found here and not first in the run with the prover.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { RunnerInput, RunnerRun } from "../../../src/backend/runner.ts";
import { readBundle } from "../../../src/evidence/bundle.ts";
import { loadSchema, parseJson } from "../../../src/json.ts";
import { stripNodes } from "../../../src/silver/map.ts";
import { verify } from "../../../src/verify.ts";
import { createWorkspace, parentFolder, type CorpusCase, type Manifest } from "../../corpus/harness.ts";
import { launcher } from "../launcher.ts";
import { undefinedNames } from "./defined.ts";
import { ALL_CAPABILITIES } from "./gates.ts";
import { HANG_MS } from "./hang.ts";

// The expected results that only the answers of a prover give. The stand-in cannot say them, so such a target
// only has to be accepted.
const OF_THE_PROVER = new Set(["VACUOUS_CONTRACT"]);
const REFUSED = new Set(["UNSUPPORTED", "INPUT_ERROR"]);
const root = fileURLToPath(new URL("../../../", import.meta.url));
const h = (text: string) => createHash("sha256").update(text).digest("hex");

// What the programs of the case that runs now use and do not define.
const missing: string[] = [];

// A runner that finds every program correct, but for the program that asks whether a precondition can hold: its
// `assert false` has to fail. The program of a target can have one too, for an index that is never in an array.
export async function standIn(input: RunnerInput): Promise<RunnerRun> {
  const program = stripNodes(readFileSync(input.programPath, "utf8"));
  const members = [...program.matchAll(/^(?:method|function) (\w+)/gm)].map((found) => found[1]!)
    .filter((name) => !/^m\d+_/.test(name) && name !== "js_num_rem" && !/^js_ix_(literal|length|whole|compare|add|sub)$/.test(name) && !/^js_init_array_/.test(name));
  missing.push(...undefinedNames(program));
  const errors = input.programPath.endsWith("precondition.vpr")
    ? [{ kind: "assert.failed", reason: "assertion.false", member: members.at(-1)!, start: null, end: null, message: "" }] : [];
  const outcome = errors.length > 0 ? "verification_failure" as const : "success" as const;
  const options = ["--exhaleMode=1"];
  const result = { schemaVersion: 1 as const, outcome, siliconVersion: "1", options, checkedMembers: members, errors, elapsedMs: 1 };
  return {
    start: { program: "<javaPath>", arguments: ["-jar", "<runnerJar>"], environment: {} },
    outcome, result, resultBytes: Buffer.from(JSON.stringify(result)), failure: null,
    exitCode: 0, elapsedMs: 1, budget: Math.ceil(input.timeoutMs / 1000), options, log: Buffer.from(""),
  };
}

// Stand-ins for the tools, with a lock file that pins them and a host configuration.
export function standInTools(dir: string) {
  const write = (path: string, content: string) => {
    const at = join(dir, path);
    mkdirSync(join(at, ".."), { recursive: true });
    writeFileSync(at, content);
    return at;
  };
  write("jdk/lib/modules", "modules");
  const host = { schemaVersion: 1, javaPath: write("jdk/bin/java", "java"), runnerJarPath: write("runner.jar", "runner"),
    z3Path: write("z3", "z3"), confinePath: launcher() };
  const real = JSON.parse(readFileSync(join(root, "toolchain.lock.json"), "utf8"));
  const lock = { ...real, tools: { ...real.tools,
    java: { version: "21", sha256: h(`${h("java")} bin/java\n${h("modules")} lib/modules\n`) },
    runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
    z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" } } };
  mkdirSync(join(dir, "work"));
  return { lockPath: write("lock.json", JSON.stringify(lock)), configPath: write("config.json", JSON.stringify(host)), workDir: join(dir, "work") };
}

/** One test for each case of slice `slice` of `slices`; the slices together are the whole corpus. */
export function frontTests(slice: number, slices: number): void {
  const manifest = parseJson<Manifest>(readFileSync(join(root, "corpus/manifest.json")), { maxBytes: 1 << 20, validate: loadSchema("corpus") });
  const workspace = createWorkspace(root);
  after(() => workspace.remove());
  const tools = standInTools(mkdtempSync(join(workspace.dir, "tools-")));
  for (const c of manifest.cases.filter((_, i) => i % slices === slice)) {
    test(`the front end still gives what the corpus records: ${c.id}`, { timeout: HANG_MS }, async () => {
      assert.deepEqual(await differences(c, workspace, tools), []);
    });
  }
}

export async function differences(c: CorpusCase, workspace: ReturnType<typeof createWorkspace>, tools: ReturnType<typeof standInTools>) {
  const project = mkdtempSync(join(parentFolder(c, workspace), `${c.id}-`));
  const out = join(mkdtempSync(join(workspace.dir, "out-")), "bundle");
  try {
    missing.length = 0;
    cpSync(join(root, "corpus/cases", c.id), project, { recursive: true });
    const witnesses = join(project, "witnesses.json");
    const at = c.args?.indexOf("--timeout-ms") ?? -1;
    const { output } = await verify({
      ...tools, projectFile: join(project, "tsconfig.json"), contracts: join(project, "contracts.json"), out, host: {},
      ...(existsSync(witnesses) && { witnesses }), timeoutMs: at < 0 ? 600_000 : Number(c.args![at + 1]),
      openCapabilities: ALL_CAPABILITIES, runner: standIn,
    });
    const targets = output.receipt === null ? undefined : (await readBundle(out)).receipt.targets;
    const found: string[] = [];
    if (missing.length > 0) found.push(`a program does not define ${[...new Set(missing)].join()}`);
    const listed = (all: { file?: string; symbol: string }[]) => all.map(({ file, symbol }) => `${file ?? "src.ts"}:${symbol}`).join();
    if (listed(output.targets) !== listed(c.expected.targets)) {
      found.push(`targets: recorded ${listed(c.expected.targets)}, the front end has ${listed(output.targets)}`);
    }
    // The result of the run, where it is one that the front end alone gives. A run without targets has only this.
    const { status, reasonCode } = c.expected;
    if (REFUSED.has(status) && !OF_THE_PROVER.has(reasonCode!) && (output.status !== status || output.reasonCode !== reasonCode)) {
      found.push(`the run: recorded ${status} ${reasonCode}, the front end gives ${output.status} ${output.reasonCode}`);
    }
    // The bundle writer checks the receipt, and a receipt that it refuses ends the run with this.
    if (output.reasonCode === "INTERNAL_ERROR") found.push(`the run: ${JSON.stringify(output)}`);
    const features: string[][] = [];
    for (const [i, want] of c.expected.targets.entries()) {
      const got = output.targets[i];
      const wanted = `${want.status} ${want.reasonCode}`;
      const given = `${got?.status} ${got?.reasonCode}`;
      const refused = REFUSED.has(want.status) && !OF_THE_PROVER.has(want.reasonCode!);
      if (refused ? given !== wanted : got === undefined || REFUSED.has(got.status) || got.status === "TOOL_ERROR") {
        found.push(`${want.symbol}: recorded ${wanted}, the front end gives ${given}`);
      }
      const claimed = targets?.[i]?.claim?.features;
      // Behind a callee that the prover refutes, a caller has no claim in a real run.
      if (claimed && want.reasonCode !== "CALLEE_NOT_PROVED") features.push(claimed);
    }
    // The rules of a case are those of all its targets that have a claim, as in the run with the prover.
    if (c.rules.length > 0) {
      const used = [...new Set(features.flat())].filter((one) => !/^(scalar|heap|control|call|function|module|contract)\./.test(one)).sort();
      if (JSON.stringify(used) !== JSON.stringify(c.rules)) found.push(`rules: recorded ${c.rules.join()}, the front end uses ${used.join()}`);
    }
    return found;
  } finally {
    rmSync(project, { recursive: true, force: true });
    rmSync(join(out, ".."), { recursive: true, force: true });
  }
}
