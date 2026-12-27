// The gates of semantics/qualification.json: one can be open only when all its rules are qualified for
// their present definition, and every piece of evidence names a test or a case that exists.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { loadSchema } from "../../src/json.ts";
import type { Rule } from "../../src/lower/lower.ts";
import { testNameExists } from "./helpers/traceability.ts";
import { reviewHash, testedHash, treeHashes } from "./helpers/content.ts";
import { entriesOf, expectedCorpus, inputs, linkedOf, preludeFiles, read, REQUIRED_RUNS, ruleDigest, type Inputs } from "./helpers/qualification.ts";

const CAPABILITIES = ["scalar.bool", "scalar.bigint", "scalar.number", "scalar.string", "scalar.tagged", "heap.record", "control.loop", "call.closed", "function.inferred-result", "scalar.math", "module.constant", "function.value", "scalar.number-bits", "scalar.number-shift", "scalar.bigint-bits", "scalar.number-remainder", "scalar.bigint-power", "scalar.builtins", "heap.array", "heap.array.tagged", "heap.array.record", "contract.quantifier"];
const committed = inputs();
const lock = JSON.parse(read("toolchain.lock.json").toString());

function problems(input: Inputs): string[] {
  const { rules, cases, files, qualification } = input;
  const found: string[] = [];
  const invalid = loadSchema("qualification")(qualification);
  if (invalid !== null) return [invalid];
  const ids = (list: { id: string }[]) => list.map(({ id }) => id).join();
  if (ids(qualification.capabilities) !== CAPABILITIES.join()) found.push("the capabilities are not those of the spec");
  if (ids(qualification.rules) !== ids(rules)) found.push("the entries are not one for each rule, in order");
  const ruleIds = rules.map(({ id }) => id);
  const listed = rules.filter((rule) => qualification.rules.some(({ id }) => id === rule.id));
  const entries = new Map(entriesOf(input, listed).map((one) => [one.id, one]));
  for (const rule of rules) {
    if (rule.digest !== ruleDigest(rule)) found.push(`${rule.id}: rules.json has the digest ${rule.digest}, the definition gives ${ruleDigest(rule)}`);
    const entry = qualification.rules.find(({ id }) => id === rule.id);
    if (entry === undefined) continue;
    const expected = entries.get(rule.id)!;
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
      if (JSON.stringify(entry[key]) !== JSON.stringify(expected[key])) {
        found.push(`${rule.id}: ${key} is ${JSON.stringify(entry[key])}, expected ${JSON.stringify(expected[key])}`);
      }
    }
    const gate = qualification.capabilities.find(({ id }) => id === rule.capability)?.gate;
    if (gate === "open" && !(expected.qualified && entry.digest === rule.digest)) {
      found.push(`${rule.capability} is open, and its rule ${rule.id} is not qualified: ${expected.missing.join("; ")}`);
    }
    for (const [group, list] of [["true", expected.validProof], ["false", expected.falseClaim]] as const) {
      for (const id of list) {
        const one = cases.find((c) => c.id === id);
        if (one?.group !== group || !one.rules.includes(rule.id)) found.push(`${rule.id}: ${id} is not a ${group} case of the rule`);
      }
    }
    for (const { file, test: name } of [...expected.differential, ...expected.adversarial, ...expected.unsupportedNeighbor]) {
      const source = read(file).toString();
      // A neighbor test is named from a list of the rules.
      const there = name.endsWith("-neighbor") ? new RegExp(`^\\s*'?${rule.id}'?: `, "m").test(source) : source.includes(name) || testNameExists(source, ruleIds, name);
      if (!there) found.push(`${rule.id}: ${file} has no test "${name}"`);
    }
  }
  const unreviewed = cases.filter((one) => one.review?.sha256 !== reviewHash(one, files)).map((one) => one.id);
  if (unreviewed.length > 0 && qualification.capabilities.some(({ gate }) => gate === "open")) {
    found.push(`a gate is open, and these cases have no independent review: ${unreviewed.join(" ")}`);
  }
  return found;
}

test("qualification.json fits the rules, the cases, the tests and the pins, and opens no gate too early", () => {
  assert.deepEqual(problems(committed), []);
  const { qualification } = committed;
  assert.equal(qualification.test262Commit, JSON.parse(read("corpus/test262.json").toString()).commit);
  assert.equal(qualification.ecmascriptEdition, JSON.parse(read("semantics/rules.json").toString()).ecmascriptEdition);
});

