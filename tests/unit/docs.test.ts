// What README.md, doc/support.md and doc/toolchain.md show to be copied. .github/offline-example.sh runs the
// code blocks of the example of doc/support.md itself; these tests hold the other places to the same text.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadSchema } from "../../src/json.ts";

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
  const result = spawnSync("bash", [script, "--inside", "/nonexistent"], { encoding: "utf8", timeout: 60_000 });
  assert.deepEqual([result.status, result.stderr.split(":")[0]], [1, "there is a network"]);
});
