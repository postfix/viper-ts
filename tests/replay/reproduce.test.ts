// verify and then reproduce with the real proof tools and a real container.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { openProject } from "../../src/frontend/project.ts";
import { readBundle } from "../../src/evidence/bundle.ts";
import { containerInput } from "../../src/evidence/container.ts";
import { assumptionsOf, contractDigestOf, explained, obligationsFile } from "../../src/evidence/receipt.ts";
import type { HostEnvironment } from "../../src/process.ts";
import { reproduce, type ReproduceOptions } from "../../src/reproduce.ts";
import { verify, type VerifyOptions } from "../../src/verify.ts";
import { hostTools, script } from "../backend/helpers/tools.ts";
import { ALL_CAPABILITIES } from "../unit/helpers/gates.ts";
import { DIRECT } from "../../src/confine.ts";

const LIMIT = { timeout: 900_000 };
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));
// CI runs this file once with each engine.
const containerEngine = process.env.VIPER_TS_CONTAINER_ENGINE ?? "podman";
const containerPath = process.env.VIPER_TS_CONTAINER_PATH ?? `/usr/bin/${containerEngine}`;

const ABS = "export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\n";
const contract = (file: string, symbol: string, ensures: string[], requires: string[] = []) =>
  ({ file, symbol, requires, ensures, effects: [], invariants: [] });
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

interface Setup {
  files?: Record<string, string>;
  targets?: object[];
  witnesses?: object[];
  projectFile?: string;
  // The folder of the project inside the test's folder.
  app?: string;
  z3Path?: string;
  container?: boolean;
}

function setup(t: TestContext, { files = {}, targets = [contract("src/abs.ts", "abs", ["result >= 0n"])], witnesses, projectFile = "tsconfig.json", app = "app", z3Path, container = true }: Setup = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-reproduce-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
    return at(path);
  };
  for (const [path, content] of Object.entries({ "tsconfig.json": "{}", "src/abs.ts": ABS, ...files })) write(`${app}/${path}`, content);
  symlinkSync(join(REPOSITORY, "node_modules"), at("node_modules"), "dir");
  const tools = { ...hostTools(), ...(z3Path && { z3Path }) };
  // The runner that the tests were given: it is not published yet.
  const lock = JSON.parse(readFileSync(join(REPOSITORY, "toolchain.lock.json"), "utf8"));
  lock.tools.runner = { version: "0.1.0", sha256: sha(readFileSync(tools.runnerJarPath)), url: "https://example.invalid/runner" };
  if (z3Path) lock.tools.z3.sha256 = sha(readFileSync(z3Path));
  const lockPath = write("lock.json", JSON.stringify(lock));
  const config = (name: string, engine: boolean) =>
    write(name, JSON.stringify({ schemaVersion: 1, ...tools, ...(engine && { containerPath, containerEngine }) }));
  mkdirSync(at("work"));
  const common = { lockPath, host: process.env as HostEnvironment, workDir: at("work"), openCapabilities: ALL_CAPABILITIES };
  const verified: VerifyOptions = {
    ...common,
    projectFile: at(`${app}/${projectFile}`),
    contracts: write(`${app}/contracts.json`, JSON.stringify({ schemaVersion: 1, targets })),
    ...(witnesses && { witnesses: write(`${app}/witnesses.json`, JSON.stringify({ schemaVersion: 1, targets: witnesses })) }),
    out: at("out"),
    timeoutMs: 60_000,
    configPath: config("config.json", container),
  };
  const repeated: ReproduceOptions = { ...common, bundle: at("out"), configPath: verified.configPath! };
  return { dir, at, write, config, lock, verified, repeated };
}

// Every file of a folder with its bytes and time of change.
function state(folder: string) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => `${path} ${statSync(path).mtimeMs} ${sha(readFileSync(path))}`);
}

// Runs verify, then expects what reproduce says, which writes neither to the bundle nor to the project.
async function roundTrip(s: ReturnType<typeof setup>, status: string, expected: object = { result: "match", differences: [] }) {
  const { output } = await verify(s.verified);
  assert.equal(output.status, status, JSON.stringify(output));
  await repeats(s, expected);
}

