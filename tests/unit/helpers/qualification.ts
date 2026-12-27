// What semantics/qualification.json has to say, computed from the rules, the corpus and the tests.
// Its test compares the file with this; tests/qualify.ts and tests/record.ts write it.
import { readFileSync, writeFileSync } from "node:fs";
import { sha256 } from "../../../src/hash.ts";
import { stableStringify } from "../../../src/json.ts";
import type { Rule } from "../../../src/lower/lower.ts";
import { counts, type CorpusCase } from "../../corpus/harness.ts";
import { reviewHash, testedHash, treeHashes } from "./content.ts";

export const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url));
const json = (path: string) => JSON.parse(read(path).toString());

export type Case = CorpusCase;
export interface Run { command: string; tests: number; passed: number; failed: number; skipped: number; skippedTests: string[] }
export interface Reference { file: string; test: string }
export interface Entry {
  id: string; digest: string; qualified: boolean; missing: string[];
  validProof: string[]; falseClaim: string[];
  differential: Reference[]; adversarial: Reference[]; unsupportedNeighbor: Reference[];
  test262: { folders: string[]; files: string[] };
}
export interface Corpus { cases: number; byMark: Record<string, number>; byStatus: Record<string, number>; byOrigin: Record<string, number> }
export interface Qualification {
  schemaVersion: 1; ecmascriptEdition: string; test262Commit: string;
  capabilities: { id: string; gate: "open" | "closed" }[];
  evidence: {
    commit: string; tested: string; toolchain: Record<string, unknown>; runs: Run[]; linked: Reference[];
    corpus: Corpus & { allowed: Record<string, string> };
  };
  rules: Entry[];
}
export interface Inputs {
  rules: Rule[];
  cases: Case[];
  test262: { folders: string[]; files: { file: string; cases?: string[] }[] };
  files: Record<string, string>;
  qualification: Qualification;
}

export const inputs = (): Inputs => ({
  rules: json("semantics/rules.json").rules,
  cases: json("corpus/manifest.json").cases,
  test262: json("corpus/test262.json"),
  files: treeHashes(),
  qualification: json("semantics/qualification.json"),
});

export const REQUIRED_RUNS = ["npm run build", "npm run test:unit", "npm run test:backend", "npm run test:corpus", "npm run test:replay"];

// The Viper files that hold the text behind the forms of a capability. All rules of these have their files, also a
// rule without a helper: its form is a call of a domain function of them.
const PRELUDES: Partial<Record<string, string[]>> = {
  "scalar.number": ["number.vpr"], "scalar.tagged": ["tagged.vpr"], "scalar.string": ["string.vpr"],
  "scalar.math": ["number.vpr", "math.vpr"], "scalar.number-bits": ["number.vpr", "bits.vpr"],
  "scalar.number-shift": ["number.vpr", "bits.vpr"], "scalar.number-remainder": ["number.vpr", "remainder.vpr"],
  "heap.array": ["number.vpr", "string.vpr", "length.vpr", "math.vpr", "array.vpr", "index.vpr", "element.vpr"],
  "heap.array.tagged": ["number.vpr", "string.vpr", "length.vpr", "math.vpr", "array.vpr", "index.vpr", "element.vpr", "element-tagged.vpr", "tagged.vpr"],
  "heap.array.record": ["number.vpr", "string.vpr", "length.vpr", "math.vpr", "array.vpr", "index.vpr", "element.vpr", "element-tagged.vpr", "element-record.vpr", "tagged.vpr"],
  "contract.quantifier": ["quantifier.vpr"],
};
// For these capabilities only a rule with a helper calls something of a file.
const HELPER_FILES: Partial<Record<string, string>> = {
  "scalar.bigint": "bigint.vpr", "scalar.bigint-bits": "bigint-shift.vpr", "scalar.bigint-power": "power.vpr",
};

