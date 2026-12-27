// The rules of `%`, of the bitwise operators and of the shifts on numbers against Node, the whole way: parser, typed form, Viper,
// Silicon. number-values.test.ts covers the rules of semantics/rules.json; these stand in rules-closed.json.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { RunnerRun } from '../../src/backend/runner.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { exact, other, written } from './fixtures/numbers.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };
const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));

interface Rule { id: string; capability: string; syntax: string; viper: string | null; helper: string | null; signatures: { operands: string[] }[] }
const loadedRules = ['rules', 'rules-closed'].flatMap((file) => (JSON.parse(readFileSync(new URL(`../../semantics/${file}.json`, import.meta.url), 'utf8')) as { rules: Rule[] }).rules);
const CAPABILITIES = ['scalar.number-remainder', 'scalar.number-bits', 'scalar.number-shift'];
const RULES = loadedRules.filter((rule) => CAPABILITIES.includes(rule.capability));
const OPERATORS = RULES.filter((rule) => rule.viper !== null);
const UPDATES = RULES.filter((rule) => rule.viper === null);

// Pairs on which each two operators give different results for one of them.
const PAIRS: [number, number][] = [[-8, 1], [5, 3], [2 ** 32 + 5, 33], [-1.5, -1], [NaN, 7]];
const form = (syntax: string, arity: number, a: string, b: string) => (arity === 1 ? `${syntax}${a}` : `${a} ${syntax} ${b}`);
const node = (expression: string, a: number, b: number) => new Function('a', 'b', `return (${expression});`)(a, b) as number;
const symbol = (rule: Rule) => rule.id.replaceAll('-', '_');

// The next operator of the same number of operands stands in for the right one.
function wrongRule(rule: Rule): Rule | undefined {
  const same = OPERATORS.filter((one) => one.signatures[0]!.operands.length === rule.signatures[0]!.operands.length);
  return same.length > 1 ? same[(same.indexOf(rule) + 1) % same.length] : undefined;
}

interface Case { example: Example; source: string }
function cases(kind: 'right' | 'wrong-value' | 'wrong-rule', rule: Rule): Case[] {
  const arity = rule.signatures[0]!.operands.length;
  return PAIRS.flatMap(([a, b], p): Case[] => {
    const expression = form(rule.syntax, arity, 'a', 'b');
    const value = node(expression, a, b);
    let claimed = expression;
    if (kind === 'wrong-rule') {
      const replaced = wrongRule(rule)!;
      claimed = form(replaced.syntax, arity, 'a', 'b');
      // Where the wrong rule gives the same value it is no case.
      if (Object.is(node(claimed, a, b), value)) return [];
    }
    const name = `${kind.replace('-', '_')}_${symbol(rule)}_${p}`;
    return [{
      example: { symbol: name, requires: [exact('a', a), exact('b', b)], ensures: [exact(claimed, kind === 'wrong-value' ? other(value) : value)] },
      source: `export function ${name}(a: number, b: number): boolean { return true; }`,
    }];
  });
}

// A compound form in a body, whose claim says what Node returns.
function updates(kind: 'right' | 'wrong-value', rule: Rule): Case[] {
  return PAIRS.map(([a, b], p): Case => {
    const value = node(`((r) => (r ${rule.syntax} b, r))(a)`, a, b);
    const name = `${kind.replace('-', '_')}_${symbol(rule)}_${p}`;
    return {
      example: { symbol: name, requires: [exact('a', a), exact('b', b)], ensures: [exact('result', kind === 'right' ? value : other(value))] },
      source: `export function ${name}(a: number, b: number): number { let r = a; r ${rule.syntax} b; return r; }`,
    };
  });
}

function translated(rule: Rule, update?: Rule): Case {
  const [a, b] = PAIRS[0]!;
  const syntax = update?.syntax ?? rule.syntax;
  const expression = form(rule.syntax, rule.signatures[0]!.operands.length, 'a', 'b');
  const value = node(update ? `((r) => (r ${syntax} b, r))(a)` : expression, a, b);
  assert.ok(!Object.is(value, a), `${rule.id} does not differ from its first operand at the selected input`);
  const name = update ? `translated_${symbol(update)}_update_0` : `translated_${symbol(rule)}_operator_0`;
  return {
    example: { symbol: name, requires: [exact('a', a), exact('b', b)], ensures: [exact('result', value)] },
    source: update
      ? `export function ${name}(a: number, b: number): number { let r = a; r ${syntax} b; return r; }`
      : `export function ${name}(a: number, b: number): number { return ${expression}; }`,
  };
}

const all = [
  ...OPERATORS.flatMap((rule) => [...cases('right', rule), ...cases('wrong-value', rule), ...(wrongRule(rule) ? cases('wrong-rule', rule) : [])]),
  ...UPDATES.flatMap((rule) => [...updates('right', rule), ...updates('wrong-value', rule)]),
  ...OPERATORS.flatMap((rule) => [translated(rule), ...UPDATES.filter((update) => update.syntax === `${rule.syntax}=`).map((update) => translated(rule, update))]),
];
const lowered = lower(all.map(({ source }) => source).join('\n'), all.map(({ example }) => example));

async function rejected(name: string, programs: FunctionIr[], edit?: (method: string, fn: FunctionIr) => string): Promise<string[]> {
  const { text, obligations } = together(programs, edit);
  const got = await run(folder, name, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', why(got));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], why(got));
  for (const fn of programs) assert.ok(got.result!.checkedMembers.includes(`m_${fn.name}`), fn.name);
  return judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [obligations[i]!.member] : []));
}

test('the cases cover every rule of %, of the bitwise operators and of the shifts', () => {
  assert.equal(OPERATORS.length, 8);
  assert.equal(UPDATES.length, 7);
});

// One run for an operator and its compound form, which share their function.
for (const rule of OPERATORS) {
  const of = [rule, ...UPDATES.filter((update) => update.syntax === `${rule.syntax}=`)];
  test(`${rule.id}: Node's value is proved, and a wrong value and a wrong rule are rejected`, LIMIT, async () => {
    const programs = (await lowered).filter((fn) => of.some((one) => fn.name.replace(/^(right|wrong_value|wrong_rule)_/, '').replace(/_\d+$/, '') === symbol(one)));
    assert.ok(programs.length >= 2 * PAIRS.length * of.length, `${programs.length}`);
    const wrong = programs.filter((fn) => !fn.name.startsWith('right_')).map((fn) => `m_${fn.name}`);
    assert.deepEqual((await rejected(symbol(rule), programs)).sort(), wrong.sort());

    const implementations = (await lowered).filter((fn) => fn.name === `translated_${symbol(rule)}_operator_0` ||
      of.some((one) => fn.name === `translated_${symbol(one)}_update_0`));
    assert.equal(implementations.length, of.length, `${implementations.map((fn) => fn.name).join(', ')}`);
    assert.deepEqual(await rejected(`${symbol(rule)}_translated_fault`, implementations, (method, fn) => {
      const operation = method.match(new RegExp(`\\b${rule.helper}\\(([^)]*)\\)`));
      assert.ok(operation, `${fn.name} has no emitted ${rule.helper} operation`);
      const changed = method.replace(operation[0], operation[1]!.split(', ')[0]!);
      assert.notEqual(changed, method, `${fn.name} operation was not changed`);
      return changed;
    }), implementations.map((fn) => `m_${fn.name}`));
  });
}