async function repeats(s: ReturnType<typeof setup>, expected: object, options: Partial<ReproduceOptions> = {}) {
  const before = state(s.dir);
  const { output, exitCode } = await reproduce({ ...s.repeated, ...options });
  assert.deepEqual(output, expected);
  const result = "result" in output ? output.result : "failure";
  assert.equal(exitCode, result === "match" ? 0 : 3);
  assert.deepEqual(state(s.dir), before);
  assert.deepEqual(readdirSync(s.at("work")), []);
}

const mismatch = (item: string, target: number | null = null) => ({ result: "mismatch", differences: [{ target, item }] });
const undecided = (item: string, target: number | null = null) => ({ result: "undecided", differences: [{ target, item }] });
// A bundle that another computer or another build made is not repeated, and the output says why.
const otherTools = { ...undecided("toolchain"), message: "the bundle was made with other tools than this computer has: " +
  "nothing was repeated, so its results are neither confirmed nor refuted here. Repeat it with the build that made it, or verify the source again." };
// A run that ended before any proof: the output says so and names its reason.
const nothing = (reasonCode: string) => ({
  ...mismatch("bundle"), message: `the run of this bundle ended before any proof, with ${reasonCode}, so there is nothing to repeat`,
});
const corrupt = { status: "TOOL_ERROR", reasonCode: "CORRUPT_EVIDENCE", ...mismatch("bundle") };

// Changes the bundle as someone would who makes all of its files agree again: the hashes that the receipt lists
// and that invocations.json and map.json have of a changed file, and what follows from other fields of the
// receipt: the assumptions, the witness digests, the reasons under `absent` and the resolved contracts. With
// `follow` false only the receipt's own hashes and assumptions follow, as someone would forge who does not know
// of the other files.
function edit(folder: string, receipt: (value: any) => void = () => {}, files: Record<string, string> = {}, assumptions = true, follow = true) {
  const path = join(folder, "receipt.json");
  const value = JSON.parse(readFileSync(path, "utf8"));
  const listed = (name: string) => value.artifacts.find((entry: { relativePath: string }) => entry.relativePath === name);
  const save = (name: string, text: string) => {
    writeFileSync(join(folder, name), text);
    Object.assign(listed(name), { sha256: sha(text), sizeBytes: Buffer.byteLength(text) });
  };
  // The files that say something of other files or of the receipt.
  const derived = (name: RegExp) => (follow ? value.artifacts.map((one: { relativePath: string }) => one.relativePath).filter((one: string) => name.test(one)) : []);
  for (const [name, text] of Object.entries(files)) {
    const before: string = listed(name).sha256;
    save(name, text);
    for (const other of derived(/^invocations\.json$|\/map\.json$/)) {
      const said = readFileSync(join(folder, other), "utf8");
      if (said.includes(before)) save(other, said.replaceAll(before, sha(text)));
    }
  }
  receipt(value);
  for (const [index, { target, claim }] of value.targets.entries()) {
    if (!claim) continue;
    if (assumptions) claim.assumptions = assumptionsOf(target.relativePath, claim.inputDomain, claim.preconditions, claim.effects);
    for (const name of derived(new RegExp(`^targets/${index}/resolved-contract\\.json$`))) {
      const resolved = JSON.parse(readFileSync(join(folder, name), "utf8"));
      const { inputDomain, features, effects, callees = [] } = claim;
      Object.assign(resolved, {
        contractSha256: contractDigestOf(claim), inputDomain, features, assumptions: claim.assumptions, callees,
        effects: effects.map((effect: object, i: number) => ({ ...effect, span: resolved.effects[i]?.span })),
      });
      save(name, `${JSON.stringify(resolved)}\n`);
    }
  }
  writeFileSync(path, JSON.stringify(explained(value)));
}

