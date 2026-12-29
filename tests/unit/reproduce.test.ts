import assert from "node:assert/strict";
import fs, { cpSync, existsSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { stripNodes } from "../../src/silver/map.ts";
import { toFile } from "../../src/evidence/input.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Outcome, RunnerError, RunnerInput, RunnerRun } from "../../src/backend/runner.ts";
import { MAX_RECEIPT_MARKS, readBundle, type Bundle } from "../../src/evidence/bundle.ts";
import { NOT_RUN } from "../../src/evidence/invocations.ts";
import type { TargetResult } from "../../src/evidence/receipt.ts";
import { openProject } from "../../src/frontend/project.ts";
import { contractDigestOf, explained, leftOutNote, witnessDigest } from "../../src/evidence/receipt.ts";
import { loadSchema, structureOf } from "../../src/json.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";
import type { ReplayRequest, ReplayResult } from "../../src/evidence/container.ts";
import { replayTarget } from "../../src/evidence/replay.ts";
import { ENGINE } from "./helpers/engine.ts";
import type { Value } from "../../src/values.ts";
import { differences, reproduce, resultOf, type Difference, type ReproduceOptions } from "../../src/reproduce.ts";
import { verify, type VerifyOptions } from "../../src/verify.ts";
import { DIRECT } from "../../src/confine.ts";
import { launcher } from "./launcher.ts";

import { report } from "../../src/report.ts";
import { withStart } from "./helpers/started.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { programsEnded, waitFor } from "./helpers/wait.ts";
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
const h = (text: string) => createHash("sha256").update(text).digest("hex");
const root = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-reproduce-")));
after(() => rmSync(root, { recursive: true, force: true }));

// A runner that answers as Silicon would, with a counterexample for no program.
function standIn(decide: (program: string) => { outcome?: Outcome; errors?: RunnerError[] } = () => ({})) {
  return async (input: RunnerInput): Promise<RunnerRun> => {
    const program = stripNodes(readFileSync(input.programPath, "utf8"));
    const members = [...program.matchAll(/^(?:method|function) (\w+)/gm)].map((found) => found[1]!);
    // The probes that follow a proof are refused: tests/unit/caveats.test.ts has the other answers.
    const probes = members.filter((name) => name.startsWith("p_")).map((member): RunnerError => (
      { kind: "postcondition.violated", reason: "assertion.false", member, message: "", start: null, end: null }));
    const given = probes.length > 0 ? { errors: probes } : decide(program);
    const errors = given.errors ?? (program.includes("assert false") && given.outcome === undefined
      ? [{ kind: "assert.failed", reason: "assertion.false", member: members.at(-1)!, start: null, end: null, message: "" }]
      : []);
    const outcome = given.outcome ?? (errors.length > 0 ? "verification_failure" : "success");
    const budget = Math.ceil(input.timeoutMs / 1000);
    const options = ["--exhaleMode=1", `--z3Exe=${input.z3Path}`, `--timeout=${budget}`, `--tempDirectory=${input.workDir}`];
    const answered = outcome === "success" || outcome === "verification_failure";
    const result = answered
      ? { schemaVersion: 1 as const, outcome, siliconVersion: "1", options, checkedMembers: members, errors, elapsedMs: 1 }
      : null;
    return {
      start: { program: "<javaPath>", arguments: ["-jar", "<runnerJar>"], environment: {} },
      outcome, result, resultBytes: result && Buffer.from(JSON.stringify(result)), failure: answered ? null : outcome,
      exitCode: answered ? 0 : null, elapsedMs: 5, budget, options, log: Buffer.from(`log of ${members.join()}`),
    };
  };
}

// A project, stand-in tools with a lock file that pins them, and a host configuration.
function setup(files: Record<string, string>, targets: object[], parent = root) {
  const dir = mkdtempSync(join(parent, "p-"));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
    return at(path);
  };
  for (const [path, content] of Object.entries(files)) write(`app/${path}`, content);
  write("app/contracts.json", JSON.stringify({ schemaVersion: 1, targets }));
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"));
  const host = { schemaVersion: 1, javaPath: write("jdk/bin/java", "java"), runnerJarPath: write("runner.jar", "runner"), z3Path: write("z3", "z3"), confinePath: launcher() };
  write("jdk/lib/modules", "modules");
  const real = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));
  const lock = {
    ...real,
    tools: {
      ...real.tools,
      java: { version: "21", sha256: h(`${h("java")} bin/java\n${h("modules")} lib/modules\n`) },
      runner: { version: "0.1.0", sha256: h("runner"), url: "https://example.invalid/r" },
      z3: { version: "4.13.3", sha256: h("z3"), url: "https://example.invalid/z3" },
    },
  };
  mkdirSync(at("work"));
  const options: VerifyOptions = {
    projectFile: at("app/tsconfig.json"),
    contracts: at("app/contracts.json"),
    out: at("out/run"),
    timeoutMs: 60_000,
    lockPath: write("lock.json", JSON.stringify(lock)),
    configPath: write("config.json", JSON.stringify(host)),
    host: {},
    workDir: at("work"),
    openCapabilities: ALL_CAPABILITIES,
    runner: standIn(),
  };
  return { at, options };
}

const contract = (symbol: string, ensures: string[]) => ({ file: "src/abs.ts", symbol, requires: [], ensures, effects: [], invariants: [] });

// One bundle with two proved targets, made once: each test changes a copy.
let made: Bundle;
before(async () => {
  const { options } = setup({
    "tsconfig.json": "{}",
    "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\nexport function id(x: bigint): bigint {\n  return x;\n}\n",
  }, [contract("abs", ["result >= 0n"]), contract("id", ["result === x"])]);
  const { output } = await verify(options);
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  made = await readBundle(options.out);
}, { timeout: 600_000 });

const copy = (bundle: Bundle = made): Bundle => ({
  receipt: structuredClone(bundle.receipt),
  files: new Map(bundle.files),
  source: new Map(bundle.source),
  links: structuredClone(bundle.links),
});

const item = (target: number | null, name: Difference["item"]): Difference => ({ target, item: name });

// The differences after changes to the recorded bundle, the repeated one, or both.
// Without `starts`, only the receipt and the files are changed, and invocations.json is left as it was.
async function found(recorded: (bundle: Bundle) => void = () => {}, repeated: (bundle: Bundle) => void = () => {}, starts = true) {
  const a = copy();
  const b = copy();
  recorded(a);
  repeated(b);
  if (starts) [a, b].forEach(listStarts);
  return differences(a, b);
}
const target = (bundle: Bundle, index = 0) => bundle.receipt.targets[index]!;

// The starts that a run with these targets lists: a proof for each target with a claim, and for each replay the
// compiler, and the container where it started. The inputs of a repeat are in another order, as the recorded
// witness is tried first, so its container got another input.
let inputsSent = 0;
function listStarts(bundle: Bundle) {
  const saved = bundle.files.get("invocations.json");
  if (!saved) return;
  const value = JSON.parse(saved.toString());
  value.runs = value.runs.filter((one: { target: number | null }) => one.target === null || bundle.receipt.targets[one.target]?.claim);
  for (const [index, { replay, claim }] of bundle.receipt.targets.entries()) {
    if (claim && index > 0 && !value.runs.some((one: { target: number; tool: string }) => one.target === index && one.tool === "runner")) {
      value.runs.push({ ...value.runs.find((one: { tool: string }) => one.tool === "runner"), target: index });
    }
    // An unavailable replay here is one without a container program, which starts nothing.
    if (!replay || replay.status === "not_needed" || replay.status === "unavailable") continue;
    // Every compiler start of a run is the same, as that of the clauses.
    value.runs.push({ ...value.runs.find((one: { target: number | null; tool: string }) => one.target === null && one.tool === "compiler"), target: index });
    if (replay.executionIdentity) {
      value.runs.push({ target: index, tool: "container", program: "<container program>", arguments: ["run"], environment: {},
        export: "abs", inputSha256: h(`${inputsSent++}`) });
    }
  }
  bundle.files.set("invocations.json", json(value));
}
const json = (value: unknown) => Buffer.from(JSON.stringify(value));

test("a repeat compares what was started, and not the time limit", async () => {
  const started = (change: (value: any) => void) => (bundle: Bundle) => {
    const value = JSON.parse(bundle.files.get("invocations.json")!.toString());
    change(value);
    bundle.files.set("invocations.json", json(value));
  };
  assert.deepEqual(await found(started((v) => (v.command.timeoutMs += 1))), []);
  assert.deepEqual(await found(started((v) => v.runs[0].arguments.push("--runExternalCode"))), [item(null, "receipt")]);
  assert.deepEqual(await found((bundle) => void bundle.files.delete("invocations.json")), [item(null, "receipt")]);
});

test("a repeat compares how the compiler ran, and the sender's consent is not taken over", async () => {
  const ran = (mode: "confined" | "unconfined", mechanism = "one") => (bundle: Bundle) =>
    void (bundle.receipt.confinement = { mode, mechanism });
  for (const [recorded, repeated, expected] of [
    [ran("confined"), ran("confined"), []],
    [ran("unconfined", "consent"), ran("confined"), []],
    [ran("confined"), ran("unconfined", "consent"), [item(null, "confinement")]],
    [ran("confined"), ran("confined", "another"), [item(null, "confinement")]],
    [ran("unconfined"), ran("unconfined", "another"), [item(null, "confinement")]],
  ] as const) assert.deepEqual(await found(recorded, repeated), expected);
  // A report that only one side has.
  const none = (bundle: Bundle) => void delete bundle.receipt.confinement;
  assert.deepEqual(await found(ran("confined"), none), [item(null, "receipt")]);
  assert.deepEqual(await found(none, ran("confined")), [item(null, "receipt")]);
  assert.deepEqual(resultOf([item(null, "confinement")]), { result: "undecided", exitCode: 3 });
});

test("a bundle and its copy have no difference", async () => {
  assert.deepEqual(await found(), []);
});

test("what may differ is not a difference", async () => {
  assert.deepEqual(await found((bundle) => {
    const { receipt } = bundle;

    receipt.requestId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    receipt.options.timeoutMs = 5000;
    receipt.toolchain.containerEngine = { name: "docker", version: "1" };
    bundle.files.set("toolchain.json", json({ schemaVersion: 2, ...receipt.toolchain }));
    const backend = target(bundle).backend!;
    backend.elapsedMs = 999;
    backend.budget = 5;
    backend.logDigests = ["0".repeat(64)];
    backend.options = ["--exhaleMode=1", "--z3Exe=/other", "--timeout=5", "--tempDirectory=/other"];
    bundle.files.set("targets/0/log.txt", Buffer.from("another log"));
    target(bundle).diagnostics = [];
  }), []);
});

test("each changed field of the receipt is a difference", async () => {
  const cases: [string, (bundle: Bundle) => void, Difference][] = [
    ["inputs", (b) => { b.receipt.inputs.snapshotDigest = "0".repeat(64); }, item(null, "receipt")],
    ["projectFile", (b) => { b.receipt.inputs.projectFile = "other.json"; }, item(null, "receipt")],
    ["run diagnostics", (b) => { b.receipt.diagnostics.push({ message: "m", span: null }); }, item(null, "receipt")],
    // A bundle with targets has no refused path: such a run ends as a whole.
    ["a refused path", (b) => { b.receipt.diagnostics.push({ message: "Not read: x", span: null }); }, item(null, "receipt")],
    ["a target less", (b) => { b.receipt.targets.pop(); }, item(null, "receipt")],
    ["target", (b) => { target(b).target.sourceSha256 = "0".repeat(64); }, item(0, "receipt")],
    ["claim", (b) => { target(b, 1).claim!.preconditions.push({ id: "requires[0]", text: "x > 0n" }); }, item(1, "receipt")],
    ["diagnostics", (b) => { target(b).diagnostics.push({ message: "m", span: null }); }, item(0, "receipt")],
    ["status", (b) => { target(b).status = "NOT_PROVED"; }, item(0, "status")],
    ["reasonCode", (b) => { target(b).reasonCode = "OBLIGATION_REJECTED"; }, item(0, "reasonCode")],
    ["obligations", (b) => { target(b).obligations[0]!.state = "REJECTED"; }, item(0, "obligations")],
    ["backend members", (b) => { target(b).backend!.observedMembers.push("m_x"); }, item(0, "receipt")],
    ["backend options", (b) => { target(b).backend!.options = ["--exhaleMode=2"]; }, item(0, "receipt")],
    ["backend exit code", (b) => { target(b).backend!.exitCode = 1; }, item(0, "receipt")],
    ["nonVacuity status", (b) => { target(b).nonVacuity!.status = "impossible"; }, item(0, "receipt")],
    ["witness", (b) => { target(b).nonVacuity!.witness = [{ type: "bigint", value: "7" }]; }, item(0, "receipt")],
    ["replay", (b) => { target(b).replay = { status: "no_violation_found" }; }, item(0, "receipt")],
  ];
  // A replay that only the receipt has also leaves its start out, which is a difference of its own.
  for (const [name, change, expected] of cases) assert.deepEqual(await found(change, undefined, name !== "replay"), [expected], name);
});

test("a witness that is the recorded one may have another method and limit", async () => {
  assert.deepEqual(await found(undefined, (bundle) => {
    target(bundle).nonVacuity!.method = "user";
    target(bundle).nonVacuity!.limitReached = true;
  }), []);
});

test("each changed, added or missing file is a difference", async () => {
  const set = (path: string, value: string) => (b: Bundle) => { b.files.set(path, Buffer.from(value)); };
  const drop = (path: string) => (b: Bundle) => { b.files.delete(path); };
  const result = JSON.parse(made.files.get("targets/0/runner-result.json")!.toString());
  const cases: [(bundle: Bundle) => void, Difference][] = [
    [set("targets/0/program.vpr", "method m()"), item(0, "program")],
    [drop("targets/1/program.vpr"), item(1, "program")],
    [set("targets/0/precondition.vpr", "method m()"), item(0, "program")],
    [set("targets/0/obligations.json", "{}"), item(0, "obligations")],
    [drop("targets/0/obligations.json"), item(0, "obligations")],
    [set("targets/0/runner-result.json", JSON.stringify({ ...result, checkedMembers: [] })), item(0, "receipt")],
    [drop("targets/0/runner-result.json"), item(0, "receipt")],
    [drop("targets/0/log.txt"), item(0, "receipt")],
    [set("targets/0/precondition-log.txt", "log"), item(0, "receipt")],
    [set("contracts.json", "{}"), item(null, "receipt")],
    [set("witnesses.json", "{}"), item(null, "receipt")],
    [set("toolchain.json", JSON.stringify({ schemaVersion: 2, frontend: "9" })), item(null, "bundle")],
    [drop("toolchain.json"), item(null, "bundle")],
    [(b) => { b.source.set("app/src/extra.ts", Buffer.from("")); }, item(null, "receipt")],
    [(b) => { b.links!.unreadFiles.push("app/x.js"); }, item(null, "receipt")],
  ];
  for (const [change, expected] of cases) assert.deepEqual(await found(change), [expected], String(change));
  // This receipt has no execution identity, so the bundle contradicts itself too.
  assert.deepEqual(await found(set("targets/0/replay.json", "{}")), [item(0, "bundle"), item(0, "receipt")]);
});

const IDENTITY = { image: `docker.io/library/node@sha256:${"0".repeat(64)}`, moduleSha256: "0".repeat(64), harnessSha256: "0".repeat(64) };
// The run of replay that showed a violation: its witness, what it did and what it broke.
const shown = (replay: TargetResult["replay"]) => replay?.status !== "violation_found" ? [] : [{
  input: replay.witness, ...replay.concreteOutcome, violates: replay.effect ? "undeclared-access" : replay.clauseId ?? "division-by-zero",
}];
// What verify saves beside an execution identity.
const recordOf = (executionIdentity: unknown, replay?: TargetResult["replay"]) =>
  ({ schemaVersion: 2 as const, executionIdentity, runs: shown(replay) });
// The repeated run rejects the obligation, and replay ran in only one of the two runs.
const rejected = (bundle: Bundle, replay: TargetResult["replay"]) => {
  const of = target(bundle);
  of.obligations[0]!.state = "REJECTED";
  bundle.files.set("targets/0/obligations.json", json({ schemaVersion: 2, obligations: of.obligations }));
  of.backend!.decision = "verification_failure";
  of.status = "NOT_PROVED";
  of.reasonCode = "OBLIGATION_REJECTED";
  of.replay = replay;
  if (replay?.executionIdentity) bundle.files.set("targets/0/replay.json", json(recordOf(replay.executionIdentity, replay)));
};
const violation: TargetResult["replay"] = {
  status: "violation_found", witness: [{ type: "bigint", value: "1" }], clauseId: "ensures[0]",
  concreteOutcome: { returned: { type: "bigint", value: "1" } }, executionIdentity: IDENTITY,
};

// M1 design "`reproduce`", "A target on which Z3 gave up in one of the two runs".
test("a give-up in one run and a violation in the other is a status difference", async () => {
  const gaveUp = (bundle: Bundle) => {
    rejected(bundle, NONE);
    const of = target(bundle);
    Object.assign(of.obligations[0]!, { state: "UNKNOWN", gaveUp: true });
    bundle.files.set("targets/0/obligations.json", json({ schemaVersion: 2, obligations: of.obligations }));
    of.status = "INCONCLUSIVE";
    of.reasonCode = "SOLVER_UNKNOWN";
  };
  const violated = (bundle: Bundle) => {
    rejected(bundle, violation);
    target(bundle).status = "VIOLATION";
    target(bundle).reasonCode = "POSTCONDITION_VIOLATED";
  };
  for (const [recorded, repeated] of [[gaveUp, violated], [violated, gaveUp]] as const) {
    const items = (await found(recorded, repeated)).map(({ item }) => item);
    assert.ok(items.includes("status") && items.includes("reasonCode"), items.join());
    assert.equal(resultOf(await found(recorded, repeated)).result, "mismatch");
  }
});

// A limit of one run says nothing about the bundle. Another answer than the give-up does.
test("a give-up against a time limit is undecided, against PROVED or NOT_PROVED a mismatch", async () => {
  const notProved = (bundle: Bundle) => rejected(bundle, NONE);
  const gaveUp = (bundle: Bundle) => {
    notProved(bundle);
    const of = target(bundle);
    Object.assign(of.obligations[0]!, { state: "UNKNOWN", gaveUp: true });
    bundle.files.set("targets/0/obligations.json", json({ schemaVersion: 2, obligations: of.obligations }));
    of.status = "INCONCLUSIVE";
    of.reasonCode = "SOLVER_UNKNOWN";
  };
  const late = (bundle: Bundle) => {
    const of = target(bundle);
    of.backend!.decision = "timeout";
    of.obligations[0]!.state = "UNKNOWN";
    bundle.files.set("targets/0/obligations.json", json({ schemaVersion: 2, obligations: of.obligations }));
    of.status = "INCONCLUSIVE";
    of.reasonCode = "TIMEOUT";
    of.replay = NONE;
  };
  const result = async (recorded?: (bundle: Bundle) => void, repeated?: (bundle: Bundle) => void) =>
    resultOf(await found(recorded, repeated)).result;
  for (const [other, expected] of [[late, "undecided"], [undefined, "mismatch"], [notProved, "mismatch"]] as const) {
    assert.equal(await result(gaveUp, other), expected);
    assert.equal(await result(other, gaveUp), expected);
  }
});