// The committed file with runs of the present content that all passed, every case reviewed and every
// gate open.
function reviewed(): Inputs {
  const copy = structuredClone(committed);
  for (const one of copy.cases) one.review = { role: "a test", claim: "a test", witness: "a test", sha256: reviewHash(one, copy.files) };
  const { evidence } = copy.qualification;
  evidence.tested = testedHash(copy.files, copy.cases);
  evidence.runs = REQUIRED_RUNS.map((command) => {
    const tests = command === "npm run build" ? 0 : 1;
    return { command, tests, passed: tests, failed: 0, skipped: 0, skippedTests: [] };
  });
  evidence.linked = linkedOf(copy.rules);
  evidence.corpus = { ...expectedCorpus(copy.cases, {}), allowed: {} };
  copy.qualification.rules = entriesOf(copy);
  for (const capability of copy.qualification.capabilities) capability.gate = "open";
  return copy;
}

const spoiled = (change: (copy: Inputs) => void) => {
  const copy = reviewed();
  change(copy);
  return problems(copy).join("\n");
};
const changeRule = (copy: Inputs) => {
  const rule = copy.rules.find((one) => one.id === "add")!;
  rule.viper = "({0} - {1})";
  rule.digest = ruleDigest(rule);
};

test("with every case reviewed, every rule is qualified and every gate may open", () => {
  assert.deepEqual(problems(reviewed()), []);
  assert.deepEqual(reviewed().qualification.rules.filter((rule) => !rule.qualified), []);
});

test("an open gate with a rule that is not qualified is refused", () => {
  // One case of one number rule without its review.
  assert.match(spoiled((copy) => delete copy.cases.find((c) => c.rules.includes("add-number"))!.review), /scalar\.number is open, and its rule add-number/);
  assert.match(spoiled((copy) => (copy.qualification.evidence.runs[1]!.failed = 1)), /scalar\.bool is open.*failures in npm run test:unit/);
  // A changed definition without its digest.
  assert.match(spoiled((copy) => (copy.rules.find((rule) => rule.id === "add")!.viper = "({1} + {0})")), /add: rules\.json has the digest/);
  assert.match(spoiled((copy) => (copy.cases.find((c) => c.id === "true-number-square")!.group = "open")), /multiply-number: true-number-square is not a true case/);
  assert.match(spoiled((copy) => (copy.test262.folders = copy.test262.folders.filter((f) => !f.endsWith("modulus")))), /remainder.*not assessed/);
});

test("runs that tested other content close every gate, also when the entries are written again", () => {
  const rewritten = (change: (copy: Inputs) => void) => spoiled((copy) => {
    change(copy);
    copy.qualification.rules = entriesOf(copy);
  });
  const changes: [string, (copy: Inputs) => void][] = [
    ["a rule with its new digest", (copy) => {
      changeRule(copy);
      copy.files["semantics/rules.json"] = "0";
    }],
    ["the prelude", (copy) => (copy.files["semantics/number.vpr"] = "0")],
    ["the translator", (copy) => (copy.files["src/silver/emit.ts"] = "0")],
    ["a test", (copy) => (copy.files["tests/backend/rule-values.test.ts"] = "0")],
    ["the lock file", (copy) => (copy.files["toolchain.lock.json"] = "0")],
    ["a new file", (copy) => (copy.files["src/new.ts"] = "0")],
    ["the expected result of a case", (copy) => (copy.cases[0]!.expected = { ...copy.cases[0]!.expected, status: "VIOLATION" })],
  ];
  for (const [name, change] of changes) {
    assert.match(rewritten(change), /scalar\.bigint is open, and its rule add is not qualified:.*tested other content/, name);
  }
});

test("runs that did not run, skips and results that the corpus does not give close the gates", () => {
  const run = (copy: Inputs, command: string) => copy.qualification.evidence.runs.find((one) => one.command === command)!;
  const refused = (change: (copy: Inputs) => void, why: RegExp) => assert.match(spoiled(change), why);
  for (const command of REQUIRED_RUNS.slice(1)) {
    refused((copy) => Object.assign(run(copy, command), { tests: 0, passed: 0 }), new RegExp(`no tests in ${command}`));
  }
  refused((copy) => (run(copy, "npm run test:unit").tests = 2), /counts of npm run test:unit do not add up/);
  refused((copy) => Object.assign(run(copy, "npm run test:backend"), { passed: 0, skipped: 1, skippedTests: ["Silicon proves"] }), /skipped in npm run test:backend: Silicon proves/);
  refused((copy) => Object.assign(run(copy, "npm run test:replay"), { passed: 0, skipped: 1 }), /skipped tests of npm run test:replay are not named/);
  refused((copy) => (copy.qualification.evidence.corpus.byStatus = { PROVED: copy.cases.length }), /byStatus is not what the corpus expects/);
  refused((copy) => (copy.qualification.evidence.corpus.byMark = {}), /byMark is not/);
  refused((copy) => (copy.qualification.evidence.corpus.byOrigin = { written: 1 }), /byOrigin is not/);
  refused((copy) => (copy.qualification.evidence.corpus.cases -= 1), /cases is not/);
  refused((copy) => (copy.qualification.evidence.corpus.allowed = { "true-abs": "NOT_PROVED" }), /true-abs may not end as NOT_PROVED/);
  refused(
    (copy) => (copy.qualification.evidence.linked = copy.qualification.evidence.linked.filter(({ file }) => file !== "tests/backend/rule-values.test.ts")),
    /scalar\.bigint is open.*no passing test "Silicon proves what Node computes, for every rule" in tests\/backend\/rule-values\.test\.ts/,
  );
  // The one skip that the replay tests have on Podman.
  const permitted = reviewed();
  Object.assign(run(permitted, "npm run test:replay"), { passed: 0, skipped: 1, skippedTests: ["replay container Docker passes on no proxy of ~/.docker/config.json"] });
  assert.deepEqual(problems(permitted), []);
});