export function preludeFiles({ id, capability, helper }: Rule): string[] {
  // The length is a number too.
  const own = id === "length-string" ? ["string.vpr", "length.vpr"] : PRELUDES[capability];
  const files = own ?? (capability === "scalar.builtins" && helper !== null ? ["number.vpr", "builtins.vpr"]
    : helper === null ? [] : [HELPER_FILES[capability]].filter((file) => file !== undefined));
  if (helper !== null && !files.some((file) => read(`semantics/${file}`).toString().includes(`function ${helper}(`))) {
    throw new Error(`no file is named that holds ${helper} of ${id} (${capability})`);
  }
  return files;
}

/** The rule without its links to cases, and the Viper text that its forms call. */
export function ruleDigest(rule: Rule): string {
  const { id, capability, syntax, ecmascript, signatures, viper, helper } = rule;
  const files = preludeFiles(rule);
  const prelude = files.length === 0 ? null : sha256(Buffer.concat(files.map((file) => read(`semantics/${file}`))));
  const definition = { id, capability, syntax, ecmascript, signatures, viper, helper, prelude };
  return sha256(Buffer.from(stableStringify(definition)));
}

// The folders of Test262 that are about a rule, below test/language/. A rule of another representation shares
// those of the bare ID.
const FOLDERS: Record<string, string[]> = {
  "function-value": ["module-code", "expressions/arrow-function"], "default-import": ["module-code"],
  "bit-and": ["expressions/bitwise-and"], "bit-or": ["expressions/bitwise-or"], "bit-xor": ["expressions/bitwise-xor"],
  "bit-not": ["expressions/bitwise-not"], "shift-left": ["expressions/left-shift"], "shift-right": ["expressions/right-shift"],
  "shift-right-unsigned": ["expressions/unsigned-right-shift"],
  "bit-and-assign": ["expressions/compound-assignment"], "bit-or-assign": ["expressions/compound-assignment"],
  "bit-xor-assign": ["expressions/compound-assignment"], "shift-left-assign": ["expressions/compound-assignment"],
  "shift-right-assign": ["expressions/compound-assignment"], "shift-right-unsigned-assign": ["expressions/compound-assignment"],
  "bit-and-mask": ["expressions/bitwise-and"], "bit-and-mask-assign": ["expressions/compound-assignment"],
  "power": ["expressions/exponentiation"],
  "power-assign": ["expressions/exponentiation", "expressions/compound-assignment"],
  "global-nan": ["built-ins/NaN"], "global-infinity": ["built-ins/Infinity"],
  "number-is-nan": ["built-ins/Number/isNaN"], "number-is-finite": ["built-ins/Number/isFinite"],
  "number-is-integer": ["built-ins/Number/isInteger"], "number-is-safe-integer": ["built-ins/Number/isSafeInteger"],
  "number-max-safe-integer": ["built-ins/Number"],
  "object-is-bigint": ["built-ins/Object/is"], "object-is-boolean": ["built-ins/Object/is"],
  "object-is-number": ["built-ins/Object/is"], "object-is-record": ["built-ins/Object/is"],
  "object-is-string": ["built-ins/Object/is"], "object-is-tagged": ["built-ins/Object/is"],
  "array-length": ["built-ins/Array/length", "expressions/array", "expressions/property-accessors"],
  "equal-array": ["expressions/array", "expressions/strict-equals", "types/reference"],
  "not-equal-array": ["expressions/array", "expressions/strict-does-not-equals", "types/reference"],
  "conditional-array": ["expressions/array", "expressions/conditional"],
  "declare-array": ["expressions/array", "statements/const", "statements/let"],
  "assign-array": ["expressions/array", "expressions/assignment"],
  "tagged-array-domain": ["expressions/array", "expressions/property-accessors"],
  "record-array-domain": ["expressions/array", "expressions/property-accessors"],
  "read-element": ["expressions/array", "expressions/property-accessors"],
  "write-element": ["expressions/array", "expressions/assignment", "expressions/property-accessors"],
  "allocate-array": ["expressions/array"], "initial-element": ["expressions/array"],
  "argument-array": ["expressions/array", "expressions/call"],
  forall: [], exists: [],
  "literal-bigint": ["literals/bigint"], "literal-boolean": ["literals/boolean", "types/boolean"], "literal-number": ["literals/numeric", "types/number"],
  not: ["expressions/logical-not", "types/boolean"], and: ["expressions/logical-and"], or: ["expressions/logical-or"],
  conditional: ["expressions/conditional"], negate: ["expressions/unary-minus"], add: ["expressions/addition"],
  subtract: ["expressions/subtraction"], multiply: ["expressions/multiplication"], divide: ["expressions/division"],
  remainder: ["expressions/modulus"], less: ["expressions/less-than"], "less-equal": ["expressions/less-than-or-equal"],
  greater: ["expressions/greater-than"], "greater-equal": ["expressions/greater-than-or-equal"],
  equal: ["expressions/strict-equals"], "not-equal": ["expressions/strict-does-not-equals"],
  declare: ["statements/const", "statements/let"], assign: ["expressions/assignment"],
  block: ["statements/block", "block-scope"], if: ["statements/if"], return: ["statements/return", "block-scope/return-from"],
  "read-field": ["expressions/property-accessors", "types/reference"], "write-field": ["expressions/assignment"],
  "allocate-record": ["expressions/object", "types/object"], "initial-field": ["expressions/object"], argument: ["expressions/call"],
  while: ["statements/while"], for: ["statements/for"], call: ["expressions/call", "statements/function"],
  "import-function": ["module-code"],
  increment: ["expressions/postfix-increment", "expressions/prefix-increment"],
  decrement: ["expressions/postfix-decrement", "expressions/prefix-decrement"],
  "add-assign": ["expressions/compound-assignment"], "subtract-assign": ["expressions/compound-assignment"],
  "multiply-assign": ["expressions/compound-assignment"], "divide-assign": ["expressions/compound-assignment"],
  "remainder-assign": ["expressions/compound-assignment"],
  "and-assign": ["expressions/logical-assignment"], "or-assign": ["expressions/logical-assignment"],
  "literal-string": ["literals/string", "types/string"], "literal-null": ["literals/null", "types/null"],
  "literal-undefined": ["types/undefined"], "wrap-tagged": ["types/null", "types/undefined"],
  // A value is narrowed by === and !==.
  narrow: ["expressions/strict-equals", "expressions/strict-does-not-equals"],
  "length-string": ["types/string"],
  "constant-bigint": ["statements/const"],
  "constant-boolean": ["statements/const"],
  "constant-number": ["statements/const"],
  "constant-string": ["statements/const"],
  "constant-null": ["statements/const"],
  "constant-undefined": ["statements/const"],
  "math-abs": ["built-ins/Math/abs"],
  "math-sqrt": ["built-ins/Math/sqrt"],
  "math-floor": ["built-ins/Math/floor"],
  "math-ceil": ["built-ins/Math/ceil"],
  "math-trunc": ["built-ins/Math/trunc"],
  "math-round": ["built-ins/Math/round"],
  "math-sign": ["built-ins/Math/sign"],
  "math-max": ["built-ins/Math/max"],
  "math-min": ["built-ins/Math/min"],
  "math-constant": ["built-ins/Math/E", "built-ins/Math/LN10", "built-ins/Math/LN2", "built-ins/Math/LOG10E", "built-ins/Math/LOG2E", "built-ins/Math/PI", "built-ins/Math/SQRT1_2", "built-ins/Math/SQRT2"],
  // The type of the result is that of what the function returns.
  "inferred-result": ["statements/return"],
};