// Changes the witness of the recorded violation, in the receipt and in the run of it in replay.json: the two
// have to agree for the bundle to be read, and then the new input is run. invocations.json has the hash of the
// inputs that the container was given, which `follow` corrects too.
function rewitness(folder: string, change: (witness: any) => void, outcome: (ran: any) => void = () => {}, follow = true) {
  const { witness } = JSON.parse(readFileSync(join(folder, "receipt.json"), "utf8")).targets[0].replay;
  const recorded = JSON.parse(readFileSync(join(folder, "targets/0/replay.json"), "utf8"));
  const found = recorded.runs.find((run: { input: unknown }) => isDeepStrictEqual(run.input, witness));
  change(found.input);
  outcome(found);
  const invocations = JSON.parse(readFileSync(join(folder, "invocations.json"), "utf8"));
  const started = invocations.runs.find((run: { tool: string; target: number }) => run.tool === "container" && run.target === 0);
  started.inputSha256 = sha(containerInput(started.export, recorded.runs.map((run: { input: unknown }) => run.input)));
  edit(folder, (r) => {
    change(r.targets[0].replay.witness);
    outcome(r.targets[0].replay.concreteOutcome);
  }, {
    "targets/0/replay.json": JSON.stringify(recorded),
    ...(follow && { "invocations.json": `${JSON.stringify(invocations, null, 2)}\n` }),
  });
}

test("a proof repeats, and each edit of its bundle is noticed", LIMIT, async (t) => {
  const s = setup(t, { targets: [contract("src/abs.ts", "abs", ["result >= 0n"], ["x >= 0n"])] });
  await roundTrip(s, "PROVED");
  const pristine = s.at("pristine");
  cpSync(s.at("out"), pristine, { recursive: true });
  const read = (name: string) => readFileSync(join(pristine, name), "utf8");
  const saved = Object.keys(Object.fromEntries((await readBundle(pristine)).source)).find((name) => name.endsWith("abs.ts"))!;
  const source = `source/${saved}.saved`;
  const evil = script(s.dir, "evil", `require("node:fs").writeFileSync(${JSON.stringify(s.at("started"))}, "")`);
  const changedProgram = read("targets/0/program.vpr").replace("ensures ", "ensures true && ");
  assert.notEqual(changedProgram, read("targets/0/program.vpr"));
  const anotherType = (r: any) => {
    r.targets[0].claim.inputDomain[0].type = "boolean";
    r.targets[0].claim.features = [...new Set([...r.targets[0].claim.features, "scalar.bool"])].sort();
    r.targets[0].nonVacuity.witness = [{ type: "boolean", value: true }];
    // The inputs that the clauses were answered with have to be of the domain too, or the bundle is not read.
    for (const answer of r.targets[0].clauseAnswers ?? []) if (answer.witness) answer.witness.input = [{ type: "boolean", value: true }];
  };
  const otherContracts = (folder: string, follow: boolean) => {
    const contracts = read("contracts.json") + "\n";
    const { obligations } = JSON.parse(read("targets/0/obligations.json"));
    for (const obligation of obligations) if (obligation.origin === "contract") obligation.sourceSha256 = sha(contracts);
    edit(folder, (r) => {
      r.inputs.contractDigest = sha(contracts);
      r.targets[0].obligations = obligations;
    }, { "contracts.json": contracts, "targets/0/obligations.json": obligationsFile(obligations).toString() }, true, follow);
  };
  const cases: [string, (folder: string) => void, object][] = [
    ["a changed source file", (folder) => writeFileSync(join(folder, source), ABS.replace("-x", "x")), corrupt],
    ["a changed .vpr file", (folder) => writeFileSync(join(folder, "targets/0/program.vpr"), "method m()"), corrupt],
    // The same lines with their nodes, so that the map still fits them: only the repeat can tell.
    ["a changed .vpr file, with its hash everywhere", (folder) => edit(folder, undefined, { "targets/0/program.vpr": changedProgram }),
      mismatch("program", 0)],
    ["a changed .vpr file and hash, not in invocations.json", (folder) => edit(folder, undefined,
      { "targets/0/program.vpr": changedProgram }, true, false), corrupt],
    ["a .vpr file that the map does not fit", (folder) => edit(folder, undefined, { "targets/0/program.vpr": "method m()" }), corrupt],
    ["an edited run status", (folder) => edit(folder, (r) => Object.assign(r, { status: "NOT_PROVED", reasonCode: "OBLIGATION_REJECTED" })), corrupt],
    // A claim has the clauses of contracts.json.
    ["an edited precondition", (folder) => edit(folder, (r) => r.targets[0].claim.preconditions[0].text = "x > 0n"), corrupt],
    ["a witness that breaks the precondition", (folder) => edit(folder, (r) => { r.targets[0].nonVacuity.witness[0].value = "-1"; }), mismatch("receipt", 0)],
    // The design counts every input that satisfies the preconditions as the known input.
    ["a witness that satisfies the precondition too", (folder) => edit(folder, (r) => { r.targets[0].nonVacuity.witness[0].value = "41"; }),
      { result: "match", differences: [] }],
    ["a witness of another type", (folder) => edit(folder, anotherType), mismatch("receipt", 0)],
    ["a witness of another type, not in the resolved contract", (folder) => edit(folder, anotherType, {}, true, false), corrupt],
    // A recorded witness over 128 KiB is none that verify writes.
    ["a witness too long to read", (folder) => edit(folder, (r) => { r.targets[0].nonVacuity.witness[0].value = "1".repeat(400_000); }), corrupt],
    ["a changed tool hash", (folder) => edit(folder, (r) => { r.toolchain.z3.sha256 = "0".repeat(64); }), otherTools],
    ["another replay image", (folder) => edit(folder, (r) => { r.toolchain.replayImage = `docker.io/library/node@sha256:${"0".repeat(64)}`; }), otherTools],
    ["a path that leaves the bundle", (folder) => edit(folder, (r) => { r.artifacts[0].relativePath = "../escape"; }), corrupt],
    ["a project folder outside source/", (folder) => edit(folder, (r) => { r.inputs.projectPath = "../escape"; }), corrupt],
    ["a project file outside the project", (folder) => edit(folder, (r) => { r.inputs.projectFile = "../x.json"; }), corrupt],
    ["a removed saved source", (folder) => edit(folder, (r) => {
      r.artifacts = r.artifacts.filter((a: { relativePath: string }) => a.relativePath !== source);
      rmSync(join(folder, source));
    }), corrupt],
    ["a link in place of a saved file", (folder) => {
      rmSync(join(folder, source));
      symlinkSync(join(pristine, source), join(folder, source));
    }, corrupt],
    ["a recorded link that leaves source/", (folder) => edit(folder, undefined,
      { "links.json": JSON.stringify({ ...JSON.parse(read("links.json")), links: [{ path: "a", target: "../../../etc" }] }) }), corrupt],
    // A program that the bundle names is not started: the paths of a run are not compared either.
    ["a tool path in the receipt", (folder) => edit(folder, (r) => {
      const options: string[] = r.targets[0].backend.options;
      r.targets[0].backend.options = options.map((option) => option.startsWith("--z3Exe=") ? `--z3Exe=${evil}` : option);
    }), { result: "match", differences: [] }],
    // The obligations of the clauses carry the hash of the contract file, in the receipt and in their list.
    ["other contracts", (folder) => otherContracts(folder, true), { result: "match", differences: [] }],
    ["other contracts, not in the map", (folder) => otherContracts(folder, false), corrupt],
  ];
  for (const [name, change, expected] of cases) {
    rmSync(s.at("out"), { recursive: true });
    cpSync(pristine, s.at("out"), { recursive: true });
    change(s.at("out"));
    await t.test(name, () => repeats(s, expected));
  }
  assert.ok(!readdirSync(s.dir).includes("started"));
});

