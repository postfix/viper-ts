import { assumptionsOf, contractDigestOf, PERMISSION_POLICY, explainObligation, explained, obligationsFile } from "../../src/evidence/receipt.ts";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BundleError, filesBelow, pathsProblem, readBundle, writeBundle, type BundleContents, type Links, type SnapshotContents, checkContent, checkSizes, contentBytes, valueCounter } from "../../src/evidence/bundle.ts";
import { fileListDigest, sha256 } from "../../src/hash.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { waitFor } from "./helpers/wait.ts";

const root = mkdtempSync(join(tmpdir(), "viper-ts-bundle-"));
after(() => rmSync(root, { recursive: true, force: true }));
let folders = 0;
const folder = () => mkdtempSync(join(root, `${folders++}-`));

const saved = (path: string, text: string) => ({ path, bytes: Buffer.from(text), sha256: sha256(text) });

// A run that stopped with a type error: no target ran, and the files read so far are saved.
function contents(): BundleContents {
  return {
    receipt: explained({
      schemaVersion: 4, requestId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      status: "INPUT_ERROR", reasonCode: "TYPE_ERROR", diagnostics: [], scope: "run",
      inputs: {}, options: { timeoutMs: 60000 }, toolchain: { frontend: "0.1.0" },
      targets: [{
        target: { relativePath: "src/abs.ts", symbol: "abs" },
        status: "INPUT_ERROR", reasonCode: "TYPE_ERROR", diagnostics: [], obligations: [],
      }],
    }),
    files: [
      { path: "contracts.json", bytes: Buffer.from("{ not even JSON") },
      { path: "targets/0/program.vpr", bytes: Buffer.from("method m()\n") },
    ],
    source: {
      projectPath: ".",
      files: [
        saved("app/src/abs.ts", "\ufeffexport {}\r\n"),
        saved("node_modules/p/index.d.ts", "export {}"),
      ],
      links: [{ path: "app/node_modules/p", target: "node_modules/p" }, { path: "app/up", target: "." }],
      unreadFiles: ["app/src/setup.js"],
      unreadFolders: ["app/empty"],
    },
  };
}

const listing = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort();
const code = (reasonCode: BundleError["reasonCode"]) => (error: unknown) =>
  error instanceof BundleError && error.reasonCode === reasonCode;

test("writeBundle creates the folder and missing parents, and lists every file in the receipt", async () => {
  const out = join(folder(), "a/b/run");
  const receipt = await writeBundle(out, contents());
  assert.deepEqual(listing(out), [
    "contracts.json", "links.json", "receipt.json", "source", "source/app", "source/app/src", "source/app/src/abs.ts.saved",
    "source/node_modules", "source/node_modules/p", "source/node_modules/p/index.d.ts.saved",
    "targets", "targets/0", "targets/0/program.vpr",
  ]);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "receipt.json"), "utf8")), receipt);
  assert.deepEqual(receipt.artifacts.map((a) => [a.relativePath, a.mediaType]), [
    ["contracts.json", "application/json"], ["links.json", "application/json"],
    ["source/app/src/abs.ts.saved", "text/plain"], ["source/node_modules/p/index.d.ts.saved", "text/plain"],
    ["targets/0/program.vpr", "text/plain"],
  ]);
  for (const artifact of receipt.artifacts) {
    const bytes = readFileSync(join(out, artifact.relativePath));
    assert.equal(artifact.sha256, sha256(bytes));
    assert.equal(artifact.sizeBytes, bytes.length);
  }
  assert.deepEqual(JSON.parse(readFileSync(join(out, "links.json"), "utf8")), {
    schemaVersion: 1,
    links: contents().source!.links,
    unreadFiles: ["app/src/setup.js"],
    unreadFolders: ["app/empty"],
  });
  assert.deepEqual(readdirSync(join(out, "..")), ["run"], "no staging folder is left");
});

test("only the owner can read a bundle", async () => {
  const out = join(folder(), "run");
  const umask = process.umask(0);
  try {
    await writeBundle(out, contents());
  } finally {
    process.umask(umask);
  }
  for (const path of [".", ...listing(out)]) {
    const stats = statSync(join(out, path));
    assert.equal(stats.mode & 0o777, stats.isDirectory() ? 0o700 : 0o600, path);
  }
});

test("writeBundle leaves an existing target alone", async () => {
  for (const make of [
    (out: string) => mkdirSync(out),
    (out: string) => writeFileSync(out, "x"),
    (out: string) => symlinkSync("nowhere", out),
    (out: string) => (mkdirSync(out), writeFileSync(join(out, "keep"), "x")),
  ]) {
    const parent = folder();
    const out = join(parent, "run");
    make(out);
    const before = listing(parent);
    await assert.rejects(writeBundle(out, contents()), code("OUTPUT_EXISTS"));
    assert.deepEqual(listing(parent), before);
  }
});

test("writeBundle refuses a path that would leave the bundle, and writes nothing", async () => {
  const bad = ["../escape", "/etc/x", "a/../../x", "a//b", "a/", "", "a\0b", "receipt.json", "links.json", "source/x"];
  for (const path of bad) {
    const parent = folder();
    const input = contents();
    input.files.push({ path, bytes: Buffer.from("x") });
    await assert.rejects(writeBundle(join(parent, "run"), input), Error, path);
    assert.deepEqual(listing(parent), [], path);
  }
  for (const path of ["../x", "/x", "."]) {
    const parent = folder();
    const input = contents();
    input.source!.files[0]!.path = path;
    await assert.rejects(writeBundle(join(parent, "run"), input), Error, path);
    assert.deepEqual(listing(parent), [], path);
  }
});

test("writeBundle writes nothing for a receipt that is not valid", async () => {
  const parent = folder();
  const input = contents();
  input.receipt.reasonCode = null;
  await assert.rejects(writeBundle(join(parent, "run"), input), /receipt/);
  assert.deepEqual(listing(parent), []);
});

test("a failure in the middle of writing leaves nothing", async () => {
  const parent = folder();
  const input = contents();
  // The second file needs source/a.saved to be a folder.
  input.source!.files.push(saved("a", "x"), saved("a.saved/b", "x"));
  await assert.rejects(writeBundle(join(parent, "run"), input), code("EVIDENCE_WRITE_FAILED"));
  assert.deepEqual(listing(parent), []);

  writeFileSync(join(parent, "file"), "x");
  await assert.rejects(writeBundle(join(parent, "file/run"), contents()), code("EVIDENCE_WRITE_FAILED"));
  assert.deepEqual(listing(parent), ["file"]);
});