const TEST262_FILES: Partial<Record<string, string[]>> = {
  "number-max-safe-integer": ["test/built-ins/Number/MAX_SAFE_INTEGER.js"],
};

// The faults of control-faults.test.ts that each rule of loops and calls is linked to (M4 design "Rule coverage").
// Passing an argument of each type.
const ARGUMENT_FAULTS = ["an argument replaced by another of its type proves a false claim"];
const RULES_OF_LOOPS_AND_CALLS: Record<string, string[]> = {
  while: ["the exit of a loop without its ! proves a false claim"],
  for: ["the update of a for left out proves a false claim"],
  call: ["a call without the check of an effect proves a caller", "a field read moved behind a call proves a false claim"],
  "call-boolean": ["a call without the check of an effect proves a caller", "a field read moved behind a call proves a false claim"],
  "call-number": ["a call without the check of an effect proves a caller", "a field read moved behind a call proves a false claim"],
  argument: ARGUMENT_FAULTS, "argument-boolean": ARGUMENT_FAULTS, "argument-number": ARGUMENT_FAULTS, "argument-record": ARGUMENT_FAULTS,
  "import-function": ["a call bound to a function of the same name in another file proves a false claim"],
};

// The rules of strings and tagged values: the test that proves what JavaScript gives, for each one.
const FAULTS_OF_NEW_TYPES = ["backend/string-faults.test.ts", "a wrong form of each rule of strings and tagged values"] as const;
const PARAMETERS = ["backend/string-values.test.ts", "parameters, fields, choices, assignments and old"] as const;
const LITERALS = ["backend/string-values.test.ts", "=== and !== of literals"] as const;
const CONCATENATION = ["backend/string-concat.test.ts", "what JavaScript gives for a concatenation is proved"] as const;
const TAGS = ["backend/tagged-values.test.ts", "assignments and choices keep the tag"] as const;
const EQUAL_TAGS = ["backend/tagged-values.test.ts", "equality of two tagged numbers is that of JavaScript"] as const;
const FIELDS = ["backend/nullable-fields.test.ts", "what JavaScript does with a nullable field is proved"] as const;
const STRING_CALLS = ["backend/string-values.test.ts", "a string that a call passes and returns is the one of Node"] as const;
const STRING_RECORDS = ["backend/string-values.test.ts", "a new record holds the strings of Node"] as const;
const TAGGED_CALLS = ["backend/tagged-values.test.ts", "a tagged value that a call passes and returns is the one of Node"] as const;
const UNDEFINED = ["backend/tagged-values.test.ts", "undefined as a value is the one of Node"] as const;
// The rules of Math: the value of Node, and a translation of each that Silicon refutes.
const MATH_VALUES = ["backend/math.test.ts", "every function and constant of Math has the value of Node"] as const;
const MATH_FAULTS: Record<string, string> = {
  "math-abs-number": "a negation for abs", "math-sqrt-number": "a square root that rounds toward zero",
  "math-floor-number": "floor toward plus infinity", "math-ceil-number": "ceil toward minus infinity",
  "math-trunc-number": "floor for trunc", "math-round-number": "round as floor of x + 0.5",
  "math-sign-number": "a sign that loses minus zero", "math-max-number": "max of the solver",
  "math-min-number": "min of the solver", "math-constant-number": "another PI",
};
const INFERRED_VALUES = ["backend/inferred-result-values.test.ts", "a result of an inferred type is the one of Node"] as const;
const INFERRED_FAULTS = ["backend/inferred-result-values.test.ts", "a wrong result of an inferred type is rejected"] as const;
const CONSTANT_VALUES = ["backend/constant-values.test.ts", "a constant of each type has the value of Node"] as const;
const CONSTANT_FAULTS = ["backend/constant-values.test.ts", "another value of a constant is rejected"] as const;
const VALUES_OF_NEW_TYPES: Record<string, readonly [string, string]> = {
  "literal-string": LITERALS, "equal-string": LITERALS, "not-equal-string": LITERALS,
  "conditional-string": PARAMETERS, "declare-string": PARAMETERS, "assign-string": PARAMETERS, "return-string": PARAMETERS,
  "read-field-string": PARAMETERS, "write-field-string": PARAMETERS,
  "call-string": STRING_CALLS, "argument-string": STRING_CALLS, "initial-field-string": STRING_RECORDS,
  "call-tagged": TAGGED_CALLS, "argument-tagged": TAGGED_CALLS, "literal-undefined": UNDEFINED,
  "length-string": ["backend/string-length.test.ts", "comparisons of the length of a literal"],
  "add-string": CONCATENATION, "add-assign-string": CONCATENATION,
  "literal-null": ["backend/tagged-values.test.ts", "a literal union with null is one of its values"],
  "equal-tagged": EQUAL_TAGS, "not-equal-tagged": EQUAL_TAGS,
  "conditional-tagged": TAGS, "declare-tagged": TAGS, "assign-tagged": TAGS, "wrap-tagged": TAGS,
  "return-tagged": ["backend/tagged-values.test.ts", "the identity on number | null"],
  narrow: ["backend/tagged-values.test.ts", "a narrowed value in the body and in clauses"],
  "read-field-tagged": FIELDS, "write-field-tagged": FIELDS, "initial-field-tagged": FIELDS,
};