test("a false contract repeats with its replayed violation, and is undecided without a container", LIMIT, async (t) => {
  const s = setup(t, { targets: [contract("src/abs.ts", "abs", ["result > 0n"])] });
  await roundTrip(s, "VIOLATION");
  const message = "Not compared: the container starts, as this repeat has no container engine";
  await repeats(s, { ...undecided("replay", 0), message }, { configPath: s.config("bare.json", false) });
  const pristine = s.at("pristine");
  cpSync(s.at("out"), pristine, { recursive: true });
  rewitness(s.at("out"), (witness) => { witness[0].value = "5"; }, undefined, false);
  await repeats(s, corrupt);
  rmSync(s.at("out"), { recursive: true });
  cpSync(pristine, s.at("out"), { recursive: true });
  // A witness that breaks nothing does not stand.
  rewitness(s.at("out"), (witness) => { witness[0].value = "5"; });
  await repeats(s, mismatch("receipt", 0));
});

// The bundle of a function that its file does not export, and each way to claim or to hide the added export.
test("an added export repeats, and a bundle that claims or omits it differs", LIMIT, async (t) => {
  const hidden = `${ABS.replace("export ", "")}\nexport {};\n`;
  const targets = [contract("src/abs.ts", "abs", ["result > 0n"])];
  const changed = (folder: string, change: (identity: any) => void) => {
    const recorded = JSON.parse(readFileSync(join(folder, "targets/0/replay.json"), "utf8"));
    change(recorded.executionIdentity);
    edit(folder, (r) => change(r.targets[0].replay.executionIdentity), { "targets/0/replay.json": JSON.stringify(recorded) });
  };
  const identityOf = async (s: ReturnType<typeof setup>) => (await readBundle(s.at("out"))).receipt.targets[0]!.replay!.executionIdentity!;

  await t.test("with the field", async (t) => {
    const s = setup(t, { files: { "src/abs.ts": hidden }, targets });
    await roundTrip(s, "VIOLATION");
    const { addedExport, moduleSha256 } = await identityOf(s);
    assert.equal(addedExport, "abs");
    // What ran is the JavaScript of the compiler with the one line behind it.
    const project = await openProject({ projectFile: s.verified.projectFile, projectCompiler: "skip", start: DIRECT });
    const { javascript } = await project.target("src/abs.ts", "abs").finally(() => project.close());
    assert.equal(moduleSha256, sha(`${javascript}\nexport { abs };\n`));
    const pristine = s.at("pristine");
    cpSync(s.at("out"), pristine, { recursive: true });
    changed(s.at("out"), (identity) => delete identity.addedExport);
    await repeats(s, mismatch("receipt", 0));
    rmSync(s.at("out"), { recursive: true });
    cpSync(pristine, s.at("out"), { recursive: true });
    changed(s.at("out"), (identity) => { identity.addedExport = "other"; });
    await repeats(s, corrupt);
  });
  await t.test("without the field", async (t) => {
    const s = setup(t, { targets });
    await roundTrip(s, "VIOLATION");
    assert.equal((await identityOf(s)).addedExport, undefined);
    changed(s.at("out"), (identity) => { identity.addedExport = "abs"; });
    await repeats(s, mismatch("receipt", 0));
  });
});