test("replay that ran in only one of the two runs is a replay difference", async () => {
  const lacking = (status: "unavailable" | "failed") => (bundle: Bundle) => {
    rejected(bundle, { status });
    target(bundle).diagnostics.push({ message: "why", span: null });
  };
  const ran = (bundle: Bundle) => {
    rejected(bundle, violation);
    target(bundle).status = "VIOLATION";
    target(bundle).reasonCode = "POSTCONDITION_VIOLATED";
  };
  assert.deepEqual(await found(ran, lacking("unavailable")), [item(0, "replay")]);
  assert.deepEqual(await found(lacking("failed"), ran), [item(0, "replay")]);
  // Neither replayed: that the reason was another one says nothing.
  assert.deepEqual(await found(lacking("failed"), lacking("unavailable")), []);
  // What else differs is still found.
  assert.deepEqual(await found((bundle) => {
    ran(bundle);
    target(bundle).target.sourceSha256 = "0".repeat(64);
  }, lacking("unavailable")), [item(0, "replay"), item(0, "receipt")]);
});

// The problem that would say whether the compiler was started can be left out, for the size of the bundle.
test("a compiler start beside a problem that was left out for size is no difference", async () => {
  const cut = (started: boolean) => (bundle: Bundle) => {
    rejected(bundle, { status: "unavailable" });
    target(bundle).diagnostics.push(leftOutNote("some diagnostics were left out"));
    if (!started) return;
    const value = JSON.parse(bundle.files.get("invocations.json")!.toString());
    value.runs.push({ ...value.runs.find((one: { tool: string }) => one.tool === "compiler"), target: 0 });
    bundle.files.set("invocations.json", json(value));
  };
  assert.deepEqual(await found(cut(true), cut(false)), []);
});

test("a proof that ran out of time or memory in one run is a resource_limit difference", async () => {
  const limited = (decision: "timeout" | "out_of_memory") => (bundle: Bundle) => {
    const of = target(bundle);
    of.status = "INCONCLUSIVE";
    of.reasonCode = decision === "timeout" ? "TIMEOUT" : "OUT_OF_MEMORY";
    of.backend!.decision = decision;
    of.obligations[0]!.state = "UNKNOWN";
    bundle.files.set("targets/0/obligations.json", json({ schemaVersion: 2, obligations: of.obligations }));
    bundle.files.delete("targets/0/runner-result.json");
  };
  for (const [recorded, repeated] of [[limited("timeout"), undefined], [undefined, limited("out_of_memory")], [limited("timeout"), limited("out_of_memory")]]) {
    assert.deepEqual(await found(recorded, repeated), [item(0, "resource_limit")]);
  }
  assert.deepEqual(await found(limited("timeout"), limited("timeout")), []);
  // The target, the claim and the program are still compared.
  assert.deepEqual(await found((bundle) => {
    limited("timeout")(bundle);
    target(bundle).claim!.kind = "safety-only";
    bundle.files.set("targets/0/program.vpr", Buffer.from("x"));
  }), [item(0, "resource_limit"), item(0, "program"), item(0, "receipt")]);
  // A precondition program that gave no result in one of two runs that both ran it.
  const ran = (bundle: Bundle) => {
    bundle.files.set("targets/0/precondition.vpr", Buffer.from("p")).set("targets/0/precondition-log.txt", Buffer.from("log"));
  };
  assert.deepEqual(await found((bundle) => {
    ran(bundle);
    target(bundle).nonVacuity!.status = "unknown";
  }, (bundle) => {
    ran(bundle);
    bundle.files.set("targets/0/precondition-result.json", json({}));
  }), [item(0, "resource_limit")]);
});

// Silicon stops at its own limit, with a result file, or at the process limit, without one.
test("an honest bundle whose proof ran out in both runs, in either way, has no false difference", async () => {
  const result = JSON.parse(made.files.get("targets/0/runner-result.json")!.toString());
  const main = (file: boolean) => (bundle: Bundle) => {
    const of = target(bundle);
    of.status = "INCONCLUSIVE";
    of.reasonCode = "TIMEOUT";
    of.backend!.decision = "timeout";
    of.backend!.exitCode = file ? 0 : null;
    of.backend!.observedMembers = file ? of.backend!.selectedMembers : [];
    if (file) bundle.files.set("targets/0/runner-result.json", json({ ...result, outcome: "timeout" }));
    else bundle.files.delete("targets/0/runner-result.json");
  };
  for (const [a, b] of [[true, false], [false, true], [true, true]]) assert.deepEqual(await found(main(a!), main(b!)), [], `${a} ${b}`);

  // A run that ran the program had no witness, and one that finished without an input has none either.
  const precondition = (outcome?: string) => (bundle: Bundle) => {
    target(bundle).nonVacuity = { method: "none", status: "unknown", limitReached: false };
    bundle.files.set("targets/0/precondition.vpr", Buffer.from("p")).set("targets/0/precondition-log.txt", Buffer.from("log"));
    if (outcome) bundle.files.set("targets/0/precondition-result.json", json({ outcome }));
  };
  const finished = precondition("verification_failure");
  for (const ran of [precondition(), precondition("timeout"), precondition("out_of_memory")]) {
    assert.deepEqual(await found(finished, ran), [item(0, "resource_limit")]);
    assert.deepEqual(await found(ran, finished), [item(0, "resource_limit")]);
  }
  assert.deepEqual(await found(precondition(), precondition("timeout")), []);
  assert.deepEqual(await found(precondition("timeout"), precondition("out_of_memory")), []);
});

const input = (value: string) => [{ type: "bigint", value }];
const ran = (value: string) => ({ input: input(value), returned: { type: "bigint", value }, violates: null });
const stopped = (value: string) => ({ input: input(value), noResult: true, violates: null });
const replayFile = (runs: object[], executionIdentity = IDENTITY) => json({ schemaVersion: 2, executionIdentity, runs });
const replayed = (replay: TargetResult["replay"], file?: Buffer) => (bundle: Bundle) => {
  rejected(bundle, replay);
  if (!file) return;
  bundle.files.set("targets/0/replay.json", file);
  // As verify writes them: the identity of the runs is in the receipt too.
  const { executionIdentity } = JSON.parse(file.toString());
  if (executionIdentity) target(bundle).replay = { ...replay!, executionIdentity };
};
const NONE: TargetResult["replay"] = { status: "no_violation_found" };

test("an input without a result in one run, and replay.json of replays that did not finish, say nothing", async () => {
  const same = async (a: (b: Bundle) => void, b: (b: Bundle) => void) => assert.deepEqual(await found(a, b), []);
  await same(replayed(NONE, replayFile([ran("1"), stopped("2")])), replayed(NONE, replayFile([ran("1"), ran("2")])));
  await same(replayed(NONE, replayFile([ran("1"), ran("2")])), replayed(NONE, replayFile([stopped("1"), ran("2")])));
  const failed: TargetResult["replay"] = { status: "failed" };
  await same(replayed(failed, replayFile([stopped("1"), ran("2")])), replayed(failed, replayFile([ran("1"), stopped("2")])));
  await same(replayed(failed, replayFile([stopped("1")])), replayed({ status: "unavailable" }));
  await same(replayed({ status: "unavailable" }), replayed(failed, replayFile([stopped("1")])));
});

test("replay.json is compared: its form, what ran, and what an input of both runs did", async () => {
  const good = replayFile([ran("1"), ran("2")]);
  const differs = async (file?: Buffer) =>
    assert.deepEqual(await found(replayed(NONE, good), replayed(NONE, file), false), [item(0, "receipt")], String(file));
  await differs();
  await differs(json({}));
  await differs(json({ schemaVersion: 2, executionIdentity: IDENTITY }));
  await differs(replayFile([ran("1"), ran("2")], { ...IDENTITY, moduleSha256: "1".repeat(64) }));
  await differs(replayFile([{ ...ran("1"), returned: { type: "bigint", value: "5" } }]));
  // An input without a result cannot break a clause: the run would hide what it says.
  await differs(replayFile([ran("1"), { ...stopped("2"), violates: "ensures[0]" }]));
  // Inputs that only one run has can differ.
  assert.deepEqual(await found(replayed(NONE, good), replayed(NONE, replayFile([ran("1"), ran("3")]))), []);
});

// No time limit makes a proof of one run and a violation of the other. A sender can set a very short one.
test("PROVED on one side and VIOLATION on the other is a status difference, also when a proof ran out", async () => {
  const late = (bundle: Bundle) => {
    const of = target(bundle);
    rejected(bundle, violation);
    of.status = "VIOLATION";
    of.reasonCode = "POSTCONDITION_VIOLATED";
    of.backend!.decision = "timeout";
  };
  const expected = [item(0, "resource_limit"), item(0, "status")];
  assert.deepEqual(await found(undefined, late), expected);
  // The recorded violation is also one that the new run does not have.
  assert.deepEqual(await found(late), [...expected, item(0, "receipt")]);
  // PROVED against a proof that only ran out says nothing.
  assert.deepEqual(await found(undefined, (bundle) => {
    const of = target(bundle);
    of.status = "INCONCLUSIVE";
    of.reasonCode = "TIMEOUT";
    of.backend!.decision = "timeout";
  }), [item(0, "resource_limit")]);
});

test("a missing precondition result beside a witness does not make the target undecided", async () => {
  const impossible = (bundle: Bundle) => {
    target(bundle).nonVacuity = { method: "silicon", status: "impossible", limitReached: false };
    bundle.files.set("targets/0/precondition.vpr", Buffer.from("p")).set("targets/0/precondition-log.txt", Buffer.from("log"))
      .set("targets/0/precondition-result.json", json({ outcome: "success" }));
  };
  for (const [method, result] of [["candidate", undefined], ["silicon", "timeout"], ["silicon", undefined]] as const) {
    const items = await found((bundle) => {
      target(bundle).nonVacuity!.method = method;
      bundle.files.set("targets/0/precondition.vpr", Buffer.from("p")).set("targets/0/precondition-log.txt", Buffer.from("log"));
      if (result) bundle.files.set("targets/0/precondition-result.json", json({ outcome: result }));
    }, impossible);
    assert.equal(resultOf(items).result, "mismatch", `${method} ${result} ${JSON.stringify(items)}`);
  }
});

// The sender chooses the time limit, so what the repeat shows without regard to time is still compared.
test("a recorded witness that is not found again, and a recorded violation that replay does not find, stay", async () => {
  const slow = (bundle: Bundle) => {
    const of = target(bundle);
    of.status = "INCONCLUSIVE";
    of.reasonCode = "TIMEOUT";
    of.backend!.decision = "timeout";
  };
  const forged = (bundle: Bundle) => { target(bundle).nonVacuity = { method: "silicon", status: "witness_found", witness: [{ type: "bigint", value: "7" }], limitReached: false }; };
  // The witness fails here, and the precondition program or the main proof runs out.
  const unknown = (bundle: Bundle) => { target(bundle).nonVacuity = { method: "none", status: "unknown", limitReached: false }; };
  const precondition = (bundle: Bundle) => {
    unknown(bundle);
    bundle.files.set("targets/0/precondition.vpr", Buffer.from("p")).set("targets/0/precondition-log.txt", Buffer.from("log"));
  };
  for (const [name, repeated] of [["precondition", precondition], ["main proof", (b: Bundle) => { unknown(b); slow(b); }]] as const) {
    const items = await found((bundle) => {
      forged(bundle);
      bundle.files.set("targets/0/precondition.vpr", Buffer.from("p")).set("targets/0/precondition-log.txt", Buffer.from("log"))
        .set("targets/0/precondition-result.json", json({ outcome: "verification_failure" }));
    }, repeated);
    assert.equal(resultOf(items).result, "mismatch", `${name} ${JSON.stringify(items)}`);
  }
  // The honest witness is tried first and found again.
  assert.deepEqual(await found(undefined, slow), [item(0, "resource_limit")]);

  const violated = (bundle: Bundle) => {
    rejected(bundle, violation);
    target(bundle).status = "VIOLATION";
    target(bundle).reasonCode = "POSTCONDITION_VIOLATED";
  };
  const late = (status: "no_violation_found" | "failed") => (bundle: Bundle) => {
    rejected(bundle, { status });
    slow(bundle);
  };
  assert.deepEqual(await found(violated, late("no_violation_found")), [item(0, "resource_limit"), item(0, "receipt")]);
  const receipt = [item(0, "resource_limit"), item(0, "receipt")];
  assert.deepEqual(await found(violated, late("failed")), [item(0, "resource_limit")]);
  // Another violation, or a run that has no replay at all, is not the recorded one.
  const other = (bundle: Bundle) => {
    rejected(bundle, { ...violation, clauseId: "ensures[1]" });
    slow(bundle);
  };
  assert.deepEqual(await found(violated, other), receipt);
  assert.deepEqual(await found(violated, (bundle) => { slow(bundle); delete target(bundle).replay; }), receipt);
  // The recorded one found again, beside another limit.
  assert.deepEqual(await found(violated, (bundle) => {
    violated(bundle);
    target(bundle).backend!.decision = "timeout";
  }), [item(0, "resource_limit")]);

  // No input exists, the bundle says, and the repeat finds one.
  const impossible = (bundle: Bundle) => { target(bundle).nonVacuity = { method: "silicon", status: "impossible", limitReached: false }; };
  assert.deepEqual(await found(impossible, slow), receipt);
});

test("when only the precondition program ran out, the obligations of finished proofs are compared", async () => {
  const unknown = (outcome?: string) => (bundle: Bundle) => {
    target(bundle).nonVacuity = { method: "none", status: "unknown", limitReached: false };
    bundle.files.set("targets/0/precondition.vpr", Buffer.from("p")).set("targets/0/precondition-log.txt", Buffer.from("log"));
    if (outcome) bundle.files.set("targets/0/precondition-result.json", json({ outcome }));
  };
  const rejecting = (bundle: Bundle) => {
    unknown()(bundle);
    target(bundle).obligations[0]!.state = "REJECTED";
  };
  const finished = unknown("verification_failure");
  assert.deepEqual(await found(finished, unknown()), [item(0, "resource_limit")]);
  assert.deepEqual(await found(finished, rejecting), [item(0, "resource_limit"), item(0, "obligations")]);
  // A crashed runner did not finish its proof.
  assert.deepEqual(await found((bundle) => {
    finished(bundle);
    const of = target(bundle);
    of.status = "TOOL_ERROR";
    of.reasonCode = "RUNNER_FAILED";
    of.backend!.decision = "internal_error";
    of.obligations[0]!.state = "NOT_RUN";
  }, unknown()), [item(0, "resource_limit")]);
  // A main proof that ran out too says nothing about them.
  assert.deepEqual(await found(finished, (bundle) => {
    rejecting(bundle);
    target(bundle).backend!.decision = "timeout";
  }), [item(0, "resource_limit")]);
});

test("a recorded proof that succeeded, or no possible input, and a new violation stay beside a limit", async () => {
  const unknown = (bundle: Bundle) => { target(bundle).nonVacuity = { method: "none", status: "unknown", limitReached: false }; };
  const violating = (bundle: Bundle) => {
    unknown(bundle);
    const of = target(bundle);
    of.status = "VIOLATION";
    of.reasonCode = "POSTCONDITION_VIOLATED";
    of.backend!.decision = "timeout";
  };
  // Proved obligations and no known input.
  const inconclusive = (bundle: Bundle) => {
    unknown(bundle);
    target(bundle).status = "INCONCLUSIVE";
    target(bundle).reasonCode = "PRECONDITION_INHABITATION_UNKNOWN";
  };
  assert.deepEqual(await found(inconclusive, violating), [item(0, "resource_limit"), item(0, "status")]);
  const vacuous = (bundle: Bundle) => {
    const of = target(bundle);
    of.nonVacuity = { method: "silicon", status: "impossible", limitReached: false };
    of.status = "INPUT_ERROR";
    of.reasonCode = "VACUOUS_CONTRACT";
    delete of.backend;
  };
  assert.deepEqual(await found(vacuous, violating), [item(0, "resource_limit"), item(0, "receipt")]);
});

test("the result: a difference of this computer alone is undecided", () => {
  const of = (...items: Difference["item"][]) => resultOf(items.map((name) => item(0, name)));
  assert.deepEqual(of(), { result: "match", exitCode: 0 });
  for (const name of ["toolchain", "replay", "resource_limit"] as const) assert.deepEqual(of(name), { result: "undecided", exitCode: 3 });
  for (const name of ["bundle", "program", "obligations", "status", "reasonCode", "receipt"] as const) {
    assert.deepEqual(of("replay", name), { result: "mismatch", exitCode: 3 });
  }
});

test("verify tries the recorded witness first, and saves the recorded precondition program", { timeout: 600_000 }, async () => {
  const ran: string[] = [];
  const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
    [{ ...contract("abs", ["result > 5n"]), requires: ["x > 5n"] }]);
  const run = async (recorded: VerifyOptions["recorded"], out: string) => {
    ran.length = 0;
    const runner = standIn((program) => (ran.push(program.includes("assert false") ? "precondition" : "main"), {}));
    await verify({ ...options, out, runner, ...(recorded && { recorded }) });
    return readBundle(out);
  };
  const seven = [{ type: "bigint" as const, value: "7" }];
  const first = await run([{ witness: { arguments: seven, objects: [] }, precondition: true }], options.out);
  assert.deepEqual(first.receipt.targets[0]!.nonVacuity, { method: "candidate", status: "witness_found", witness: seven, limitReached: false, witnessDigest: witnessDigest(seven) });
  assert.deepEqual(ran, ["main"]);
  assert.match(first.files.get("targets/0/precondition.vpr")!.toString(), /assert false/);

  // One that fails its check is left out.
  for (const [i, witness] of [[{ type: "bigint" as const, value: "1" }], [{ type: "boolean" as const, value: true }], []].entries()) {
    const other = await run([{ witness: { arguments: witness, objects: [] } }], `${options.out}-${i}`);
    assert.deepEqual(other.receipt.targets[0]!.nonVacuity!.witness, [{ type: "bigint", value: "6" }]);
    assert.equal(other.files.has("targets/0/precondition.vpr"), false);
  }
});