export function references(rule: Rule) {
  const at = (file: string, test: string): Reference => ({ file: `tests/${file}`, test });
  const neighbor = [at("unit/subset.test.ts", `${rule.id}-neighbor`)];
  if (rule.capability === "function.value") {
    const test = at("backend/control-faults.test.ts", rule.id === "default-import"
      ? "a default import is the function proved at its call site"
      : "an exported function value is the function proved at its call site");
    return { differential: [test], adversarial: [test], unsupportedNeighbor: neighbor };
  }
  if (["scalar.number-bits", "scalar.number-shift", "scalar.number-remainder"].includes(rule.capability)) {
    const operator = rule.id.replace("-assign-", "-");
    const test = at("backend/operator-values.test.ts", `${operator}: Node's value is proved, and a wrong value and a wrong rule are rejected`);
    return { differential: [test], adversarial: [test], unsupportedNeighbor: neighbor };
  }
  if (rule.capability === "scalar.bigint-bits") {
    const values = at("backend/operators-bigint.test.ts", "Silicon proves what Node computes for each form on bigint, and rejects the next value");
    const changed = at("backend/operators-bigint.test.ts", "each bigint bit and shift rule rejects a wrong emitted translation");
    return { differential: [values, changed], adversarial: [changed], unsupportedNeighbor: neighbor };
  }
  if (rule.capability === "scalar.bigint-power") {
    const test = at("backend/operators-power.test.ts", "Node bigint power and power assignment reject a changed square translation");
    return { differential: [test], adversarial: [test], unsupportedNeighbor: neighbor };
  }
  if (rule.capability === "scalar.builtins") {
    const values = at("backend/builtins.test.ts", "every built-in of Number and Object has the value of Node, and not another");
    const changed = at("backend/builtins.test.ts", "Node built-in values reject changed identity and constant translations");
    const faults: Record<string, string> = {
      "number-is-nan": "isNaN as the test of infinity", "number-is-finite": "isFinite that takes NaN",
      "number-is-integer": "isInteger without isFinite", "number-is-safe-integer": "a safe integer up to 2 ** 53",
      "object-is-number": "Object.is as the equality of the numbers",
    };
    if (["global-nan", "global-infinity", "number-max-safe-integer", "object-is-bigint", "object-is-boolean", "object-is-record", "object-is-string", "object-is-tagged"].includes(rule.id)) {
      return { differential: [changed], adversarial: [changed], unsupportedNeighbor: neighbor };
    }
    const fault = faults[rule.id];
    const adversarial = fault === undefined ? [] : [at("backend/builtins.test.ts", `Silicon rejects ${fault}`)];
    return { differential: [values], adversarial, unsupportedNeighbor: neighbor };
  }
  if (rule.capability === "heap.array") {
    const exercised = new Set([
      "array-length", "equal-array", "not-equal-array", "conditional-array", "declare-array", "assign-array",
      "read-element", "read-element-boolean", "read-element-number", "read-element-string",
      "write-element", "write-element-boolean", "write-element-number", "write-element-string",
      "allocate-array", "initial-element", "initial-element-boolean", "initial-element-number",
      "initial-element-string", "argument-array",
    ]);
    if (!exercised.has(rule.id)) return { differential: [], adversarial: [], unsupportedNeighbor: neighbor };
    const changed = at("backend/arrays.test.ts", "array rules match Node and Silicon rejects each wrong emitted translation");
    return { differential: [changed], adversarial: [changed], unsupportedNeighbor: neighbor };
  }
  if (rule.capability === "heap.array.tagged") {
    const proof = at("backend/arrays.test.ts", "tagged array rules agree with Node and reject a wrong element translation");
    return {
      differential: [proof], adversarial: [proof],
      unsupportedNeighbor: [at("unit/arrays.test.ts", "literal-union arrays retain their domain and refuse incompatible array views")],
    };
  }
  if (rule.capability === "heap.array.record") {
    const proof = at("backend/record-arrays.test.ts", "record-array reads, writes and literals agree with Node and reject changed references");
    return {
      differential: [proof], adversarial: [proof],
      unsupportedNeighbor: [at("unit/record-array-property.test.ts", "record arrays with overlapping values require one modeled field representation")],
    };
  }
  if (rule.capability === "contract.quantifier") {
    return {
      differential: [at("corpus/quantifier-node.test.ts", "Node agrees with forall and exists clauses on dense bigint arrays of lengths zero through three")],
      adversarial: [
        at("backend/quantifiers.test.ts", "wrong quantifier translations reject the contract they change"),
        at("unit/quantifiers.test.ts", "the form has a name, two bounds and a condition"),
      ],
      unsupportedNeighbor: [
        at("unit/quantifiers.test.ts", "a quantifier stands only where a clause reads as it is proved"),
      ],
    };
  }
  const math = MATH_FAULTS[rule.id];
  if (math !== undefined) return { differential: [at(...MATH_VALUES)], // The test is named after the fault: `Silicon rejects <fault>`.
    adversarial: [at("backend/math.test.ts", math)], unsupportedNeighbor: neighbor };
  if (rule.id.startsWith("inferred-result-")) return { differential: [at(...INFERRED_VALUES)], adversarial: [at(...INFERRED_FAULTS)], unsupportedNeighbor: neighbor };
  if (rule.id.startsWith("constant-")) return { differential: [at(...CONSTANT_VALUES)], adversarial: [at(...CONSTANT_FAULTS)], unsupportedNeighbor: neighbor };
  const values = VALUES_OF_NEW_TYPES[rule.id];
  if (values !== undefined) return { differential: [at(...values)], adversarial: [at(...FAULTS_OF_NEW_TYPES)], unsupportedNeighbor: neighbor };
  const fault = RULES_OF_LOOPS_AND_CALLS[rule.id];
  if (fault !== undefined) {
    return {
      differential: [at("backend/control-values.test.ts", `Node's result is proved and a wrong one rejected, for ${rule.id}`)],
      adversarial: fault.map((test) => at("backend/control-faults.test.ts", test)),
      unsupportedNeighbor: neighbor,
    };
  }
  if (rule.signatures.length === 0) {
    return {
      differential: [at("backend/statement-values.test.ts", "Silicon proves what Node computes, for every statement rule on")],
      adversarial: [at("backend/statement-values.test.ts", "Silicon rejects a result of every rule")],
      unsupportedNeighbor: neighbor,
    };
  }
  if (rule.capability === "scalar.number") {
    const literal = rule.id === "literal-number";
    return {
      differential: [
        at("backend/number-values.test.ts", "on constants: Node's value is proved and a wrong one rejected"),
        at("backend/number-values.test.ts", literal ? "each form of literal has Node" : "every number rule on parameters: Node"),
      ],
      adversarial: [at("backend/number-values.test.ts", "Silicon rejects a wrong rule in the place of")],
      unsupportedNeighbor: neighbor,
    };
  }
  // The read of a number field has its values and its wrong rule with the other tests of number.
  const field = at("backend/number-values.test.ts", "read-field has the value of its number field, and not that of another");
  if (rule.id === "read-field-number") return { differential: [field], adversarial: [field], unsupportedNeighbor: neighbor };
  return {
    differential: [at("backend/rule-values.test.ts", "Silicon proves what Node computes, for every rule")],
    adversarial: [at("backend/rule-values.test.ts", "Silicon rejects a wrong rule in the place of each rule")],
    unsupportedNeighbor: neighbor,
  };
}

