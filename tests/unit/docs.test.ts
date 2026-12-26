// What README.md, doc/support.md and doc/toolchain.md show to be copied. .github/offline-example.sh runs the
// code blocks of the example of doc/support.md itself; these tests hold the other places to the same text.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadSchema } from "../../src/json.ts";
import { HANG_MS } from "./helpers/hang.ts";

const networkInterfaces = () => readFileSync("/proc/net/dev", "utf8").trim().split("\n").slice(2).map((line) => line.split(":")[0]!.trim());
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const blocks = (text: string) => [...text.matchAll(/^ *```(\w*)\n([\s\S]*?)^ *```$/gm)].map((found) => ({ language: found[1]!, text: found[2]! }));
const support = read("doc/support.md");
const example = blocks(support.split("\n## Example\n")[1]!.split("\n### ")[0]!);

test("the example of doc/support.md has the blocks that offline-example.sh runs", () => {
  assert.deepEqual(example.map((block) => block.language), ["ts", "json", "json", "sh", "sh"]);
  assert.match(example[4]!.text, /^viper-ts verify --project \.\/tsconfig\.json .* --out \.\/verification\/run\n$/);
});

test("README.md shows the same source, contract and TypeScript version as doc/support.md", () => {
  const readme = read("README.md");
  const [source, contract] = blocks(readme);
  assert.equal(source!.text, `// src/abs.ts\n${example[0]!.text}`);
  assert.deepEqual(JSON.parse(contract!.text), JSON.parse(example[1]!.text));
  const install = example[3]!.text.trim();
  assert.ok(readme.includes(`\`${install}\``), install);
  assert.ok(install.endsWith(`typescript@${JSON.parse(read("package.json")).dependencies.typescript}`), install);
});

test("the witness files and the host configuration that the documents show are accepted by their schemas", () => {
  const witnesses = blocks(support).filter((block) => block.language === "json" && block.text.includes('"inputs"'));
  assert.equal(witnesses.length, 2);
  for (const { text } of witnesses) assert.equal(loadSchema("witnesses")(JSON.parse(text)), null, text);
  const [config] = blocks(read("doc/toolchain.md")).filter((block) => block.text.includes('"javaPath"'));
  assert.equal(loadSchema("host-config")(JSON.parse(config!.text)), null);
});

test("doc/support.md lists every replayReason", () => {
  const schema = JSON.parse(read("schemas/command-output.schema.json"));
  const listed = [...support.matchAll(/^\| `(\w+)` \| /gm)].map((found) => found[1]);
  const find = (value: any): string[] | undefined => value?.replayReason?.enum ??
    (typeof value === "object" && value !== null ? Object.values(value).map(find).find((found) => found !== undefined) : undefined);
  assert.deepEqual(listed.filter((name) => find(schema)!.includes(name!)), find(schema));
});

// The CI step of the example without network must fail where a network is still there.
test("offline-example.sh refuses to run with a network", { skip: networkInterfaces().every((name) => name === "lo") }, () => {
  const script = new URL("../../.github/offline-example.sh", import.meta.url).pathname;
  const result = spawnSync("bash", [script, "--inside", "/nonexistent"], { encoding: "utf8", timeout: HANG_MS });
  assert.deepEqual([result.status, result.stderr.split(":")[0]], [1, "there is a network"]);
});

// npm without --prefix installs into a parent folder that has a package.json, when the folder has none.
test("every npm install line names the folder it installs into", () => {
  const root = new URL("../../", import.meta.url);
  const files = ["README.md", ...["doc", ".github"].flatMap((folder) =>
    readdirSync(new URL(folder, root), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(root.pathname.length)))];
  // A command has something behind it; "`npm install`" alone is the name of the command.
  const without = files.flatMap((file) => read(file).split("\n").flatMap((line, i) =>
    /\bnpm install\b(?!`)/.test(line) && !line.includes("npm install --prefix ") ? [`${file}:${i + 1}`] : []));
  assert.deepEqual(without, []);
});

const SCRIPT = new URL("../../.github/offline-example.sh", import.meta.url).pathname;

// Runs offline-example.sh with stand-ins for npm and sudo, which write down what they are given, in folders
// whose names have a space.
function offline(t: TestContext, engines: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-offline-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "a bin");
  mkdirSync(bin);
  for (const name of ["npm", "sudo", "podman"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${join(dir, name)}.log'\n`, { mode: 0o755 });
  }
  const PATH = [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter);
  const HOME = join(dir, "a home");
  const result = spawnSync("bash", [SCRIPT, join(dir, "work"), ...engines], { encoding: "utf8", timeout: HANG_MS, env: { PATH, HOME } });
  return { ...result, dir, PATH, HOME };
}

test("offline-example.sh fails, with a message, without an engine that it knows", (t) => {
  for (const [engines, message] of [[[], /^usage: /], [["podmen"], /^unknown engine: podmen/], [["podman", "lxc"], /^unknown engine: lxc/]] as const) {
    const { status, stderr, dir } = offline(t, [...engines]);
    assert.equal(status, 1, engines.join());
    assert.match(stderr, message);
    // Refused before anything is made.
    assert.deepEqual(readdirSync(dir), ["a bin"]);
  }
});

test("offline-example.sh keeps a PATH and a HOME with a space whole for the isolated commands", (t) => {
  const { status, stderr, dir, PATH, HOME } = offline(t, ["podman"]);
  assert.equal(status, 0, stderr);
  const given = readFileSync(join(dir, "sudo.log"), "utf8").split("\n");
  assert.ok(given.includes(`PATH=${PATH}`) && given.includes(`HOME=${HOME}`), given.join("\n"));
  // Names resolve through a socket of systemd-resolved, which an empty network does not take away.
  assert.ok(given.includes("--mount") && given.some((word) => word.includes("mount -t tmpfs tmpfs /run/systemd/resolve")), given.join("\n"));
});

// A connection that fails does not show that names cannot be resolved. Stand-ins answer for the network.
test("offline-example.sh refuses to run where a name lookup works", (t) => {
  const bin = mkdtempSync(join(tmpdir(), "viper-ts-offline-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  // Only the loopback interface, a connection that fails, and a lookup that works.
  for (const [name, script] of [["awk", "echo lo"], ["timeout", 'shift; [ "$1" = getent ] && exec "$@"; exit 1'], ["getent", "exit 0"]]) {
    writeFileSync(join(bin, name!), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  const env = { PATH: [bin, "/usr/bin", "/bin"].join(delimiter), HOME: bin };
  const { status, stderr } = spawnSync("bash", [SCRIPT, "--inside", "/nonexistent"], { encoding: "utf8", timeout: HANG_MS, env });
  assert.deepEqual([status, stderr.trim()], [1, "a name lookup works"]);
});
