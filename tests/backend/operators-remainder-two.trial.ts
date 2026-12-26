// Trial M1 of doc/viper-ts-operators-design.md and the claim of M4: `%` with two unknown operands, with each of the two
// exact forms of js_num_rem_integers. Each claim is a query of its own, so that the duration that the test runner
// reports for it is its time. No assertion reads a clock: whoever chooses the form reads the times.
//
// A trial, not a test of the recorded suite (its name does not end in .test.ts): run it with `node --test` and its path.
// Run once on 2026-12-26 at a load of about 100: `bvurem` proved all seven claims, the one on two integers in 154 s.
// `trunc` gave no result for that claim in the runner's 600 s and agreed on the other six. `bvurem` stays.
//
// What M1 asks for besides this: `assert false` after calls is in operators-prelude.test.ts, constant values are in
// operator-values.test.ts, and the replay of a false claim is that of the false cases of the corpus.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerRun } from '../../src/backend/runner.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };
const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));

// The body of the other candidate, in the place of the unsigned remainder of the magnitudes.
const BODY = /(function js_num_rem_integers\(a: JSNumber, b: JSNumber\): JSNumber\n\{\n)[^]*?(\n\})/;
const FORMS: [name: string, edit: (text: string) => string][] = [
  ['bvurem', (text) => text],
  ['trunc', (text) => text.replace(BODY, '$1  js_num_sub(a, js_num_mul(b, js_rem_truncate(js_num_div(a, b))))$2')],
];

const FINITE = ['x - x === 0', 'y - y === 0', 'y !== 0'];
// Integers of 32 bits, where the exact value is what a line of js_num_rem gives.
const INTEGERS = ['(x | 0) === x', '(y | 0) === y', 'y !== 0'];
const CLAIMS: [name: string, claim: string, requires: string[], ensures: string, holds: boolean][] = [
  ['range', 'the result is below the divisor', FINITE, 'Math.abs(result) < Math.abs(y)', true],
  ['dividend', 'the result is not above the dividend', FINITE, 'Math.abs(result) <= Math.abs(x)', true],
  ['sign', 'the result has no sign against the dividend', FINITE, '(!(x > 0) || result >= 0) && (!(x < 0) || result <= 0)', true],
  ['small', 'a dividend below the divisor is the result', [...FINITE, 'Math.abs(x) < Math.abs(y)'], 'result === x', true],
  ['parity', 'an integer modulo 2 is -1, 0 or 1', ['(x | 0) === x', 'y === 2'], 'result === -1 || result === 0 || result === 1', true],
  ['integral', 'two integers have an integer as their result', INTEGERS, '(result | 0) === result', true],
  // The one claim that does not hold: the dividend may be negative.
  ['negative', 'the result is never negative', FINITE, 'result >= 0', false],
];

for (const [form, edit] of FORMS) {
  for (const [name, claim, requires, ensures, holds] of CLAIMS) {
    test(`${form}: ${claim}${holds ? '' : ' is rejected'}`, LIMIT, async () => {
      const programs = await lower(`export function f(x: number, y: number): number { return x % y; }`,
        [{ symbol: 'f', requires, ensures: [ensures] }]);
      const { text } = together(programs);
      assert.match(text, BODY);
      const got = await run(folder, `${form}_${name}`, edit(text));
      assert.equal(got.outcome, holds ? 'success' : 'verification_failure', why(got));
      if (!holds) assert.deepEqual(got.result!.errors.map((error) => error.kind), ['postcondition.violated'], why(got));
    });
  }
}