test("a tool that fails in the repeat is a failure, not a difference", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
    [contract("abs", ["result === x"])]);
  await verify(options);
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat: ReproduceOptions = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  assert.deepEqual(await reproduce(repeat), { output: { result: "match", differences: [] }, exitCode: 0 });
  assert.deepEqual(await reproduce({ ...repeat, runner: standIn(() => ({ outcome: "internal_error" })) }),
    { output: { status: "TOOL_ERROR", reasonCode: "RUNNER_FAILED" }, exitCode: 3 });
  assert.deepEqual(readdirSync(at("work")), []);
});

test("a removed precondition program of a witness from Silicon is noticed", { timeout: 600_000 }, async () => {
  // No candidate is the root of the number: only the counterexample of the runner holds it.
  const runner = standIn((program) => {
    if (!program.includes("assert false")) return {};
    const [, member, name] = /^method (\w+)\((\w+): Int/m.exec(program)!;
    return { errors: [{
      kind: "assert.failed", reason: "assertion.false", member: member!, start: null, end: null, message: "",
      counterexample: { [name!]: "123456789" },
    }] };
  });
  const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
    [{ ...contract("abs", ["result === 0n"]), requires: ["x * x === 15241578750190521n"] }]);
  // The main proof fails, so that the receipt need not list the precondition files.
  const failing = async (input: RunnerInput) => {
    const main = !readFileSync(input.programPath, "utf8").includes("assert false");
    return main ? standIn(() => ({ outcome: "timeout" }))(input) : runner(input);
  };
  await verify({ ...options, runner: failing });
  const bundle = await readBundle(options.out);
  assert.equal(bundle.receipt.targets[0]!.nonVacuity!.method, "silicon", JSON.stringify(bundle.receipt.targets[0]));
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat: ReproduceOptions = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: failing };
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });

  const receipt = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
  receipt.artifacts = receipt.artifacts.filter((entry: { relativePath: string }) => entry.relativePath !== "targets/0/precondition.vpr");
  rmSync(join(out, "targets/0/precondition.vpr"));
  writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
  // Its start stays, so the files of the bundle contradict each other. With the start gone too, only a repeat sees it.
  assert.equal(((await reproduce(repeat)).output as { reasonCode?: string }).reasonCode, "CORRUPT_EVIDENCE");
  const started = JSON.parse(readFileSync(join(out, "invocations.json"), "utf8"));
  started.runs = started.runs.filter((one: { tool: string }) => one.tool !== "precondition");
  resave(out, "invocations.json", JSON.stringify(started));
  // Its log still says that it ran.
  assert.equal(((await reproduce(repeat)).output as { reasonCode?: string }).reasonCode, "CORRUPT_EVIDENCE");
  const kept = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
  kept.artifacts = kept.artifacts.filter((entry: { relativePath: string }) => entry.relativePath !== "targets/0/precondition-log.txt");
  rmSync(join(out, "targets/0/precondition-log.txt"));
  writeFileSync(join(out, "receipt.json"), JSON.stringify(kept));
  assert.deepEqual((await reproduce(repeat)).output,
    { result: "mismatch", differences: [{ target: 0, item: "program" }, { target: 0, item: "receipt" }] });
});

test("a path that a bundle cannot hold gives INVALID_PROJECT and a receipt without source", { timeout: 600_000 }, async () => {
  const { at, options } = setup({
    "tsconfig.json": "{}",
    "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n",
    "src/x.saved/other.ts": "export {};\n",
    "src/link.ts": "export {};\n",
  }, [contract("abs", ["result === x"])]);
  const { output } = await verify(options);
  assert.equal(output.reasonCode, "INVALID_PROJECT", JSON.stringify(output));
  const bundle = await readBundle(at("out/run"));
  assert.equal(bundle.source.size, 0);
  assert.equal(bundle.links, undefined);
  // Nothing can be repeated, and the output says why.
  const { lockPath, host, workDir, configPath, out } = options;
  const repeated = await reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, runner: standIn() });
  assert.deepEqual(repeated, { exitCode: 3, output: {
    result: "mismatch", differences: [{ target: null, item: "bundle" }],
    message: "the run of this bundle ended before any proof, with INVALID_PROJECT, so there is nothing to repeat",
  } });
  assert.equal(loadSchema("command-output")(repeated.output), null);
});

test("a recorded witness with another number of values or another type is not passed on", { timeout: 600_000 }, async () => {
  const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
    [contract("abs", ["result > 0n"])]);
  const rejecting = standIn((program) => {
    const found = /^method (\w+)/m.exec(program);
    return program.includes("assert false") || !found ? {} : { outcome: "timeout" };
  });
  const value = { type: "bigint" as const, value: "-7" };
  const input = { arguments: [value], objects: [] };
  const cases = [[[value], input], [[value, value], undefined], [[], undefined], [[{ type: "boolean" as const, value: true }], undefined]] as const;
  for (const [i, [recorded, expected]] of cases.entries()) {
    let passed: unknown = "replay did not run";
    const replay: VerifyOptions["replay"] = async (given) => {
      passed = given.recorded;
      return { replay: { status: "no_violation_found" }, inputs: [], outcomes: [] };
    };
    await verify({ ...options, out: `${options.out}-${i}`, runner: rejecting, replay, recorded: [{ replayWitness: { arguments: [...recorded], objects: [] } }] });
    assert.deepEqual(passed, expected, JSON.stringify(recorded));
  }
});

test("a links.json that names a path twice is refused", { timeout: 600_000 }, async () => {
  const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
    [contract("abs", ["result === x"])]);
  await verify(options);
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat: ReproduceOptions = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  const pristine = readFileSync(join(out, "receipt.json"), "utf8");
  const links = JSON.parse(readFileSync(join(out, "links.json"), "utf8"));
  const link = { path: "a", target: "b" };
  for (const twice of [{ links: [link, { ...link, target: "c" }] }, { unreadFiles: ["a", "a"] }, { unreadFiles: ["a"], unreadFolders: ["a"] }]) {
    const text = JSON.stringify({ ...links, ...twice });
    writeFileSync(join(out, "links.json"), text);
    const receipt = JSON.parse(pristine);
    Object.assign(receipt.artifacts.find((entry: { relativePath: string }) => entry.relativePath === "links.json"),
      { sha256: h(text), sizeBytes: Buffer.byteLength(text) });
    writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
    const output = { status: "TOOL_ERROR", reasonCode: "CORRUPT_EVIDENCE", result: "mismatch", differences: [{ target: null, item: "bundle" }] };
    assert.deepEqual(await reproduce(repeat), { output, exitCode: 3 }, text);
  }
});

test("a target whose bytes under the contract's name and under the compiler's name differ is refused", async (t) => {
  const dir = mkdtempSync(join(root, "g-"));
  const text = (body: string) => Buffer.from(`export function f(x: bigint): bigint {\n  return ${body};\n}\n`);
  const missed: string[] = [];
  const project = await openProject({
    projectFile: join(dir, "tsconfig.json"),
    projectCompiler: "skip", start: DIRECT,
    source: {
      projectPath: ".",
      files: [
        { path: "src/a.ts", bytes: text("x ") },
        { path: "src/b.ts", bytes: text("0n") },
        { path: "tsconfig.json", bytes: Buffer.from('{"files":["src/b.ts"]}') },
      ],
      links: [{ path: "src/a.ts", target: "src/b.ts" }],
      unreadFiles: [],
      unreadFolders: [],
      missed: (paths) => missed.push(...paths),
    },
  });
  t.after(() => project.close());
  await assert.rejects(project.target("src/a.ts", "f"), { reasonCode: "SOURCE_CHANGED" });
  assert.deepEqual(missed, ["src/a.ts"]);
});

const FOUND = "export function abs(x: bigint): bigint {\n  return x;\n}\n";

test("the temporary folder may be behind a link", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [contract("abs", ["result === x"])]);
  await verify(options);
  const { lockPath, host, workDir, configPath, out } = options;
  symlinkSync(workDir, at("through"));
  const found = await reproduce({ bundle: out, lockPath, host, workDir: at("through"), configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() });
  assert.deepEqual(found.output, { result: "match", differences: [] });
  assert.deepEqual(readdirSync(at("work")), []);
});

test("a receipt with a witness longer than an input may be is corrupt evidence", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [contract("abs", ["result === x"])]);
  await verify(options);
  const { lockPath, host, workDir, configPath, out } = options;
  const receipt = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
  // 128 KiB, counted as the design counts the text of an input: the digits and 100 bytes for each value.
  const run = async (digits: number) => {
    receipt.targets[0].nonVacuity.witness = [{ type: "bigint", value: "9".repeat(digits) }];
    receipt.targets[0].nonVacuity.witnessDigest = witnessDigest(receipt.targets[0].nonVacuity.witness);
    writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
    return (await reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() })).output;
  };
  assert.deepEqual(await run(128 * 1024 - 100), { result: "match", differences: [] });
  assert.deepEqual(await run(128 * 1024 - 99),
    { status: "TOOL_ERROR", reasonCode: "CORRUPT_EVIDENCE", result: "mismatch", differences: [{ target: null, item: "bundle" }] });
  assert.deepEqual(readdirSync(at("work")), []);
});

// Changes a written bundle and makes its hashes right again.
function rewrite(out: string, change: (receipt: any, links: any) => void): void {
  const receipt = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
  const links = JSON.parse(readFileSync(join(out, "links.json"), "utf8"));
  change(receipt, links);
  const text = JSON.stringify(links);
  const entry = receipt.artifacts.find((of: any) => of.relativePath === "links.json");
  if (entry) {
    writeFileSync(join(out, "links.json"), text);
    Object.assign(entry, { sha256: h(text), sizeBytes: Buffer.byteLength(text) });
  }
  receipt.inputs.snapshotDigest = h(receipt.artifacts
    .flatMap((of: any) => {
      const path = /^source\/(.*)\.saved$/.exec(of.relativePath)?.[1];
      return path === undefined ? [] : [{ path, line: `${of.sha256} ${path}\n` }];
    })
    .sort((a: any, b: any) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
    .map(({ line }: any) => line)
    .join(""));
  writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
}

// Removes saved files and their entries.
function unsave(out: string, receipt: any, which: RegExp): string[] {
  const gone = receipt.artifacts.filter((of: any) => which.test(of.relativePath));
  for (const { relativePath } of gone) rmSync(join(out, relativePath));
  receipt.artifacts = receipt.artifacts.filter((of: any) => !gone.includes(of));
  return gone.map((of: any) => of.relativePath.slice("source/".length, -".saved".length));
}

// A package that node_modules links to. The include patterns list its folder, so links.json has the link
// of the folder and that of the imported file in it. Under its real name the file imports x/t.ts.
test("a linked folder repeats, and without the pair of a file inside it there is a mismatch", { timeout: 600_000 }, async () => {
  const { at, options } = setup({
    "tsconfig.json": '{"include":["src","node_modules/pkg"]}',
    "src/abs.ts": 'import "pkg/f.ts";\nexport function abs(x: bigint): bigint {\n  return x;\n}\n',
    "x/y/f.ts": 'import "../t.ts";\n',
    "x/t.ts": "export {};\n",
    "node_modules/t.ts": "export {};\n",
  }, [contract("abs", ["result === x"])]);
  symlinkSync("../x/y", at("app/node_modules/pkg"));
  const { output } = await verify(options);
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat: ReproduceOptions = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });

  rewrite(out, (receipt, links) => {
    const kept = links.links.filter(({ path }: any) => !path.endsWith("/pkg/f.ts"));
    assert.equal(kept.length, links.links.length - 1);
    links.links = kept;
    // What was read through the pair is left out too: the file under its real name and its import. Then
    // x/ is a folder that no saved file shows.
    assert.equal(unsave(out, receipt, /\/x\/(y\/f|t)\.ts\.saved$/).length, 2);
    links.unreadFolders = [kept[0].target.replace(/\/y$/, "")];
  });
  rmSync(join(out, "source", JSON.parse(readFileSync(join(out, "receipt.json"), "utf8")).inputs.projectPath, "x"), { recursive: true });
  assert.equal((await reproduce(repeat)).exitCode, 3);
});

test("a bundle whose scope was edited is not a match", { timeout: 600_000 }, async () => {
  const { options } = setup({ "tsconfig.json": '{"compilerOptions":{"strict":false}}', "src/abs.ts": FOUND },
    [contract("abs", ["result === x"])]);
  await verify(options);
  const { lockPath, host, workDir, configPath, out } = options;
  const receipt = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
  assert.equal(receipt.scope, "run");
  // With the reasons under `absent` that follow from the edited scope, so that the receipt itself is in order.
  writeFileSync(join(out, "receipt.json"), JSON.stringify(explained({ ...receipt, scope: "targets" })));
  const { output } = await reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() });
  assert.deepEqual(output, { result: "mismatch", differences: [{ target: null, item: "receipt" }] });
});

// Two files, proved, as a bundle and the options that repeat it.
async function proved(project: Record<string, string> = {}, runner = standIn()) {
  const made = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND, ...project }, [contract("abs", ["result === x"])]);
  await verify({ ...made.options, runner });
  const { lockPath, host, workDir, configPath, out } = made.options;
  const repeat: ReproduceOptions = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  return { ...made, out, repeat };
}
const BUNDLE = {
  status: "TOOL_ERROR", reasonCode: "CORRUPT_EVIDENCE", result: "mismatch", differences: [{ target: null, item: "bundle" }],
};

test("reproduce says that another build made the bundle, and judges nothing", { timeout: 600_000 }, async () => {
  const { out, repeat } = await proved();
  const receipt = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
  receipt.toolchain.codeDigest = "0".repeat(64);
  writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
  resave(out, "toolchain.json", JSON.stringify({ schemaVersion: 2, ...receipt.toolchain }));
  const { output, exitCode } = await reproduce(repeat);
  assert.equal(exitCode, 3);
  assert.deepEqual(output, {
    result: "undecided", differences: [{ target: null, item: "toolchain" }],
    message: "the bundle was made by another build of Viper-TS, whose checks differ from those of this one: nothing was repeated, " +
      "so its results are neither confirmed nor refuted here. Repeat it with the build that made it, or verify the source again.",
  });
  assert.equal(loadSchema("command-output")(output), null);
});

test("a bundle whose file was changed is a tool error for corrupt evidence, with exit code 3", { timeout: 600_000 }, async () => {
  const { out, repeat } = await proved();
  writeFileSync(join(out, "contracts.json"), "{}");
  const { output, exitCode } = await reproduce(repeat);
  assert.deepEqual(output, BUNDLE);
  assert.equal(exitCode, 3);
  assert.equal(loadSchema("command-output")(output), null);
});

test("a file that the compiler reads and the bundle only names gives a bundle difference", { timeout: 600_000 }, async () => {
  const { out, repeat } = await proved({ "src/abs.ts": `import "./dep.ts";\n${FOUND}`, "src/dep.ts": "export {};\n" });
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
  rewrite(out, (receipt, links) => {
    links.unreadFiles = [...links.unreadFiles, ...unsave(out, receipt, /dep\.ts\.saved$/)].sort();
  });
  assert.deepEqual((await reproduce(repeat)).output, BUNDLE);
});

test("the compiler of the project is not looked for, wherever the temporary folder is", { timeout: 600_000 }, async () => {
  const { repeat } = await proved();
  // Beside this folder there is no node_modules with the approved compiler.
  const workDir = mkdtempSync(join(root, "w-"));
  assert.deepEqual((await reproduce({ ...repeat, workDir })).output, { result: "match", differences: [] });
});

test("--timeout-ms replaces the saved time limit", { timeout: 600_000 }, async () => {
  const { repeat } = await proved();
  const limits: number[] = [];
  const runner = standIn();
  const seeing: ReproduceOptions["runner"] = (given) => (limits.push(given.timeoutMs), runner(given));
  await reproduce({ ...repeat, runner: seeing });
  await reproduce({ ...repeat, runner: seeing, timeoutMs: 90_000 });
  assert.deepEqual(limits, [60_000, 90_000]);
});

test("a bundle without what a proof needs is refused", { timeout: 600_000 }, async () => {
  // Not proved, because a receipt with a proof is already invalid without these.
  const { out, repeat } = await proved({}, standIn(() => ({ outcome: "timeout" })));
  const pristine = readFileSync(join(out, "receipt.json"), "utf8");
  const files = Object.fromEntries(["links.json", "contracts.json"].map((name) => [name, readFileSync(join(out, name))]));
  const without: [string, (receipt: any) => void][] = [
    ...Object.keys(files).map((name): [string, (receipt: any) => void] => [name, (receipt) => {
      rmSync(join(out, name));
      receipt.artifacts = receipt.artifacts.filter((of: any) => of.relativePath !== name);
    }]),
    ["projectPath", (receipt) => { delete receipt.inputs.projectPath; }],
    ["projectFile", (receipt) => { delete receipt.inputs.projectFile; }],
  ];
  for (const [name, change] of without) {
    const receipt = JSON.parse(pristine);
    change(receipt);
    writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
    assert.deepEqual((await reproduce(repeat)).output, BUNDLE, name);
    for (const [file, bytes] of Object.entries(files)) writeFileSync(join(out, file), bytes);
    writeFileSync(join(out, "receipt.json"), pristine);
  }
});

test("a repeat that gives no receipt, or a failed run, is a failure", { timeout: 600_000 }, async () => {
  const { repeat } = await proved();
  assert.deepEqual((await reproduce({ ...repeat, compiler: "/bin/false" })).output,
    { status: "TOOL_ERROR", reasonCode: "COMPILER_FAILED" });
  // The bundle of the repeat cannot be written: its folder is taken.
  const runner = standIn();
  const taking: ReproduceOptions["runner"] = (given) => {
    writeFileSync(join(dirname(dirname(dirname(given.programPath))), "run"), "");
    return runner(given);
  };
  assert.deepEqual((await reproduce({ ...repeat, runner: taking })).output, { status: "TOOL_ERROR", reasonCode: "OUTPUT_EXISTS" });
  // The bundle records that the runner failed for the target, and in the repeat the whole run fails.
  const broken = await proved({}, standIn(() => ({ outcome: "internal_error" })));
  assert.deepEqual((await reproduce({ ...broken.repeat, compiler: "/bin/false" })).output,
    { status: "TOOL_ERROR", reasonCode: "COMPILER_FAILED" });
});

test("the recorded replay witness is tried in the repeat", { timeout: 600_000 }, async () => {
  const value = (of: string) => [{ type: "bigint" as const, value: of }];
  // Finds the violation at the recorded witness, or else at `first`.
  const replay = (first: string): ReproduceOptions["replay"] => withStart(async ({ recorded }) => {
    const found: TargetResult["replay"] = {
      status: "violation_found", witness: recorded ? toFile(recorded) : value(first), clauseId: "ensures[0]",
      concreteOutcome: { returned: { type: "bigint", value: "0" } }, executionIdentity: IDENTITY,
    };
    return { replay: found, inputs: [], outcomes: [], record: recordOf(IDENTITY, found) as never };
  });
  const rejecting = standIn((program) => (/^method /m.test(program) && !program.includes("assert false") ? { outcome: "timeout" } : {}));
  const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [contract("abs", ["result > x"])]);
  await verify({ ...options, runner: rejecting, replay: replay("5") });
  const { lockPath, host, workDir, configPath, out } = options;
  assert.equal((await readBundle(out)).receipt.targets[0]!.replay!.status, "violation_found");
  const found = await reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: rejecting, replay: replay("6") });
  assert.deepEqual(found.output, { result: "match", differences: [] });
});

