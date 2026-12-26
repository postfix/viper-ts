// The corpus-front tests have to find a record that is stale: each case here is one of them with its record changed.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadSchema, parseJson } from "../../src/json.ts";
import { createWorkspace, type CorpusCase, type Manifest } from "../corpus/harness.ts";
import { differences, standInTools } from "./helpers/front.ts";
import { HANG_MS } from "./helpers/hang.ts";

const root = new URL("../../", import.meta.url).pathname;
const manifest = parseJson<Manifest>(readFileSync(join(root, "corpus/manifest.json")), { maxBytes: 1 << 20, validate: loadSchema("corpus") });
const workspace = createWorkspace(root);
after(() => workspace.remove());
const tools = standInTools(mkdtempSync(join(workspace.dir, "tools-")));

const STALE: [string, string, (c: CorpusCase) => void, RegExp][] = [
  ["the result of a run without targets", "reject-duplicate-key", (c) => (c.expected.reasonCode = "TYPE_ERROR"), /the run: recorded/],
  ["a wrong rule beside a refused target", "mixed-targets", (c) => (c.rules = [...c.rules, "multiply"].sort()), /rules: recorded/],
  ["a rule too many beside a refused target", "mixed-unsupported", (c) => (c.rules = [...c.rules, "multiply"].sort()), /rules: recorded/],
  ["a rule left out beside a refused target", "real-vscode-numbers",
    (c) => (c.rules = c.rules.filter((rule) => rule !== "declare-number")), /rules: recorded/],
  ["the file of a target", "true-call-import", (c) => (c.expected.targets[0]!.file = "other.ts"), /targets: recorded/],
  ["a target left out", "real-noble-modular", (c) => void c.expected.targets.splice(3, 1), /targets: recorded/],
];

for (const [name, id, change, finding] of STALE) {
  test(`a stale record is found: ${name}`, { timeout: HANG_MS }, async () => {
    const c = structuredClone(manifest.cases.find((one) => one.id === id)!);
    assert.deepEqual(await differences(c, workspace, tools), [], `${id} as it is recorded`);
    change(c);
    const found = await differences(c, workspace, tools);
    assert.ok(found.some((difference) => finding.test(difference)), JSON.stringify(found));
  });
}