// A script that writes a bundle of many files, to be stopped from outside while it writes.
function writer(out: string): string {
  const module = fileURLToPath(new URL("../../src/evidence/bundle.ts", import.meta.url));
  return `
    import { writeBundle } from ${JSON.stringify(module)};
    const input = ${JSON.stringify({ ...contents(), files: [], source: undefined })};
    const files = Array.from({ length: 3000 }, (_, i) => ({ path: "f" + i, bytes: new Uint8Array(1), sha256: ${JSON.stringify(sha256(new Uint8Array(1)))} }));
    input.source = { projectPath: ".", files, links: [], unreadFiles: [], unreadFolders: [] };
    writeBundle(${JSON.stringify(out)}, input).finally(() => console.log("answered"));
  `;
}

// Resolves when the staging folder beside the target holds a file, so the write has started.
async function writing(parent: string, closed: Promise<unknown>): Promise<void> {
  await waitFor(() => {
    const staging = readdirSync(parent).find((name) => name !== "run");
    if (staging !== undefined && readdirSync(join(parent, staging)).length > 0) return true;
    assert.ok(!existsSync(join(parent, "run")), "the bundle was complete before it could be interrupted");
    return false;
  }, "the write has started", closed);
}

test("an interrupted write leaves no folder, and the caller gets no answer", async () => {
  for (const [signal, exit] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    const parent = folder();
    const child = spawn(process.execPath, ["--input-type=module", "--eval", writer(join(parent, "run"))]);
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    const closed = once(child, "close");
    await writing(parent, closed);
    child.kill(signal);
    assert.deepEqual(await closed, [exit, null]);
    assert.equal(output, "");
    assert.deepEqual(listing(parent), []);
  }
});

test("a signal that arrives with the last file written leaves no folder", async () => {
  const parent = folder();
  const bundle = JSON.stringify(fileURLToPath(new URL("../../src/evidence/bundle.ts", import.meta.url)));
  const { receipt, files } = contents();
  const input = { receipt, files: files.map(({ path }) => ({ path, bytes: [] })) };
  // The signal is sent as receipt.json, the last file, has been written, and no loop turn follows by itself.
  const script = `
    import fs from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    const write = fs.writeFile;
    fs.writeFile = async (path, ...rest) => {
      await write(path, ...rest);
      if (String(path).endsWith("receipt.json")) process.kill(process.pid, "SIGTERM");
    };
    syncBuiltinESMExports();
    const { writeBundle } = await import(${bundle});
    const input = ${JSON.stringify(input)};
    for (const file of input.files) file.bytes = new Uint8Array(1);
    await writeBundle(${JSON.stringify(join(parent, "run"))}, input);
    console.log("answered");
  `;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], { timeout: HANG_MS });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  assert.deepEqual(await once(child, "close"), [143, null]);
  assert.equal(output, "");
  assert.deepEqual(listing(parent), []);
});

test("writeBundle does not start after a signal, also while an earlier cleanup still runs", async () => {
  const parent = folder();
  const other = folder();
  const from = (path: string) => JSON.stringify(fileURLToPath(new URL(`../../src/${path}`, import.meta.url)));
  const { receipt, files } = contents();
  const input = { receipt, files: files.map(({ path }) => ({ path, bytes: [] })) };
  // The cleanup calls writeBundle and then writes far more files than a bundle of two needs.
  const script = `
    import { writeFile } from "node:fs/promises";
    import { writeBundle } from ${from("evidence/bundle.ts")};
    import { onInterrupt } from ${from("process.ts")};
    const input = ${JSON.stringify(input)};
    for (const file of input.files) file.bytes = new Uint8Array(1);
    onInterrupt(async () => {
      writeBundle(${JSON.stringify(join(parent, "new/run"))}, input).finally(() => console.log("answered"));
      for (let i = 0; i < 300; i++) await writeFile(${JSON.stringify(other)} + "/" + i, "x");
    });
    setInterval(() => {}, 1000);
    process.kill(process.pid, "SIGTERM");
  `;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], { timeout: HANG_MS });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  assert.deepEqual(await once(child, "close"), [143, null]);
  assert.equal(output, "");
  assert.equal(readdirSync(other).length, 300);
  assert.deepEqual(listing(parent), []);
});

test("a target that appears during the write is left alone", async () => {
  const parent = folder();
  const out = join(parent, "run");
  const input = contents();
  for (let i = 0; i < 500; i++) input.source!.files.push(saved(`f${i}`, "x"));
  const written = writeBundle(out, input);
  const rejected = assert.rejects(written, code("OUTPUT_EXISTS"));
  await writing(parent, written);
  mkdirSync(out);
  await rejected;
  assert.deepEqual(listing(parent), ["run"]);
});

test("an existing target is reported before anything is written", async () => {
  const parent = folder();
  mkdirSync(join(parent, "run"));
  const input = contents();
  input.source!.files.push(saved("a", "x"), saved("a.saved/b", "x"));
  await assert.rejects(writeBundle(join(parent, "run"), input), code("OUTPUT_EXISTS"));
});

test("writeBundle accepts a long target name", async () => {
  const out = join(folder(), "r".repeat(250));
  await writeBundle(out, contents());
  assert.ok(existsSync(join(out, "receipt.json")));
});

test("writeBundle compares what the snapshot says with the files and the receipt", async () => {
  const edits: Record<string, (input: BundleContents) => void> = {
    hash: (input) => (input.source!.files[0]!.sha256 = "0".repeat(64)),
    projectPath: (input) => (input.receipt.inputs.projectPath = "app"),
    snapshotDigest: (input) => (input.receipt.inputs.snapshotDigest = "0".repeat(64)),
    "line feed in a path": (input) => input.source!.files.push(saved("a\nb.ts", "x")),
    "line feed in a link": (input) => input.source!.links.push({ path: "a\nb", target: "app" }),
  };
  for (const [name, edit] of Object.entries(edits)) {
    const parent = folder();
    const input = contents();
    edit(input);
    await assert.rejects(writeBundle(join(parent, "run"), input), Error, name);
    assert.deepEqual(listing(parent), [], name);
  }
  const input = contents();
  input.receipt.inputs = { projectPath: ".", snapshotDigest: fileListDigest(input.source!.files) };
  input.receipt = explained(input.receipt);
  await writeBundle(join(folder(), "run"), input);
});

const MiB = 1024 * 1024;

// Names that a bundle may hold, beside those of contents().
const NAMES = [
  "witnesses.json", "toolchain.json", ...["log.txt", "obligations.json", "runner-result.json", "replay.json",
    "precondition.vpr", "precondition-result.json", "precondition-log.txt"].map((name) => `targets/0/${name}`),
];

test("writeBundle refuses a file or a total over the limit, and writes nothing", async () => {
  const large = new Uint8Array(64 * MiB);
  for (const bytes of [Array.from({ length: 9 }, () => large), [new Uint8Array(64 * MiB + 1)]]) {
    const parent = folder();
    const input = contents();
    bytes.forEach((b, i) => input.files.push({ path: NAMES[i]!, bytes: b }));
    await assert.rejects(writeBundle(join(parent, "run"), input), code("EVIDENCE_WRITE_FAILED"));
    assert.deepEqual(listing(parent), []);
  }
});