test("the results of the two programs are compared", async () => {
  const result = JSON.parse(made.files.get("targets/0/runner-result.json")!.toString());
  assert.deepEqual(await found(undefined, (b) => { b.files.set("targets/0/runner-result.json", json({ ...result, outcome: "x" })); }),
    [item(0, "receipt")]);
  const precondition = (members: string[] | undefined, outcome = "verification_failure") => (bundle: Bundle) => {
    bundle.files.set("targets/0/precondition.vpr", Buffer.from("p")).set("targets/0/precondition-log.txt", Buffer.from("log"))
      .set("targets/0/precondition-result.json", json({ outcome, checkedMembers: members }));
  };
  assert.deepEqual(await found(precondition(["a"]), precondition(["b"])), [item(0, "receipt")]);
  // The recorded input of Silicon is tried first, so the repeat does not run the program. The recorded
  // result must be the one that gives such an input.
  const silicon = (change: (bundle: Bundle) => void) => async (run: (bundle: Bundle) => void) => found((b) => {
    target(b).nonVacuity!.method = "silicon";
    run(b);
    change(b);
  }, (b) => { b.files.set("targets/0/precondition.vpr", Buffer.from("p")); });
  const skipped = silicon(() => {});
  assert.deepEqual(await skipped(precondition(["a"])), []);
  assert.deepEqual(await skipped(precondition(["a"], "success")), [item(0, "receipt")]);
  for (const gone of ["precondition-result.json", "precondition-log.txt"]) {
    assert.deepEqual(await silicon((b) => { b.files.delete(`targets/0/${gone}`); })(precondition(["a"])), [item(0, "receipt")], gone);
  }
});

// A name is at most 255 bytes, and a saved file gets ".saved" behind it.
test("a projectPath that cannot be a folder is a bundle difference", { timeout: 600_000 }, async () => {
  const { out, repeat } = await proved({ "tsconfig.json": '{"compilerOptions":{"strict":false}}' });
  const pristine = readFileSync(join(out, "receipt.json"), "utf8");
  // The second is within the limit of a path, but not behind the temporary folder.
  for (const projectPath of ["a".repeat(300), Array.from({ length: 20 }, () => "a".repeat(202)).join("/")]) {
    const receipt = JSON.parse(pristine);
    receipt.scope = "targets";
    receipt.inputs.projectPath = projectPath;
    writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
    assert.deepEqual((await reproduce(repeat)).output, BUNDLE, projectPath.slice(0, 20));
  }
});

test("obligations.json has the form of its schema", () => {
  const check = loadSchema("obligations");
  assert.equal(check(JSON.parse(made.files.get("targets/0/obligations.json")!.toString())), null);
});

test("obligations.json is compared as bytes", async () => {
  const saved = made.files.get("targets/0/obligations.json")!.toString();
  assert.deepEqual(await found((b) => { b.files.set("targets/0/obligations.json", Buffer.from(saved.replace("{", '{"obligations":[],'))); }),
    [item(0, "obligations")]);
});

test("replay.json: a run has one of a value, an error and noResult, and noResult breaks no clause", () => {
  const check = loadSchema("replay");
  const of = (run: object) => check(JSON.parse(replayFile([{ input: input("1"), ...run }]).toString()));
  const returned = { type: "bigint", value: "1" };
  assert.equal(of({ noResult: true, violates: null }), null);
  for (const run of [
    { noResult: true, violates: "ensures[0]" },
    { noResult: true, returned, violates: null },
    { noResult: true, returned, violates: "ensures[0]" },
    { noResult: true, threw: { name: "E", message: "" }, violates: "ensures[0]" },
    { violates: null },
  ]) assert.notEqual(of(run), null, JSON.stringify(run));
});

// Replaces one saved file of a written bundle and makes its hash right again.
function resave(out: string, path: string, text: string): void {
  const receipt = JSON.parse(readFileSync(join(out, "receipt.json"), "utf8"));
  Object.assign(receipt.artifacts.find((of: any) => of.relativePath === path), { sha256: h(text), sizeBytes: Buffer.byteLength(text) });
  writeFileSync(join(out, path), text);
  writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
}

// A key written twice: a reader sees the first value, and JSON.parse takes the last.
const twice = (saved: string, first: string) => saved.replace("{", `{${first},`);

// Not JSON, the two fields that are compared without the others that the schema requires, and a second `outcome`.
const wrongForms = (saved: string) => {
  const { outcome, checkedMembers } = JSON.parse(saved);
  return ["{", JSON.stringify({ outcome, checkedMembers }), twice(saved, '"outcome":"verification_failure"')];
};

test("a saved runner result with a wrong form is a bundle difference", { timeout: 600_000 }, async () => {
  const { out, repeat } = await proved();
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
  const path = "targets/0/runner-result.json";
  for (const text of wrongForms(readFileSync(join(out, path), "utf8"))) {
    resave(out, path, text);
    assert.deepEqual((await reproduce(repeat)).output, BUNDLE, text);
  }
});

test("a toolchain.json that writes a key twice is a bundle difference", { timeout: 600_000 }, async () => {
  const { out, repeat } = await proved();
  const saved = readFileSync(join(out, "toolchain.json"), "utf8");
  resave(out, "toolchain.json", twice(saved, '"schemaVersion":"certified by X"'));
  assert.deepEqual((await reproduce(repeat)).output, BUNDLE);
});

test("a saved precondition result with a wrong form is a bundle difference", { timeout: 600_000 }, async () => {
  const runner = standIn(() => ({ outcome: "success" }));
  const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND },
    [{ ...contract("abs", ["result === x"]), requires: ["x > 5n && x < 3n"] }]);
  assert.equal((await verify({ ...options, runner })).output.status, "INPUT_ERROR");
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat: ReproduceOptions = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner };
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
  const path = "targets/0/precondition-result.json";
  for (const text of wrongForms(readFileSync(join(out, path), "utf8"))) {
    resave(out, path, text);
    assert.deepEqual((await reproduce(repeat)).output, BUNDLE, text);
  }
});

// A runner that was stopped, or that crashed, can leave half a result. verify saves it as it is.
function halfResult(failing: (program: string) => boolean, outcome: Outcome): ReproduceOptions["runner"] & {} {
  return async (input) => {
    const run = await standIn()(input);
    if (!failing(readFileSync(input.programPath, "utf8"))) return run;
    return { ...run, outcome, result: null, resultBytes: Buffer.from('{"schemaVersion":1,'), failure: outcome, exitCode: null };
  };
}

test("half a result of a runner that gave none is not a bundle difference", { timeout: 600_000 }, async () => {
  for (const outcome of ["timeout", "out_of_memory", "internal_error"] as const) {
    const runner = halfResult(() => true, outcome);
    const { out, repeat } = await proved({}, runner);
    assert.ok((await readBundle(out)).files.has("targets/0/runner-result.json"));
    const { output } = await reproduce({ ...repeat, runner });
    assert.ok("differences" in output && output.differences.every(({ item }) => item !== "bundle"), JSON.stringify(output));
  }
});

test("half a result of a precondition program that gave none is not a bundle difference", { timeout: 600_000 }, async () => {
  const precondition = (program: string) => !/^method m_abs/m.test(program) || program.includes("assert false");
  for (const outcome of ["timeout", "out_of_memory", "internal_error"] as const) {
    const runner = halfResult(precondition, outcome);
    const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND },
      [{ ...contract("abs", ["result === x"]), requires: ["x > 5n && x < 3n"] }]);
    await verify({ ...options, runner });
    const { lockPath, host, workDir, configPath, out } = options;
    assert.ok((await readBundle(out)).files.has("targets/0/precondition-result.json"));
    const { output } = await reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner });
    assert.ok("differences" in output && output.differences.every(({ item }) => item !== "bundle"), JSON.stringify(output));
  }
});

// A run that can reach a limit or fail, also with a complete result file of its own.
function ownResult(failing: (program: string) => boolean, outcome: Outcome): ReproduceOptions["runner"] & {} {
  return async (input) => {
    const run = await standIn()(input);
    if (!failing(readFileSync(input.programPath, "utf8"))) return run;
    const result = { ...run.result!, outcome, errors: [] };
    return { ...run, outcome, result, resultBytes: Buffer.from(JSON.stringify(result)) };
  };
}

test("a complete JSON value with a wrong form is a bundle difference also for a target without a proof", { timeout: 600_000 }, async () => {
  const precondition = (program: string) => program.includes("assert false");
  const main = (program: string) => !precondition(program);
  const cases = [
    ["precondition-result.json", standIn()],
    ["precondition-result.json", ownResult(precondition, "timeout")],
    ["runner-result.json", ownResult(main, "timeout")],
    ["runner-result.json", ownResult(main, "internal_error")],
  ] as const;
  for (const [name, runner] of cases) {
    const requires = name === "precondition-result.json" ? ["x > 5n && x < 3n"] : [];
    const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [{ ...contract("abs", ["result === x"]), requires }]);
    await verify({ ...options, runner });
    const { lockPath, host, workDir, configPath, out } = options;
    const repeat: ReproduceOptions = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner };
    assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
    const path = `targets/0/${name}`;
    // The complete JSON values, each in place of what verify saved.
    const saved = readFileSync(join(out, path), "utf8");
    for (const text of wrongForms(saved).slice(1)) {
      resave(out, path, text);
      assert.deepEqual((await reproduce(repeat)).output, BUNDLE, `${name} ${text}`);
    }
  }
});

test("an unsupported platform is UNSUPPORTED with exit code 2, and nothing is compared", { timeout: 600_000 }, async () => {
  const { repeat } = await proved();
  const real = Object.getOwnPropertyDescriptor(process, "arch")!;
  Object.defineProperty(process, "arch", { ...real, value: "arm64" });
  try {
    const output = { status: "UNSUPPORTED", reasonCode: "UNSUPPORTED_PLATFORM" };
    assert.deepEqual(await reproduce(repeat), { output, exitCode: 2 });
    assert.equal(loadSchema("command-output")(output), null);
  } finally {
    Object.defineProperty(process, "arch", real);
  }
});

test("a bundle of an older receipt version is answered by name, not as a false one", { timeout: 600_000 }, async () => {
  const { out, repeat } = await proved();
  rewrite(out, (receipt) => (receipt.schemaVersion = 1));
  const message = "the bundle has receipt schema version 1 and this version of Viper-TS reads versions 2 to 4: repeat it with the version that made it";
  const output = { status: "UNSUPPORTED", reasonCode: "UNSUPPORTED_RECEIPT_VERSION", message };
  assert.deepEqual(await reproduce(repeat), { output, exitCode: 2 });
  assert.equal(loadSchema("command-output")(output), null);
  // The current version is readable, so the original bundle matches again.
  rewrite(out, (receipt) => (receipt.schemaVersion = 4));
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
});

// The repeated run writes the version of the bundle, so that its files can be compared byte for byte.
test("a bundle of each of the versions 2 and 3 is repeated in its own version", { timeout: 600_000 }, async () => {
  for (const receiptVersion of [2, 3, undefined] as const) {
    const made = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [contract("abs", ["result === x"])]);
    await verify({ ...made.options, ...(receiptVersion && { receiptVersion }) });
    const { lockPath, host, workDir, configPath, out } = made.options;
    const repeat = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
    assert.equal((await readBundle(out)).receipt.schemaVersion, receiptVersion ?? 4);
    assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
  }
});

test("a version 3 bundle repeats successfully without a claim result", { timeout: 600_000 }, async () => {
  const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [contract("abs", ["result === x"])]);
  await verify({ ...options, receiptVersion: 3 });
  const saved = await readBundle(options.out);
  assert.equal(saved.receipt.schemaVersion, 3);
  const claim = saved.receipt.targets[0]!.claim!;
  assert.equal(Object.hasOwn(claim, "result"), false);
  const { lockPath, host, workDir, configPath, out } = options;
  const repeated = await reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() });
  assert.deepEqual(repeated, { output: { result: "match", differences: [] }, exitCode: 0 });
});

// R-SEC-04: the recorded identity of the execution is that of replay.json and, when both runs have one, of
// the repeated run. A failed replay is compared too.
test("a forged or removed execution identity of a replay that did not finish is noticed", async () => {
  const file = replayFile([stopped("1")]);
  const honest = replayed({ status: "failed", executionIdentity: IDENTITY }, file);
  const with_ = (executionIdentity: typeof IDENTITY | undefined) => (bundle: Bundle) => {
    honest(bundle);
    target(bundle).replay = { status: "failed", ...(executionIdentity && { executionIdentity }) };
  };
  const forged = { ...IDENTITY, harnessSha256: "f".repeat(64) };
  assert.deepEqual(await found(honest, honest), []);
  assert.deepEqual(await found(with_(forged), honest), [item(0, "bundle"), item(0, "receipt")]);
  assert.deepEqual(await found(with_(undefined), honest), [item(0, "bundle")]);
  // Beside a file that was forged with it, only the repeated run shows the difference.
  const both = (bundle: Bundle) => replayed({ status: "failed", executionIdentity: forged }, replayFile([stopped("1")], forged))(bundle);
  assert.deepEqual(await found(both, honest), [item(0, "receipt")]);
  // An identity without the file that records the runs.
  const fileless = (bundle: Bundle) => {
    replayed({ status: "failed", executionIdentity: IDENTITY })(bundle);
    bundle.files.delete("targets/0/replay.json");
  };
  assert.deepEqual(await found(fileless, honest), [item(0, "bundle")]);
  // What JSON.parse accepts without a word: a key written twice, of which it drops the first, and bytes that
  // are not UTF-8.
  const twice = file.toString().replace('"runs":', '"runs":[{"note":"3 violations"}],"runs":');
  for (const bytes of [Buffer.from(twice), Buffer.from(file.toString().replace('"1"', '"\xff"'), "latin1")]) {
    assert.deepEqual(await found(replayed({ status: "failed", executionIdentity: IDENTITY }, bytes), fileless), [item(0, "bundle")]);
  }
  // A long text with many escapes is what verify can save, and stays readable.
  const thrown = { input: input("1"), threw: { name: "Error", message: "\n".repeat(8_000_000) }, violates: null };
  const long = replayed({ status: "failed", executionIdentity: IDENTITY }, replayFile([thrown]));
  assert.deepEqual(await found(long, long), []);
  // A file without the schema's form does not count as no file.
  for (const status of ["failed", "unavailable"] as const) {
    for (const text of [`{"note":"3 violations seen"}`, "{}", "not JSON", `{"schemaVersion":1,"runs":[]}`]) {
      const stray = (bundle: Bundle) => {
        replayed({ status })(bundle);
        bundle.files.set("targets/0/replay.json", Buffer.from(text));
      };
      for (const repeat of ["failed", "unavailable"] as const) {
        assert.deepEqual(await found(stray, replayed({ status: repeat })), [item(0, "bundle")], `${status} ${text}`);
      }
    }
  }
});

test("a project that names its own folders by absolute paths repeats, also once it is gone", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [contract("abs", ["result === x"])]);
  writeFileSync(at("app/tsconfig.json"), JSON.stringify({
    compilerOptions: { rootDir: at("app/src"), outDir: at("app/out") }, include: [at("app/src")],
  }));
  const { output } = await verify(options);
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  rmSync(at("app"), { recursive: true });
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
});

// During a repeat no project is on disk, so a folder of the reproducer with the sender's project path says
// nothing about where a tool may be.
test("tools below a folder of the same name as the sender's project do not stop the repeat", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
    [contract("abs", ["result === x"])]);
  await verify(options);
  rmSync(at("app"), { recursive: true });
  mkdirSync(at("app/tools"), { recursive: true });
  renameSync(at("jdk"), at("app/tools/jdk"));
  renameSync(at("runner.jar"), at("app/tools/runner.jar"));
  renameSync(at("z3"), at("app/tools/z3"));
  const host = { schemaVersion: 1, javaPath: at("app/tools/jdk/bin/java"), runnerJarPath: at("app/tools/runner.jar"), z3Path: at("app/tools/z3"), confinePath: launcher() };
  writeFileSync(at("config.json"), JSON.stringify(host));
  const { lockPath, workDir, configPath, out } = options;
  const repeat: ReproduceOptions = { bundle: out, lockPath, host: {}, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  assert.deepEqual(await reproduce(repeat), { output: { result: "match", differences: [] }, exitCode: 0 });
});

test("a contract that names a link leading outside the project repeats", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": '{"files":["src/abs.ts"]}', "src/abs.ts": FOUND },
    [{ ...contract("abs", ["result === x"]), file: "src/linked.ts" }]);
  writeFileSync(at("outside.ts"), FOUND);
  symlinkSync(at("outside.ts"), at("app/src/linked.ts"));
  const { output } = await verify(options);
  assert.equal(output.reasonCode, "PATH_NOT_ALLOWED", JSON.stringify(output));
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
});

test("a file of a root that the host approved is read, recorded and repeated", { timeout: 600_000 }, async () => {
  const source = 'import type { N } from "../../deps/shared/types";\nexport function abs(x: N): N {\n  return x;\n}\n';
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": source }, [contract("abs", ["result === x"])]);
  mkdirSync(at("deps/shared"), { recursive: true });
  writeFileSync(at("deps/shared/types.ts"), "export type N = bigint;\n");
  const config = JSON.parse(readFileSync(options.configPath!, "utf8"));
  const approve = (externalRoots: string[]) => writeFileSync(options.configPath!, JSON.stringify({ ...config, externalRoots }));

  // Without the approval the project cannot be read.
  const refused = await verify(options);
  assert.equal(refused.output.reasonCode, "TYPE_ERROR", JSON.stringify(refused.output));

  approve([at("deps/shared")]);
  const out = at("out/approved");
  const { output } = await verify({ ...options, out });
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  assert.deepEqual((await readBundle(out)).receipt.inputs.externalRoots, ["../deps/shared"]);
  // The repeat takes the roots from the bundle and reads nothing of them from the disk.
  approve([]);
  rmSync(at("deps"), { recursive: true });
  const { lockPath, host, workDir, configPath } = options;
  const repeat = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
});

