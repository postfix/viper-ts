// What semantics/qualification.json has to say, computed from the rules, the corpus and the tests.
// Its test compares the file with this; tests/qualify.ts writes it.
import { readFileSync } from "node:fs";
import { sha256 } from "../../../src/hash.ts";
import { stableStringify } from "../../../src/json.ts";
import type { Rule } from "../../../src/lower/lower.ts";

export const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url));
const json = (path: string) => JSON.parse(read(path).toString());

export interface Case { id: string; group: string; rules: string[]; review?: object }
export interface Run { command: string; tests: number; passed: number; failed: number; skipped: number }
export interface Reference { file: string; test: string }
export interface Entry {
  id: string; digest: string; qualified: boolean; missing: string[];
  validProof: string[]; falseClaim: string[];
  differential: Reference[]; adversarial: Reference[]; unsupportedNeighbor: Reference[];
  test262: { folders: string[]; files: string[] };
}
export interface Qualification {
  schemaVersion: 1; ecmascriptEdition: string; test262Commit: string;
  capabilities: { id: string; gate: "open" | "closed" }[];
  evidence: {
    commit: string; toolchain: Record<string, unknown>; runs: Run[];
    corpus: { cases: number; byMark: Record<string, number>; byStatus: Record<string, number>; byOrigin: Record<string, number> };
  };
  rules: Entry[];
}
export interface Inputs {
  rules: Rule[];
  cases: Case[];
  test262: { folders: string[]; files: { file: string; cases?: string[] }[] };
  qualification: Qualification;
}

export const inputs = (): Inputs => ({
  rules: json("semantics/rules.json").rules,
  cases: json("corpus/manifest.json").cases,
  test262: json("corpus/test262.json"),
  qualification: json("semantics/qualification.json"),
});

export const REQUIRED_RUNS = ["npm run build", "npm run test:unit", "npm run test:backend", "npm run test:corpus", "npm run test:replay"];

/** The rule without its links to cases, and the Viper text that its forms call. */
export function ruleDigest({ id, capability, syntax, ecmascript, signatures, viper, helper }: Rule): string {
  const prelude = capability === "scalar.number" ? "number.vpr" : helper === null ? null : "bigint.vpr";
  const definition = { id, capability, syntax, ecmascript, signatures, viper, helper, prelude: prelude && sha256(read(`semantics/${prelude}`)) };
  return sha256(Buffer.from(stableStringify(definition)));
}

// The folders of Test262 that are about a rule, below test/language/. `-number` rules share them.
const FOLDERS: Record<string, string[]> = {
  "literal-bigint": ["literals/bigint"], "literal-boolean": ["literals/boolean"], "literal-number": ["literals/numeric", "types/number"],
  not: ["expressions/logical-not"], and: ["expressions/logical-and"], or: ["expressions/logical-or"],
  conditional: ["expressions/conditional"], negate: ["expressions/unary-minus"], add: ["expressions/addition"],
  subtract: ["expressions/subtraction"], multiply: ["expressions/multiplication"], divide: ["expressions/division"],
  remainder: ["expressions/modulus"], less: ["expressions/less-than"], "less-equal": ["expressions/less-than-or-equal"],
  greater: ["expressions/greater-than"], "greater-equal": ["expressions/greater-than-or-equal"],
  equal: ["expressions/strict-equals"], "not-equal": ["expressions/strict-does-not-equals"],
  declare: ["statements/const", "statements/let"], assign: ["expressions/assignment"],
  block: ["statements/block", "block-scope"], if: ["statements/if"], return: ["statements/return"],
};

function references(rule: Rule) {
  const at = (file: string, test: string): Reference => ({ file: `tests/${file}`, test });
  const neighbor = [at("unit/subset.test.ts", `${rule.id}-neighbor`)];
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
  return {
    differential: [at("backend/rule-values.test.ts", "Silicon proves what Node computes, for every rule")],
    adversarial: [at("backend/rule-values.test.ts", "Silicon rejects a wrong rule in the place of each rule")],
    unsupportedNeighbor: neighbor,
  };
}

/** The entry of one rule, as the rules, the corpus and the recorded runs have it now. */
export function entryOf(rule: Rule, { cases, test262, qualification }: Inputs): Entry {
  const folders = (FOLDERS[rule.id] ?? FOLDERS[rule.id.replace(/-number$/, "")]!).map((folder) => `test/language/${folder}`);
  const uses = cases.filter((one) => one.rules.includes(rule.id));
  const used = new Set(uses.map((one) => one.id));
  const files = test262.files.filter(({ file, cases }) =>
    folders.some((folder) => file.startsWith(`${folder}/`)) && cases?.some((id) => used.has(id))).map(({ file }) => file);
  const { differential, adversarial, unsupportedNeighbor } = references(rule);
  if (files.length > 0) differential.push({ file: "tests/unit/test262.test.ts", test: "every Test262 case says in Node what its contract claims" });

  const missing: string[] = [];
  const unreviewed = uses.filter((one) => one.review === undefined).length;
  if (unreviewed > 0) missing.push(`no independent review of ${unreviewed} of the ${uses.length} cases that use the rule`);
  for (const folder of folders) {
    if (!test262.folders.some((known) => known === folder || known.startsWith(`${folder}/`))) missing.push(`Test262 folder not assessed: ${folder}`);
  }
  for (const command of REQUIRED_RUNS) {
    const run = qualification.evidence.runs.find((one) => one.command === command);
    if (run === undefined) missing.push(`no recorded run of ${command}`);
    else if (run.failed > 0) missing.push(`${run.failed} failures in ${command}`);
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