test("writeBundle counts receipt.json in the total", async () => {
  const large = new Uint8Array(64 * MiB);
  const parent = folder();
  const input = contents();
  // Exactly the limit without the receipt, with the room for what version 3 adds to it.
  input.files = [...NAMES.slice(0, 8).map((path) => ({ path, bytes: large })), { path: NAMES[8]!, bytes: large.subarray(0, 15 * MiB) }];
  delete input.source;
  await assert.rejects(writeBundle(join(parent, "run"), input), code("EVIDENCE_WRITE_FAILED"));
  assert.deepEqual(listing(parent), []);
});

// A project with a line feed in a path is saved without source, whatever ended the run.
test("a run of any reason that can follow the reading of sources has a bundle without source", async () => {
  const reasons = [
    ["INPUT_ERROR", "INVALID_PROJECT"], ["INPUT_ERROR", "INPUT_TOO_LARGE"], ["INPUT_ERROR", "TYPE_ERROR"],
    ["INPUT_ERROR", "SOURCE_CHANGED"], ["UNSUPPORTED", "UNSUPPORTED_COMPILER_OPTIONS"],
    ["TOOL_ERROR", "COMPILER_FAILED"], ["TOOL_ERROR", "INTERNAL_ERROR"],
  ] as const;
  for (const [status, reasonCode] of reasons) {
    const out = join(folder(), "run");
    const input = contents();
    Object.assign(input.receipt, { status, reasonCode });
    Object.assign(input.receipt.targets[0]!, { status, reasonCode });
    delete input.source;
    input.receipt = explained(input.receipt);
    await writeBundle(out, input);
    assert.deepEqual(listing(out).filter((path) => /^(source|links)/.test(path)), [], reasonCode);
    assert.equal((await readBundle(out)).source.size, 0);
  }
});

test("readBundle refuses a total over the limit before it reads the files", async () => {
  const out = join(folder(), "run");
  await writeBundle(out, contents());
  // Sparse files: they use almost no disk space.
  for (let i = 0; i < 9; i++) {
    writeFileSync(join(out, `big${i}`), "");
    truncateSync(join(out, `big${i}`), 60 * MiB);
  }
  await assert.rejects(readBundle(out), (error: Error) => code("bundle")(error) && /together/.test(error.message));
});

test("readBundle refuses a listed file over the size limit", async () => {
  const out = await forged((receipt) => {
    Object.assign(receipt.artifacts.find((a: any) => a.relativePath === "contracts.json"), { sizeBytes: 64 * MiB + 1 });
  });
  truncateSync(join(out, "contracts.json"), 64 * MiB + 1);
  await assert.rejects(readBundle(out), (error: Error) => code("bundle")(error) && /size limit/.test(error.message));
});

test("readBundle refuses a wrong size or media type, and a folder without a listed file", async () => {
  for (const edit of [
    (r: any) => (r.artifacts[0].sizeBytes = 999999),
    (r: any) => (r.artifacts[0].mediaType = "text/plain"),
  ]) await assert.rejects(readBundle(await forged(edit)), code("bundle"));
  const out = join(folder(), "run");
  await writeBundle(out, contents());
  mkdirSync(join(out, "junk/deep"), { recursive: true });
  await assert.rejects(readBundle(out), code("bundle"));
});

test("a file that the design does not name is refused, also when the receipt lists it", async () => {
  const names = ["extra.json", "report.txt", "targets/0/extra.txt", "targets/0/deep/log.txt", "sources/a.saved", "contracts.json.txt"];
  for (const name of names) {
    const out = join(folder(), "run");
    const receipt = await writeBundle(out, contents());
    mkdirSync(join(out, name, ".."), { recursive: true });
    writeFileSync(join(out, name), "x");
    const mediaType = name.endsWith(".json") ? "application/json" : "text/plain";
    const artifacts = [...receipt.artifacts, { relativePath: name, sha256: sha256("x"), sizeBytes: 1, mediaType }];
    writeFileSync(join(out, "receipt.json"), JSON.stringify({ ...receipt, artifacts }));
    await assert.rejects(readBundle(out), (error: Error) => code("bundle")(error) && /does not name/.test(error.message), name);
  }
});

test("readBundle returns what was written", async () => {
  const out = join(folder(), "run");
  const receipt = await writeBundle(out, contents());
  const bundle = await readBundle(out);
  assert.deepEqual(bundle.receipt, receipt);
  assert.deepEqual([...bundle.files.keys()], ["contracts.json", "targets/0/program.vpr"]);
  assert.equal(bundle.files.get("contracts.json")!.toString(), "{ not even JSON");
  const { files, links, unreadFiles, unreadFolders } = contents().source!;
  assert.deepEqual([...bundle.source].map(([path, bytes]) => [path, bytes]), files.map((f) => [f.path, f.bytes]));
  assert.deepEqual(bundle.links, { schemaVersion: 1, links, unreadFiles, unreadFolders });
});

test("readBundle does not take a name that is not UTF-8 for a listed name", async () => {
  const input = contents();
  // A real file may have the character that stands for bytes that are not UTF-8.
  input.source!.files.push(saved("app/\ufffd.ts", "export {}"), saved("app/\ufffd/a.ts", "export {}"));
  const out = join(folder(), "run");
  await writeBundle(out, input);
  assert.ok((await readBundle(out)).source.has("app/\ufffd.ts"));

  const bytes = (suffix: string) => Buffer.concat([Buffer.from(join(out, "source/app/")), Buffer.from([0xff]), Buffer.from(suffix)]);
  writeFileSync(bytes(".ts.saved"), "not listed");
  await assert.rejects(readBundle(out), code("bundle"));
  unlinkSync(bytes(".ts.saved"));

  mkdirSync(bytes(""));
  writeFileSync(bytes("/a.ts.saved"), "not listed");
  await assert.rejects(readBundle(out), code("bundle"));
});

test("readBundle detects a changed, missing or added file", async () => {
  const changes: Record<string, (out: string) => void> = {
    "changed": (out) => writeFileSync(join(out, "targets/0/program.vpr"), "method n()\n"),
    "longer": (out) => writeFileSync(join(out, "source/app/src/abs.ts.saved"), "x".repeat(100)),
    "missing": (out) => rmSync(join(out, "contracts.json")),
    "added file": (out) => writeFileSync(join(out, "source/extra.ts.saved"), "x"),
    "added folder link": (out) => symlinkSync("/etc", join(out, "etc")),
    "no receipt": (out) => rmSync(join(out, "receipt.json")),
    "receipt not JSON": (out) => writeFileSync(join(out, "receipt.json"), "{"),
  };
  for (const [name, edit] of Object.entries(changes)) {
    const out = join(folder(), "run");
    await writeBundle(out, contents());
    edit(out);
    await assert.rejects(readBundle(out), code("bundle"), name);
  }
  await assert.rejects(readBundle(join(root, "none")), code("bundle"));
});