test("an approved root that is missing, is not a folder or passes through the project is refused", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [contract("abs", ["result === x"])]);
  mkdirSync(at("shared"));
  writeFileSync(at("file"), "");
  symlinkSync(at("shared"), at("app/link"));
  const config = JSON.parse(readFileSync(options.configPath!, "utf8"));
  for (const [i, root] of [at("none"), at("file"), at("app/link"), at("app/src"), "/"].entries()) {
    writeFileSync(options.configPath!, JSON.stringify({ ...config, externalRoots: [root] }));
    const { output } = await verify({ ...options, out: at(`out/${i}`) });
    assert.equal(output.reasonCode, "INVALID_HOST_CONFIG", `${root} ${JSON.stringify(output)}`);
  }
});

// Each project depends on its place on disk in a way that a search of the saved bytes for its path does not
// show. The project is made in /var/tmp, where no folder above it has a package.json, so that without more
// source/ stands for the project folder. With a root that the host approved below the temporary folder, in
// another top folder, it stands for "/".
const BY_PLACE: [name: string, disjoint: boolean, tsconfig: (dir: string, shared: string) => string][] = [
  ["paths that name an approved root by its absolute path", true,
    (_, shared) => JSON.stringify({ compilerOptions: { paths: { shared: [`${shared}/types.ts`] } }, include: ["src"] })],
  ...[false, true].flatMap((disjoint): typeof BY_PLACE => [
    [`an include with escaped slashes${disjoint ? ", base /" : ""}`, disjoint,
      (dir) => `{"include":[${JSON.stringify(join(dir, "app/src")).replaceAll("/", "\\/")}]}`],
    [`an include that climbs out of the project and back${disjoint ? ", base /" : ""}`, disjoint,
      () => '{"include":["../app/src"]}'],
  ]),
];

for (const [name, disjoint, tsconfig] of BY_PLACE) {
  test(`a project with ${name} repeats`, { timeout: 600_000 }, async (t) => {
    const parent = realpathSync(mkdtempSync("/var/tmp/viper-ts-place-"));
    const shared = mkdtempSync(join(root, "shared-"));
    t.after(() => [parent, shared].forEach((folder) => rmSync(folder, { recursive: true, force: true })));
    writeFileSync(join(shared, "types.ts"), "export type N = bigint;\n");
    const source = disjoint
      ? `import type { N } from "${name.startsWith("paths") ? "shared" : join(shared, "types")}";\nexport function abs(x: N): N {\n  return x;\n}\n`
      : FOUND;
    const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": source }, [contract("abs", ["result === x"])], parent);
    writeFileSync(at("app/tsconfig.json"), tsconfig(at("."), shared));
    const config = JSON.parse(readFileSync(options.configPath!, "utf8"));
    if (disjoint) writeFileSync(options.configPath!, JSON.stringify({ ...config, externalRoots: [shared] }));
    const { output } = await verify(options);
    assert.equal(output.status, "PROVED", JSON.stringify(output));
    // The repeat reads the project from the bundle only.
    rmSync(at("app"), { recursive: true });
    rmSync(shared, { recursive: true });
    writeFileSync(options.configPath!, JSON.stringify(config));
    const { lockPath, host, workDir, configPath, out } = options;
    const repeat = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
    assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
    assert.equal((await readBundle(out)).links!.absoluteBase, disjoint ? "/" : at("app"));
  });
}

test("a path that links.json says leads outside, and that no run asks about, is a difference", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [contract("abs", ["result === x"])]);
  const { output } = await verify(options);
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  // Rewritten without a change, it still matches.
  rewrite(out, () => {});
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
  rewrite(out, (receipt, links) => (links.outside = [join(receipt.inputs.projectPath, "src/never-there.ts")]));
  assert.deepEqual((await reproduce(repeat)).output, { result: "mismatch", differences: [{ target: null, item: "receipt" }] });
  // Without the folder that source/ stands for there is nothing to answer from.
  rewrite(out, (_, links) => {
    delete links.outside;
    delete links.absoluteBase;
  });
  assert.deepEqual((await reproduce(repeat)).output,
    { status: "TOOL_ERROR", reasonCode: "CORRUPT_EVIDENCE", result: "mismatch", differences: [{ target: null, item: "bundle" }] });
});

// The folder that source/ stands for is recorded for every project, so each folder name must be held.
test("a project below a folder with a line feed in its name repeats", { timeout: 600_000 }, async (t) => {
  // In /var/tmp, where no folder above has a package.json, so that the line feed is above the recorded folder.
  const parent = realpathSync(mkdtempSync("/var/tmp/viper-ts-line\nfeed-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const { options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [contract("abs", ["result === x"])], parent);
  const { output } = await verify(options);
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
});

// A receipt of an older profile stays readable byte for byte: otherwise reproduce would call the bundle
// corrupt before it compares the tools. `undecided` has exit code 3 (§9 of the spec).
async function storedBundles(folder: string) {
  const { options } = setup({ "tsconfig.json": "{}" }, []);
  for (const name of ["proved", "violation"]) {
    const bundle = fileURLToPath(new URL(`fixtures/${folder}/${name}`, import.meta.url));
    await readBundle(bundle);
    const { output, exitCode } = await reproduce({ ...options, bundle });
    const { message, ...found } = output as { message?: string };
    assert.deepEqual([found, exitCode], [{ result: "undecided", differences: [item(null, "toolchain")] }, 3], name);
    assert.match(String(message), /^the bundle was made (by another build of Viper-TS|with other tools)/, name);
  }
}

test("a stored m2 bundle gives the toolchain difference and nothing else", async () => {
  await storedBundles("m2-bundles");
});

test("a stored m3 bundle gives the toolchain difference and nothing else", async () => {
  await storedBundles("m3-bundles");
});


test("a changed effect of a claim and a removed assumption are differences", async () => {
  const effect = (bundle: Bundle) => {
    target(bundle).claim!.effects.push({ id: "effects[0]", root: "x", field: "value", mode: "read" });
  };
  assert.deepEqual(await found(effect), [item(0, "receipt")]);
  assert.deepEqual(await found((bundle) => { target(bundle).claim!.assumptions.pop(); }), [item(0, "receipt")]);
});

test("an input of replay.json is found again however its keys are ordered", async () => {
  const run = (input: object, returned: string) => ({ input, returned: { type: "bigint", value: returned }, violates: null });
  const fields = { value: { type: "bigint", value: "1" }, open: { type: "boolean", value: true } };
  const reordered = { open: fields.open, value: fields.value };
  const of = (given: typeof fields, returned: string) => (bundle: Bundle) => {
    replayed(NONE, replayFile([run({ arguments: [{ type: "record", ref: "o0" }], objects: [{ id: "o0", fields: given }] }, returned)]))(bundle);
    target(bundle).claim!.inputDomain = [{ name: "x", type: "record", fields: [{ name: "value", type: "bigint" }, { name: "open", type: "boolean" }] }];
  };
  assert.deepEqual(await found(of(fields, "1"), of(reordered, "1")), []);
  assert.deepEqual(await found(of(fields, "1"), of(reordered, "2")), [item(0, "receipt")]);
});

test("a recorded undeclared access must be found again: the same operation, object and field", async () => {
  const write = { operation: "write" as const, object: "o0", field: "value" };
  const accessed = (effect: typeof write | { operation: "read"; object: string; field: string }) => (bundle: Bundle) => {
    rejected(bundle, { ...violation!, clauseId: null, effect });
    target(bundle).status = "VIOLATION";
    target(bundle).reasonCode = "EFFECT_VIOLATED";
  };
  assert.deepEqual(await found(accessed(write), accessed({ ...write })), []);
  for (const other of [{ ...write, operation: "read" as const }, { ...write, object: "o1" }, { ...write, field: "open" }]) {
    assert.deepEqual(await found(accessed(write), accessed(other)), [item(0, "receipt")], JSON.stringify(other));
  }
});

test("each input of the recorded replay.json fits the parameters of the claim", async () => {
  const record = { arguments: [{ type: "record", ref: "o0" }], objects: [{ id: "o0", fields: { value: { type: "bigint", value: "1" } } }] };
  for (const given of [record, [{ type: "boolean", value: true }], [...input("1"), ...input("2")]]) {
    const extra = { input: given, returned: { type: "bigint", value: "1" }, violates: null };
    const items = await found(replayed(NONE, replayFile([ran("1"), extra])), replayed(NONE, replayFile([ran("1")])));
    assert.deepEqual(items, [item(0, "bundle")], JSON.stringify(given));
  }
  // A foreign object for a record parameter, in a run that claims a violation.
  const of = (runs: object[]) => (bundle: Bundle) => {
    replayed(NONE, replayFile(runs))(bundle);
    target(bundle).claim!.inputDomain = [{ name: "x", type: "record", fields: [{ name: "value", type: "bigint" }] }];
  };
  const good = { input: record, returned: { type: "bigint", value: "1" }, violates: null };
  const foreign = {
    ...good, agree: false, violates: "undeclared-access",
    input: { ...record, objects: [...record.objects, { id: "o1", fields: {} }] },
  };
  assert.deepEqual(await found(of([good]), of([good])), []);
  assert.deepEqual(await found(of([good, foreign]), of([good])), [item(0, "bundle")]);
});

test("a recorded violation has the run of its witness in replay.json", async () => {
  const violated = (runs: object[], replay = violation) => (bundle: Bundle) => {
    replayed(replay, replayFile(runs))(bundle);
    target(bundle).status = "VIOLATION";
    target(bundle).reasonCode = "POSTCONDITION_VIOLATED";
  };
  const own = shown(violation)[0]!;
  const same = (runs: object[]) => found(violated(runs), violated([own]));
  assert.deepEqual(await same([ran("2"), own]), []);
  for (const run of [
    undefined, { ...own, violates: null }, { ...own, violates: "ensures[1]" }, { ...own, input: input("2") },
    { ...own, returned: { type: "bigint", value: "2" } },
  ]) {
    // With the same input and another result, the runs differ too.
    assert.deepEqual((await same(run ? [run] : []))[0], item(0, "bundle"), JSON.stringify(run));
  }
  // The heap and the accesses of a record target are part of what the run did.
  const value = { type: "bigint" as const, value: "1" };
  const witness = { arguments: [{ type: "record" as const, ref: "o0" }], objects: [{ id: "o0", fields: { value } }] };
  const write = { operation: "write" as const, object: "o0", field: "value" };
  const undeclared: TargetResult["replay"] = {
    status: "violation_found", witness, clauseId: null, effect: write, executionIdentity: IDENTITY,
    concreteOutcome: { returned: value, heap: witness.objects, accesses: [write] },
  };
  const threw: TargetResult["replay"] = {
    status: "violation_found", witness, clauseId: null, executionIdentity: IDENTITY,
    concreteOutcome: { threw: { name: "RangeError", message: "Division by zero" } },
  };
  for (const replay of [undeclared, threw]) {
    const of = (runs: object[]) => (bundle: Bundle) => {
      violated(runs, replay)(bundle);
      target(bundle).claim!.inputDomain = [{ name: "x", type: "record", fields: [{ name: "value", type: "bigint" }] }];
    };
    // As replay writes it: a run of an input with objects also has them beside a thrown error.
    const run = { heap: witness.objects, accesses: [write], agree: true, ...shown(replay)[0]! };
    assert.deepEqual(await found(of([run]), of([run])), []);
    assert.deepEqual(await found(of([]), of([run])), [item(0, "bundle")]);
    if (replay === undeclared) {
      assert.deepEqual(await found(of([{ ...run, accesses: [] }]), of([run])), [item(0, "bundle"), item(0, "receipt")]);
    }
  }
});

test("no run of the recorded replay.json breaks anything that the receipt does not report", async () => {
  const broke = (value: string, violates: string) => ({ ...ran(value), violates });
  for (const replay of [NONE, { status: "failed" } as const]) {
    const same = (runs: object[]) => found(replayed(replay, replayFile(runs)), replayed(replay, replayFile([ran("1")])));
    // An input that only the recorded run has and that broke nothing is allowed.
    assert.deepEqual(await same([ran("1"), ran("2")]), []);
    for (const violates of ["ensures[0]", "division-by-zero", "undeclared-access"]) {
      assert.deepEqual(await same([ran("1"), broke("2", violates)]), [item(0, "bundle")], `${replay.status} ${violates}`);
    }
  }
  // The witness of a violation is the first input that broke something, as replay takes it.
  const violated = (runs: object[]) => (bundle: Bundle) => {
    replayed(violation, replayFile(runs))(bundle);
    target(bundle).status = "VIOLATION";
    target(bundle).reasonCode = "POSTCONDITION_VIOLATED";
  };
  const own = shown(violation)[0]!;
  const same = (runs: object[]) => found(violated(runs), violated([own]));
  assert.deepEqual(await same([ran("2"), own, broke("3", "ensures[0]")]), []);
  for (const violates of ["ensures[0]", "undeclared-access"]) {
    assert.deepEqual(await same([broke("2", violates), own]), [item(0, "bundle")], violates);
  }
});

test("the run that raised to a negative exponent is that of the witness", async () => {
  const negative: TargetResult["replay"] = { status: "violation_found", witness: [{ type: "bigint", value: "1" }], clauseId: null,
    concreteOutcome: { threw: { name: "RangeError", message: "undefined must be positive" } }, executionIdentity: IDENTITY };
  const run = { input: negative.witness, ...negative.concreteOutcome, violates: "negative-exponent" };
  const violated = (bundle: Bundle) => {
    replayed(negative, replayFile([run]))(bundle);
    target(bundle).status = "VIOLATION";
    target(bundle).reasonCode = "RUNTIME_ERROR";
  };
  assert.deepEqual(await found(violated, violated), []);
});

// reproduce tries the recorded witness before the witness file, so it does not come to the input that verify
// left untried.
test("a bundle whose verify left an input of the witness file untried is a match", { timeout: 600_000 }, async () => {
  const costly = Array<string>(400).fill(`${Array<string>(30).fill("x").join(" * ")} > 0n`);
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": FOUND }, [{ ...contract("abs", ["result === x"]), requires: costly }]);
  const inputs = ["9".repeat(9999), "1"].map((value) => [{ type: "bigint", value }]);
  writeFileSync(at("app/witnesses.json"), JSON.stringify({ schemaVersion: 1, targets: [{ file: "src/abs.ts", symbol: "abs", inputs }] }));
  const { output } = await verify({ ...options, witnesses: at("app/witnesses.json") });
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  const receipt = JSON.parse(readFileSync(join(options.out, "receipt.json"), "utf8"));
  assert.match(receipt.targets[0].diagnostics[0].message, /inputs\[0\] needs more evaluation work/);
  const { lockPath, host, workDir, configPath, out } = options;
  const repeat = { bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  assert.deepEqual((await reproduce(repeat)).output, { result: "match", differences: [] });
});

// Each result judged by itself: what verify says about one, reproduce says too, although it judges the recorded
// witness first. The clauses here are past the limit of work for one result.
test("a bundle whose results are past the limit of work is matched by the repeated run", { timeout: 600_000 }, async () => {
  // A clause has at most 10,000 units, so a product of two is written without its brackets.
  const tree = (count: number): string => {
    const product = count === 1 ? "x" : `${tree(count >> 1)}*${tree(count - (count >> 1))}`;
    return count > 2 ? `(${product})` : product;
  };
  const sum = (count: number): string => (count === 1 ? tree(30) : `(${sum(count >> 1)}+${sum(count - (count >> 1))})`);
  const heavy = [`${sum(60)} !== 5n`];
  const source = "export function f(a: { v: bigint }, x: bigint, p: boolean): bigint {\n  if (p) {\n    a.v = 5n;\n    return 7n;\n  }\n  return x;\n}\n";
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": source }, [{
    file: "src/abs.ts", symbol: "f", requires: [], ensures: [...heavy, "result !== 7n"],
    effects: [{ root: "a", field: "v", mode: "read" }], invariants: [],
  }]);
  const objects = [{ id: "o0", fields: { v: { type: "bigint" as const, value: "1" } } }];
  const inputs = [false, true].map((p) => ({
    arguments: [{ type: "record", ref: "o0" }, { type: "bigint", value: "9".repeat(9900) }, { type: "boolean", value: p }], objects,
  }));
  writeFileSync(at("app/witnesses.json"), JSON.stringify({ schemaVersion: 1, targets: [{ file: "src/abs.ts", symbol: "f", inputs }] }));
  // Stands for the container: what the function above does.
  const run = async ({ inputs }: ReplayRequest): Promise<ReplayResult> => ({
    identity: { ...IDENTITY, files: [] }, started: true, failure: null,
    outcomes: (inputs as { arguments: Value[]; objects: typeof objects }[]).map(({ arguments: [, x, p], objects }): ReplayResult["outcomes"][number] =>
      ((p as { value: unknown }).value
        ? { returned: { type: "bigint", value: "7" }, heap: [{ id: "o0", fields: { v: { type: "bigint" as const, value: "5" } } }], accesses: [{ operation: "write", object: "o0", field: "v" }], agree: true }
        : { returned: x as Value, heap: objects, accesses: [], agree: true })),
  });
  const replay: VerifyOptions["replay"] = withStart(({ broken: _, ...wanted }) => replayTarget({ ...wanted, run }));
  const timeout = standIn((program) => (program.includes("assert false") ? {} : { outcome: "timeout" }));
  await verify({ ...options, witnesses: at("app/witnesses.json"), runner: timeout, replay });
  const [target] = (await readBundle(options.out)).receipt.targets;
  assert.deepEqual([target!.replay?.status, target!.reasonCode], ["violation_found", "EFFECT_VIOLATED"]);
  const { lockPath, host, workDir, configPath, out } = options;
  const repeated = await reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: timeout, replay });
  assert.deepEqual(repeated.output, { result: "match", differences: [] });
});

// A replay record that did not fit the bundle, on either side, is a replay that did not finish, never a mismatch.
for (const violation of [false, true]) {
  test(`a replay record that was left out${violation ? " but for the violation" : ""} is no mismatch`, { timeout: 600_000 }, async () => {
    const { options, at } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
      [contract("abs", ["result >= 0n"])]);
    const identity = IDENTITY;
    const replay = withStart(async () => {
      const runs = Array.from({ length: 1000 }, (_, i) =>
        ({ input: input(`${i + 1}`), returned: { type: "bigint" as const, value: `-${i + 1}` }, violates: violation && i === 1 ? "ensures[0]" : null }));
      return {
        replay: violation
          ? { status: "violation_found" as const, witness: runs[1]!.input, concreteOutcome: { returned: runs[1]!.returned }, clauseId: "ensures[0]", executionIdentity: identity }
          : { status: "no_violation_found" as const, executionIdentity: identity },
        record: { schemaVersion: 2 as const, executionIdentity: identity, runs },
      };
    });
    const runner = standIn((program) => (program.includes("assert false") ? {} : { outcome: "timeout" }));
    const { output } = await verify({ ...options, runner, replay: replay as never, maxBundleBytes: 50_000 });
    assert.ok(output.receipt, JSON.stringify(output));
    const { lockPath, configPath, host, workDir } = options;
    const again = await reproduce({ bundle: options.out, lockPath, configPath: configPath!, host, workDir, openCapabilities: ALL_CAPABILITIES, runner, replay: replay as never });
    // The record is not saved, so the input of its container cannot be checked, and the answer says so.
    const message = "Not compared: the input of the container of targets/0, which is not saved whole";
    assert.deepEqual(again.output, violation
      ? { result: "match", differences: [], message }
      : { result: "undecided", differences: [{ target: 0, item: "replay" }], message });
  });
}

