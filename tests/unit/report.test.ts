// corpus/report.json, which tests/report.ts writes and checks (M4 design "Traceability"). The reports here are
// made from the manifest as if every case had ended as expected.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inputs, makeReport, otherTool, reportProblems, type Ran, type Report } from "../report.ts";

const found = inputs();
const ran = (): Ran[] => found.cases.map((c) => ({
  id: c.id, actual: c.expected, artifacts: {},
}));
// The names of commits have 64 digits in this repository, which uses SHA-256, and 40 in one that uses SHA-1.
const made = (commit = "0".repeat(64)) => makeReport(found, commit, ran());
const changed = (change: (report: Report) => void) => {
  const report = made();
  change(report);
  return reportProblems(report, found);
};

test("a report has each case with its requirements and each requirement with its cases", () => {
  const report = made();
  assert.deepEqual(reportProblems(report, found), []);
  assert.deepEqual(reportProblems(made("0".repeat(40)), found), []);
  assert.equal(report.cases.length, found.cases.length);
  const loop = report.cases.find((c) => c.id === "true-loop-while")!;
  assert.ok(loop.requirements.includes("R-SEM-06"), loop.requirements.join());
  const calls = report.requirements.find((r) => r.id === "R-SEM-07")!;
  assert.equal(calls.asExpected, calls.cases);
  assert.ok(calls.cases > 30);
  assert.equal(report.counts.byGroup.true! + report.counts.byGroup.false! + report.counts.byGroup.open! + report.counts.byGroup.rejected!, found.cases.length);
});

test("--check finds a missing case or requirement, another link and another lock file", () => {
  assert.match(changed((r) => r.cases.pop()).join(), /is missing/);
  assert.match(changed((r) => r.requirements.pop()).join(), /R-SEC-04 is missing/);
  assert.match(changed((r) => r.cases[0]!.requirements.pop()).join(), /requirements/);
  assert.match(changed((r) => r.cases[0]!.rules.push("while")).join(), /rules/);
  assert.match(changed((r) => r.requirements[0]!.tests.pop()).join(), /tests/);
  assert.match(changed((r) => { r.toolchainSha256 = "1".repeat(64); }).join(), /toolchain\.lock\.json/);
  assert.match(changed((r) => { r.cases[0]!.actual = { ...r.cases[0]!.actual, status: "TOOL_ERROR" }; }).join(), /ended/);
  assert.match(changed((r) => { delete (r.cases[0] as { review?: unknown }).review; }).join(), /review/);
  assert.match(changed((r) => { r.commit = "x"; }).join(), /commit/);
});

// M4 design "Traceability": the report is not written when a receipt names a tool with another hash.
test("a receipt with a tool of another hash than the lock file is named", () => {
  const lock = { tools: { z3: { sha256: "a".repeat(64) }, java: { sha256: "b".repeat(64) } } };
  assert.equal(otherTool({ z3: { sha256: "a".repeat(64) }, jvm: { sha256: "b".repeat(64) } }, lock), undefined);
  assert.equal(otherTool({ z3: { sha256: "c".repeat(64) } }, lock), "z3");
  assert.equal(otherTool({ jvm: { sha256: "c".repeat(64) } }, lock), "java");
});