const NUMBER_ABS = "export function abs(x: number): number {\n  return x < 0 ? -x : x;\n}\n";
const RELEVANCY = "--proverConfigArgs=smt.relevancy=0";

test("a proof on number repeats; an edited witness, a removed option and another version are noticed", LIMIT, async (t) => {
  const s = setup(t, {
    files: { "src/abs.ts": NUMBER_ABS },
    targets: [contract("src/abs.ts", "abs", ["x !== x || result >= 0"], ["x >= 0"])],
  });
  await roundTrip(s, "PROVED");
  const pristine = s.at("pristine");
  cpSync(s.at("out"), pristine, { recursive: true });
  const { receipt } = await readBundle(pristine);
  assert.equal(receipt.targets[0]!.claim!.profile, "m3");
  assert.equal(receipt.targets[0]!.backend!.options.at(-1), RELEVANCY);
  const cases: [string, (receipt: any) => void, object][] = [
    // -1 does not meet `requires`.
    ["an edited number witness", (r) => { r.targets[0].nonVacuity.witness[0].value = "bff0000000000000"; }, mismatch("receipt", 0)],
    ["a removed solver option", (r) => {
      r.targets[0].backend.options = r.targets[0].backend.options.filter((option: string) => option !== RELEVANCY);
    }, mismatch("receipt", 0)],
    // The profile m1 reads as a bundle, and the version of the tool is another one.
    ["another version of the tool", (r) => { r.targets[0].claim.profile = "m1"; r.toolchain.frontend = "0.1.0"; }, otherTools],
  ];
  for (const [name, change, expected] of cases) {
    rmSync(s.at("out"), { recursive: true });
    cpSync(pristine, s.at("out"), { recursive: true });
    // toolchain.json is the receipt's toolchain once more.
    const changed = JSON.parse(readFileSync(join(pristine, "receipt.json"), "utf8"));
    change(changed);
    const toolchain = JSON.stringify({ schemaVersion: 2, ...changed.toolchain });
    edit(s.at("out"), change, { "toolchain.json": toolchain });
    await t.test(name, () => repeats(s, expected));
  }
});