// Where a caller calls. Target 1 calls target 0, and a third target, where there is one, calls what `graph` says.
const at = (start: number) => ({ file: "src/abs.ts", startByte: start, endByte: start + 1, startUtf16: start, endUtf16: start + 1 });
type Graph = { index: number; span: ReturnType<typeof at> }[][];
const calls = (...callees: number[]) => callees.map((index) => ({ index, span: at(index) }));
const ONE: Graph = [[], calls(0)];
const CHAIN: Graph = [[], calls(0), calls(1)];
const TWO: Graph = [[], [], calls(0, 1)];

// Both bundles with the calls of `graph`, then the changes. The third target is a copy of the second.
async function between(graph: Graph, recorded: (bundle: Bundle) => void = () => {}, repeated: (bundle: Bundle) => void = () => {}) {
  const [a, b] = [copy(), copy()];
  for (const [bundle, change] of [[a, recorded], [b, repeated]] as const) {
    if (graph.length > 2) {
      bundle.receipt.targets.push(structuredClone(target(bundle, 1)));
      for (const [path, bytes] of [...bundle.files]) {
        if (path.startsWith("targets/1/")) bundle.files.set(path.replace("targets/1/", "targets/2/"), bytes);
      }
    }
    for (const [index, made] of graph.entries()) {
      const claim = target(bundle, index).claim!;
      delete claim.callees;
      if (made.length > 0) claim.callees = made.map((one) => ({ file: "src/abs.ts", symbol: "g", target: one.index, contractSha256: "0".repeat(64) }));
    }
    change(bundle);
    listStarts(bundle);
  }
  return differences(a, b, graph);
}
// As analysis.ts ends a caller whose callee is not PROVED: without a claim, a program or a file.
const endedByCallee = (reasonCode: "CALLEE_NOT_PROVED" | "CALLEE_INCONCLUSIVE", callee = 0, index = 1) => (bundle: Bundle) => {
  const { target: of } = target(bundle, index);
  const status = reasonCode === "CALLEE_NOT_PROVED" ? "NOT_PROVED" as const : "INCONCLUSIVE" as const;
  bundle.receipt.targets[index] = { target: of, status, reasonCode, diagnostics: [{ message: "m", span: at(callee) }], obligations: [] };
  for (const path of [...bundle.files.keys()]) if (path.startsWith(`targets/${index}/`)) bundle.files.delete(path);
};
const set = (path: string, value: string) => (bundle: Bundle) => void bundle.files.set(path, Buffer.from(value));
const ranOutAt = (index: number) => (bundle: Bundle) => {
  const of = target(bundle, index);
  of.status = "INCONCLUSIVE";
  of.reasonCode = "TIMEOUT";
  of.backend!.decision = "timeout";
  of.obligations[0]!.state = "UNKNOWN";
  bundle.files.set(`targets/${index}/obligations.json`, json({ schemaVersion: 2, obligations: of.obligations }));
  bundle.files.delete(`targets/${index}/runner-result.json`);
};
// A finished proof that rejected something: a real difference from a proved one.
const rejectedAt = (index: number) => (bundle: Bundle) => {
  const of = target(bundle, index);
  of.obligations[0]!.state = "REJECTED";
  bundle.files.set(`targets/${index}/obligations.json`, json({ schemaVersion: 2, obligations: of.obligations }));
  of.backend!.decision = "verification_failure";
  of.status = "NOT_PROVED";
  of.reasonCode = "OBLIGATION_REJECTED";
  of.replay = NONE;
};
const calleeRanOut = ranOutAt(0);
const both = (...changes: ((bundle: Bundle) => void)[]) => (bundle: Bundle) => changes.forEach((change) => change(bundle));
const targetsOf = (found: Difference[], name: Difference["item"]) => found.filter((one) => one.item === name).map((one) => one.target);

test("a caller that its callee ended in one run only has the difference of the callee", async () => {
  const limit = [item(0, "resource_limit"), item(1, "resource_limit")];
  const late = both(calleeRanOut, endedByCallee("CALLEE_INCONCLUSIVE"));
  assert.deepEqual(await between(ONE, undefined, late), limit);
  assert.deepEqual(await between(ONE, late), limit);
  assert.equal(resultOf(await between(ONE, undefined, late)).result, "undecided");
  // The callee has no difference, so the reason of the caller alone was changed.
  for (const changed of [endedByCallee("CALLEE_NOT_PROVED"), endedByCallee("CALLEE_INCONCLUSIVE")]) {
    assert.deepEqual(await between(ONE, changed), [item(1, "status")]);
    assert.deepEqual(await between(ONE, undefined, changed), [item(1, "status")]);
  }
  // Another reason in both runs, and callees that do not differ.
  const [one, other] = [endedByCallee("CALLEE_NOT_PROVED"), endedByCallee("CALLEE_INCONCLUSIVE")];
  assert.equal(resultOf(await between(ONE, one, other)).result, "mismatch");
  assert.deepEqual(await between(ONE, one, one), []);
  // A caller that was ended has no files.
  assert.deepEqual(await between(ONE, both(one, set("targets/1/program.vpr", "x")), one), [item(1, "bundle"), item(1, "program")]);
  // The target is still compared.
  assert.deepEqual(await between(ONE, both(late, (bundle) => void (target(bundle, 1).target.sourceSha256 = "0".repeat(64)))),
    [item(0, "resource_limit"), item(1, "resource_limit"), item(1, "receipt")]);
});

test("a caller that has another reason because a callee ran out is undecided", async () => {
  // The callee was rejected in the recorded run and ran out in the repeat.
  const rejectedThen = both(rejectedAt(0), endedByCallee("CALLEE_NOT_PROVED"));
  const lateNow = both(calleeRanOut, endedByCallee("CALLEE_INCONCLUSIVE"));
  for (const found_ of [await between(ONE, rejectedThen, lateNow), await between(ONE, lateNow, rejectedThen)]) {
    assert.deepEqual(found_, [item(0, "resource_limit"), item(1, "resource_limit")]);
    assert.equal(resultOf(found_).result, "undecided");
  }
});

test("a limit of one callee does not hide a real difference of another", async () => {
  // Another of the two callees ran out: the same reason, at the other call.
  const first = both(ranOutAt(0), endedByCallee("CALLEE_INCONCLUSIVE", 0, 2));
  const second = both(ranOutAt(1), endedByCallee("CALLEE_INCONCLUSIVE", 1, 2));
  assert.deepEqual(await between(TWO, first, second),
    [item(0, "resource_limit"), item(1, "resource_limit"), item(2, "resource_limit")]);
  // The first ran out in the repeat, and the recorded proof of the second is a rejected one there.
  const mixed = both(ranOutAt(0), rejectedAt(1), endedByCallee("CALLEE_NOT_PROVED", 1, 2));
  for (const found_ of [await between(TWO, undefined, mixed), await between(TWO, mixed)]) {
    assert.deepEqual(targetsOf(found_, "resource_limit"), [0]);
    assert.ok(targetsOf(found_, "status").includes(1) && targetsOf(found_, "status").includes(2), JSON.stringify(found_));
    assert.equal(resultOf(found_).result, "mismatch");
  }
  // Both runs end the caller: the recorded one by a rejected callee, which the repeat proves.
  const recorded = both(rejectedAt(1), endedByCallee("CALLEE_NOT_PROVED", 1, 2));
  const found_ = await between(TWO, recorded, first);
  assert.deepEqual(targetsOf(found_, "status"), [1, 2]);
  assert.equal(resultOf(found_).result, "mismatch");
});

test("a limit at the end of a chain of calls leaves every caller undecided", async () => {
  const late = both(ranOutAt(0), endedByCallee("CALLEE_INCONCLUSIVE", 0, 1), endedByCallee("CALLEE_INCONCLUSIVE", 1, 2));
  const all = [item(0, "resource_limit"), item(1, "resource_limit"), item(2, "resource_limit")];
  // PROVED against CALLEE_INCONCLUSIVE, in each direction.
  assert.deepEqual(await between(CHAIN, undefined, late), all);
  assert.deepEqual(await between(CHAIN, late), all);
  const rejectedThen = both(rejectedAt(0), endedByCallee("CALLEE_NOT_PROVED", 0, 1), endedByCallee("CALLEE_NOT_PROVED", 1, 2));
  assert.deepEqual(await between(CHAIN, rejectedThen, late), all);
  // A reason that the recorded callees do not give is no matter of the limit.
  const forged = both(ranOutAt(0), endedByCallee("CALLEE_INCONCLUSIVE", 0, 1), endedByCallee("CALLEE_NOT_PROVED", 1, 2));
  assert.deepEqual(await between(CHAIN, forged), [...all.slice(0, 2), item(2, "status")]);
  // Nor another call than the one that the rule picks, nor a result that no callee and no proof gives.
  const elsewhere = both(ranOutAt(0), endedByCallee("CALLEE_INCONCLUSIVE", 7, 2));
  const other = both(ranOutAt(1), endedByCallee("CALLEE_INCONCLUSIVE", 1, 2));
  assert.deepEqual(targetsOf(await between(TWO, elsewhere, other), "receipt"), [2]);
  const refused = both(endedByCallee("CALLEE_INCONCLUSIVE", 0, 1), (bundle) => {
    Object.assign(target(bundle, 1), { status: "UNSUPPORTED", reasonCode: "UNSUPPORTED_CALL" });
  });
  assert.ok(targetsOf(await between(CHAIN, refused, late), "status").includes(1));
});

// What a receipt that only claims a limit gives its reader: never a match, and no confirmed proof.
test("a recorded limit that the repeat does not reach is undecided for the callee and its callers", async () => {
  const claimed = both(ranOutAt(0), endedByCallee("CALLEE_INCONCLUSIVE", 0, 1), endedByCallee("CALLEE_INCONCLUSIVE", 1, 2));
  const found_ = await between(CHAIN, claimed);
  assert.deepEqual(targetsOf(found_, "resource_limit"), [0, 1, 2]);
  assert.deepEqual(resultOf(found_), { result: "undecided", exitCode: 3 });
});

const FALSE_CLAUSE: NonNullable<TargetResult["trace"]> = {
  status: "clause_false",
  input: [{ type: "bigint", value: "3" }],
  first: {
    kind: "invariant", clauseId: "invariants[0].clauses[0]", iteration: 2,
    span: { file: "src/abs.ts", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 },
  },
};
const traced = (trace: TargetResult["trace"]) => (bundle: Bundle) => {
  rejected(bundle, NONE);
  if (trace) target(bundle).trace = structuredClone(trace);
};

test("a clause that a trace found false is found false again after the same rounds", async () => {
  const differs = async (recorded: TargetResult["trace"], repeated: TargetResult["trace"]) =>
    found(traced(recorded), traced(repeated));
  assert.deepEqual(await differs(FALSE_CLAUSE, FALSE_CLAUSE), []);
  for (const other of [
    undefined, { status: "nothing_found" as const },
    { ...FALSE_CLAUSE, first: { ...FALSE_CLAUSE.first!, iteration: 3 } },
    { ...FALSE_CLAUSE, first: { ...FALSE_CLAUSE.first!, clauseId: "invariants[0].clauses[1]" } },
  ]) assert.deepEqual(await differs(FALSE_CLAUSE, other), [item(0, "receipt")], JSON.stringify(other));
  // Inputs that only the repeated run has can find a clause, and whether all of them ran to their end says nothing.
  assert.deepEqual(await differs({ status: "nothing_found" }, FALSE_CLAUSE), []);
  assert.deepEqual(await differs({ status: "nothing_found" }, { status: "not_finished" }), []);
  assert.deepEqual(await differs({ status: "nothing_found" }, undefined), [item(0, "receipt")]);
  assert.deepEqual(await differs(undefined, { status: "nothing_found" }), [item(0, "receipt")]);
  // A proof that ran out has no trace.
  assert.deepEqual(await found(traced(FALSE_CLAUSE), calleeRanOut), [item(0, "resource_limit")]);
});

// A target without a loop or a call whose file imports functions has profile m3 and names them.
test("the files of an execution identity are compared also in profile m3", async () => {
  const files = [{ name: "m1.mjs", sha256: "1".repeat(64), path: "src/g.ts" }];
  const withFiles = (written: typeof files) => both(
    replayed(NONE, replayFile([ran("1")], { ...IDENTITY, files: written } as typeof IDENTITY)),
    (bundle) => void (target(bundle).claim!.profile = "m3"),
  );
  assert.deepEqual(await found(withFiles(files), withFiles(files)), []);
  assert.deepEqual(await found(withFiles(files), withFiles([{ ...files[0]!, sha256: "2".repeat(64) }])), [item(0, "receipt")]);
});

// The trace runs on this computer and tries the recorded input first, so it says the same without a container.
test("a recorded false clause of a trace is compared also when a replay did not run", async () => {
  const forged = { ...FALSE_CLAUSE, input: input("99"), first: { ...FALSE_CLAUSE.first!, iteration: 777_777, clauseId: "invariants[0].clauses[5]" } } as TargetResult["trace"];
  const unrun = (trace: TargetResult["trace"], status: "unavailable" | "failed" = "unavailable") => (bundle: Bundle) => {
    rejected(bundle, { status });
    if (trace) target(bundle).trace = structuredClone(trace);
  };
  const ran = (trace: TargetResult["trace"]) => traced(trace);
  const differs = [item(0, "receipt")];
  for (const recorded of [unrun, ran]) {
    for (const repeated of [unrun(FALSE_CLAUSE), unrun({ status: "nothing_found" }), unrun({ status: "not_finished" }), unrun(undefined), unrun(FALSE_CLAUSE, "failed")]) {
      const found_ = await found(recorded(forged), repeated);
      assert.ok(found_.some((one) => one.item === "receipt"), JSON.stringify(found_));
      assert.equal(resultOf(found_).result, "mismatch");
    }
  }
  assert.deepEqual(await found(unrun(FALSE_CLAUSE), unrun(FALSE_CLAUSE)), []);
  assert.deepEqual(await found(ran(FALSE_CLAUSE), unrun(FALSE_CLAUSE)), [item(0, "replay")]);
  assert.deepEqual(await found(unrun(FALSE_CLAUSE), unrun({ status: "nothing_found" })), differs);
});

// R-SEM-05: the map of a bundle is compared with the one that the repeated run writes.
test("an origin of the map that the repeated run does not have is a difference", async () => {
  const forge = (bundle: Bundle) => {
    const map = JSON.parse(bundle.files.get("targets/0/map.json")!.toString());
    map.origins[0] = `${map.origins[0]} x`;
    bundle.files.set("targets/0/map.json", json(map));
  };
  assert.deepEqual(await found(forge), [item(0, "program")]);
});

// The resolved contract follows from the claim, and the input of a proof from its program. So a bundle whose files
// agree on another claim or program differs by that item alone.
test("what follows from another claim or program is not a second difference", async () => {
  const claimed = (bundle: Bundle) => {
    target(bundle).claim!.inputDomain[0]!.type = "boolean";
    const resolved = JSON.parse(bundle.files.get("targets/0/resolved-contract.json")!.toString());
    resolved.inputDomain[0].type = "boolean";
    bundle.files.set("targets/0/resolved-contract.json", json(resolved));
  };
  assert.deepEqual(await found(claimed), [item(0, "receipt")]);
  const programmed = (bundle: Bundle) => {
    const program = Buffer.from("method m()\n");
    bundle.files.set("targets/0/program.vpr", program);
    const value = JSON.parse(bundle.files.get("invocations.json")!.toString());
    value.runs.find((one: { tool: string }) => one.tool === "runner").inputSha256 = h(program.toString());
    bundle.files.set("invocations.json", json(value));
  };
  assert.deepEqual(await found(programmed), [item(0, "program")]);
});

// R-EVD-01: the redacted report is the only export, and nothing of the sentinel project is in it.
test("the redacted report of a bundle holds nothing of the project, and is not repeated", { timeout: 600_000 }, async () => {
  const sentinel = "export function zsecretName(zsecretValue: bigint): bigint {\n  return zsecretValue + 987654321n;\n}\n";
  const made = setup({ "tsconfig.json": "{}", "src/abs.ts": sentinel },
    [contract("zsecretName", ["result === zsecretValue + 987654321n"])]);
  await verify({ ...made.options, runner: standIn() });
  const { receipt } = await readBundle(made.options.out);
  const { lockPath, host, configPath, out } = made.options;
  const file = `${out}.redacted.json`;
  const options = { bundle: out, out: file, lockPath, host, configPath: configPath! };
  assert.deepEqual(await report(options), { output: { status: "WRITTEN", report: file }, exitCode: 0 });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const text = readFileSync(file, "utf8");
  const value = JSON.parse(text);
  assert.deepEqual([value.independentlyReproducible, value.requestId, value.targets[0].symbol], [false, receipt.requestId, "zsecretName"]);
  assert.equal(value.toolchain.codeDigest, receipt.toolchain.codeDigest);
  const hashes = receipt.artifacts.map(({ sha256 }) => sha256).concat(receipt.inputs.contractDigest!,
    h(readFileSync(join(out, "receipt.json"), "utf8")), h(sentinel));
  for (const secret of ["zsecretValue", "987654321", root, ...hashes]) assert.ok(!text.includes(secret), secret);
  // It is not written over, and it is not a bundle.
  assert.equal((await report(options)).output.status, "INPUT_ERROR");
  assert.equal(readFileSync(file, "utf8"), text);
  const { workDir } = made.options;
  assert.deepEqual(await reproduce({ bundle: file, lockPath, host, workDir, configPath: configPath! }),
    { output: { status: "UNSUPPORTED", reasonCode: "REDACTED_REPORT", message: value.label }, exitCode: 2 });
  // Another file is a bundle that cannot be read, as before.
  const other = `${out}.other.json`;
  writeFileSync(other, "{}");
  assert.deepEqual((await reproduce({ bundle: other, lockPath, host, workDir, configPath: configPath! })).output,
    { status: "TOOL_ERROR", reasonCode: "CORRUPT_EVIDENCE", result: "mismatch", differences: [{ target: null, item: "bundle" }] });
});

test("a resolved contract that the repeated run does not have is a difference", async () => {
  const forge = (bundle: Bundle) => {
    const resolved = JSON.parse(bundle.files.get("targets/0/resolved-contract.json")!.toString());
    resolved.clauses[0].expression += " x";
    bundle.files.set("targets/0/resolved-contract.json", json(resolved));
  };
  assert.deepEqual(await found(forge), [item(0, "program")]);
});