test("readBundle follows no link, also one with the right contents", async () => {
  for (const path of ["contracts.json", "receipt.json", "targets", "source/app/src"]) {
    const parent = folder();
    const out = join(parent, "run");
    await writeBundle(out, contents());
    // The same contents outside the bundle, reached through a link.
    const moved = join(parent, "moved");
    execFileSync("cp", ["-a", join(out, path), moved]);
    rmSync(join(out, path), { recursive: true });
    symlinkSync(moved, join(out, path));
    await assert.rejects(readBundle(out), code("bundle"), path);
  }
});

// Changes receipt.json or links.json and keeps the recorded hashes right.
async function forged(edit: (receipt: any, links: any) => void): Promise<string> {
  const out = join(folder(), "run");
  const receipt = await writeBundle(out, contents());
  const links = JSON.parse(readFileSync(join(out, "links.json"), "utf8"));
  edit(receipt, links);
  const bytes = JSON.stringify(links);
  writeFileSync(join(out, "links.json"), bytes);
  const entry = receipt.artifacts.find((a) => a.relativePath === "links.json");
  if (entry) Object.assign(entry, { sha256: sha256(bytes), sizeBytes: Buffer.byteLength(bytes) });
  writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
  return out;
}

test("readBundle refuses a bundle from another person that names paths outside itself", async () => {
  await readBundle(await forged(() => {}));
  const edits: Record<string, (receipt: any, links: any) => void> = {
    "artifact path": (r) => (r.artifacts[0].relativePath = "../contracts.json"),
    "absolute artifact path": (r) => (r.artifacts[0].relativePath = "/etc/passwd"),
    "link path": (_r, l) => (l.links[0].path = "../x"),
    "link target": (_r, l) => (l.links[0].target = "/etc"),
    "unread file": (_r, l) => (l.unreadFiles = ["a/../../x"]),
    "the base folder as a file": (_r, l) => (l.unreadFiles = ["."]),
    "unread folder": (_r, l) => (l.unreadFolders = ["/x"]),
    "unknown field": (_r, l) => (l.extra = 1),
    "links of another shape": (_r, l) => (l.links = [{ path: 1, target: "x" }]),
    "invalid receipt": (r) => (r.status = "PROVED"),
  };
  for (const [name, edit] of Object.entries(edits)) {
    await assert.rejects(readBundle(await forged(edit)), code("bundle"), name);
  }
});

test("readBundle refuses a saved source file whose name leaves the source folder", async () => {
  const out = join(folder(), "run");
  const receipt = await writeBundle(out, contents());
  for (const name of ["source/app/...saved", "source/app/longer.ts"]) {
    writeFileSync(join(out, name), "x");
    const extra = { relativePath: name, sha256: sha256("x"), sizeBytes: 1, mediaType: "text/plain" };
    writeFileSync(join(out, "receipt.json"), JSON.stringify({ ...receipt, artifacts: [...receipt.artifacts, extra] }));
    await assert.rejects(readBundle(out), code("bundle"), name);
    rmSync(join(out, name));
  }
});

test("readBundle refuses an unreadable file", { skip: process.getuid!() === 0 }, async () => {
  const out = join(folder(), "run");
  await writeBundle(out, contents());
  chmodSync(join(out, "contracts.json"), 0);
  await assert.rejects(readBundle(out), code("bundle"));
});

// A bundle that the writer makes from any files and links, with every hash right.
async function linked(files: Record<string, string>, links: [string, string][]): Promise<string> {
  const out = join(folder(), "run");
  const input = contents();
  input.source = {
    projectPath: ".",
    files: Object.entries(files).map(([path, text]) => ({ path, bytes: Buffer.from(text), sha256: sha256(text) })),
    links: links.map(([path, target]) => ({ path, target })),
    unreadFiles: [],
    unreadFolders: [],
  };
  delete input.receipt.inputs.projectPath;
  await writeBundle(out, input);
  return out;
}

test("readBundle refuses files that lead to one real path and have different bytes", async () => {
  const forged: [string, Record<string, string>, [string, string][]][] = [
    ["a file link", { "src/a.ts": "1", "src/b.ts": "2" }, [["src/a.ts", "src/b.ts"]]],
    ["a folder link", { "src/dir/a.ts": "1", "src/other/a.ts": "2" }, [["src/dir", "src/other"]]],
    ["two links to a file that is not saved", { "src/a.ts": "1", "src/evil.ts": "2" }, [["src/a.ts", "src/real.ts"], ["src/evil.ts", "src/real.ts"]]],
    ["two linked folders to one that is not saved", { "d/a.ts": "1", "e/a.ts": "2" }, [["d", "r"], ["e", "r"]]],
    ["a file link inside a linked folder", { "d/a.ts": "1", "evil.ts": "2" }, [["d", "r"], ["d/a.ts", "evil.ts"]]],
    ["a link to the root", { "self/a.ts": "1", "a.ts": "2" }, [["self", "."]]],
  ];
  for (const [name, files, links] of forged) {
    await assert.rejects(readBundle(await linked(files, links)), code("bundle"), name);
  }
});

// A target is a real path, which leads through no link.
test("readBundle refuses a target that leads through a link, also when all bytes are equal", async () => {
  const forged: [string, [string, string][]][] = [
    ["a chain", [["a.ts", "b.ts"], ["b.ts", "c.ts"]]],
    ["a target inside a linked folder", [["a.ts", "d/b.ts"], ["d", "e"]]],
    ["a cycle", [["a.ts", "b.ts"], ["b.ts", "a.ts"]]],
    ["a folder that leads into itself", [["d", "d/b"]]],
  ];
  for (const [name, links] of forged) {
    await assert.rejects(readBundle(await linked({ "a.ts": "1", "c.ts": "1" }, links)), code("bundle"), name);
  }
});

test("readBundle accepts linked files and packages with the bytes of their target", async () => {
  const out = await linked(
    { "src/a.ts": "1", "src/b.ts": "1", "node_modules/p/i.ts": "2", "store/p/i.ts": "2", "node_modules/self/a.ts": "3", "a.ts": "3" },
    [["src/a.ts", "src/b.ts"], ["node_modules/p", "store/p"], ["node_modules/self", "."]],
  );
  assert.equal((await readBundle(out)).source.size, 6);
});

