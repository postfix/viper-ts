// What the recorder of the qualification runs takes from the test runner.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { passedLinks } from "./helpers/qualification.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("the reporter gives the counts and the names of the tests that passed and that skipped", { timeout: 60_000 }, () => {
  const args = ["--test", "--test-reporter=./tests/reporter.ts", "--test-reporter-destination=stdout", "tests/unit/fixtures/record/sample.ts"];
  // Without the first variable, a run inside a run does not report its own tests. The second one has
  // the reporters of tests/record.ts when it runs this test.
  const { NODE_TEST_CONTEXT: _, NODE_OPTIONS: __, ...env } = process.env;
  const run = spawnSync(process.execPath, args, { cwd: root, env, encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {
    tests: 3, passed: 1, failed: 1, skipped: 1,
    passedTests: [{ file: "tests/unit/fixtures/record/sample.ts", test: "group passes" }],
    skippedTests: ["group skips"],
  });
});

test("a linked test counts only when it ran and passed", () => {
  const links = [
    { file: "tests/a.test.ts", test: "proves" },
    { file: "tests/a.test.ts", test: "rejects" },
    { file: "tests/a.test.ts", test: "equal-neighbor" },
    { file: "tests/b.test.ts", test: "proves" },
  ];
  const passed = [
    { file: "tests/a.test.ts", test: "group proves on bigint" },
    { file: "tests/a.test.ts", test: "rejects on bigint" },
    { file: "tests/a.test.ts", test: "not-equal-neighbor" },
  ];
  assert.deepEqual(passedLinks(links, passed, []), [links[0], links[1]]);
  // One of the tests behind a link was skipped.
  assert.deepEqual(passedLinks(links, passed, ["rejects on number"]), [links[0]]);
});