// The `report` command over a proved bundle of one target in `file`.
async function reported(file = "src/abs.ts") {
  const made = setup({ "tsconfig.json": "{}", [file]: "export function f(x: bigint): bigint {\n  return x;\n}\n" },
    [{ ...contract("f", ["result === x"]), file }]);
  await verify({ ...made.options, runner: standIn() });
  const { lockPath, host, configPath, out } = made.options;
  return { bundle: out, out: `${out}.redacted.json`, lockPath, host, configPath: configPath!, at: made.at };
}

test("report writes nothing into the bundle, also through a link", { timeout: 600_000 }, async () => {
  const { at, ...options } = await reported();
  symlinkSync(options.bundle, at("alias"));
  for (const out of [join(options.bundle, "r.json"), at("alias/r.json"), join(options.bundle, "targets/0/r.json"), at("alias/targets/0/r.json")]) {
    const { output } = await report({ ...options, out });
    assert.deepEqual([output.status, "reasonCode" in output && output.reasonCode], ["INPUT_ERROR", "PATH_NOT_ALLOWED"], out);
    assert.ok(!existsSync(out), out);
  }
  // A ".." behind a link leads up from the folder that the link names, not from the one that has the link.
  symlinkSync(join(options.bundle, "targets"), at("deep"));
  const { output } = await report({ ...options, out: `${at("deep")}/../r.json` });
  assert.deepEqual([output.status, "reasonCode" in output && output.reasonCode], ["INPUT_ERROR", "PATH_NOT_ALLOWED"]);
  assert.ok(!existsSync(join(options.bundle, "r.json")));
});

test("report writes to the folder that a path with a link and \"..\" names", { timeout: 600_000 }, async () => {
  const { at, ...options } = await reported();
  mkdirSync(at("there/below"), { recursive: true });
  symlinkSync(at("there/below"), at("hop"));
  const out = `${at("hop")}/../r.json`;
  assert.deepEqual((await report({ ...options, out })).output, { status: "WRITTEN", report: out });
  assert.ok(existsSync(at("there/r.json")));
});

test("a report whose write fails leaves no file behind", { timeout: 600_000 }, async (t) => {
  const { at, ...options } = await reported();
  const before = readdirSync(at("out")).sort();
  const full = () => Object.assign(new Error("no space left"), { code: "ENOSPC" });
  const { writeFileSync: write } = fs;
  const { writeFile } = fs.promises;
  t.mock.method(fs, "writeFileSync", (path: string, data: string, more: object) => {
    write(path, data.slice(0, 20), more);
    throw full();
  });
  t.mock.method(fs.promises, "writeFile", async (path: string, data: string, more: object) => {
    await writeFile(path, data.slice(0, 20), more);
    throw full();
  });
  syncBuiltinESMExports();
  t.after(() => (t.mock.restoreAll(), syncBuiltinESMExports()));
  const { output } = await report(options);
  t.mock.restoreAll();
  syncBuiltinESMExports();
  assert.deepEqual([output.status, "reasonCode" in output && output.reasonCode], ["TOOL_ERROR", "EVIDENCE_WRITE_FAILED"]);
  assert.deepEqual(readdirSync(at("out")).sort(), before);
});

// A signal in the middle of the write, in a process of its own.
test("a signal during the write of a report leaves no half of it", { timeout: 600_000 }, async () => {
  const { at, ...options } = await reported();
  writeFileSync(at("child.mjs"), `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const { writeFileSync } = fs;
    const { writeFile } = fs.promises;
    const stop = () => process.kill(process.pid, "SIGINT");
    fs.writeFileSync = (path, data, more) => {
      writeFileSync(path, data.slice(0, 20), more);
      stop();
      writeFileSync(path, data.slice(20), { flag: "a" });
    };
    fs.promises.writeFile = async (path, data, more) => {
      await writeFile(path, data.slice(0, 20), more);
      stop();
      await new Promise((done) => setTimeout(done, 1000));
      await writeFile(path, data.slice(20), { flag: "a" });
    };
    syncBuiltinESMExports();
    const { report } = await import(${JSON.stringify(new URL("src/report.ts", pathToFileURL(REPOSITORY)).href)});
    await report(${JSON.stringify(options)});
    setTimeout(() => {}, 1000);
  `);
  const before = readdirSync(at("out")).sort();
  const { status, signal, stderr } = spawnSync(process.execPath, [at("child.mjs")], { timeout: HANG_MS });
  assert.ok(status === 130 || signal === "SIGINT", `${status} ${signal} ${stderr}`);
  const left = readdirSync(at("out")).sort().filter((name) => !before.includes(name));
  // Nothing, or the whole report: never a part of it, and no temporary file.
  if (left.length > 0) {
    assert.deepEqual(left, [basename(options.out)]);
    JSON.parse(readFileSync(options.out, "utf8"));
  }
});

test("a name that could control a terminal is escaped in the report, and a long message is cut", { timeout: 600_000 }, async () => {
  const { at, ...options } = await reported("src/a\u202ec\u0085.ts");
  assert.equal((await report(options)).output.status, "WRITTEN");
  const text = readFileSync(options.out, "utf8");
  assert.doesNotMatch(text, /[\u202e\u0085]/);
  assert.equal(JSON.parse(text).targets[0].file, "src/a\u202ec\u0085.ts");
  const { output } = await report({ ...options, out: `${options.out}${"x".repeat(100_000)}` });
  assert.ok("message" in output && output.message.length <= 500, String("message" in output && output.message.length));
});

// A report of many targets has more bytes than a file of a bundle may have.
test("a redacted report over 16 MiB is still answered as one", { timeout: 600_000 }, async () => {
  const { at, ...options } = await reported();
  assert.equal((await report(options)).output.status, "WRITTEN");
  const value = JSON.parse(readFileSync(options.out, "utf8"));
  value.targets[0].obligations = Array.from({ length: 200_000 }, (_, n) => ({ id: `postcondition:${n}`, kind: "postcondition", state: "PROVED" }));
  const large = at("large.json");
  writeFileSync(large, JSON.stringify(value, null, 2));
  assert.ok(statSync(large).size > 16 * 1024 * 1024);
  const { lockPath, host, configPath } = options;
  const { output } = await reproduce({ bundle: large, lockPath, host, configPath, workDir: at("work") });
  assert.equal("reasonCode" in output && output.reasonCode, "REDACTED_REPORT");
});

// The values of a file are counted before it is parsed. An honest report has fewer than its receipt, which has
// every part of it.
test("a file with more values than a receipt may have is not parsed as a redacted report", { timeout: 600_000 }, async () => {
  const { at, ...options } = await reported();
  assert.equal((await report(options)).output.status, "WRITTEN");
  const text = readFileSync(options.out, "utf8");
  const receipt = readFileSync(join(options.bundle, "receipt.json"));
  assert.ok(structureOf(Buffer.from(text)).marks < structureOf(receipt).marks);
  const value = JSON.parse(text);
  const more = MAX_RECEIPT_MARKS - structureOf(Buffer.from(JSON.stringify(value))).marks;
  const { lockPath, host, configPath } = options;
  for (const [added, reasonCode] of [[more, "REDACTED_REPORT"], [more + 1, "CORRUPT_EVIDENCE"]] as const) {
    const padded = at(`padded-${added}.json`);
    writeFileSync(padded, JSON.stringify({ ...value, omitted: [...value.omitted, ...new Array<string>(added).fill("")] }));
    const { output } = await reproduce({ bundle: padded, lockPath, host, configPath, workDir: at("work") });
    assert.equal("reasonCode" in output && output.reasonCode, reasonCode, String(added));
  }
});

// Parsing costs the most for many different key names, and no signal stops it. The schema of a report names each
// key that it may have, so a file with many more names is no report.
test("a file with many different key names is not parsed as a redacted report", { timeout: 600_000 }, async (t) => {
  const { at, ...options } = await reported();
  assert.equal((await report(options)).output.status, "WRITTEN");
  const value = JSON.parse(readFileSync(options.out, "utf8"));
  const names = new Set<string>();
  structureOf(readFileSync(options.out), names);
  assert.ok(names.size < 100, String(names.size));
  const { lockPath, host, configPath } = options;
  const { parse } = JSON;
  let parsed = false;
  t.mock.method(JSON, "parse", (...given: Parameters<typeof parse>) => {
    parsed ||= given[0] === '"unknown0"';
    return parse(...given);
  });
  for (const [count, read] of [[500, true], [1_000, false]] as const) {
    const many = at(`names-${count}.json`);
    writeFileSync(many, JSON.stringify({ ...value, ...Object.fromEntries(Array.from({ length: count }, (_, n) => [`unknown${n}`, 0])) }));
    parsed = false;
    const { output } = await reproduce({ bundle: many, lockPath, host, configPath, workDir: at("work") });
    assert.equal("reasonCode" in output && output.reasonCode, "CORRUPT_EVIDENCE");
    assert.equal(parsed, read, String(count));
  }
});

// R-EVD-01: each file that a program wrote needs the start of that program.
test("a precondition start that is left out is noticed", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function f(x: bigint): bigint {\n  return x;\n}\n" },
    [{ ...contract("f", ["result === x"]), requires: ["x * x === 2n"] }]);
  await verify(options);
  const { out, lockPath, host, workDir, configPath } = options;
  assert.ok((await readBundle(out)).files.has("targets/0/precondition-log.txt"));
  const value = JSON.parse(readFileSync(join(out, "invocations.json"), "utf8"));
  value.runs = value.runs.filter((one: { tool: string }) => one.tool !== "precondition");
  const forged = at("forged");
  cpSync(out, forged, { recursive: true });
  resave(forged, "invocations.json", JSON.stringify(value));
  const { output } = await reproduce({ bundle: forged, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() });
  assert.equal((output as { reasonCode?: string }).reasonCode, "CORRUPT_EVIDENCE", JSON.stringify(output));
});

// An engine that fails at every command starts no container and leaves no replay.json: that bundle is whole.
test("the bundle of a run whose container engine fails at every command is read and repeated", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
    [contract("abs", ["result >= 0n"])]);
  writeFileSync(at("engine"), "#!/bin/sh\necho 'invalid internal status' >&2\nexit 125\n", { mode: 0o755 });
  const config = JSON.parse(readFileSync(options.configPath!, "utf8"));
  writeFileSync(options.configPath!, JSON.stringify({ ...config, containerPath: at("engine"), containerEngine: "podman" }));
  const runner = standIn((program) => (program.includes("assert false") ? {} : { outcome: "timeout" }));
  await verify({ ...options, runner });
  const { out, lockPath, host, workDir, configPath } = options;
  const { files } = await readBundle(out);
  assert.ok(!files.has("targets/0/replay.json"));
  const { output } = await reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner });
  assert.ok((output as { reasonCode?: string }).reasonCode !== "CORRUPT_EVIDENCE", JSON.stringify(output));
});

// A time limit of this computer says nothing about the bundle.
const SLOW_ENGINES = {
  "does not say its version": "",
  "does not say whether it has the image": `case "$1" in --version) echo "podman version 5.0.0"; exit;; esac`,
  "does not end the test run": `case "$1" in --version) echo "podman version 5.0.0"; exit;; image) exit 0;; inspect) exit 1;; rm) exit;; esac`,
};
for (const [slow, answers] of Object.entries(SLOW_ENGINES)) test(`a repeat where the container engine ${slow} in time is undecided`, { timeout: HANG_MS }, async (t) => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
    [contract("abs", ["result >= 0n"])]);
  writeFileSync(at("engine"), ENGINE, { mode: 0o755 });
  const config = JSON.parse(readFileSync(options.configPath!, "utf8"));
  writeFileSync(options.configPath!, JSON.stringify({ ...config, containerPath: at("engine"), containerEngine: "podman" }));
  const runner = standIn((program) => (program.includes("assert false") || !program.includes(">= 0") ? {} : { outcome: "timeout" }));
  await verify({ ...options, runner });
  const { out, lockPath, host, workDir, configPath } = options;
  assert.equal((await readBundle(out)).receipt.targets[0]!.replay?.status, "violation_found");
  writeFileSync(at("engine"), `#!/bin/sh\n${answers}\n: >'${at("asleep")}'\nexec sleep 600\n`, { mode: 0o755 });
  await programsEnded();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answer = reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner });
  await waitFor(() => existsSync(at("asleep")), "the engine sleeps", answer);
  t.mock.timers.tick(150_000);
  t.mock.timers.reset();
  const output = (await answer).output as { result?: string; differences?: { item: string }[]; message?: string };
  assert.equal(output.result, "undecided", JSON.stringify(output));
  assert.ok(output.differences!.some(({ item }) => item === "replay"), JSON.stringify(output));
  assert.equal(output.message, "Not compared: the container starts, as the container engine of this computer did not answer in time");
});

// The engine of the tests, which does not answer when the replay itself asks it to run the container, or ends
// there with `exit`. The test run of check-env and the replay probe it does like the engine itself.
const failsReplay = (real: string, exit?: number) => `#!/bin/sh
case "$1" in run) case "$*" in *viper-ts-probe-*) ;; *) ${exit === undefined ? "HANG" : `exit ${exit}`};; esac;; inspect) exit 1;; esac
exec '${real}' "$@"
`;

// verify or reproduce of one false claim, with the container engine that the computer then has. "slow" does not
// say its version before the time limit, which the test passes; "wrong" is another program; a script stands in
// for itself.
function falseClaim(t: TestContext, { more = "", compilerOptions = {}, files = {}, callers = [] as string[] } = {}) {
  const { at, options } = setup({ "tsconfig.json": JSON.stringify({ compilerOptions }), "src/abs.ts": `export function abs(x: bigint): bigint {\n  return x;\n}\n${more}`, ...files },
    // Each caller calls the one before it.
    ["abs", ...callers].map((symbol) => contract(symbol, ["result >= 0n"])));
  const runner = standIn((program) => (program.includes("assert false") || !program.includes(">= 0") ? {} : { outcome: "timeout" }));
  const config = JSON.parse(readFileSync(options.configPath!, "utf8"));
  const pause = setImmediate;
  const on = async <T>(engine: string, action: () => Promise<T>): Promise<T> => {
    const found = engine === "none" ? {} : { containerPath: at("engine"), containerEngine: "podman" };
    writeFileSync(options.configPath!, JSON.stringify({ ...config, ...found }));
    rmSync(at("asleep"), { force: true });
    const hang = `: >'${at("asleep")}'; exec sleep 600`;
    writeFileSync(at("real"), ENGINE, { mode: 0o755 });
    const script = engine === "late" ? failsReplay(at("real")).replace("HANG", hang)
      : engine === "broken" ? failsReplay(at("real"), 125)
      // Seen running during the replay, and then out of time.
      : engine === "running" ? failsReplay(at("real")).replace("inspect) exit 1", "inspect) echo running").replace("HANG", hang)
      : engine === "normal" ? ENGINE : engine === "wrong" ? "#!/bin/sh\necho hello\n"
      : engine === "slow" ? `#!/bin/sh\n${hang}\n` : engine.replaceAll("HANG", hang);
    if (engine !== "none") writeFileSync(at("engine"), script, { mode: 0o755 });
    if (!script.includes(at("asleep"))) return action();
    await programsEnded();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let ended = false;
    const answer = action().finally(() => (ended = true));
    while (!existsSync(at("asleep")) && !ended) await new Promise<void>((done) => pause(done));
    if (engine === "running") {
      // The engine is asked after a second, and the time of the program starts when it says that the container runs.
      const timers = t.mock.method(globalThis, "setTimeout");
      t.mock.timers.tick(1000);
      while (!timers.mock.calls.some((call) => call.arguments[1] === 30_000) && !ended) await new Promise<void>((done) => pause(done));
      timers.mock.restore();
    }
    t.mock.timers.tick(150_000);
    t.mock.timers.reset();
    return answer;
  };
  const { out, lockPath, host, workDir, configPath } = options;
  const recorded = (engine: string) => on(engine, () => verify({ ...options, runner }));
  const repeated = async (engine: string) => (await on(engine, () =>
    reproduce({ bundle: out, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner })))
    .output as { result?: string; differences?: { item: string }[]; reasonCode?: string; message?: string };
  return { at, out, recorded, repeated };
}

// A tool that failed in the recorded run and fails in the same way again gives a match, also where the clock of
// this computer is what ends it now. One that did not fail then says nothing about the bundle.
for (const [then, now, result] of [
  ["slow", "slow", "match"], ["wrong", "slow", "match"], ["normal", "slow", "undecided"], ["none", "slow", "match"],
  ["slow", "normal", "undecided"],
] as const) {
  test(`recorded engine ${then}, repeated engine ${now}: ${result}`, { timeout: HANG_MS }, async (t) => {
    const claim = falseClaim(t);
    await claim.recorded(then);
    const output = await claim.repeated(now);
    assert.equal(output.result, result, JSON.stringify(output));
  });
}

// An engine can pass its test run and then be too slow for the replay. That too is a time limit of this computer.
// An engine that fails there at once is broken, and a test run that saw no confinement stays refused.
for (const [then, now, result] of [
  ["normal", "late", "undecided"], ["late", "late", "match"], ["normal", "broken", "CONFINEMENT_FAILED"],
] as const) {
  test(`recorded engine ${then}, repeated engine ${now}: ${result}`, { timeout: HANG_MS }, async (t) => {
    const claim = falseClaim(t);
    await claim.recorded(then);
    const output = await claim.repeated(now);
    assert.equal(output.result ?? output.reasonCode, result, JSON.stringify(output));
    if (result === "undecided") assert.match(output.message ?? "nothing", /did not answer in time$/);
  });
}

// Whether a replay that did not finish got as far as the compiler depends on each computer.
for (const [then, now] of [["none", "late"], ["none", "running"], ["running", "slow"], ["running", "none"]] as const) {
  test(`recorded engine ${then}, repeated engine ${now}: the compiler start of one run is no difference`, { timeout: HANG_MS }, async (t) => {
    const claim = falseClaim(t);
    await claim.recorded(then);
    const output = await claim.repeated(now);
    assert.equal(output.result, "match", JSON.stringify(output));
    assert.match(output.message ?? "nothing", /the compiler start of the replay of targets\/0, which only one of the two runs has/);
  });
}

