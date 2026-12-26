// The functions of `Math` against Node, the whole way: parser, typed form, Viper, Silicon
// (doc/viper-ts-m5-rest-design.md, "Tests").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { exact, other, written } from './fixtures/numbers.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

const VALUES = [0, -0, 0.5, -0.5, 0.49999999999999994, -0.49999999999999994, 2.5, -2.5, 2 ** 52 + 1, -(2 ** 52 + 1),
  2, 4, -4, 5e-324, Infinity, -Infinity, NaN];
const PAIRED = [0, -0, 1, -1, NaN, Infinity, -Infinity];
const operand = (value: number) => `(${written(value)})`;
const node = (expression: string): number => new Function(`return (${expression});`)() as number;

const UNARY = ['abs', 'sqrt', 'floor', 'ceil', 'trunc', 'round', 'sign'];
const expressions: Record<string, string[]> = {
  ...Object.fromEntries(UNARY.map((name) => [name, VALUES.map((a) => `Math.${name}(${operand(a)})`)])),
  ...Object.fromEntries(['max', 'min'].map((name) =>
    [name, [`Math.${name}()`, `Math.${name}(3)`, `Math.${name}(1, 2, -1)`,
      ...PAIRED.flatMap((a) => PAIRED.map((b) => `Math.${name}(${operand(a)}, ${operand(b)})`))]])),
  constants: ['E', 'LN10', 'LN2', 'LOG10E', 'LOG2E', 'PI', 'SQRT1_2', 'SQRT2'].map((name) => `Math.${name}`),
};

const wrongOf = (found: string[]) => found.find((e) => !/^Math\.(max|min)\(\d?\)$/.test(e))!;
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

test('every function and constant of Math has the value of Node, and not another', LIMIT, async () => {
  const examples = Object.entries(expressions).flatMap(([name, found]): Example[] => [
    { symbol: name, ensures: found.map((e) => exact(e, node(e))) },
    // Another value than Node's, in its own method: Silicon assumes a clause that failed.
    // A `max` or `min` of fewer than two arguments has no node in the lowered form, which the fixture holds
    // against the rules of the function, so the wrong one is of a call with more.
    { symbol: `${name}_wrong`, ensures: [exact(wrongOf(found), other(node(wrongOf(found))) as number)] },
  ]);
  const members = await rejected('values', await lowerAll(examples));
  assert.deepEqual(members.sort(), Object.keys(expressions).map((name) => `m_${name}_wrong ensures[0]`).sort());
});

test('on a parameter: a clamp is proved, and a claim that NaN escapes is rejected', LIMIT, async () => {
  const clamp = (name: string) => `export function ${name}(x: number): number { return Math.max(Math.min(x, 1), 0); }`;
  const programs = await lower(`${clamp('held')}\n${clamp('nan')}`, [
    { symbol: 'held', ensures: ['result !== result || (result >= 0 && result <= 1)', 'x === x || result !== result'] },
    { symbol: 'nan', ensures: ['result >= 0 && result <= 1'] },
  ]);
  assert.deepEqual(await rejected('clamp', programs), ['m_nan ensures[0]']);
});

// The translations that the design rules out: each is wrong for a value that Node has.
const WRONG: Record<string, [string, string, string]> = {
  'ceil toward minus infinity': ['ceil', '"fp.roundToIntegral RTP"', '"fp.roundToIntegral RTN"'],
  'max of the solver': ['max', '!js_num_eq(a, a) ? a : (!js_num_eq(b, b) ? b : (js_num_gt(a, b)', '!js_num_eq(a, a) ? b : (!js_num_eq(b, b) ? a : (js_num_gt(a, b)'],
  'a negation for abs': ['abs', '"fp.abs"', '"fp.neg"'],
  'a square root that rounds toward zero': ['sqrt', '"fp.sqrt RNE"', '"fp.sqrt RTZ"'],
  'floor toward plus infinity': ['floor', '"fp.roundToIntegral RTN"', '"fp.roundToIntegral RTP"'],
  'floor for trunc': ['trunc', 'js_math_negative(a) ? js_math_ceil(a) : js_math_floor(a)', 'js_math_floor(a)'],
  'a sign that loses minus zero': ['sign', 'js_num(js_bits64(13830554455654793216)) : a)', 'js_num(js_bits64(13830554455654793216)) : js_num(js_bits64(0)))'],
  'min of the solver': ['min', '!js_num_eq(a, a) ? a : (!js_num_eq(b, b) ? b : (js_num_lt(a, b)', '!js_num_eq(a, a) ? b : (!js_num_eq(b, b) ? a : (js_num_lt(a, b)'],
  'another PI': ['constants', 'js_bits64(4614256656552045848)', 'js_bits64(4614256656552045849)'],
  'round as floor of x + 0.5': ['round',
    'js_num_gt(js_num_sub(js_math_ceil(a), js_num(js_bits64(4602678819172646912))), a) ? js_num_sub(js_math_ceil(a), js_num(js_bits64(4607182418800017408))) : js_math_ceil(a)',
    'js_math_floor(js_num_add(a, js_num(js_bits64(4602678819172646912))))'],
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