/** Every test that a rule is linked to, once. */
export function linkedOf(rules: Rule[]): Reference[] {
  const all = rules.flatMap((rule) => Object.values(references(rule)).flat());
  all.push({ file: "tests/unit/test262.test.ts", test: "every Test262 case says in Node what its contract claims" });
  return [...new Map(all.map((one) => [`${one.file} ${one.test}`, one])).values()];
}

/** The linked tests that ran and passed. A neighbor test has one name; another link names a part. */
export function passedLinks(links: Reference[], passed: Reference[], skipped: string[]): Reference[] {
  return links.filter(({ file, test }) => {
    const names = (name: string) => (test.endsWith("-neighbor") ? name === test : name.includes(test));
    return passed.some((one) => one.file === file && names(one.test)) && !skipped.some(names);
  });
}

/** The counts that runs of these cases have to give. `ended` has the status of the cases that may vary. */
export function expectedCorpus(cases: Case[], ended: Record<string, string>): Corpus {
  const actual = new Map(cases.map((one) => [one.id, ended[one.id] ?? one.expected.status]));
  return counts(cases, actual);
}

// The tests that may skip: each needs a container engine or a system setting that not every computer has.
export const PERMITTED_SKIPS = [
  "Docker passes on no proxy of ~/.docker/config.json",
  "Podman's own limit does not take the time of a late start from the program",
  "a module that stops the limit inside does not outlive the limit outside",
].map((test) => `replay container ${test}`);