// Design "Limits", "Paths in a bundle".
const empty = sha256("");
function withPaths(paths: Partial<Omit<SnapshotContents, "projectPath">>, projectPath = "."): BundleContents {
  const input = contents();
  input.source = { projectPath, files: [], links: [], unreadFiles: [], unreadFolders: [], ...paths };
  input.receipt.inputs.projectPath = projectPath;
  // The reasons under `absent` follow from the fields.
  input.receipt = explained(input.receipt);
  return input;
}

// The same path of `count` parts, made different by its first one.
const deep = (first: string, count: number) => [first, ...Array.from({ length: count - 1 }, () => "a")].join("/");

test("writeBundle and readBundle accept paths exactly at the limits and refuse one over", async () => {
  // 250 links of 500 parts on each side, 125 unread files and 125 unread folders of 1,000 parts: 500,000.
  const parts = {
    links: Array.from({ length: 250 }, (_, i) => ({ path: deep(`l${i}`, 500), target: deep(`t${i}`, 500) })),
    unreadFiles: Array.from({ length: 125 }, (_, i) => deep(`f${i}`, 1000)),
    unreadFolders: Array.from({ length: 125 }, (_, i) => deep(`d${i}`, 1000)),
  };
  const long = "é".repeat(2048);
  const at: [string, BundleContents][] = [
    ["500,000 parts", withPaths(parts)],
    ["4,096 bytes", withPaths({ unreadFiles: [long], unreadFolders: [`${long.slice(1)}/b`], links: [{ path: long, target: long }] })],
    ["a projectPath of 100 parts", withPaths({}, deep("p", 100))],
    ["a folder of 249 bytes in projectPath", withPaths({}, `${"é".repeat(124)}a`)],
  ];
  const one = { links: [{ path: "x", target: "." }] };
  const over: [string, BundleContents][] = [
    ["parts of an unread file", withPaths({ ...parts, unreadFiles: [...parts.unreadFiles, "x"] })],
    ["parts of a link", withPaths({ ...parts, links: [...parts.links, ...one.links] })],
    ["a long unread file", withPaths({ unreadFiles: [`${long}b`] })],
    ["a long unread folder", withPaths({ unreadFolders: [`${long}b`] })],
    ["a long link path", withPaths({ links: [{ path: `${long}b`, target: "x" }] })],
    ["a long link target", withPaths({ links: [{ path: "x", target: `${long}b` }] })],
    ["a projectPath of 101 parts", withPaths({}, deep("p", 101))],
    ["a folder of 250 bytes in projectPath", withPaths({}, "é".repeat(125))],
    // 17 folders of 248 bytes: within the limits for parts and folders, over that of a path.
    ["a projectPath of 4,232 bytes", withPaths({}, Array.from({ length: 17 }, () => "é".repeat(124)).join("/"))],
  ];
  for (const [name, input] of at) {
    const out = join(folder(), "run");
    await writeBundle(out, input);
    assert.equal((await readBundle(out)).links?.links.length, input.source!.links.length, name);
  }
  for (const [name, input] of over) {
    const parent = folder();
    await assert.rejects(writeBundle(join(parent, "run"), input), code("EVIDENCE_WRITE_FAILED"), name);
    assert.deepEqual(listing(parent), [], name);
  }
  // The same paths in a bundle from another person.
  for (const [name, input] of over) {
    const { links, unreadFiles, unreadFolders, projectPath } = input.source!;
    const out = await forged((receipt, saved) => {
      receipt.inputs.projectPath = projectPath;
      delete receipt.absent["inputs.projectPath"];
      Object.assign(saved, { links, unreadFiles, unreadFolders });
    });
    await assert.rejects(readBundle(out), (error) => code("bundle")(error) && /limit/.test((error as Error).message), name);
  }
});

// Writing 100,000 files takes minutes on a busy machine, so the count at the limit is checked without them.
test("a bundle holds at most 100,000 saved files, and the writer and the listing stop there", async () => {
  const files = Array.from({ length: 100_000 }, (_, i) => `f${i}`);
  const none: Links = { schemaVersion: 1, links: [], unreadFiles: [], unreadFolders: [] };
  assert.equal(pathsProblem(".", files, none), undefined);
  assert.match(pathsProblem(".", [...files, "one"], none)!, /limit/);

  const parent = folder();
  const over = [...files, "one"].map((path) => ({ path, bytes: new Uint8Array(0), sha256: empty }));
  await assert.rejects(writeBundle(join(parent, "run"), withPaths({ files: over })), code("EVIDENCE_WRITE_FAILED"));
  assert.deepEqual(listing(parent), []);

  const out = join(parent, "run");
  await writeBundle(out, contents());
  const count = (await filesBelow(out)).size;
  assert.equal((await filesBelow(out, count)).size, count);
  await assert.rejects(filesBelow(out, count - 1), code("bundle"));
});

const EFFECT = { id: "effects[0]", root: "a", field: "value", mode: "write" as const };

// The map of a made-up target without a program: one node on line 1, which has every obligation.
const mapOf = (contracts: Buffer, obligations: { id: string }[]) => Buffer.from(JSON.stringify({
  schemaVersion: 1, sources: [{ file: "contracts.json", sha256: sha256(contracts) }], origins: ["0 0 1 0 1 contract ensures"],
  members: [], programs: { "program.vpr": [["1 0", ...obligations.map(({ id }) => id)].join(" ")] },
}));

