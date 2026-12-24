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
import { readBundle } from "../../src/evidence/bundle.ts";
import { assumptionsOf, explained, obligationsFile } from "../../src/evidence/receipt.ts";
import type { HostEnvironment } from "../../src/process.ts";
import { reproduce, type ReproduceOptions } from "../../src/reproduce.ts";
import { verify, type VerifyOptions } from "../../src/verify.ts";
import { hostTools, script } from "../backend/helpers/tools.ts";
import { ALL_CAPABILITIES } from "../unit/helpers/gates.ts";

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
const corrupt = { status: "TOOL_ERROR", reasonCode: "CORRUPT_EVIDENCE", ...mismatch("bundle") };

// Changes the bundle as someone would who also corrects the hashes that the receipt lists, and what
// follows from other fields of it: the assumptions, the witness digests and the reasons under `absent`.
function edit(folder: string, receipt: (value: any) => void = () => {}, files: Record<string, string> = {}, assumptions = true) {
  const path = join(folder, "receipt.json");
  const value = JSON.parse(readFileSync(path, "utf8"));
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(folder, name), text);
    const artifact = value.artifacts.find((entry: { relativePath: string }) => entry.relativePath === name);
    artifact.sha256 = sha(text);
    artifact.sizeBytes = Buffer.byteLength(text);
  }
  receipt(value);
  for (const { target, claim } of value.targets) {
    if (claim && assumptions) claim.assumptions = assumptionsOf(target.relativePath, claim.inputDomain, claim.preconditions, claim.effects);
  }
  writeFileSync(path, JSON.stringify(explained(value)));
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
  const cases: [string, (folder: string) => void, object][] = [
    ["a changed source file", (folder) => writeFileSync(join(folder, source), ABS.replace("-x", "x")), corrupt],
    ["a changed .vpr file", (folder) => writeFileSync(join(folder, "targets/0/program.vpr"), "method m()"), corrupt],
    ["a changed .vpr file and hash", (folder) => edit(folder, undefined, { "targets/0/program.vpr": "method m()" }), mismatch("program", 0)],
    ["an edited run status", (folder) => edit(folder, (r) => Object.assign(r, { status: "NOT_PROVED", reasonCode: "OBLIGATION_REJECTED" })), corrupt],
    // A claim has the clauses of contracts.json.
    ["an edited precondition", (folder) => edit(folder, (r) => r.targets[0].claim.preconditions[0].text = "x > 0n"), corrupt],
    ["a witness that breaks the precondition", (folder) => edit(folder, (r) => { r.targets[0].nonVacuity.witness[0].value = "-1"; }), mismatch("receipt", 0)],
    // The design counts every input that satisfies the preconditions as the known input.
    ["a witness that satisfies the precondition too", (folder) => edit(folder, (r) => { r.targets[0].nonVacuity.witness[0].value = "41"; }),
      { result: "match", differences: [] }],
    ["a witness of another type", (folder) => edit(folder, (r) => {
      r.targets[0].claim.inputDomain[0].type = "boolean";
      r.targets[0].nonVacuity.witness = [{ type: "boolean", value: true }];
    }), mismatch("receipt", 0)],
    ["a witness too long to read", (folder) => edit(folder, (r) => { r.targets[0].nonVacuity.witness[0].value = "1".repeat(400_000); }), mismatch("receipt", 0)],
    ["a changed tool hash", (folder) => edit(folder, (r) => { r.toolchain.z3.sha256 = "0".repeat(64); }), undecided("toolchain")],
    ["another replay image", (folder) => edit(folder, (r) => { r.toolchain.replayImage = `docker.io/library/node@sha256:${"0".repeat(64)}`; }), undecided("toolchain")],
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
    ["other contracts", (folder) => {
      const contracts = read("contracts.json") + "\n";
      const { obligations } = JSON.parse(read("targets/0/obligations.json"));
      for (const obligation of obligations) if (obligation.clauseId) obligation.sourceSha256 = sha(contracts);
      edit(folder, (r) => {
        r.inputs.contractDigest = sha(contracts);
        r.targets[0].obligations = obligations;
      }, { "contracts.json": contracts, "targets/0/obligations.json": obligationsFile(obligations).toString() });
    }, { result: "match", differences: [] }],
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
  await repeats(s, undecided("replay", 0), { configPath: s.config("bare.json", false) });
  // A witness that breaks nothing does not stand, and one that breaks the same clause is another run.
  edit(s.at("out"), (r) => { r.targets[0].replay.witness[0].value = "5"; });
  await repeats(s, mismatch("receipt", 0));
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
  assert.equal(receipt.targets[0]!.claim!.profile, "m2");
  assert.equal(receipt.targets[0]!.backend!.options.at(-1), RELEVANCY);
  const cases: [string, (receipt: any) => void, object][] = [
    // -1 does not meet `requires`.
    ["an edited number witness", (r) => { r.targets[0].nonVacuity.witness[0].value = "bff0000000000000"; }, mismatch("receipt", 0)],
    ["a removed solver option", (r) => {
      r.targets[0].backend.options = r.targets[0].backend.options.filter((option: string) => option !== RELEVANCY);
    }, mismatch("receipt", 0)],
    // The profile m1 reads as a bundle, and the version of the tool is another one.
    ["another version of the tool", (r) => { r.targets[0].claim.profile = "m1"; r.toolchain.frontend = "0.1.0"; }, undecided("toolchain")],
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
  await eachEdit(t, s, [
    // With two objects of equal fields the contract holds, so this witness shows no violation.
    ["a second object in the place of the shared one", (folder) => edit(folder, (r) => {
      const { arguments: [, second], objects } = r.targets[0].replay.witness;
      second.ref = "o1";
      objects.push({ id: "o1", fields: objects[0].fields });
    }), mismatch("receipt", 0)],
  ]);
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
    await roundTrip(s, "INPUT_ERROR", mismatch("bundle"));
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
    await roundTrip(s, "UNSUPPORTED", mismatch("bundle"));
  });
});
