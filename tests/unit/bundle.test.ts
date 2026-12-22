import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BundleError, readBundle, writeBundle, type BundleContents } from "../../src/evidence/bundle.ts";
import { sha256 } from "../../src/hash.ts";

const root = mkdtempSync(join(tmpdir(), "viper-ts-bundle-"));
after(() => rmSync(root, { recursive: true, force: true }));
let folders = 0;
const folder = () => mkdtempSync(join(root, `${folders++}-`));

// A run that stopped with a type error: no target ran, and the files read so far are saved.
function contents(): BundleContents {
  return {
    receipt: {
      schemaVersion: 1, requestId: "0f8fad5b-d9cb-469f-a165-70867728950e",
      status: "INPUT_ERROR", reasonCode: "TYPE_ERROR", diagnostics: [], scope: "run",
      inputs: {}, options: { timeoutMs: 60000 }, toolchain: { viperTs: "0.1.0" }, targets: [],
    },
    files: [
      { path: "contracts.json", bytes: Buffer.from("{ not even JSON") },
      { path: "targets/0/program.vpr", bytes: Buffer.from("method m()\n") },
    ],
    source: {
      projectPath: "app",
      files: [
        { path: "app/src/abs.ts", bytes: Buffer.from("\ufeffexport {}\r\n"), sha256: "" },
        { path: "node_modules/p/index.d.ts", bytes: Buffer.from("export {}"), sha256: "" },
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
  // The second file needs "a" to be a folder.
  input.files.push({ path: "a", bytes: Buffer.from("x") }, { path: "a/b", bytes: Buffer.from("x") });
  await assert.rejects(writeBundle(join(parent, "run"), input), code("EVIDENCE_WRITE_FAILED"));
  assert.deepEqual(listing(parent), []);

  writeFileSync(join(parent, "file"), "x");
  await assert.rejects(writeBundle(join(parent, "file/run"), contents()), code("EVIDENCE_WRITE_FAILED"));
  assert.deepEqual(listing(parent), ["file"]);
});

test("an interrupted write leaves no folder, and the caller gets no answer", async () => {
  const module = fileURLToPath(new URL("../../src/evidence/bundle.ts", import.meta.url));
  for (const [signal, exit] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    const parent = folder();
    // The signal is sent while the file in the middle is being taken, so files remain to be written.
    const script = `
      import { writeBundle } from ${JSON.stringify(module)};
      const input = ${JSON.stringify({ ...contents(), files: [], source: undefined })};
      for (let i = 0; i < 200; i++) input.files.push({ path: "f" + i, bytes: new Uint8Array(1) });
      input.files.splice(100, 0, { path: "signal", get bytes() { process.kill(process.pid, "${signal}"); return new Uint8Array(1); } });
      writeBundle(${JSON.stringify(join(parent, "run"))}, input).finally(() => console.log("answered"));
    `;
    const failure = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", script], { timeout: 20000 })
      .then(() => assert.fail("the script ran to the end"), (error) => error);
    assert.equal(failure.code, exit, failure.stderr);
    assert.equal(failure.stdout, "");
    assert.deepEqual(listing(parent), []);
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
  for (const name of ["source/app/...saved", "source/app/x"]) {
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