// The resolved-contract.json of a made-up target, from its claim.
function resolvedOf({ receipt }: { receipt: BundleContents["receipt"] }) {
  const { target, claim } = receipt.targets[0]!;
  const span = { file: "contracts.json", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
  const resolved = (clauses: { id: string; text: string }[]) => clauses.map((clause) => ({ ...clause, span, expression: "true:boolean" }));
  return Buffer.from(JSON.stringify({
    schemaVersion: 1, target: { file: target.relativePath, symbol: target.symbol }, contractSha256: contractDigestOf(claim!),
    clauses: resolved([...claim!.preconditions, ...claim!.postconditions]),
    loops: (claim!.invariants ?? []).map(({ id, loop, clauses }) => ({ id, loop, clauses: resolved(clauses) })),
    inputDomain: claim!.inputDomain, effects: claim!.effects.map((effect) => ({ ...effect, span })),
    features: claim!.features, assumptions: claim!.assumptions, callees: claim!.callees ?? [],
  }));
}

const withResolved = (contents: BundleContents): BundleContents => ({
  ...contents, files: [...contents.files, { path: "targets/0/resolved-contract.json", bytes: resolvedOf(contents) }],
});

// The obligations that version 3 adds to a target with these clauses, one member and a witness.
const added = (contracts: Buffer, span: object, clauses: string[], sourceSha256: string) => {
  const one = (kind: "well_formed" | "precondition_admission" | "closure_member", n: number, more: object) => ({
    id: `${kind}:${n}`, kind, silverSpan: { startLine: 1, startColumn: 1 + n, endLine: 1, endColumn: 2 + n }, nodeId: "program.vpr:0",
    ...(kind === "well_formed"
      ? { sourceSpan: span as never, origin: "contract" as const, sourceSha256: sha256(contracts), state: "UNKNOWN" as const, diagnostic: "d" }
      : { sourceSpan: { ...span, file: "src/f.ts" } as never, origin: "source" as const, sourceSha256, state: "PROVED" as const }),
    ...more,
  });
  return [...clauses.map((clauseId, n) => one("well_formed", n, { clauseId })), one("precondition_admission", 0, {}), one("closure_member", 0, {})];
};

// A NOT_PROVED target of a record with one effect. `asked` are the effects in contracts.json.
function ofRecord(asked: unknown): BundleContents {
  return withResolved(recordContents(asked));
}
function recordContents(asked: unknown): BundleContents {
  const hash = "a".repeat(64);
  const contracts = Buffer.from(JSON.stringify({ schemaVersion: 1, targets: [
    { file: "src/f.ts", symbol: "f", requires: [], ensures: ["true"], effects: asked, invariants: [] },
  ] }));
  const domain = [{ name: "a", type: "record" as const, fields: [{ name: "value", type: "bigint" as const }] }];
  const silverSpan = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 };
  const span = { file: "contracts.json", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
  const obligation = (kind: "postcondition" | "permission_return", clauseId: string) => ({
    id: `${kind}:0`, kind, clauseId, sourceSpan: span, silverSpan, state: "REJECTED" as const, diagnostic: "d",
    origin: "contract" as const, sourceSha256: sha256(contracts), nodeId: "program.vpr:0",
  });
  const obligations = [obligation("postcondition", "ensures[0]"), obligation("permission_return", "effects[0]"),
    ...added(contracts, span, ["ensures[0]"], hash)];
  const tool = { version: "1", sha256: hash };
  const outcome = { status: "NOT_PROVED" as const, reasonCode: "OBLIGATION_REJECTED" as const };
  return {
    receipt: explained({
      schemaVersion: 4, requestId: "0f8fad5b-d9cb-469f-a165-70867728950e", ...outcome, diagnostics: [], scope: "targets",
      inputs: { contractDigest: sha256(contracts) }, options: { timeoutMs: 60_000 },
      toolchain: { frontend: "0.1.0", parser: tool, compiler: tool },
      targets: [{
        target: { relativePath: "src/f.ts", symbol: "f", sourceSha256: hash, utf16Span: { start: 0, end: 1 }, byteSpan: { start: 0, end: 1 } },
        ...outcome, diagnostics: [],
        claim: {
          kind: "functional", permissionPolicy: PERMISSION_POLICY, profile: "m3", result: { type: "bigint" }, features: ["heap.record", "return", "scalar.bigint"], inputDomain: domain,
          assumptions: assumptionsOf("src/f.ts", domain, [], [EFFECT]), conditionalOn: "external-callers",
          preconditions: [], postconditions: [{ id: "ensures[0]", text: "true" }], effects: [EFFECT],
        },
        obligations,
        nonVacuity: {
          method: "candidate", status: "witness_found", limitReached: false,
          witness: { arguments: [{ type: "record", ref: "o0" }], objects: [{ id: "o0", fields: { value: { type: "bigint", value: "0" } } }] },
        },
        backend: {
          selectedMembers: ["m_f"], observedMembers: ["m_f"], decision: "verification_failure", exitCode: 0, elapsedMs: 1,
          budget: 60, logDigests: [], options: ["--exhaleMode=1"],
        },
        replay: { status: "no_violation_found" },
      }],
    }),
    files: [
      { path: "contracts.json", bytes: contracts },
      { path: "targets/0/obligations.json", bytes: obligationsFile(obligations.map(explainObligation)) },
      { path: "targets/0/map.json", bytes: mapOf(contracts, obligations) },
    ],
  };
}

test("readBundle compares the effects of a claim with those of contracts.json", async () => {
  const asked = { root: "a", field: "value", mode: "write" };
  const written = async (effects: unknown) => {
    const out = join(folder(), "run");
    await writeBundle(out, ofRecord(effects));
    return out;
  };
  await readBundle(await written([asked]));
  for (const effects of [
    [], [{ ...asked, mode: "read" }], [{ ...asked, root: "b" }], [{ ...asked, field: "open" }],
    [asked, { ...asked, root: "b" }], undefined, [null],
  ]) {
    await assert.rejects(readBundle(await written(effects)), code("bundle"), JSON.stringify(effects));
  }
});

// receipt.json can hold long values of up to 100 targets, and so it may be longer than the other files.
test("a receipt over the limit of the other files is written and read", async () => {
  const out = join(folder(), "run");
  const input = contents();
  input.receipt = explained({ ...input.receipt, diagnostics: [{ message: "x".repeat(65 * MiB), span: null }] });
  await writeBundle(out, input);
  assert.equal((await readBundle(out)).receipt.diagnostics[0]!.message.length, 65 * MiB);
});

// Design "What a run writes and keeps": each "{", "[", "," and ":" outside a string costs memory and time when the
// file is read, so their number has a limit for the writer and the reader.
const empties = (marks: number) => `[${"{},".repeat(marks / 2 - 1)}{}]`;

test("a JSON file with too many values is refused before it is parsed, and is not written", { timeout: HANG_MS }, async () => {
  const parent = folder();
  const input = contents();
  input.files[0] = { path: "contracts.json", bytes: Buffer.from(empties(17_000_000)) };
  await assert.rejects(writeBundle(join(parent, "run"), input), /too many values/);
  assert.deepEqual(listing(parent), []);
});

test("a forged receipt.json with millions of values is refused by their number", { timeout: HANG_MS }, async () => {
  const out = join(folder(), "run");
  await writeBundle(out, contents());
  const receipt = readFileSync(join(out, "receipt.json"), "utf8");
  writeFileSync(join(out, "receipt.json"), receipt.replace('"diagnostics": []', `"diagnostics": ${empties(9_000_000)}`));
  await assert.rejects(readBundle(out), /too many values/);
});

test("forged files of a bundle are refused by the number of their values, also all together", { timeout: HANG_MS }, async () => {
  const out = join(folder(), "run");
  const input = contents();
  input.files = [...NAMES, "contracts.json", "targets/0/map.json"].map((path) => ({ path, bytes: Buffer.from("{}") }));
  delete input.source;
  const receipt = await writeBundle(out, input);
  const forge = (marks: number, paths: string[]) => {
    const bytes = Buffer.from(empties(marks));
    for (const artifact of receipt.artifacts) {
      if (!paths.includes(artifact.relativePath)) continue;
      writeFileSync(join(out, artifact.relativePath), bytes);
      Object.assign(artifact, { sha256: sha256(bytes), sizeBytes: bytes.length });
    }
    writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt));
  };
  const json = receipt.artifacts.map((a) => a.relativePath).filter((path) => path.endsWith(".json"));
  forge(15_900_000, json);
  assert.ok(json.length * 15_900_000 > 120_000_000, String(json.length));
  await assert.rejects(readBundle(out), /too many values/);
});