test("a review of another content is no review", () => {
  const changes: [string, (copy: Inputs) => void][] = [
    ["contracts.json", (copy) => (copy.files["corpus/cases/true-abs/contracts.json"] = "0")],
    ["src.ts", (copy) => (copy.files["corpus/cases/true-abs/src.ts"] = "0")],
    ["a new file", (copy) => (copy.files["corpus/cases/true-abs/witnesses.json"] = "0")],
    ["the expected status", (copy) => {
      const one = copy.cases.find((c) => c.id === "true-abs")!;
      one.expected = { ...one.expected, status: "NOT_PROVED" };
    }],
    ["the allowed statuses", (copy) => (copy.cases.find((c) => c.id === "true-abs")!.allowed = ["PROVED", "INCONCLUSIVE"])],
    // A claim can be about the source that the case comes from.
    ["the origin", (copy) => (copy.cases.find((c) => c.id === "true-abs")!.origin = "another source")],
  ];
  for (const [name, change] of changes) {
    assert.match(spoiled(change), /scalar\.bool is open.*no independent review of 1 of the/, name);
  }
});

test("an open gate asks for a review record on every case, also on one that uses no rule", () => {
  assert.match(spoiled((copy) => delete copy.cases.find((c) => c.rules.length === 0)!.review), /a gate is open, and these cases have no independent review: reject-/);
});

test("the hashes are those of the files that git does not ignore, committed or not", (t) => {
  const root = mkdtempSync(join(tmpdir(), "viper-ts-content-"));
  t.after(() => rmSync(root, { recursive: true }));
  const write = (path: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), path);
  };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  const named = ["package.json", "package-lock.json", "toolchain.lock.json", "tsconfig.json", "tsconfig.test.json"];
  const folders = [".github", "corpus", "runner", "schemas", "semantics", "src", "tests"];
  const committed = [...named, ...folders.map((folder) => `${folder}/committed`)];
  git("init", "--quiet");
  writeFileSync(join(root, ".gitignore"), "*.log\n.bsp/\n");
  for (const path of committed) write(path);
  git("add", ".");
  for (const path of ["src/new.ts", "runner/hs_err_pid1.log", "runner/.bsp/sbt.json"]) write(path);
  write("src/deleted.ts");
  git("add", "src/deleted.ts");
  rmSync(join(root, "src/deleted.ts"));
  assert.deepEqual(Object.keys(treeHashes(root)).sort(), [...committed, "src/new.ts"].sort());
});

// A change of the Viper text behind a form is a change of the rule: its digest has the file that holds the text
// (code review 30-3).
test("the digest of a rule has the Viper files of its capability, and a helper in no named file is refused", (t) => {
  const all: Rule[] = ["rules", "rules-closed"].flatMap((file) => JSON.parse(read(`semantics/${file}.json`).toString()).rules);
  const texts = new Map(all.map((rule) => [rule.id, preludeFiles(rule)]));
  assert.deepEqual(texts.get("bit-and-number"), ["number.vpr", "bits.vpr"]);
  assert.deepEqual(texts.get("shift-left-number"), ["number.vpr", "bits.vpr"]);
  assert.deepEqual(texts.get("remainder-number"), ["number.vpr", "remainder.vpr"]);
  assert.deepEqual(texts.get("shift-left"), ["bigint-shift.vpr"]);
  assert.deepEqual(texts.get("power"), ["power.vpr"]);
  assert.deepEqual(texts.get("bit-not"), []);
  assert.deepEqual(texts.get("read-element"), ["number.vpr", "string.vpr", "length.vpr", "math.vpr", "array.vpr", "index.vpr", "element.vpr"]);
  assert.deepEqual(preludeFiles({ ...all.find(({ id }) => id === "power")!, id: "forall", capability: "contract.quantifier" as Rule["capability"], helper: null }), ["quantifier.vpr"]);
  const rule = all.find(({ id }) => id === "power")!;
  assert.throws(() => preludeFiles({ ...rule, helper: "js_not_there" }), /js_not_there/);
  assert.throws(() => preludeFiles({ ...rule, capability: "scalar.not-there" as Rule["capability"] }), /scalar\.not-there/);
});
