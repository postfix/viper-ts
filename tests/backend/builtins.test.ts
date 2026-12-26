// The built-ins of `Number` and `Object` against Node, the whole way: parser, typed form, Viper, Silicon
// (doc/viper-ts-builtins-design.md, "Tests").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { exact, other, VALUES, written } from './fixtures/numbers.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

const NUMBERS = [...VALUES, 0.5, -0.5, 2 ** 31, 2 ** 32, 2 ** 52 + 1, 2 ** 53 - 1, -(2 ** 53 - 1), -(2 ** 53),
  3.4028235677973366e38];
const PAIRED = [0, -0, 1, -1, NaN, Infinity, -Infinity];
const operand = (value: number) => `(${written(value)})`;
const node = (expression: string): number | boolean => new Function(`return (${expression});`)() as number | boolean;

const PREDICATES = ['isNaN', 'isFinite', 'isInteger', 'isSafeInteger'];
const expressions: Record<string, string[]> = {
  ...Object.fromEntries(PREDICATES.map((name) => [name, NUMBERS.map((a) => `Number.${name}(${operand(a)})`)])),
  is: PAIRED.flatMap((a) => PAIRED.map((b) => `Object.is(${operand(a)}, ${operand(b)})`)),
  constants: ['Number.MAX_SAFE_INTEGER', 'NaN', 'Infinity', '-Infinity'],
};

const empty = (name: string) => `export function ${name}(): boolean { return true; }`;
const lowerAll = (examples: Example[]) => lower(examples.map((e) => empty(e.symbol)).join('\n'), examples);

/** Runs the methods in one program and gives the clauses that Silicon rejected. */
async function rejected(name: string, programs: FunctionIr[], edit = (text: string) => text): Promise<string[]> {
  const { text, obligations } = together(programs);
  const got = await run(folder, name, edit(text));
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', got.log.toString());
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], got.log.toString());
  return judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [`${obligations[i]!.member} ${o.clauseId}`] : []));
}

test('every built-in of Number and Object has the value of Node, and not another', LIMIT, async () => {
  const examples = Object.entries(expressions).flatMap(([name, found]): Example[] => [
    { symbol: name, ensures: found.map((e) => exact(e, node(e))) },
    // Another value than Node's, in its own method: Silicon assumes a clause that failed.
    { symbol: `${name}_wrong`, ensures: [exact(found[0]!, other(node(found[0]!)))] },
  ]);
  const members = await rejected('values', await lowerAll(examples));
  assert.deepEqual(members.sort(), Object.keys(expressions).map((name) => `m_${name}_wrong ensures[0]`).sort());
});

test('on a tagged value: false for undefined, and not true', LIMIT, async () => {
  const all = (name: string, predicate: string) =>
    `export function ${name}(x: number | undefined): boolean { return Number.${predicate}(x); }`;
  const programs = await lower(PREDICATES.flatMap((p) => [all(`held_${p}`, p), all(`broken_${p}`, p)]).join('\n'),
    PREDICATES.flatMap((p): Example[] => [
      { symbol: `held_${p}`, requires: ['x === undefined'], ensures: ['result === false'] },
      { symbol: `broken_${p}`, requires: ['x === undefined'], ensures: ['result === true'] },
    ]));
  assert.deepEqual((await rejected('tagged', programs)).sort(), PREDICATES.map((p) => `m_broken_${p} ensures[0]`).sort());
});

test('Object.is of two tagged numbers, strings and records', LIMIT, async () => {
  const is = (name: string, type: string) =>
    `export function ${name}(x: ${type}, y: ${type}): boolean { return Object.is(x, y); }`;
  const programs = await lower(['export interface C { v: bigint }', is('tagged', 'number | undefined'),
    is('tagged_wrong', 'number | undefined'), is('text', 'string'), is('text_wrong', 'string'), is('record', 'C'),
    is('record_wrong', 'C')].join('\n'), [
    { symbol: 'tagged', requires: ['x === 0', '1 / x === 1 / 0', 'y === -0', '1 / y === -1 / 0'], ensures: ['result === false'] },
    { symbol: 'tagged_wrong', requires: ['x === 0', '1 / x === 1 / 0', 'y === -0', '1 / y === -1 / 0'], ensures: ['result === true'] },
    { symbol: 'text', ensures: ['result === (x === y)'] },
    { symbol: 'text_wrong', ensures: ['result === true'] },
    { symbol: 'record', ensures: ['result === (x === y)'] },
    { symbol: 'record_wrong', ensures: ['result === true'] },
  ]);
  assert.deepEqual((await rejected('same', programs)).sort(),
    ['m_record_wrong ensures[0]', 'm_tagged_wrong ensures[0]', 'm_text_wrong ensures[0]']);
});

// Each translation is wrong for a value that Node has.
const WRONG: Record<string, [string, string, string]> = {
  'isNaN as the test of infinity': ['isNaN', 'js_float_is_nan(a) ? true : false', 'js_float_is_infinite(a) ? true : false'],
  'isFinite that takes NaN': ['isFinite', 'js_float_is_nan(a) ? false : (', 'js_float_is_nan(a) ? true : ('],
  'isInteger without isFinite': ['isInteger', 'js_number_is_finite(a) ? js_num_eq(js_float_round_down(a), a) : false',
    'js_num_eq(js_float_round_down(a), a)'],
  'a safe integer up to 2 ** 53': ['isSafeInteger', 'js_bits64(4845873199050653695)', 'js_bits64(4845873199050653696)'],
  'Object.is as the equality of the numbers': ['is', '(js_float_is_negative(a) ? js_float_is_negative(b) : !js_float_is_negative(b))', 'true'],
};

for (const [name, [rule, right, wrong]] of Object.entries(WRONG)) {
  test(`Silicon rejects ${name}`, LIMIT, async () => {
    const found = expressions[rule]!;
    const programs = await lowerAll([{ symbol: rule, ensures: found.map((e) => exact(e, node(e))) }]);
    const members = await rejected(`wrong_${rule}`, programs, (text) => {
      assert.ok(text.includes(right), right);
      return text.replace(right, wrong);
    });
    assert.ok(members.length > 0);
  });
}