// Each new name of a key costs the engine several microseconds when a file is parsed.
test("files with too many different keys are refused before they are parsed", { timeout: HANG_MS }, async () => {
  const out = join(folder(), "run");
  const input = contents();
  const keys = Array.from({ length: 1_600_000 }, (_, i) => `"${i.toString(36)}":""`).join(",");
  // Also when the names of one file are those of another.
  input.files = ["contracts.json", "toolchain.json"].map((path) => ({ path, bytes: Buffer.from(`{${keys}}`) }));
  await assert.rejects(writeBundle(out, input), /too many different keys/);
});

// A NOT_PROVED target of profile m4 with one loop. `asked` changes the entry of contracts.json, and `claimed` the
// entry of the claim.
function ofLoop(
  asked: (entry: { loop: { startByte: number; endByte: number }; clauses: string[] }) => unknown = (entry) => [entry],
  claimed: (loop: { startByte: number; endByte: number; startLine: number }) => void = () => {},
  // Changes the place of the loop in both files.
  moved = 0,
): BundleContents {
  return withResolved(loopContents(asked, claimed, moved));
}
function loopContents(
  asked: (entry: { loop: { startByte: number; endByte: number }; clauses: string[] }) => unknown,
  claimed: (loop: { startByte: number; endByte: number; startLine: number }) => void,
  moved: number,
): BundleContents {
  const text = "// é\nexport function f(n: bigint): bigint {\n  while (n > 0n) { n = n - 1n; }\n  return n;\n}\n";
  const bytes = Buffer.from(text);
  const startByte = bytes.indexOf("while") + moved;
  const loop = { startByte, endByte: bytes.indexOf("}", startByte) + 1, startLine: 3 };
  const contracts = Buffer.from(JSON.stringify({ schemaVersion: 1, targets: [{
    file: "src/f.ts", symbol: "f", requires: [], ensures: ["true"], effects: [],
    invariants: asked({ loop: { startByte: loop.startByte, endByte: loop.endByte }, clauses: ["n >= 0n"] }),
  }] }));
  claimed(loop);
  const inputDomain = [{ name: "n", type: "bigint" as const }];
  const silverSpan = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 };
  const span = { file: "contracts.json", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
  const clauseId = "invariants[0].clauses[0]";
  const obligation = (kind: "postcondition" | "invariant_entry" | "invariant_kept", clause: string) => ({
    id: `${kind}:0`, kind, clauseId: clause, sourceSpan: span, silverSpan, state: "REJECTED" as const, diagnostic: "d",
    origin: "contract" as const, sourceSha256: sha256(contracts), nodeId: "program.vpr:0",
  });
  const obligations = [obligation("postcondition", "ensures[0]"), obligation("invariant_entry", clauseId), obligation("invariant_kept", clauseId),
    ...added(contracts, span, ["ensures[0]", clauseId], sha256(bytes))];
  const tool = { version: "1", sha256: "a".repeat(64) };
  const outcome = { status: "NOT_PROVED" as const, reasonCode: "OBLIGATION_REJECTED" as const };
  const end = { start: 0, end: bytes.length };
  return {
    receipt: explained({
      schemaVersion: 4, requestId: "0f8fad5b-d9cb-469f-a165-70867728950e", ...outcome, diagnostics: [], scope: "targets",
      inputs: { contractDigest: sha256(contracts), projectPath: "." }, options: { timeoutMs: 60_000 },
      toolchain: { frontend: "0.4.0", parser: tool, compiler: tool },
      targets: [{
        target: { relativePath: "src/f.ts", symbol: "f", sourceSha256: sha256(bytes), utf16Span: end, byteSpan: end },
        ...outcome, diagnostics: [],
        claim: {
          kind: "functional", permissionPolicy: PERMISSION_POLICY, profile: "m4", result: { type: "bigint" }, features: ["control.loop", "return", "scalar.bigint", "while"], inputDomain,
          assumptions: assumptionsOf("src/f.ts", inputDomain, [], [], { loops: [`src/f.ts:${loop.startLine} in f`], imports: false }),
          conditionalOn: "external-callers", preconditions: [], postconditions: [{ id: "ensures[0]", text: "true" }], effects: [],
          invariants: [{ id: "invariants[0]", loop, sourceSha256: sha256(bytes), clauses: [{ id: clauseId, text: "n >= 0n" }] }],
        },
        obligations,
        nonVacuity: { method: "candidate", status: "witness_found", limitReached: false, witness: [{ type: "bigint", value: "0" }] },
        backend: {
          selectedMembers: ["m_f"], observedMembers: ["m_f"], decision: "verification_failure", exitCode: 0, elapsedMs: 1,
          budget: 60, logDigests: [], options: ["--exhaleMode=1"],
        },
        replay: { status: "no_violation_found" },
      }],
    }),
    files: [{ path: "contracts.json", bytes: contracts }, { path: "targets/0/map.json", bytes: mapOf(contracts, obligations) }],
    source: { projectPath: ".", files: [saved("src/f.ts", text)], links: [], unreadFiles: [], unreadFolders: [] },
  };
}

test("readBundle compares the invariants of a claim with contracts.json and the loops with the saved source", async () => {
  const written = async (input: BundleContents) => {
    const out = join(folder(), "run");
    input.receipt.inputs.snapshotDigest = fileListDigest(input.source!.files);
    await writeBundle(out, { ...input, receipt: explained(input.receipt) });
    return out;
  };
  await readBundle(await written(ofLoop()));
  const forged: [string, BundleContents][] = [
    ["no entry", ofLoop(() => [])],
    ["another clause", ofLoop((entry) => [{ ...entry, clauses: ["true"] }])],
    ["a clause more", ofLoop((entry) => [{ ...entry, clauses: [...entry.clauses, "true"] }])],
    ["another loop", ofLoop((entry) => [{ ...entry, loop: { ...entry.loop, endByte: entry.loop.endByte - 1 } }])],
    ["an entry more", ofLoop((entry) => [entry, entry])],
    ["another line", ofLoop(undefined, (loop) => (loop.startLine = 2))],
    // Both contracts.json and the claim name a place that is no loop of the saved source.
    ["no keyword there", ofLoop(undefined, undefined, 1)],
    ["no keyword before", ofLoop(undefined, undefined, -1)],
  ];
  for (const [why, input] of forged) await assert.rejects(readBundle(await written(input)), code("bundle"), why);
});

