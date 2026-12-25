// corpus/frozen.json (M4 design "M4 is finished when"): a case or the manifest that changes after the freeze
// needs a new entry with a reason.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { addChanges, current, frozenProblems, FROZEN_FILE, readFrozen, type Frozen } from "./helpers/frozen.ts";

const now = { manifest: "a".repeat(64), cases: { one: "b".repeat(64), two: "c".repeat(64) } };
const frozen: Frozen = { schemaVersion: 1, ...now, changes: [] };
const other = "d".repeat(64);

test("a changed, added or removed case and a changed manifest are found", () => {
  assert.deepEqual(frozenProblems(frozen, now), []);
  assert.match(frozenProblems(frozen, { ...now, manifest: other }).join(), /manifest/);
  assert.match(frozenProblems(frozen, { ...now, cases: { ...now.cases, one: other } }).join(), /case one/);
  assert.match(frozenProblems(frozen, { ...now, cases: { ...now.cases, three: other } }).join(), /case three/);
  assert.match(frozenProblems(frozen, { ...now, cases: { one: now.cases.one } }).join(), /case two/);
});

test("a change with a new entry and its reason stands, and only the last entry of a case counts", () => {
  const changed = { ...now, cases: { ...now.cases, one: other } };
  const entry = { id: "one", sha256: other, reason: "the claim was wrong" };
  assert.deepEqual(frozenProblems({ ...frozen, changes: [entry] }, changed), []);
  assert.match(frozenProblems({ ...frozen, changes: [{ ...entry, reason: "" }] }, changed).join(), /reason/);
  assert.match(frozenProblems({ ...frozen, changes: [entry, { ...entry, sha256: now.cases.two }] }, changed).join(), /case one/);
});

// A change is never written over an earlier one.
test("a change is added as a new entry for each case and for the manifest that changed", () => {
  const first = { id: "one", sha256: other, reason: "the claim was wrong" };
  const before: Frozen = { ...frozen, changes: [first] };
  const changed = { manifest: "e".repeat(64), cases: { one: other, two: "f".repeat(64), three: now.cases.one } };
  const after = addChanges(before, changed, "a new case");
  assert.deepEqual(after.changes, [first, ...[["manifest", changed.manifest], ["two", changed.cases.two], ["three", now.cases.one]]
    .map(([id, sha256]) => ({ id, sha256, reason: "a new case" }))]);
  assert.deepEqual(before.changes, [first]);
  assert.deepEqual(frozenProblems(after, changed), []);
  assert.throws(() => addChanges(after, changed, "again"), /nothing changed/);
  assert.throws(() => addChanges(before, changed, ""), /reason/);
});

// Skipped until the freeze. The recorded runs take no such skip, so they cannot run before it.
test("the corpus is as frozen", { skip: !existsSync(FROZEN_FILE) && "the corpus is not frozen yet" }, () => {
  assert.deepEqual(frozenProblems(readFrozen(), current()), []);
});
