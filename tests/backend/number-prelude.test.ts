// semantics/number.vpr alone, against Node (M2 design "Backend tests"): every function with all pairs of
// values, then the same claims with one fault. This is the only place where Viper's `==` is used on
// numbers: it tells 0 from -0 and accepts NaN.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { RunnerRun } from '../../src/backend/runner.ts';
import { numberBits } from '../../src/values.ts';
import { VALUES } from './fixtures/numbers.ts';
import { run } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };
const prelude = readFileSync(new URL('../../semantics/number.vpr', import.meta.url), 'utf8');

const literal = (value: number) => `js_num(js_bits64(${numberBits(value)}))`;

const ARITHMETIC: Record<string, (a: number, b: number) => number> = {
  add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => a / b,
};
const COMPARISONS: Record<string, (a: number, b: number) => boolean> = {
  eq: (a, b) => a === b, lt: (a, b) => a < b, leq: (a, b) => a <= b, gt: (a, b) => a > b, geq: (a, b) => a >= b,
};
const pairs = VALUES.flatMap((a) => VALUES.map((b): [number, number] => [a, b]));
const CLAIMS = new Map<string, string[]>([
  ['neg', VALUES.map((a) => `js_num_neg(${literal(a)}) == ${literal(-a)}`)],
  ...Object.entries(ARITHMETIC).map(([name, of]): [string, string[]] =>
    [name, pairs.map(([a, b]) => `js_num_${name}(${literal(a)}, ${literal(b)}) == ${literal(of(a, b))}`)]),
  ...Object.entries(COMPARISONS).map(([name, of]): [string, string[]] =>
    [name, pairs.map(([a, b]) => `js_num_${name}(${literal(a)}, ${literal(b)}) == ${of(a, b)}`)]),
]);

// At most 100 claims for a method: one method with all of them overflows Java's stack.
function program(text: string, claims: string[]): string {
  let methods = '';
  for (let i = 0; i < claims.length; i += 100) {
    const ensures = claims.slice(i, i + 100).map((claim) => `  ensures ${claim}\n`).join('');
    methods += `method claims${i / 100}()\n${ensures}{\n}\n`;
  }
  return `${text}\n${methods}`;
}

const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));

test('Silicon proves what Node computes, for every function of the prelude', LIMIT, async () => {
  const claims = [...CLAIMS.values()].flat();
  assert.equal(claims.length, 19 + 9 * 361);
  const got = await run(folder, 'all', program(prelude, claims), true);
  assert.equal(got.outcome, 'success', why(got));
  assert.equal(got.result!.checkedMembers.filter((member) => member.startsWith('claims')).length, Math.ceil(claims.length / 100));
});

// The function whose claims run, the text of the prelude that is changed, and its new text.
const FILE_FAULTS: [string, string, string, string][] = [
  ...Object.keys(ARITHMETIC).flatMap((name) => ['RTZ', 'RNA'].map((mode): [string, string, string, string] =>
    [`${name} rounds by ${mode}`, name, `"fp.${name} RNE"`, `"fp.${name} ${mode}"`])),
  ['the remainder for division', 'div', '"fp.div RNE"', '"fp.rem"'],
  ['equality of values for ===', 'eq', '"fp.eq"', '"="'],
  ['unary minus loses the sign', 'neg', '"fp.neg"', '"fp.abs"'],
  ['the bits read as an integer', 'neg', '"(_ to_fp 11 53)"', '"(_ to_fp 11 53) RNE"'],
];
// These two change how a claim uses the functions.
const FORM_FAULTS: [string, string, (claim: string) => string][] = [
  ['<= as not >', 'leq', (claim) => claim.replace(/^js_num_leq(.*) == (true|false)$/, '(!js_num_gt$1) == $2')],
  ['unary minus as 0 - x', 'neg', (claim) => claim.replace(/^js_num_neg\((.*?\)\))\) ==/, 'js_num_sub(js_num(js_bits64(0)), $1) ==')],
];

const faults = [
  ...FILE_FAULTS.map(([fault, name, from, to]) => {
    assert.equal(prelude.split(from).length, 2, from);
    return { fault, text: program(prelude.replace(from, to), CLAIMS.get(name)!) };
  }),
  ...FORM_FAULTS.map(([fault, name, change]) => {
    const claims = CLAIMS.get(name)!.map(change);
    assert.ok(claims.every((claim, i) => claim !== CLAIMS.get(name)![i]), fault);
    return { fault, text: program(prelude, claims) };
  }),
];

for (const [i, { fault, text }] of faults.entries()) {
  test(`Silicon rejects a claim when ${fault}`, LIMIT, async () => {
    const got = await run(folder, `fault${i}`, text, true);
    // A malformed program would give input_error, which does not count.
    assert.equal(got.outcome, 'verification_failure', why(got));
    assert.ok(got.result!.errors.every((error) => error.kind === 'postcondition.violated'), why(got));
  });
}