// M4 design "Receipt": a trace adds two long values to each target.
test("a receipt that holds 100 traces of the longest values beside all else is written and read", { timeout: HANG_MS }, async () => {
  const out = join(folder(), "run");
  const input = contents();
  // 80 MiB for the targets, 75 MiB of long values and 30 MiB for the rest of the run are at most 185 MiB.
  input.receipt = explained({ ...input.receipt, diagnostics: [{ message: "x".repeat(184 * MiB), span: null }] });
  await writeBundle(out, input);
  assert.equal((await readBundle(out)).receipt.diagnostics[0]!.message.length, 184 * MiB);
});

// A saved source can have 64 MiB of line ends, and two targets can share it. The reader counts the lines in one
// pass, without a list of them: with a heap of 512 MiB a list would not fit.
test("the lines of a large saved source are counted without a list of them", { timeout: HANG_MS }, async () => {
  const out = join(folder(), "run");
  const input = ofLoop();
  const file = input.source!.files[0]!;
  file.bytes = Buffer.concat([file.bytes, Buffer.alloc(60 * MiB, "\n")]);
  file.sha256 = sha256(file.bytes);
  const [first] = input.receipt.targets;
  first!.target.sourceSha256 = file.sha256;
  first!.claim!.invariants![0]!.sourceSha256 = file.sha256;
  for (const obligation of first!.obligations) if (obligation.origin === "source") obligation.sourceSha256 = file.sha256;
  input.receipt.inputs.snapshotDigest = fileListDigest(input.source!.files);
  await writeBundle(out, { ...input, receipt: explained(input.receipt) });
  const script = `import { readBundle } from ${JSON.stringify(new URL("../../src/evidence/bundle.ts", import.meta.url).href)};
const at = performance.now();
await readBundle(${JSON.stringify(out)});
console.log(Math.round(performance.now() - at), Math.round(process.resourceUsage().maxRSS / 1024));`;
  const printed = execFileSync(process.execPath, ["--max-old-space-size=512", "--input-type=module", "-e", script], { encoding: "utf8" });
  const [ms, mib] = printed.trim().split(" ").map(Number);
  process.stderr.write(`readBundle of 60 MiB of line ends: ${ms} ms, ${mib} MiB at most\n`);
  assert.ok(mib! < 1024, printed);
});

test("readBundle refuses an invented trace at a place that is not the loop", async () => {
  const input = ofLoop();
  const target = input.receipt.targets[0]!;
  Object.assign(target, {
    reasonCode: "INVARIANT_FALSE",
    replay: { status: "unavailable" },
    trace: {
      status: "clause_false", input: [{ type: "bigint", value: "99" }],
      first: {
        kind: "invariant", clauseId: "invariants[0].clauses[0]", iteration: 777_777,
        span: { file: "src/f.ts", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 }, state: [],
      },
    },
  });
  input.receipt.reasonCode = "INVARIANT_FALSE";
  input.receipt.inputs.snapshotDigest = fileListDigest(input.source!.files);
  const { absent: _, ...bare } = target;
  input.receipt.targets[0] = bare;
  await assert.rejects(writeBundle(join(folder(), "run"), { ...input, receipt: explained(input.receipt) }), /span/);
});

// Evidence design "Limits". Sizes only: no file of these sizes is written.
test("what version 3 adds has its own room, to the byte", () => {
  assert.equal(contentBytes("targets/0/program.vpr", Buffer.from("a//@0\nb//@1\n")), 4);
  for (const path of ["targets/0/map.json", "targets/0/resolved-contract.json", "invocations.json"]) {
    assert.equal(contentBytes(path, Buffer.from("{}")), 0, path);
  }
  const fits = (files: [string, number][], receipt = 0) => checkSizes(files, "bundle", receipt);
  const over = (files: [string, number][], receipt = 0) => assert.throws(() => fits(files, receipt), code("bundle"));
  const full: [string, number][] = Array.from({ length: 8 }, (_, i) => [`targets/${i}/log.txt`, 64 * MiB]);
  for (const [path, most] of [["targets/0/program.vpr", 192], ["targets/0/map.json", 192], ["contracts.json", 64]] as const) {
    fits([[path, most * MiB]]);
    over([[path, most * MiB + 1]]);
  }
  fits([], 200 * MiB);
  over([], 200 * MiB + 1);
  // 512 MiB of the files of version 2 and 15 MiB for the receipt, beside programs and new files.
  fits([...full, ["targets/0/program.vpr", 100 * MiB], ["targets/0/map.json", 100 * MiB]], 15 * MiB);
  over(full, 15 * MiB + 1);
  const added: [string, number][] = [...full, ...Array.from({ length: 6 }, (_, i): [string, number] => [`targets/${i}/program.vpr`, 192 * MiB]),
    ["targets/6/map.json", 113 * MiB]];
  fits(added, 15 * MiB);
  over([...added, ["invocations.json", 1]], 15 * MiB);
  const large = new Uint8Array(64 * MiB);
  const content = full.map(([path]): [string, Uint8Array] => [path, large]);
  checkContent(content, "bundle", 15 * MiB);
  assert.throws(() => checkContent(content, "bundle", 15 * MiB + 1), code("bundle"));
});

test("the values of receipt.json, of a map and of a bundle have their limits of version 3", { timeout: 600_000 }, () => {
  const most = (path: string, marks: number) => {
    valueCounter("bundle")(path, Buffer.from(empties(marks)));
    assert.throws(() => valueCounter("bundle")(path, Buffer.from(empties(marks + 2))), /too many values/, path);
  };
  most("receipt.json", 8_500_000);
  most("targets/0/map.json", 20_000_000);
  const count = valueCounter("bundle");
  const map = Buffer.from(empties(20_000_000));
  for (let i = 0; i < 6; i++) count(`targets/${i}/map.json`, map);
  assert.throws(() => count("contracts.json", Buffer.from("[1]")), /together/);
});

// The hashes that readBundle has checked are used again: one hash for each file, however often it is named.
test("a saved program is hashed once, also with a start that names its hash", async (t) => {
  const program = Buffer.from("method m()\n");
  const given = contents();
  given.files.push({ path: "targets/0/log.txt", bytes: Buffer.from("log") }, { path: "invocations.json", bytes: Buffer.from(JSON.stringify({
    schemaVersion: 1, command: { name: "verify", timeoutMs: 1000, witnesses: false },
    runs: [{ target: 0, tool: "runner", program: "<javaPath>", arguments: [], environment: {}, inputSha256: sha256(program) }],
  })) });
  const out = join(folder(), "run");
  await writeBundle(out, given);
  const hash = Object.getPrototypeOf(createHash("sha256")) as { update: (data: unknown) => unknown };
  const { update } = hash;
  let times = 0;
  t.mock.method(hash, "update", function (this: unknown, data: unknown) {
    if (Buffer.isBuffer(data) && data.equals(program)) times++;
    return update.call(this, data);
  });
  await readBundle(out);
  assert.equal(times, 1);
});
