// The gates of semantics/qualification.json: one can be open only when all its rules are qualified for
// their present definition, and every piece of evidence names a test or a case that exists.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadSchema } from "../../src/json.ts";
import { entryOf, inputs, read, REQUIRED_RUNS, ruleDigest, type Inputs } from "./helpers/qualification.ts";

const CAPABILITIES = ["scalar.bool", "scalar.bigint", "scalar.number"];
const committed = inputs();
const lock = JSON.parse(read("toolchain.lock.json").toString());

function problems({ rules, cases, test262, qualification }: Inputs): string[] {
  const found: string[] = [];
  const invalid = loadSchema("qualification")(qualification);
  if (invalid !== null) return [invalid];
  const ids = (list: { id: string }[]) => list.map(({ id }) => id).join();
  if (ids(qualification.capabilities) !== CAPABILITIES.join()) found.push("the capabilities are not the three of the spec");
  if (ids(qualification.rules) !== ids(rules)) found.push("the entries are not one for each rule, in order");
  for (const rule of rules) {
    if (rule.digest !== ruleDigest(rule)) found.push(`${rule.id}: rules.json has the digest ${rule.digest}, the definition gives ${ruleDigest(rule)}`);
    const entry = qualification.rules.find(({ id }) => id === rule.id);
    if (entry === undefined) continue;
    const expected = entryOf(rule, { rules, cases, test262, qualification });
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
      const there = name.endsWith("-neighbor") ? new RegExp(`^\\s*'?${rule.id}'?: `, "m").test(source) : source.includes(name);
      if (!there) found.push(`${rule.id}: ${file} has no test "${name}"`);
    }
  }
  return found;
}

test("qualification.json fits the rules, the cases, the tests and the pins, and opens no gate too early", () => {
  assert.deepEqual(problems(committed), []);
  const { qualification } = committed;
  assert.equal(qualification.test262Commit, JSON.parse(read("corpus/test262.json").toString()).commit);
  assert.equal(qualification.ecmascriptEdition, JSON.parse(read("semantics/rules.json").toString()).ecmascriptEdition);
  assert.deepEqual(qualification.evidence.runs.map((run) => run.command), REQUIRED_RUNS);
  assert.equal(qualification.evidence.corpus.cases, committed.cases.length);
  // A new pin makes the recorded results those of other tools.
  for (const tool of ["typescript", "node", "java", "z3"]) {
    assert.equal((qualification.evidence.toolchain[tool] as { sha256: string }).sha256, lock.tools[tool].sha256, tool);
  }
  for (const source of ["silicon", "silver"]) assert.equal(qualification.evidence.toolchain[source], lock.sources[source], source);
});

// The committed file with every case reviewed and every gate open.
function reviewed(): Inputs {
  const copy = structuredClone(committed);
  for (const one of copy.cases) one.review = { role: "a test", claim: "a test", witness: "a test" };
  copy.qualification.rules = copy.rules.map((rule) => entryOf(rule, copy));
  for (const capability of copy.qualification.capabilities) capability.gate = "open";
  return copy;
}

test("with every case reviewed, every rule is qualified and every gate may open", () => {
  assert.deepEqual(problems(reviewed()), []);
  assert.deepEqual(reviewed().qualification.rules.filter((rule) => !rule.qualified), []);
});

test("an open gate with a rule that is not qualified is refused", () => {
  const spoiled = (change: (copy: Inputs) => void) => {
    const copy = reviewed();
    change(copy);
    return problems(copy).join("\n");
  };
  // One case of one number rule without its review.
  assert.match(spoiled((copy) => delete copy.cases.find((c) => c.rules.includes("add-number"))!.review), /scalar\.number is open, and its rule add-number/);
  assert.match(spoiled((copy) => (copy.qualification.evidence.runs[1]!.failed = 1)), /scalar\.bool is open.*failures in npm run test:unit/);
  // A changed definition: its digest, and then the one that the evidence is about.
  const changed = (copy: Inputs) => (copy.rules.find((rule) => rule.id === "add")!.viper = "({1} + {0})");
  assert.match(spoiled(changed), /add: rules\.json has the digest/);
  assert.match(spoiled((copy) => {
    changed(copy);
    const rule = copy.rules.find((one) => one.id === "add")!;
    rule.digest = ruleDigest(rule);
  }), /add: digest is.*\n.*scalar\.bigint is open, and its rule add is not qualified/s);
  assert.match(spoiled((copy) => (copy.cases.find((c) => c.id === "true-number-square")!.group = "open")), /multiply-number: true-number-square is not a true case/);
  assert.match(spoiled((copy) => (copy.test262.folders = copy.test262.folders.filter((f) => !f.endsWith("modulus")))), /remainder.*not assessed/);
});
