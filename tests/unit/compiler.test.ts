import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkProjectCompiler } from "../../src/frontend/compiler.ts";
import { loadLockFile, LOCK_PATH, typescriptDigest, type Pin } from "../../src/toolchain.ts";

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