// A file that the compiler's output makes ineligible: the replay starts the compiler and does not run.
test("a file that replay does not run, recorded with an engine and repeated without one, is no difference", { timeout: HANG_MS }, async (t) => {
  // The compiler adds an import of its helpers for `using`.
  const claim = falseClaim(t, { more: "export function g() { using r = null; }\n", compilerOptions: { importHelpers: true, target: "es2022", lib: ["esnext"] },
    // What the compiler needs to see of the helpers that it imports.
    files: {
      "node_modules/tslib/package.json": '{"name":"tslib","types":"index.d.ts"}',
      "node_modules/tslib/index.d.ts": "export declare function __addDisposableResource(env: any, value: any, async: boolean): any;\nexport declare function __disposeResources(env: any): any;\n",
    } });
  await claim.recorded("normal");
  const [target] = (await readBundle(claim.out)).receipt.targets;
  assert.equal(target!.replay?.status, "unavailable", JSON.stringify(target));
  assert.ok(target!.diagnostics.some(({ message }) => message.startsWith(NOT_RUN)), JSON.stringify(target!.diagnostics));
  assert.ok(JSON.parse(readFileSync(join(claim.out, "invocations.json"), "utf8")).runs.some((one: any) => one.tool === "compiler" && one.target === 0));
  const output = await claim.repeated("none");
  assert.equal(output.result, "match", JSON.stringify(output));
});

// Only a record that is known to allow a compiler start does. Another wording of a diagnostic, as an older
// version might have, allows none.
test("a compiler start added beside a diagnostic of another wording is a difference", { timeout: HANG_MS }, async (t) => {
  const claim = falseClaim(t);
  await claim.recorded("none");
  const receipt = JSON.parse(readFileSync(join(claim.out, "receipt.json"), "utf8"));
  receipt.targets[0].diagnostics[0].message = "Replay has no container program";
  writeFileSync(join(claim.out, "receipt.json"), JSON.stringify(receipt));
  const value = JSON.parse(readFileSync(join(claim.out, "invocations.json"), "utf8"));
  value.runs.push({ ...value.runs.find((one: any) => one.tool === "compiler"), target: 0 });
  resave(claim.out, "invocations.json", JSON.stringify(value));
  const output = await claim.repeated("none");
  assert.equal(output.result, "mismatch", JSON.stringify(output));
});

// A caller is ended by what its callee is, which depends on the computer when the callee's replay does.
const CALLERS = { more: "export function g(x: bigint): bigint {\n  return abs(x);\n}\nexport function h(x: bigint): bigint {\n  return g(x);\n}\n", callers: ["g", "h"] };
for (const [then, now] of [["none", "normal"], ["normal", "none"]] as const) {
  test(`callers of a claim, recorded engine ${then}, repeated engine ${now}: undecided`, { timeout: HANG_MS }, async (t) => {
    const claim = falseClaim(t, CALLERS);
    await claim.recorded(then);
    const reasons = (await readBundle(claim.out)).receipt.targets.map((one) => one.reasonCode);
    assert.deepEqual(reasons.slice(1), Array(2).fill(then === "none" ? "CALLEE_INCONCLUSIVE" : "CALLEE_NOT_PROVED"), reasons.join());
    const output = await claim.repeated(now);
    assert.equal(output.result, "undecided", JSON.stringify(output));
  });
}

// `absent` follows from the other fields, so a reader takes no other text.
test("a forged absent text of an ended caller is refused", { timeout: HANG_MS }, async (t) => {
  const claim = falseClaim(t, CALLERS);
  await claim.recorded("none");
  const receipt = JSON.parse(readFileSync(join(claim.out, "receipt.json"), "utf8"));
  const [field] = Object.keys(receipt.targets[2].absent);
  receipt.targets[2].absent[field!] += " and more";
  writeFileSync(join(claim.out, "receipt.json"), JSON.stringify(receipt));
  const output = await claim.repeated("none");
  assert.equal(output.reasonCode, "CORRUPT_EVIDENCE", JSON.stringify(output));
});

// The start of one run is still checked: against the record of that run, and against what a repeat starts.
for (const [then, now, name, forge] of [
  ["none", "none", "added to a run without a container engine", (runs: any[]) => runs.push({ ...runs.find((one) => one.tool === "compiler"), target: 0 })],
  ["running", "none", "changed, where the repeat starts none", (runs: any[]) => runs.find((one) => one.tool === "compiler" && one.target === 0).arguments.push("--x")],
  ["late", "late", "changed, where the repeat starts one", (runs: any[]) => runs.find((one) => one.tool === "compiler" && one.target === 0).arguments.push("--x")],
] as const) {
  test(`a compiler start ${name} is a difference`, { timeout: HANG_MS }, async (t) => {
    const claim = falseClaim(t);
    await claim.recorded(then);
    const value = JSON.parse(readFileSync(join(claim.out, "invocations.json"), "utf8"));
    forge(value.runs);
    resave(claim.out, "invocations.json", JSON.stringify(value));
    const output = await claim.repeated(now);
    assert.equal(output.result, "mismatch", JSON.stringify(output));
  });
}

// R-EVD-01: a start that nothing in the bundle stands for is not accepted.
test("an untouched violation repeats, and an invented or edited start does not pass", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function abs(x: bigint): bigint {\n  return x;\n}\n" },
    [contract("abs", ["result >= 0n"]), { ...contract("abs2", ["result === x"]), file: "src/other.ts" }]);
  writeFileSync(at("app/src/other.ts"), "export function abs2(x: bigint): bigint {\n  return x;\n}\n");
  writeFileSync(at("engine"), ENGINE, { mode: 0o755 });
  const config = JSON.parse(readFileSync(options.configPath!, "utf8"));
  writeFileSync(options.configPath!, JSON.stringify({ ...config, containerPath: at("engine"), containerEngine: "podman" }));
  const runner = standIn((program) => (program.includes("assert false") || !program.includes(">= 0") ? {} : { outcome: "timeout" }));
  const { output } = await verify({ ...options, runner });
  const { out, lockPath, host, workDir, configPath } = options;
  const [first] = (await readBundle(out)).receipt.targets;
  assert.equal(first!.replay?.status, "violation_found", JSON.stringify(output));
  const again = (bundle: string) =>
    reproduce({ bundle, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner });
  assert.deepEqual((await again(out)).output, { result: "match", differences: [] });

  let copies = 0;
  // A copy with `change` in invocations.json, and the container engine `engine` where one is given.
  const forged = (change: (value: any) => void, engine?: string) => {
    const bundle = at(`forged-${copies++}`);
    cpSync(out, bundle, { recursive: true });
    if (engine) {
      const tools = JSON.parse(readFileSync(join(bundle, "toolchain.json"), "utf8"));
      tools.containerEngine = { name: engine, version: "1" };
      resave(bundle, "toolchain.json", JSON.stringify(tools));
      const receipt = JSON.parse(readFileSync(join(bundle, "receipt.json"), "utf8"));
      receipt.toolchain.containerEngine = tools.containerEngine;
      writeFileSync(join(bundle, "receipt.json"), JSON.stringify(receipt));
    }
    const value = JSON.parse(readFileSync(join(bundle, "invocations.json"), "utf8"));
    change(value);
    resave(bundle, "invocations.json", JSON.stringify(value));
    return bundle;
  };
  const of = (value: any, tool: string, target = 0) => value.runs.find((one: any) => one.tool === tool && one.target === target);
  const compiler = (target: number) => ({ target, tool: "compiler", program: "<compiler>", arguments: ["--api"], environment: {} });
  const refused: Record<string, (value: any) => void> = {
    "another input of the container": (v) => (of(v, "container").inputSha256 = "0".repeat(64)),
    "another export": (v) => (of(v, "container").export = "other"),
    "a privileged container": (v) => of(v, "container").arguments.splice(1, 0, "--privileged"),
    "another container program": (v) => (of(v, "container").program = "/bin/evil"),
    "a value in the environment of the container": (v) => (of(v, "container").environment = { HOME: "/home/x" }),
    "another program as the precondition program": (v) => v.runs.push({ ...of(v, "runner"), tool: "precondition", program: "/bin/evil" }),
    "a precondition program that left no log": (v) => v.runs.push({ ...of(v, "runner"), tool: "precondition" }),
    "a compiler start of a target without a replay": (v) => v.runs.push(compiler(1)),
    "a container start of a target without a replay": (v) => v.runs.push({ ...of(v, "container"), target: 1 }),
    "a start of no target": (v) => v.runs.push(compiler(7)),
    "a second proof of one target": (v) => v.runs.push(of(v, "runner")),
    "a proof without its input": (v) => delete of(v, "runner").inputSha256,
    "a runner start left out beside a timeout": (v) => v.runs.splice(v.runs.indexOf(of(v, "runner")), 1),
    "a container start left out beside its replay.json": (v) => v.runs.splice(v.runs.indexOf(of(v, "container")), 1),
  };
  for (const [name, change] of Object.entries(refused)) {
    assert.equal(((await again(forged(change))).output as { reasonCode?: string }).reasonCode, "CORRUPT_EVIDENCE", name);
  }
  // The receipt has the digest of a log, so the runner ran, also where the log is gone with its start.
  const silent = forged((v) => v.runs.splice(v.runs.indexOf(of(v, "runner")), 1));
  const listed = JSON.parse(readFileSync(join(silent, "receipt.json"), "utf8"));
  assert.ok(listed.targets[0].backend.logDigests.length > 0);
  listed.artifacts = listed.artifacts.filter((entry: { relativePath: string }) => entry.relativePath !== "targets/0/log.txt");
  rmSync(join(silent, "targets/0/log.txt"));
  writeFileSync(join(silent, "receipt.json"), JSON.stringify(listed));
  assert.equal(((await again(silent)).output as { reasonCode?: string }).reasonCode, "CORRUPT_EVIDENCE");
  // Another engine leaves the containers out of the comparison, not out of the bundle.
  const gone = forged(refused["a container start left out beside its replay.json"]!, "docker");
  assert.equal(((await again(gone)).output as { reasonCode?: string }).reasonCode, "CORRUPT_EVIDENCE");
  // With another container engine only the container is not compared, and the answer says so.
  const other = (await again(forged(() => {}, "docker"))).output as { result: string; message?: string };
  assert.equal(other.result, "match");
  assert.match(other.message ?? "nothing", /^Not compared: the container starts/);
  const added = (await again(forged((v) => v.runs.push(compiler(0)), "docker"))).output as { result: string };
  assert.equal(added.result, "mismatch");
  // Without any container engine the answer says that, and not that there is another one.
  const { containerPath: _, containerEngine: __, ...bare } = JSON.parse(readFileSync(configPath!, "utf8"));
  writeFileSync(at("bare.json"), JSON.stringify(bare));
  const without = (await reproduce({ bundle: out, lockPath, host, workDir, configPath: at("bare.json"), openCapabilities: ALL_CAPABILITIES, runner })).output;
  assert.equal((without as { message?: string }).message, "Not compared: the container starts, as this repeat has no container engine");
});

test("a bundle with constants repeats from its saved source, and a changed constant is a difference", { timeout: 600_000 }, async () => {
  const project = (value: string) => proved({ "src/k.ts": `export const K = ${value};\n`,
    "src/abs.ts": 'import { K } from "./k.js";\nexport function abs(x: bigint): bigint {\n  return x + K - K;\n}\n' });
  const { out, repeat } = await project("5n");
  const repeated = async () => (await reproduce(repeat)).output as { reasonCode?: string; differences?: Difference[] };
  // Without the project: the constants are read again from the saved source.
  assert.deepEqual((await repeated()).differences, []);
  const [five, six] = [await readBundle(out), await readBundle((await project("6n")).out)];
  assert.notDeepEqual(target(five).claim!.constants, target(six).claim!.constants);
  const found = await differences(five, six);
  assert.ok(found.some(({ target: of, item: name }) => of === 0 && name === "receipt"), JSON.stringify(found));
  // A constant that the receipt states otherwise does not fit the files of the bundle.
  rewrite(out, (receipt) => { receipt.targets[0].claim.constants[0].value.value = "6"; });
  // The digest of the contract has the value.
  await assert.rejects(readBundle(out), /contractSha256 are not those of the claim/);
  assert.equal((await repeated()).reasonCode, "CORRUPT_EVIDENCE");
});

// The reader of a bundle holds the name of a constant to the saved source; its value only `reproduce` checks, which
// reads the source with the compiler again.
test("a receipt whose constant is not at its place in the saved source is corrupt, also with its digest", { timeout: 600_000 }, async () => {
  const { out } = await proved({ "src/k.ts": "export const M = 6n;\nexport const N = 5n;\n",
    "src/abs.ts": 'import { N } from "./k.js";\nexport function abs(x: bigint): bigint {\n  return x + N - N;\n}\n' });
  await readBundle(out);
  // With the digest of the contract made to fit, as one who writes the bundle can.
  const forge = async (change: (constant: any) => void) => {
    const copy = `${out}-${forged++}`;
    cpSync(out, copy, { recursive: true });
    rewrite(copy, (receipt) => {
      const { claim } = receipt.targets[0];
      const old = contractDigestOf(claim);
      change(claim.constants[0]);
      const path = "targets/0/resolved-contract.json";
      const text = readFileSync(join(copy, path), "utf8").replace(old, contractDigestOf(claim));
      writeFileSync(join(copy, path), text);
      Object.assign(receipt.artifacts.find((of: any) => of.relativePath === path), { sha256: h(text), sizeBytes: Buffer.byteLength(text) });
    });
    return readBundle(copy);
  };
  let forged = 0;
  await forge(() => {});
  for (const change of [
    (constant: any) => (constant.name = "M"), (constant: any) => (constant.file = "src/abs.ts"),
    (constant: any) => (constant.span.startByte -= 1), (constant: any) => (constant.span.startByte += 1),
    // The declaration of another constant.
    (constant: any) => Object.assign(constant.span, { startByte: 13, endByte: 19 }),
    // A name that only begins like the one at the place.
    (constant: any) => (constant.name = "N = 5"),
  ]) {
    await assert.rejects(forge(change), /the constants of targets\/0 are not those of the saved source/, String(change));
  }
});

// The bundle chooses the spans, so the reader reads of each one only what its name can need, and the cost does not
// grow with the number of constants times the size of the file.
test("the reader of a bundle decodes of a constant's span only the bytes that its name can need", { timeout: 600_000 }, async (t) => {
  // Each letter of the names is written with its longest escape, so a name needs every byte of them. The second
  // name is the first one with one more such letter behind it.
  const name = "\\u{00004E}\\u{00004F}";
  const k = `export const ${name} = 5n;\nexport const ${name}\\u{000061} = 5n;\n// ${"x".repeat(10_000)}\n`;
  const { out } = await proved({ "src/k.ts": k,
    "src/abs.ts": 'import { NO } from "./k.js";\nexport function abs(x: bigint): bigint {\n  return x + NO - NO;\n}\n' });
  const size = Buffer.byteLength(k);
  let copies = 0;
  // A copy whose constant has another span, with the digest of the contract made to fit.
  const spanned = (change: (span: { startByte: number; endByte: number }) => void) => {
    const copy = `${out}-span-${copies++}`;
    cpSync(out, copy, { recursive: true });
    rewrite(copy, (receipt) => {
      const { claim } = receipt.targets[0];
      const old = contractDigestOf(claim);
      change(claim.constants[0].span);
      const path = "targets/0/resolved-contract.json";
      const text = readFileSync(join(copy, path), "utf8").replace(old, contractDigestOf(claim));
      writeFileSync(join(copy, path), text);
      Object.assign(receipt.artifacts.find((of: any) => of.relativePath === path), { sha256: h(text), sizeBytes: Buffer.byteLength(text) });
    });
    return copy;
  };
  const long = spanned((span) => (span.endByte = size));
  const decoded: number[] = [];
  const original = Buffer.prototype.toString;
  t.mock.method(Buffer.prototype, "toString", function (this: Buffer, ...args: [BufferEncoding?, number?, number?]) {
    if (this.length === size && args.length === 3) decoded.push(args[2]! - args[1]!);
    return original.apply(this, args);
  });
  await readBundle(long);
  // Ten bytes for each of the two letters and for what follows them, and four before the declaration.
  assert.ok(decoded.length > 0 && Math.max(...decoded) <= 30, JSON.stringify(decoded));
  // What follows the name is still read when both are written with the longest escapes.
  const longer = k.indexOf(name, k.indexOf(name) + 1);
  await assert.rejects(readBundle(spanned((span) => Object.assign(span, { startByte: longer, endByte: size }))),
    /the constants of targets\/0 are not those of the saved source/);
});

// Two builds with one version and one semantics can have different code. What such a build finds otherwise says
// nothing about the evidence, so it is a difference of the toolchain.
test("a bundle of a build with other code is a toolchain difference, in both directions", { timeout: 600_000 }, async () => {
  const { at, options } = setup({ "tsconfig.json": "{}", "src/abs.ts": "export function id(x: bigint): bigint {\n  return x;\n}\n" },
    [contract("id", ["result === x"])]);
  const program = at("program");
  for (const path of ["src", "schemas", "semantics", "toolchain.lock.json", "package.json"]) {
    cpSync(join(REPOSITORY, path), join(program, path), { recursive: true });
  }
  symlinkSync(join(REPOSITORY, "node_modules"), join(program, "node_modules"));
  writeFileSync(join(program, "src/hash.ts"), `${readFileSync(join(program, "src/hash.ts"), "utf8")}// Another build.\n`);
  const other = {
    verify: (await import(join(program, "src/verify.ts"))).verify as typeof verify,
    reproduce: (await import(join(program, "src/reproduce.ts"))).reproduce as typeof reproduce,
  };
  const { lockPath, host, workDir, configPath } = options;
  const repeat = { lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() };
  const toolchain = {
    result: "undecided", differences: [item(null, "toolchain")],
    message: "the bundle was made by another build of Viper-TS, whose checks differ from those of this one: nothing was repeated, " +
      "so its results are neither confirmed nor refuted here. Repeat it with the build that made it, or verify the source again.",
  };
  const builds = [{ verify, reproduce }, other];
  for (const [i, build] of builds.entries()) {
    const bundle = at(`out/${i}`);
    const { output } = await build.verify({ ...options, out: bundle });
    assert.equal(output.status, "PROVED", JSON.stringify(output));
    assert.deepEqual((await build.reproduce({ ...repeat, bundle })).output, { result: "match", differences: [] }, `build ${i}`);
    assert.deepEqual((await builds[1 - i]!.reproduce({ ...repeat, bundle })).output, toolchain, `from build ${i}`);
  }

  // A receipt without the digest, as an older build wrote it, or with another one: it is read, and never a match.
  const bundle = at("out/0");
  const { codeDigest } = JSON.parse(readFileSync(join(bundle, "receipt.json"), "utf8")).toolchain;
  for (const forged of [undefined, "0".repeat(64)]) {
    rewrite(bundle, (receipt) => (receipt.toolchain.codeDigest = forged));
    assert.deepEqual((await reproduce({ ...repeat, bundle })).output, toolchain, String(forged));
  }
  rewrite(bundle, (receipt) => (receipt.toolchain.codeDigest = codeDigest));
  assert.deepEqual((await reproduce({ ...repeat, bundle })).output, { result: "match", differences: [] });
});
