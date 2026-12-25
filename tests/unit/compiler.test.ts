import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { checkProjectCompiler, loaderPath } from "../../src/frontend/compiler.ts";
import { loadLockFile, LOCK_PATH, typescriptDigest, type Pin } from "../../src/toolchain.ts";
import { HANG_MS } from "./helpers/hang.ts";

function folder(t: TestContext, files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-compiler-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const TS = "node_modules/typescript";
const PLATFORM = "node_modules/@typescript/typescript-linux-x64";

// Small stand-ins for the two packages, and the pin that approves exactly them.
async function standIn(t: TestContext, version = "7.1.2"): Promise<{ dir: string; pin: Pin }> {
  const dir = folder(t, {
    [`${TS}/package.json`]: JSON.stringify({ name: "typescript", version }),
    [`${PLATFORM}/package.json`]: JSON.stringify({ name: "@typescript/typescript-linux-x64", version }),
    [`${PLATFORM}/lib/tsc`]: "program",
    "app/a.ts": "",
  });
  return { dir, pin: { version, sha256: await typescriptDigest(join(dir, TS), join(dir, PLATFORM)) } };
}

const refused = (message: RegExp) => ({ name: "CompilerError", reasonCode: "UNSUPPORTED_COMPILER_VERSION", message });

test("accepts the locked compiler, also one that a parent folder's node_modules holds", async (t) => {
  const pin = loadLockFile(LOCK_PATH).tools.typescript;
  const dir = folder(t, { "app/a.ts": "" });
  symlinkSync(join(import.meta.dirname, "../../node_modules"), join(dir, "node_modules"));
  await checkProjectCompiler(join(dir, "app"), pin);
});

test("refuses another version and names it", async (t) => {
  const { pin } = await standIn(t);
  const other = await standIn(t, "7.0.0");
  await assert.rejects(checkProjectCompiler(other.dir, pin), refused(/7\.0\.0/));
});

test("refuses the same version with a changed file", async (t) => {
  const { dir, pin } = await standIn(t);
  await checkProjectCompiler(join(dir, "app"), pin);
  appendFileSync(join(dir, PLATFORM, "lib/tsc"), "!");
  await assert.rejects(checkProjectCompiler(join(dir, "app"), pin), refused(/not the approved files/));
});

test("refuses a project without the compiler or without its platform package", async (t) => {
  const { pin } = await standIn(t);
  await assert.rejects(checkProjectCompiler(folder(t), pin), refused(/no typescript package/));
  const half = folder(t, { [`${TS}/package.json`]: '{"name":"typescript","version":"7.1.2"}' });
  await assert.rejects(checkProjectCompiler(half, pin), refused(/typescript-linux-x64/));
});

test("an exports field or a self-reference does not lead the check to another copy", async (t) => {
  const { pin } = await standIn(t);
  // A package of another version whose exports point at an approved copy inside it.
  const inner = `${TS}/real`;
  const platform = `${TS}/node_modules/@typescript/typescript-linux-x64`;
  const fake = folder(t, {
    [`${TS}/package.json`]: '{"name":"typescript","version":"5.0.0","exports":{"./package.json":"./real/package.json"}}',
    [`${inner}/package.json`]: JSON.stringify({ name: "typescript", version: "7.1.2" }),
    [`${platform}/package.json`]: JSON.stringify({ name: "@typescript/typescript-linux-x64", version: "7.1.2" }),
    [`${platform}/lib/tsc`]: "program",
  });
  await assert.rejects(checkProjectCompiler(fake, pin), refused(/5\.0\.0/));
  // The project's own package.json, named typescript.
  const self = folder(t, {
    "package.json": '{"name":"typescript","exports":{"./package.json":"./copy/package.json"}}',
    "copy/package.json": JSON.stringify({ name: "typescript", version: "7.1.2" }),
  });
  // Node gives the root of the package, whatever its exports say, and that folder is not approved.
  await assert.rejects(checkProjectCompiler(self, pin), refused(/./));
});

test("NODE_PATH does not give a project a compiler", async (t) => {
  const { dir, pin } = await standIn(t);
  const check = `import { checkProjectCompiler } from ${JSON.stringify(join(import.meta.dirname, "../../src/frontend/compiler.ts"))};
    await checkProjectCompiler(process.argv[1], ${JSON.stringify(pin)}).then(() => console.log("accepted"), (e) => console.log(e.message));`;
  const run = spawnSync(process.execPath, ["--input-type=module-typescript", "-e", check, folder(t)],
    { env: { NODE_PATH: join(dir, "node_modules") }, encoding: "utf8" });
  assert.match(run.stdout, /no typescript package/, run.stderr);
});

// In a process of its own: a check that reads a device never returns. The time limit is far
// above what the check needs, so only such a read reaches it.
function inChild(root: string, pin: Pin) {
  const check = `import { checkProjectCompiler } from ${JSON.stringify(join(import.meta.dirname, "../../src/frontend/compiler.ts"))};
    await checkProjectCompiler(process.argv[1], ${JSON.stringify(pin)}).then(() => console.log("accepted"), (e) => console.log(e.reasonCode, e.message));`;
  return spawnSync(process.execPath, ["--input-type=module-typescript", "-e", check, root],
    { encoding: "utf8", timeout: HANG_MS, killSignal: "SIGKILL" });
}

for (const [place, name] of [["the project", "package.json"], ["TypeScript", `${TS}/package.json`], ["the platform package", `${PLATFORM}/package.json`]] as const) {
  for (const kind of ["a link to /dev/zero", "a pipe"]) {
    test(`a package.json of ${place} that is ${kind} is refused without reading it`, async (t) => {
      const { dir, pin } = await standIn(t);
      const path = join(dir, name);
      rmSync(path, { force: true });
      if (kind === "a pipe") execFileSync("mkfifo", [path]);
      else symlinkSync("/dev/zero", path);
      const run = inChild(dir, pin);
      assert.match(run.stdout, /^UNSUPPORTED_COMPILER_VERSION .*not a file of at most 1 MiB/, `${run.signal} ${run.stderr}`);
    });
  }
}

test("a package.json over 1 MiB is refused", async (t) => {
  const { dir, pin } = await standIn(t);
  writeFileSync(join(dir, TS, "package.json"), `{"name":"typescript"}${" ".repeat(1 << 20)}`);
  await assert.rejects(checkProjectCompiler(dir, pin), refused(/not a file of at most 1 MiB/));
});

test("finds the packages of a pnpm layout: a link to a store, the platform package beside it", async (t) => {
  const store = "node_modules/.pnpm/typescript@7.1.2/node_modules";
  const { dir, pin } = await standIn(t);
  const linked = folder(t);
  mkdirSync(join(linked, store), { recursive: true });
  cpSync(join(dir, TS), join(linked, store, "typescript"), { recursive: true });
  cpSync(join(dir, "node_modules/@typescript"), join(linked, store, "@typescript"), { recursive: true });
  symlinkSync(join(".pnpm/typescript@7.1.2/node_modules/typescript"), join(linked, TS));
  await checkProjectCompiler(linked, pin);
});

test("a project that names itself typescript is not given the one in its node_modules", async (t) => {
  const { dir, pin } = await standIn(t);
  writeFileSync(join(dir, "package.json"), '{"name":"typescript","exports":{}}');
  await assert.rejects(checkProjectCompiler(dir, pin), refused(/./));
});

test("a linked package.json does not lead the check to an approved copy", async (t) => {
  // The package, and another of its files, which differs from the approved one.
  for (const [name, other] of [[TS, "other"], [PLATFORM, "lib/tsc"]] as const) {
    const { dir, pin } = await standIn(t);
    const approved = await standIn(t);
    writeFileSync(join(dir, name, other), "fake");
    rmSync(join(dir, name, "package.json"));
    symlinkSync(join(approved.dir, name, "package.json"), join(dir, name, "package.json"));
    await assert.rejects(checkProjectCompiler(dir, pin), refused(/not the approved files/), name);
  }
});

test("a node_modules folder's own node_modules is not searched, as Node and TypeScript do not", async (t) => {
  const { dir, pin } = await standIn(t);
  // TypeScript searches for its platform package from its own folder, and loads the other one.
  const nested = join(dir, "node_modules", PLATFORM);
  mkdirSync(dirname(nested), { recursive: true });
  cpSync(join(dir, PLATFORM), nested, { recursive: true });
  writeFileSync(join(dir, PLATFORM, "lib/tsc"), "another program");
  await assert.rejects(checkProjectCompiler(dir, pin), refused(/not the approved files/));
});

test("refuses packages that are too large to hash", async (t) => {
  const { dir, pin } = await standIn(t);
  // Sparse: it takes no disk space.
  const large = join(dir, TS, "large");
  writeFileSync(large, "");
  truncateSync(large, 2 ** 32);
  await assert.rejects(checkProjectCompiler(dir, pin), refused(/more than 512 MiB/));
});

test("a version that is not a short string is not printed", async (t) => {
  const { pin } = await standIn(t);
  for (const version of ["9".repeat(100_000), { deep: "x".repeat(1000) }, undefined]) {
    const dir = (await standIn(t)).dir;
    writeFileSync(join(dir, TS, "package.json"), JSON.stringify({ name: "typescript", version }));
    await assert.rejects(checkProjectCompiler(dir, pin), (error: Error) => {
      assert.match(error.message, /version is not readable/);
      return error.message.length < 200;
    });
  }
});

test("a byte order mark in package.json is ignored", async (t) => {
  const { dir, pin } = await standIn(t);
  writeFileSync(join(dir, TS, "package.json"), `\uFEFF${JSON.stringify({ name: "typescript", version: "7.0.0" })}`);
  await assert.rejects(checkProjectCompiler(dir, pin), refused(/version "7\.0\.0"/));
});

test("a file in the place of a package's folder is passed over", async (t) => {
  const { dir, pin } = await standIn(t);
  const app = join(dir, "app");
  mkdirSync(join(app, "node_modules"));
  writeFileSync(join(app, TS), "");
  await checkProjectCompiler(app, pin);
});

// Node's loader reads l/.. as text, the kernel goes through l first: npx tsc would run one
// package and the check would approve the other.
for (const name of [TS, PLATFORM]) {
  test(`refuses ${name} behind a link that Node and the kernel read differently`, async (t) => {
    const { dir, pin } = await standIn(t);
    await checkProjectCompiler(dir, pin);
    const up = "../".repeat(name.split("/").length - 1);
    cpSync(join(dir, name), join(dir, "other"), { recursive: true });
    mkdirSync(join(dir, "d/e"), { recursive: true });
    renameSync(join(dir, name), join(dir, "d/pkg"));
    renameSync(join(dir, "other"), join(dir, "pkg"));
    symlinkSync("d/e", join(dir, "l"));
    symlinkSync(`${up}l/../pkg`, join(dir, name));
    await assert.rejects(checkProjectCompiler(dir, pin), { reasonCode: "UNSUPPORTED_COMPILER_VERSION", message: /read differently/ });
  });
}

// Read as text, such a link leads to itself, and realpathSync never ends. The kernel goes through l
// first and finds the package. In a child, as nothing but SIGKILL ends such a call.
for (const name of [TS, PLATFORM]) {
  test(`refuses ${name} behind a link that leads to itself when read as text`, async (t) => {
    const { dir, pin } = await standIn(t);
    const [here, last] = [join(dir, dirname(name)), name.slice(name.lastIndexOf("/") + 1)];
    mkdirSync(join(dir, "s/e"), { recursive: true });
    renameSync(join(dir, name), join(dir, "s", last));
    symlinkSync(relative(here, join(dir, "s/e")), join(here, "l"));
    symlinkSync(`l/../${last}`, join(dir, name));
    const run = inChild(dir, pin);
    assert.match(run.stdout, /^UNSUPPORTED_COMPILER_VERSION .*read differently/, `${run.signal} ${run.stderr}`);
  });
}

test("finds a package behind a chain of links", async (t) => {
  const { dir, pin } = await standIn(t);
  mkdirSync(join(dir, "store"));
  renameSync(join(dir, TS), join(dir, "store/typescript"));
  symlinkSync("../store/typescript", join(dir, "node_modules/.hop"));
  symlinkSync(".hop", join(dir, TS));
  await checkProjectCompiler(dir, pin);
});

test("loaderPath gives the answer of realpathSync where that one ends", (t) => {
  const dir = folder(t, { "a/b/f": "", "d/e/g": "", "d/t": "", t: "" });
  const links: [string, string][] = [
    ["relative", "a/b"], ["absolute", join(dir, "a")], ["chain", "relative"], ["a/up", "../d"],
    // l/.. is d for the kernel and the folder of l as text.
    ["l", "d/e"], ["k", "l/../t"], ["deep", "chain/../l"],
  ];
  for (const [name, target] of links) symlinkSync(target, join(dir, name));
  for (const path of ["a/b/f", "relative/f", "absolute/b/f", "chain/f", "a/up/e/g", "l/g", "k", "l/../t"]) {
    assert.equal(loaderPath(`${dir}/${path}`), realpathSync(`${dir}/${path}`), path);
  }
  // Nothing there; and a link that the kernel cannot follow, although its text leads somewhere.
  for (const path of ["none", "deep/g"]) {
    for (const real of [loaderPath, realpathSync]) assert.throws(() => real(join(dir, path)), { code: "ENOENT" }, path);
  }
});