test("a false contract on number repeats with its replayed violation", LIMIT, async (t) => {
  const s = setup(t, { files: { "src/abs.ts": NUMBER_ABS }, targets: [contract("src/abs.ts", "abs", ["result >= 0"])] });
  await roundTrip(s, "VIOLATION");
  assert.deepEqual((await readBundle(s.at("out"))).receipt.targets[0]!.replay!.witness, [{ type: "number", value: "7ff8000000000000" }]);
});

const UPDATE = "interface Cell { value: bigint }\nexport function f(a: Cell, b: Cell): bigint {\n  a.value = a.value + 1n;\n  return b.value;\n}\n";
const update = (ensures: string): Setup => ({
  files: { "src/abs.ts": UPDATE },
  targets: [{
    ...contract("src/abs.ts", "f", [ensures]),
    effects: [{ root: "a", field: "value", mode: "write" }, { root: "b", field: "value", mode: "read" }],
  }],
});

// Changes a copy of the bundle at `s.at("out")`, one change at a time.
async function eachEdit(t: TestContext, s: ReturnType<typeof setup>, cases: [string, (folder: string) => void, object][]) {
  const pristine = s.at("pristine");
  cpSync(s.at("out"), pristine, { recursive: true });
  for (const [name, change, expected] of cases) {
    rmSync(s.at("out"), { recursive: true });
    cpSync(pristine, s.at("out"), { recursive: true });
    change(s.at("out"));
    await t.test(name, () => repeats(s, expected));
  }
}

test("a proof on records repeats; a changed effect and a removed assumption are found", LIMIT, async (t) => {
  const s = setup(t, update("a === b ? result === old(b.value) + 1n : result === old(b.value)"));
  await roundTrip(s, "PROVED");
  await eachEdit(t, s, [
    ["a changed effect", (folder) => edit(folder, (r) => { r.targets[0].claim.effects[1].mode = "write"; }), corrupt],
    ["a removed assumption", (folder) => edit(folder, (r) => { r.targets[0].claim.assumptions.pop(); }, {}, false), corrupt],
  ]);
});

test("a false contract on records repeats; a reference changed from o0 to o1 is found", LIMIT, async (t) => {
  const s = setup(t, update("result === old(b.value)"));
  await roundTrip(s, "VIOLATION");
  const { replay } = (await readBundle(s.at("out"))).receipt.targets[0]!;
  assert.deepEqual((replay!.witness as { arguments: object[] }).arguments, [{ type: "record", ref: "o0" }, { type: "record", ref: "o0" }]);
  const second = (witness: any) => {
    witness.arguments[1].ref = "o1";
    witness.objects.push({ id: "o1", fields: witness.objects[0].fields });
  };
  const twoObjects = (ran: any) => {
    // `a.value = a.value + 1n` changed the object of `a` alone.
    const [{ fields }] = ran.heap;
    ran.heap.push({ id: "o1", fields: { value: { type: "bigint", value: String(BigInt(fields.value.value) - 1n) } } });
    ran.accesses = [["read", "o0"], ["write", "o0"], ["read", "o1"]].map(([operation, object]) => ({ operation, object, field: "value" }));
  };
  await eachEdit(t, s, [
    // Only the receipt: replay.json then has no run of the witness.
    ["in the receipt alone", (folder) => edit(folder, (r) => second(r.targets[0].replay.witness)), corrupt],
    // With two objects of equal fields the contract holds, so this witness shows no violation.
    // The final heap and the accesses of the two objects are forged too, or the bundle would not be read.
    // With two objects of equal fields the contract holds, so the run shows no violation.
    ["in the receipt and in replay.json", (folder) => rewitness(folder, second, twoObjects), mismatch("receipt", 0)],
    ["in the receipt and in replay.json, not in invocations.json", (folder) => rewitness(folder, second, twoObjects, false), corrupt],
  ]);
});

test("a write that no effect allows repeats with its replayed access", LIMIT, async (t) => {
  const source = "interface Cell { value: bigint }\nexport function f(a: Cell): bigint {\n  a.value = a.value;\n  return 0n;\n}\n";
  const target = { ...contract("src/abs.ts", "f", ["result === 0n"]), effects: [{ root: "a", field: "value", mode: "read" }] };
  const s = setup(t, { files: { "src/abs.ts": source }, targets: [target] });
  await roundTrip(s, "VIOLATION");
  const [found] = (await readBundle(s.at("out"))).receipt.targets;
  assert.deepEqual([found!.reasonCode, found!.replay!.effect], ["EFFECT_VIOLATED", { operation: "write", object: "o0", field: "value" }]);
});

