// What semantics/traceability.json has to say about the spec, the rules, the corpus and the tests.
// Its test checks the file with this; tests/record.ts takes the linked tests from it.
import { existsSync, readFileSync } from "node:fs";
import { loadSchema, parseJson } from "../../../src/json.ts";
import type { Reference } from "./qualification.ts";

export interface Requirement {
  id: string; rules: string[]; cases: string[]; tests: Reference[];
  /** The demands of the requirement that no linked test shows, built or not. */
  open?: string;
}
/** A demand of the spec that has no requirement ID. */
export interface Sentence { sentence: string; tests: Reference[]; open?: string }
export interface Traceability { schemaVersion: 1; requirements: Requirement[]; sentences: Sentence[] }
export interface Inputs {
  traceability: Traceability;
  spec: string;
  /** The M1 design, which has the table of what is not built as the spec says. */
  design: string;
  rules: string[];
  cases: { id: string; rules: string[] }[];
}

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root));
const json = (path: string) => JSON.parse(read(path).toString());

export const readTraceability = (): Traceability =>
  parseJson<Traceability>(read("semantics/traceability.json"), { maxBytes: 1 << 20, validate: loadSchema("traceability") });

export const inputs = (): Inputs => ({
  traceability: readTraceability(),
  spec: read("doc/SPEC-DRAFT.md").toString(),
  design: read("doc/viper-ts-design.md").toString(),
  rules: json("semantics/rules.json").rules.map((rule: { id: string }) => rule.id),
  cases: json("corpus/manifest.json").cases,
});

// The first argument of a call that makes a test. `slow` and `fault` are helpers of two test files.
const CALL = /(?<![.\w])(?:t\.test|test|slow|fault)\(\s*(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`)/g;
const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether the text of a test file has a test with this whole name. In a generated name, each inserted value
 * has to be a rule, a number, or a string or key of the file. Only a run shows that the test exists:
 * tests/record.ts asks for that.
 */
export function testNameExists(source: string, rules: string[], name: string): boolean {
  const written = (value: string) =>
    rules.includes(value) || /^\d*$/.test(value) ||
    new RegExp(`(['"])${literally(value)}\\1`).test(source) ||
    new RegExp(`[{,]\\s*${literally(value)}\\s*:|^\\s*${literally(value)}\\s*:`, "m").test(source);
  // This generated suite uses simple identifier or quoted keys in the SYNTAX object.
  const syntaxStart = source.indexOf("const SYNTAX: Record<string, string> = {");
  const syntaxEnd = source.indexOf("\n};", syntaxStart);
  const syntaxKeys = new Set([...source.slice(syntaxStart, syntaxEnd).matchAll(/^\s*(?:'([^']*)'|"([^"]*)"|([\w$]+))\s*:/gm)]
    .map(([, single, double, bare]) => single ?? double ?? bare!));
  return [...source.matchAll(CALL)].some(([, single, double, template]) => {
    const text = (single ?? double ?? template!).replace(/\\(['"`\\])/g, "$1");
    if (template === undefined) return text === name;
    const found = new RegExp(`^${text.split(/\$\{[^}]*\}/).map(literally).join("(.*)")}$`).exec(name);
    return found !== null && found.slice(1).every((value) =>
      text === "rejected syntax: ${name}" && syntaxStart !== -1 ? syntaxKeys.has(value) : written(value));
  });
}

/** What is wrong with the file; nothing when each requirement has its entry and each link leads somewhere. */
export function problems({ traceability, spec, design, rules, cases }: Inputs): string[] {
  const invalid = loadSchema("traceability")(traceability);
  if (invalid !== null) return [invalid];
  const found: string[] = [];
  const entries = traceability.requirements;
  const required = [...spec.matchAll(/^(R-[A-Z]+-\d\d)\./gm)].map(([, id]) => id!);
  for (const id of required) if (!entries.some((one) => one.id === id)) found.push(`${id} has no entry`);

  const table = design.split("These parts are not built as the spec says yet")[1]?.split("\n#")[0];
  if (table === undefined) found.push("the design has no table of what is not built");
  const listed = (table?.match(/^\|[^|]*\|/gm) ?? []).flatMap((cell) => cell.match(/R-[A-Z]+-\d\d/g) ?? []);

  const known = new Set(cases.map((one) => one.id));
  const sources = new Map<string, string | null>();
  const source = (file: string) => {
    if (!sources.has(file)) sources.set(file, existsSync(new URL(file, root)) ? read(file).toString() : null);
    return sources.get(file)!;
  };
  const link = (of: string, tests: Reference[]) => {
    for (const { file, test } of tests) {
      const text = source(file);
      if (text === null) found.push(`${of}: no test file ${file}`);
      else if (!testNameExists(text, rules, test)) found.push(`${of}: no test "${test}" in ${file}`);
    }
  };
  for (const [i, { id, tests, open, ...entry }] of entries.entries()) {
    if (!required.includes(id)) found.push(`${id} is no requirement of the spec`);
    if (entries.findIndex((one) => one.id === id) !== i) found.push(`${id} stands twice`);
    if (listed.includes(id) && open === undefined) found.push(`${id}: the design lists it as not built, and it has no open`);
    for (const rule of entry.rules) if (!rules.includes(rule)) found.push(`${id}: no rule ${rule}`);
    for (const one of entry.cases) if (!known.has(one)) found.push(`${id}: no case ${one}`);
    link(id, tests);
  }
  for (const { sentence, tests } of traceability.sentences) {
    if (!spec.includes(sentence)) found.push(`the spec has no sentence "${sentence}"`);
    link(sentence, tests);
  }

  const ruled = new Set(entries.flatMap((one) => one.rules));
  for (const rule of rules) if (!ruled.has(rule)) found.push(`the rule ${rule} is in no entry`);
  const reached = new Set(entries.flatMap((one) => one.cases));
  for (const one of cases) {
    if (!reached.has(one.id) && !one.rules.some((rule) => ruled.has(rule))) found.push(`the case ${one.id} is reached by no entry`);
  }
  return found;
}

/**
 * The links whose test did not run and pass, was skipped, or failed. A link is the whole name of a test; the runner
 * puts the names of its groups in front of it.
 */
export function unpassed(links: Reference[], passed: Reference[], skipped: string[], failed: Reference[] = []): Reference[] {
  return links.filter(({ file, test }) => {
    const is = (name: string) => name === test || name.endsWith(` ${test}`);
    const ran = (runs: Reference[]) => runs.some((one) => one.file === file && is(one.test));
    return skipped.some(is) || ran(failed) || !ran(passed);
  });
}

/** The linked tests owned by one required test suite that did not pass in that suite. */
export function unpassedInRun(
  suite: "unit" | "backend" | "corpus" | "replay",
  links: Reference[],
  passed: Reference[],
  skipped: string[],
  failed: Reference[] = [],
): Reference[] {
  return unpassed(links.filter(({ file }) => file.startsWith(`tests/${suite}/`)), passed, skipped, failed);
}