/** Why the recorded runs are no evidence about the present content. */
function evidenceGaps({ cases, files, qualification: { evidence } }: Inputs): string[] {
  const gaps: string[] = [];
  if (evidence.tested !== testedHash(files, cases)) gaps.push("the recorded runs tested other content than the present");
  for (const command of REQUIRED_RUNS) {
    const run = evidence.runs.find((one) => one.command === command);
    if (run === undefined) {
      gaps.push(`no recorded run of ${command}`);
      continue;
    }
    const { tests, passed, failed, skipped, skippedTests } = run;
    if (failed > 0) gaps.push(`${failed} failures in ${command}`);
    if (command !== "npm run build" && tests === 0) gaps.push(`no tests in ${command}`);
    if (passed + failed + skipped !== tests) gaps.push(`the counts of ${command} do not add up`);
    if (skippedTests.length !== skipped) gaps.push(`the skipped tests of ${command} are not named`);
    for (const name of skippedTests) if (!PERMITTED_SKIPS.includes(name)) gaps.push(`skipped in ${command}: ${name}`);
  }
  for (const [id, status] of Object.entries(evidence.corpus.allowed)) {
    if (!cases.find((one) => one.id === id)?.allowed?.includes(status)) gaps.push(`${id} may not end as ${status}`);
  }
  const expected = expectedCorpus(cases, evidence.corpus.allowed);
  for (const key of Object.keys(expected) as (keyof Corpus)[]) {
    if (stableStringify(evidence.corpus[key]) !== stableStringify(expected[key])) gaps.push(`${key} is not what the corpus expects`);
  }
  return gaps;
}

