// Every expression rule of semantics/rules.json against Node (design "Verification Plan"). Each case
// is a clause that claims Node's result, and goes the whole way: parser, typed form, Viper, Silicon.
// The signatures with number are in number-values.test.ts. A rule with a record operand has its own cases.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

interface Rule { id: string; capability: string; syntax: string | null; signatures: { operands: string[]; result: string }[] }
const all = { rules: ['rules', 'rules-closed'].flatMap((file) => (JSON.parse(readFileSync(new URL(`../../semantics/${file}.json`, import.meta.url), 'utf8')) as { rules: Rule[] }).rules) };
// Strings have their own values tests.
const withoutNumber = all.rules.filter((rule) => !['scalar.bigint-bits', 'scalar.bigint-power', 'scalar.builtins', 'heap.array', 'contract.quantifier'].includes(rule.capability)).map((rule) =>
  ({ ...rule, signatures: rule.signatures.filter((s) => ![...s.operands, s.result].some((t) => t === 'number' || t === 'string')) }));
const onRecords = ({ signatures }: Rule) => signatures.some((s) => s.operands.includes('record'));
const rules = withoutNumber.filter((rule) => !onRecords(rule));

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

type Value = bigint | boolean | number | string | null | undefined;
const text = (value: Value) =>
  (typeof value === 'bigint' ? `${value}n` : typeof value === 'string' ? JSON.stringify(value) : `${value}`);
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
  if (rule.id.startsWith('conditional')) return `(${operands[0]}) ? (${operands[1]}) : (${operands[2]})`;
  return `(${operands[0]}) ${rule.syntax} (${operands[1]})`;
}

interface Group { name: string; right: string[]; wrong: string[]; requires?: string[]; fields?: { type: string; first: object } }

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
      if (rule.id.startsWith('conditional')) return write(rule, [operands[0]!, operands[2]!, operands[1]!]);
      return write(next!, operands);
    };
    const all = combinations(signature.operands);
    // Node has no result for a zero divisor.
    const nonZero = (list: string[][], dividing: boolean) => list.filter((operands) => !(dividing && operands[1] === '0n'));
    const unary = signature.operands.length === 1 || rule.id.startsWith('conditional');
    return {
      name,
      right: nonZero(all, divides(rule)).map((o) => claim(write(rule, o), node(write(rule, o)))),
      wrong: nonZero(all, divides(rule) || (!unary && divides(next!)))
        .map((o) => claim(replace(o), node(write(rule, o)))),
    };
  }));

// The rules with a record operand, over two records that can be one object. A wrong rule is: another field of
// the same type, `!==` for `===` and the other way round, and the two sides of `? :` exchanged. For each
// signature, the claims and the same with the wrong rule.
// A record type of a case, and the values of the fields of the two records.
interface Fields { type: string; first: Record<string, Value>; second: Record<string, Value> }
const PLAIN: Fields = {
  type: '{ v: bigint; w: bigint; o: boolean; q: boolean }',
  first: { v: 1n, w: 2n, o: true, q: false },
  second: { v: 3n, w: 4n, o: false, q: true },
};
// Fields that can be `null` or `undefined`, two of them for each signature: in each record one has a value. Each
// signature has its own record, so that no claim carries the values of another type.
const TAGGED: [type: string, first: [Value, Value], second: [Value, Value]][] = [
  ['bigint | null', [null, 5n], [6n, null]],
  ['boolean | undefined', [true, undefined], [undefined, false]],
  ['number | null', [1.5, null], [null, 2.5]],
  ['string | undefined', [undefined, 'a'], ['b', undefined]],
];

const RECORD_CASES: [string, [string, string][], Fields][] = [
  ['read-field', [['a.v', 'a.w'], ['a.w', 'a.v'], ['b.v', 'b.w'], ['b.w', 'b.v']], PLAIN],
  ['read-field-boolean', [['a.o', 'a.q'], ['a.q', 'a.o'], ['b.o', 'b.q'], ['b.q', 'b.o']], PLAIN],
  ['equal-record', [['a === b', 'a !== b'], ['b === a', 'b !== a'], ['a === a', 'a !== a']], PLAIN],
  ['not-equal-record', [['a !== b', 'a === b'], ['b !== a', 'b === a'], ['a !== a', 'a === a']], PLAIN],
  ['conditional-record', [['(p ? a : b) === a', '(p ? b : a) === a'], ['(p ? a : b).v', '(p ? b : a).v']], PLAIN],
  // Field names of its own for each signature, as the functions of one program share them.
  ...TAGGED.map(([type, [i, j], [k, l]], n): [string, [string, string][], Fields] => {
    const [x, y] = [`x${n}`, `y${n}`];
    return ['read-field-tagged', [[`a.${x}`, `a.${y}`], [`a.${y}`, `a.${x}`], [`b.${x}`, `b.${y}`], [`b.${y}`, `b.${x}`]],
      { type: `{ ${x}: ${type}; ${y}: ${type} }`, first: { [x]: i, [y]: j }, second: { [x]: k, [y]: l } }];
  }),
];

