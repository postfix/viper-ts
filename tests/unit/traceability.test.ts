// semantics/traceability.json: which rules, corpus cases and tests show each requirement of the spec (§12,
// line 378). Each check of the file has a test with a changed copy of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inputs, problems, unpassed, type Inputs } from "./helpers/traceability.ts";

const changed = (change: (copy: Inputs) => void): string => {
  const copy = inputs();
  change(copy);
  return problems(copy).join("\n");
};
const entry = (copy: Inputs, id: string) => copy.traceability.requirements.find((one) => one.id === id)!;

test("traceability.json names every requirement of the spec, and each of its links leads somewhere", () => {
  assert.deepEqual(problems(inputs()), []);
  assert.equal(inputs().traceability.requirements.length, 26);
});

test("a requirement without an entry, an entry without a requirement and a second entry are found", () => {
  assert.match(changed((copy) => copy.traceability.requirements.shift()), /R-SRC-01 has no entry/);
  assert.match(changed((copy) => (copy.spec += "\nR-SRC-05. New.\n")), /R-SRC-05 has no entry/);
  assert.match(changed((copy) => (entry(copy, "R-SRC-01").id = "R-SRC-09")), /R-SRC-09 is no requirement of the spec/);
  assert.match(changed((copy) => copy.traceability.requirements.push(entry(copy, "R-SRC-01"))), /R-SRC-01 stands twice/);
});

test("a rule that does not exist and a rule that is in no entry are found", () => {
  assert.match(changed((copy) => entry(copy, "R-SRC-01").rules.push("no-such-rule")), /R-SRC-01: no rule no-such-rule/);
  assert.match(changed((copy) => copy.rules.push("new-rule")), /the rule new-rule is in no entry/);
});

test("a case that does not exist and a case that no entry reaches are found", () => {
  assert.match(changed((copy) => entry(copy, "R-SRC-01").cases.push("no-such-case")), /R-SRC-01: no case no-such-case/);
  assert.match(changed((copy) => copy.cases.push({ id: "new-case", rules: [] })), /the case new-case is reached by no entry/);
  // A case with a rule of an entry is reached without its ID.
  assert.equal(changed((copy) => copy.cases.push({ id: "new-case", rules: ["return"] })), "");
});

test("a link to a file or a test name that does not exist is found", () => {
  const link = (file: string, name: string) => changed((copy) => entry(copy, "R-SRC-01").tests.push({ file, test: name }));
  assert.match(link("tests/unit/none.test.ts", "x"), /R-SRC-01: no test file tests\/unit\/none\.test\.ts/);
  assert.match(link("tests/unit/traceability.test.ts", "no test has this name"), /R-SRC-01: no test "no test has this name" in/);
  // Words of a test's name are not the name.
  assert.match(link("tests/unit/hash.test.ts", "sha"), /no test "sha"/);
  assert.match(changed((copy) => (entry(copy, "R-SRC-01").tests = [])), /must NOT have fewer than 1 items/);
});

test("a generated test name is found only for a value that the file or the rules have", () => {
  const link = (name: string) =>
    changed((copy) => entry(copy, "R-SRC-01").tests.push({ file: "tests/unit/subset.test.ts", test: name }));
  assert.equal(link("rejected syntax: export variable"), "");
  assert.equal(link("rejected syntax: for of"), "");
  assert.equal(link("equal-neighbor"), "");
  assert.match(link("rejected syntax: no such form"), /no test/);
  assert.match(link("rejected syntax: string"), /no test/);
  assert.match(link("rejected syntax: call"), /no test/);
  assert.match(link("rejected syntax: for o"), /no test/);
  assert.match(link("no-such-rule-neighbor"), /no test/);
});

test("a requirement that the design lists as not built needs open", () => {
  const row = "|---|---|\n";
  const listed = (copy: Parameters<Parameters<typeof changed>[0]>[0], ids: string) => {
    const at = copy.design.indexOf(row, copy.design.indexOf("These parts are not built as the spec says yet:")) + row.length;
    copy.design = `${copy.design.slice(0, at)}| ${ids}: a part | It is refused. |\n${copy.design.slice(at)}`;
  };
  assert.match(changed((copy) => listed(copy, "R-SEM-03")), /R-SEM-03: the design lists it as not built, and it has no open/);
  assert.match(changed((copy) => listed(copy, "R-SRC-01, R-SEM-03")), /R-SRC-01: the design lists/);
  assert.equal(changed((copy) => {
    listed(copy, "R-SEM-03");
    entry(copy, "R-SEM-03").open = "A part is refused.";
  }), "");
  assert.match(changed((copy) => (copy.design = "no table")), /the design has no table/);
});

test("a sentence that the spec does not have and a link of a sentence that leads nowhere are found", () => {
  assert.match(changed((copy) => (copy.traceability.sentences[0]!.sentence += " Also.")), /the spec has no sentence/);
  assert.match(changed((copy) => (copy.traceability.sentences[0]!.tests[0]!.test = "no test has this name")), /no test "no test has this name"/);
});

test("a link of a requirement counts only when its test ran and passed", () => {
  const links = [
    { file: "tests/a.test.ts", test: "rejected syntax: for" },
    { file: "tests/a.test.ts", test: "there is no network" },
    { file: "tests/a.test.ts", test: "proves" },
    { file: "tests/b.test.ts", test: "proves" },
  ];
  const passed = [
    // Another test, whose name only starts like the link.
    { file: "tests/a.test.ts", test: "rejected syntax: for of" },
    { file: "tests/a.test.ts", test: "replay container there is no network" },
    { file: "tests/a.test.ts", test: "proves" },
  ];
  assert.deepEqual(unpassed(links, passed, []), [links[0], links[3]]);
  assert.deepEqual(unpassed(links, passed, ["replay container there is no network"]), [links[0], links[1], links[3]]);
  // Two tests of a file can have one name, as in two groups.
  const failed = [{ file: "tests/a.test.ts", test: "other group proves" }];
  assert.deepEqual(unpassed(links, passed, [], failed), [links[0], links[2], links[3]]);
});