test("a NOT_PROVED bundle made without a container program repeats", LIMIT, async (t) => {
  const s = setup(t, { targets: [contract("src/abs.ts", "abs", ["result > 0n"])], container: false });
  await roundTrip(s, "NOT_PROVED");
});

test("a proof that runs out of time only in the repeat is undecided", LIMIT, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-reproduce-z3-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // Silicon asks Z3 for its version first, and waits for it with no limit of its own.
  const z3 = join(folder, "z3");
  writeFileSync(z3, `#!/bin/sh\n[ -e "${join(folder, "hang")}" ] && exec sleep 1000\nexec "${hostTools().z3Path}" "$@"\n`, { mode: 0o755 });
  const s = setup(t, { z3Path: z3 });
  await roundTrip(s, "PROVED");
  writeFileSync(join(folder, "hang"), "");
  await repeats(s, undecided("resource_limit", 0), { timeoutMs: 1000 });
});

test("failures of this computer are not statements about the bundle", LIMIT, async (t) => {
  const s = setup(t);
  await verify(s.verified);
  const failed = (reasonCode: string) => ({ status: "TOOL_ERROR", reasonCode });
  await repeats(s, failed("COMPILER_FAILED"), { compiler: script(s.dir, "tsc", "process.exit(7)") });
  await repeats(s, failed("INVALID_LOCK_FILE"), { lockPath: s.write("bad-lock.json", "{}") });
  s.lock.tools.z3.sha256 = "0".repeat(64);
  await repeats(s, undecided("toolchain"), { lockPath: s.write("other-lock.json", JSON.stringify(s.lock)) });
  await repeats(s, undecided("toolchain"), { configPath: s.at("no-config.json") });
  await repeats(s, undecided("toolchain"), { configPath: s.write("broken-config.json", "{") });
});

test("a match needs the saved witness file, or a witness that Silicon found", LIMIT, async (t) => {
  const s = setup(t, {
    files: {
      "src/root.ts": "export function root(x: bigint): bigint {\n  return x;\n}\n",
      "src/sum.ts": "export function sum(x: bigint, y: bigint): bigint {\n  return x + y;\n}\n",
    },
    targets: [
      // No literal of the contract and no fixed value is the root: only the witness file knows it.
      contract("src/root.ts", "root", ["result === x"], ["x * x === 15241578750190521n"]),
      contract("src/sum.ts", "sum", ["result === x + y"], ["x + y === 1000000n", "x - y === 2n"]),
    ],
    witnesses: [{ file: "src/root.ts", symbol: "root", inputs: [[{ type: "bigint", value: "123456789" }]] }],
  });
  await roundTrip(s, "PROVED");
  const { receipt, files } = await readBundle(s.at("out"));
  assert.deepEqual(receipt.targets.map((target) => target.nonVacuity!.method), ["user", "silicon"]);
  assert.ok(files.has("witnesses.json") && files.has("targets/1/precondition.vpr"));
});