// One group for each signature and each input: with one object or two, and both values of p.
const recordGroups: Group[] = RECORD_CASES.flatMap(([id, claims, fields], n) => [true, false].flatMap((same) =>
  [true, false].map((p): Group => {
    const a = fields.first;
    const b = same ? a : fields.second;
    const value = (expression: string) => new Function('a', 'b', 'p', `return (${expression});`)(a, b, p) as Value;
    // A clause cannot read a field of a choice, so `.v` of it is asked as a choice of the two fields.
    const clause = (expression: string) => expression.replace(/\(p \? (\w) : (\w)\)\.v/, '(p ? $1.v : $2.v)');
    const requires = [same ? 'a === b' : 'a !== b', `p === ${p}`, ...Object.entries(a).map(([f, v]) => `a.${f} === ${text(v)}`),
      ...(same ? [] : Object.entries(b).map(([f, v]) => `b.${f} === ${text(v)}`))];
    const claim = (expression: string, expected: string) => `(${clause(expression)}) === ${text(value(expected))}`;
    return {
      name: `${id.replaceAll('-', '_')}_record${n}_${same}_${p}`,
      requires,
      fields,
      right: claims.map(([right]) => claim(right, right)),
      // Where the wrong rule gives the same value, as exchanged sides of one object do, it is no case.
      wrong: claims.filter(([right, wrong]) => value(right) !== value(wrong)).map(([right, wrong]) => claim(wrong, right)),
    };
  })));

const example = (kind: 'right' | 'wrong') => (group: Group) => ({
  symbol: `${kind}_${group.name}`, ensures: group[kind], requires: group.requires, type: group.fields?.type,
  effects: ['a', 'b'].flatMap((root) => Object.keys(group.fields?.first ?? {}).map((field) => `r ${root}.${field}`)),
});
const all_ = [...groups, ...recordGroups];
const examples = [...all_.map(example('right')), ...all_.filter(({ wrong }) => wrong.length > 0).map(example('wrong'))];
const source = examples.map(({ symbol, type }) =>
  `export function ${symbol}(${type ? `a: ${type}, b: ${type}, p: boolean` : ''}): boolean { return true; }`).join('\n');
const lowered = lower(source, examples);
// The functions of one kind of claim, in two programs: those on fields that can be `null` or `undefined` apart.
const split = async (kind: 'right' | 'wrong') => {
  const programs = (await lowered).filter((fn) => fn.name.startsWith(`${kind}_`));
  const tagged = (fn: (typeof programs)[number]) => fn.name.includes('_tagged_record');
  return [[kind, programs.filter((fn) => !tagged(fn))], [`${kind}_tagged`, programs.filter(tagged)]] as const;
};

test('the cases cover every expression rule with each signature', () => {
  assert.equal(groups.length, rules.reduce((sum, rule) => sum + rule.signatures.length, 0));
  for (const { name, right, wrong } of groups) assert.ok(right.length > 0 && wrong.length > 0, name);
  assert.ok(groups.reduce((sum, g) => sum + g.right.length, 0) > 600);
  // Each rule with a record operand has a case for each of its signatures, and each of them a wrong rule.
  assert.deepEqual(RECORD_CASES.map(([id]) => id),
    withoutNumber.filter(onRecords).flatMap((rule) => rule.signatures.map(() => rule.id)));
  for (const [n, [id]] of RECORD_CASES.entries()) {
    assert.ok(recordGroups.some((g) => g.name.includes(`_record${n}_`) && g.wrong.length > 0), id);
  }
});

// The functions of one program share their field names, so a name has one type in all of them.
test('the programs that the prover gets can be built', async () => {
  for (const kind of ['right', 'wrong'] as const) for (const [, programs] of await split(kind)) together(programs);
});

test('Silicon proves what Node computes, for every rule', LIMIT, async () => {
  for (const [name, programs] of await split('right')) {
    const { text: program, obligations } = together(programs);
    const got = await run(folder, name, program);
    const failed = judgeProof(obligations, got).obligations.flatMap((o, i) => {
      if (o.state !== 'REJECTED') return [];
      const fn = programs.find((p) => `m_${p.name}` === obligations[i]!.member)!;
      const clause = all_.find((g) => `right_${g.name}` === fn.name)!.right[Number(/\d+/.exec(o.clauseId!)![0])];
      return [`${o.kind}: ${clause}`];
    });
    assert.deepEqual(failed, []);
    assert.equal(got.outcome, 'success', got.log.toString() + JSON.stringify(got.result?.errors));
    for (const fn of programs) assert.ok(got.result!.checkedMembers.includes(`m_${fn.name}`), fn.name);
  }
});

test('Silicon rejects a wrong rule in the place of each rule', LIMIT, async () => {
  for (const [name, programs] of await split('wrong')) {
    const { text: program, obligations } = together(programs);
    const got = await run(folder, name, program);
    assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
    const judged = judgeProof(obligations, got);
    assert.deepEqual(judged.unmatched, []);
    const caught = new Set(judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [obligations[i]!.member] : [])));
    assert.deepEqual(programs.map((fn) => `m_${fn.name}`).filter((member) => !caught.has(member)), []);
  }
});
