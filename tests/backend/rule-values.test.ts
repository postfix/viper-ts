// Every expression rule of semantics/rules.json against Node (design "Verification Plan"). Each case
// is a clause that claims Node's result, and goes the whole way: parser, typed form, Viper, Silicon.
// The signatures with number are in number-values.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

interface Rule { id: string; syntax: string | null; signatures: { operands: string[]; result: string }[] }
const all = JSON.parse(readFileSync(new URL('../../semantics/rules.json', import.meta.url), 'utf8')) as { rules: Rule[] };
const rules = all.rules.map((rule) =>
  ({ ...rule, signatures: rule.signatures.filter((s) => ![...s.operands, s.result].includes('number')) }));

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

const text = (value: bigint | boolean) => (typeof value === 'bigint' ? `${value}n` : `${value}`);
const node = (expression: string): bigint | boolean => new Function(`return (${expression});`)();

const VALUES: Record<string, string[]> = {
  bigint: [-7n, -3n, -1n, 0n, 1n, 2n, 3n, 7n].map(text),
  boolean: ['true', 'false'],
};
// Every way of writing a literal, also values that do not fit a machine word.
const LITERALS: Record<string, string[]> = {
  bigint: ['0n', '1n', '2n', '3n', '7n', '0x1Fn', '0XABn', '0o17n', '0b101n', '1_000_000n', '18446744073709551617n'],
  boolean: ['true', 'false'],
};

const combinations = (operands: string[]): string[][] => operands.reduce<string[][]>(
  (lists, type) => lists.flatMap((list) => VALUES[type]!.map((value) => [...list, value])), [[]]);

const divides = (rule: Rule) => rule.syntax === '/' || rule.syntax === '%';

function write(rule: Rule, operands: string[]): string {
  if (operands.length === 1) return `${rule.syntax}(${operands[0]})`;
  if (rule.id === 'conditional') return `(${operands[0]}) ? (${operands[1]}) : (${operands[2]})`;
  return `(${operands[0]}) ${rule.syntax} (${operands[1]})`;
}

interface Group { name: string; right: string[]; wrong: string[] }

// One group for each signature of each expression rule: what Node gives, claimed for the rule and for
// a wrong rule in its place.
const groups: Group[] = rules.filter((rule) => rule.signatures.length > 0).flatMap((rule) =>
  rule.signatures.map((signature, n): Group => {
    const name = `${rule.id.replaceAll('-', '_')}_${n}`;
    const claim = (expression: string, value: bigint | boolean) => `(${expression}) === ${text(value)}`;
    if (rule.id.startsWith('literal-')) {
      const literals = LITERALS[signature.result]!;
      const other = (literal: string) => (signature.result === 'bigint' ? `${(node(literal) as bigint) + 1n}n` : `${!node(literal)}`);
      return { name, right: literals.map((l) => claim(l, node(l))), wrong: literals.map((l) => claim(other(l), node(l))) };
    }
    // The next rule with the same signature, and after the last one the first.
    const at = rules.indexOf(rule);
    const next = [...rules.slice(at + 1), ...rules.slice(0, at)].find((other) =>
      other.signatures.some((s) => JSON.stringify(s) === JSON.stringify(signature)));
    const replace = (operands: string[]): string => {
      if (operands.length === 1) return operands[0]!;
      if (rule.id === 'conditional') return write(rule, [operands[0]!, operands[2]!, operands[1]!]);
      return write(next!, operands);
    };
    const all = combinations(signature.operands);
    // Node has no result for a zero divisor.
    const nonZero = (list: string[][], dividing: boolean) => list.filter((operands) => !(dividing && operands[1] === '0n'));
    const unary = signature.operands.length === 1 || rule.id === 'conditional';
    return {
      name,
      right: nonZero(all, divides(rule)).map((o) => claim(write(rule, o), node(write(rule, o)))),
      wrong: nonZero(all, divides(rule) || (!unary && divides(next!)))
        .map((o) => claim(replace(o), node(write(rule, o)))),
    };
  }));

const source = groups.flatMap(({ name }) => ['right', 'wrong'].map((kind) =>
  `export function ${kind}_${name}(): boolean { return true; }`)).join('\n');
const lowered = lower(source, groups.flatMap(({ name, right, wrong }) =>
  [{ symbol: `right_${name}`, ensures: right }, { symbol: `wrong_${name}`, ensures: wrong }]));

test('the cases cover every expression rule with each signature', () => {
  assert.equal(groups.length, rules.reduce((sum, rule) => sum + rule.signatures.length, 0));
  for (const { name, right, wrong } of groups) assert.ok(right.length > 0 && wrong.length > 0, name);
  assert.ok(groups.reduce((sum, g) => sum + g.right.length, 0) > 600);
});

test('Silicon proves what Node computes, for every rule', LIMIT, async () => {
  const programs = (await lowered).filter((fn) => fn.name.startsWith('right_'));
  const { text: program, obligations } = together(programs);
  const got = await run(folder, 'right', program);
  const failed = judgeProof(obligations, got).obligations.flatMap((o, i) => {
    if (o.state !== 'REJECTED') return [];
    const fn = programs.find((p) => `m_${p.name}` === obligations[i]!.member)!;
    const clause = groups.find((g) => `right_${g.name}` === fn.name)!.right[Number(/\d+/.exec(o.clauseId!)![0])];
    return [`${o.kind}: ${clause}`];
  });
  assert.deepEqual(failed, []);
  assert.equal(got.outcome, 'success', got.log.toString() + JSON.stringify(got.result?.errors));
  for (const fn of programs) assert.ok(got.result!.checkedMembers.includes(`m_${fn.name}`), fn.name);
});

test('Silicon rejects a wrong rule in the place of each rule', LIMIT, async () => {
  const programs = (await lowered).filter((fn) => fn.name.startsWith('wrong_'));
  const { text: program, obligations } = together(programs);
  const got = await run(folder, 'wrong', program);
  assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, []);
  const caught = new Set(judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [obligations[i]!.member] : [])));
  assert.deepEqual(groups.map((g) => `m_wrong_${g.name}`).filter((member) => !caught.has(member)), []);
});