test("projects of other shapes repeat", { ...LIMIT, concurrency: 2 }, async (t) => {
  await t.test("a configuration with another name next to tsconfig.json", async (t) => {
    const s = setup(t, { files: { "tsconfig.json": "{ broken", "tsconfig.build.json": "{}" }, projectFile: "tsconfig.build.json" });
    await roundTrip(s, "PROVED");
  });
  await t.test("a dependency above the project, a linked package and an import that the compiler does not read", async (t) => {
    const s = setup(t, {
      app: "space/app",
      files: {
        "src/abs.ts": `import type { N } from "above";\nimport type { M } from "linked";\nimport "./setup.js";\n${ABS}`,
        "src/setup.js": "globalThis.x = 1;\n",
      },
    });
    s.write("space/node_modules/above/index.d.ts", "export type N = bigint;\n");
    s.write("space/node_modules/.store/linked/index.d.ts", "export type M = bigint;\n");
    symlinkSync(s.at("space/node_modules/.store/linked"), s.at("space/node_modules/linked"), "dir");
    await roundTrip(s, "PROVED");
    assert.notEqual((await readBundle(s.at("out"))).links!.links.length, 0);
  });
  await t.test("outDir, rootDir and paths in another folder", async (t) => {
    const config = { compilerOptions: { rootDir: ".", outDir: "../build", paths: { "#types": ["./src/types.ts"] } }, include: ["src"] };
    const s = setup(t, {
      files: {
        "config/base.json": "{}",
        "tsconfig.json": JSON.stringify(config),
        "src/types.ts": "export type N = bigint;\n",
        "src/abs.ts": `import type { N } from "#types";\n${ABS}`,
      },
    });
    await roundTrip(s, "PROVED");
  });
  await t.test("a link to a file outside the project, which verify does not read", async (t) => {
    const s = setup(t);
    s.write("outside.ts", "export {};\n");
    symlinkSync(s.at("outside.ts"), s.at("app/src/linked.ts"));
    await roundTrip(s, "INPUT_ERROR", nothing("INVALID_PROJECT"));
  });
  await t.test("a second verify in a project that holds an earlier bundle", async (t) => {
    const s = setup(t);
    await verify({ ...s.verified, out: s.at("app/verification/first") });
    await roundTrip(s, "PROVED");
  });
  await t.test("a .cts file", async (t) => {
    const s = setup(t, { files: { "src/abs.cts": ABS }, targets: [contract("src/abs.cts", "abs", ["result >= 0n"])] });
    await roundTrip(s, "UNSUPPORTED");
  });
  await t.test("strict turned off", async (t) => {
    const s = setup(t, { files: { "tsconfig.json": '{ "compilerOptions": { "strict": false } }' } });
    await roundTrip(s, "UNSUPPORTED", nothing("UNSUPPORTED_COMPILER_OPTIONS"));
  });
});

// M4 design "Replay tests": violations after a loop and through a callee in another file, a false invariant, a
// false precondition of a call and a proved caller, all in one run, which must then repeat.
test("loops and calls repeat", LIMIT, async (t) => {
  const count = "export function count(n: bigint): bigint {\n  let i = 0n;\n  while (i < n) { i = i + 1n; }\n  return i;\n}\n";
  const main = `import { count } from "./count.js";
export function after(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }
export function early(n: bigint): bigint { let j = 0n; while (j < n) { j = j + 1n; } return j; }
export function across(n: bigint): bigint { return count(n); }
export function caller(n: bigint): bigint { return count(n); }
export function unmet(n: bigint): bigint { return count(n); }
`;
  // The one loop of a function, as the contract names it.
  const loop = (source: string, symbol: string, clauses: string[]) => {
    const startByte = source.indexOf("while", source.indexOf(`function ${symbol}(`));
    return [{ loop: { startByte, endByte: source.indexOf("}", startByte) + 1 }, clauses }];
  };
  const natural = ["n >= 0n"];
  const s = setup(t, {
    files: { "src/count.ts": count, "src/main.ts": main },
    targets: [
      { ...contract("src/count.ts", "count", ["result === n"], natural), invariants: loop(count, "count", ["i <= n"]) },
      { ...contract("src/main.ts", "after", ["result === n + 1n"], natural), invariants: loop(main, "after", ["i <= n"]) },
      { ...contract("src/main.ts", "early", ["result === n"], natural), invariants: loop(main, "early", ["j > 0n"]) },
      contract("src/main.ts", "across", ["result === n + 1n"], natural),
      contract("src/main.ts", "caller", ["result === n"], natural),
      // True for every n, but the loop of the callee asks for n >= 0: no VIOLATION, the run does the right thing.
      contract("src/main.ts", "unmet", ["n >= 0n ? result === n : result === 0n"]),
    ],
  });
  await roundTrip(s, "VIOLATION");
  const { receipt } = await readBundle(s.at("out"));
  assert.deepEqual(receipt.targets.map(({ status, reasonCode }) => [status, reasonCode]), [
    ["PROVED", null],
    ["VIOLATION", "POSTCONDITION_VIOLATED"],
    ["NOT_PROVED", "INVARIANT_FALSE"],
    ["VIOLATION", "POSTCONDITION_VIOLATED"],
    ["PROVED", null],
    ["NOT_PROVED", "CALL_PRECONDITION_FALSE"],
  ]);
});