/**
 * The entries of these rules, as the rules, the corpus and the recorded runs have it now. The gaps of the runs
 * and the cases without review are the same for every rule and each takes the hashes of all files, so they are
 * computed once for each call. Nothing is kept from one call to the next.
 */
export function entriesOf(found: Inputs, rules: Rule[] = found.rules): Entry[] {
  const gaps = evidenceGaps(found);
  const unreviewed = new Set(found.cases.filter((one) => one.review?.sha256 !== reviewHash(one, found.files)));
  return rules.map((rule) => entryWith(rule, found, gaps, unreviewed));
}

/** The entry of one rule. For several rules, entriesOf does the work that they share once. */
export const entryOf = (rule: Rule, found: Inputs): Entry => entriesOf(found, [rule])[0]!;

function entryWith(rule: Rule, { cases, test262, qualification }: Inputs, gaps: string[], unreviewed: ReadonlySet<Case>): Entry {
  const folders = (FOLDERS[rule.id] ?? FOLDERS[rule.id.replace(/-(bigint|boolean|number|record|string|tagged)$/, "")]!).map((folder) =>
    folder.startsWith("built-ins/") ? `test/${folder}` : `test/language/${folder}`);
  const uses = cases.filter((one) => one.rules.includes(rule.id));
  const used = new Set(uses.map((one) => one.id));
  const exactFiles = TEST262_FILES[rule.id];
  const files = test262.files.filter(({ file, cases }) =>
    (exactFiles === undefined ? folders.some((folder) => file.startsWith(`${folder}/`)) : exactFiles.includes(file))
      && cases?.some((id) => used.has(id))).map(({ file }) => file);
  const { differential, adversarial, unsupportedNeighbor } = references(rule);
  if (files.length > 0) differential.push({ file: "tests/unit/test262.test.ts", test: "every Test262 case says in Node what its contract claims" });

  const missing: string[] = [];
  const open = uses.filter((one) => unreviewed.has(one)).length;
  if (open > 0) missing.push(`no independent review of ${open} of the ${uses.length} cases that use the rule`);
  if (exactFiles === undefined) for (const folder of folders) {
    if (!test262.folders.some((known) => known === folder || known.startsWith(`${folder}/`))) missing.push(`Test262 folder not assessed: ${folder}`);
  }
  for (const file of exactFiles ?? []) {
    if (!files.includes(file)) missing.push(`Test262 file not assessed: ${file}`);
  }
  if (differential.length === 0) missing.push("no differential test is linked");
  if (adversarial.length === 0) missing.push("no adversarial test is linked");
  if (unsupportedNeighbor.length === 0) missing.push("no unsupported-neighbor test is linked");
  missing.push(...gaps);
  for (const { file, test } of [...differential, ...adversarial, ...unsupportedNeighbor]) {
    if (!qualification.evidence.linked.some((one) => one.file === file && one.test === test)) missing.push(`no passing test "${test}" in ${file}`);
  }
  return {
    id: rule.id,
    digest: ruleDigest(rule),
    qualified: missing.length === 0,
    missing,
    validProof: rule.cases.true,
    falseClaim: rule.cases.false,
    differential,
    adversarial,
    unsupportedNeighbor,
    test262: { folders, files },
  };
}

/** Writes semantics/qualification.json with the rule entries of the present content. */
export function writeQualification(found: Inputs): void {
  const rules = entriesOf(found);
  // One line for each rule, so that a change shows which rules it touched.
  const { rules: _, ...head } = found.qualification;
  const text = `${JSON.stringify(head, null, 1).slice(0, -2)},\n "rules": [\n${rules.map((rule) => JSON.stringify(rule)).join(",\n")}\n ]\n}\n`;
  writeFileSync(new URL("../../../semantics/qualification.json", import.meta.url), text);
  for (const { id, missing } of rules) if (missing.length > 0) console.log(`${id}: ${missing.join("; ")}`);
  console.log(`${rules.filter((rule) => rule.qualified).length} of ${rules.length} rules qualified`);
}
