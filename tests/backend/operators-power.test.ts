// `**` on bigint against Node, the whole way: parser, typed form, Viper, Silicon (doc/viper-ts-operators-design.md,
// "`**`", trials M2 and M3). Each test is one run of Silicon.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerRun } from '../../src/backend/runner.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lowerControl } from '../unit/fixtures/controlled.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };
const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));

const BASES = [-3n, -1n, 0n, 1n, 2n];
// Literal exponents have a product up to 64 and the recursion above it; `b` always the recursion. Silicon unfolds a
// recursive function once for each call that the program names (review 32-1), so a claim about an exponent that is not
// a literal up to 64 is one step of the recursion. The values of those are compared with Node by
// tests/unit/power.test.ts.
const FORMS: [name: string, expression: string, exponents: bigint[]][] = [
  ['square', 'a ** 2n', [0n]], ['zeroth', 'a ** 0n', [0n]], ['first', 'a ** 1n', [0n]], ['product', 'a ** 64n', [0n]],
  ['recursion', 'a ** 66n', [0n]], ['by', 'a ** b', [0n, 1n, 2n, 5n]],
];
const node = (expression: string, a: bigint, b: bigint) => new Function('a', 'b', `return (${expression});`)(a, b) as bigint;

const cases = FORMS.flatMap(([name, expression, exponents]) => BASES.flatMap((a, i) => exponents.flatMap((b, j) =>
  (['right', 'wrong'] as const).map((kind): { example: Example; source: string } => {
    const symbol = `${kind}_${name}_${i}_${j}`;
    const off = kind === 'wrong' ? 1n : 0n;
    // One step, with the call below it in the clause; `a ** 0n` is 1n by one unfolding, so it keeps its value.
    const step = name === 'recursion' ? 'a ** 65n * a' : name === 'by' && b > 0n ? 'a * a ** (b - 1n)' : undefined;
    const claim = step === undefined ? `result === ${node(expression, a, b) + off}n` : `result === ${step}${off ? ' + 1n' : ''}`;
    return {
      example: { symbol, requires: [`a === ${a}n`, `b === ${b}n`], ensures: [claim] },
      source: `export function ${symbol}(a: bigint, b: bigint): bigint { return ${expression}; }`,
    };
  }))));

test('Silicon proves what Node computes for ** on bigint, and rejects the next value', LIMIT, async () => {
  const programs = await lower(cases.map(({ source }) => source).join('\n'), cases.map(({ example }) => example));
  const { text, obligations } = together(programs);
  const got = await run(folder, 'power_values', text);
  assert.equal(got.outcome, 'verification_failure', why(got));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], why(got));
  for (const fn of programs) assert.ok(got.result!.checkedMembers.includes(`m_${fn.name}`), fn.name);
  const rejected = judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [obligations[i]!.member] : []));
  assert.deepEqual(rejected.sort(), programs.filter((fn) => fn.name.startsWith('wrong_')).map((fn) => `m_${fn.name}`).sort());
});

test('Node bigint power and power assignment reject a changed square translation', LIMIT, async () => {
  const input = -3n;
  const exponent = 2n;
  let assigned = input;
  assigned **= exponent;
  const programs = await lower(`
    export function plain(a: bigint): bigint { return a ** 2n; }
    export function update(a: bigint): bigint { let r = a; r **= 2n; return r; }
  `, [
    { symbol: 'plain', requires: [`a === ${input}n`], ensures: [`result === ${input ** exponent}n`] },
    { symbol: 'update', requires: [`a === ${input}n`], ensures: [`result === ${assigned}n`] },
  ]);
  const { text, obligations } = together(programs);
  const original = await run(folder, 'power-assignment-original', text);
  assert.equal(original.outcome, 'success', why(original));

  const square = 'function js_bigint_power_2(x: Int): Int\n{\n  x * x\n}';
  assert.equal(text.split(square).length, 2);
  const got = await run(folder, 'power-assignment-wrong', text.replace(square, square.replace('x * x', 'x + x')));
  assert.equal(got.outcome, 'verification_failure', why(got));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], why(got));
  const rejected = judged.obligations.flatMap((one, i) =>
    one.state === 'REJECTED' ? [[obligations[i]!.member, one.kind]] : []);
  assert.deepEqual(rejected, [['m_plain', 'postcondition'], ['m_update', 'postcondition']]);
});

// `2n ** -1n` throws a RangeError; `0n ** 0n` is 1n.
test('a negative exponent is rejected at its check, and 0n ** 0n is 1n', LIMIT, async () => {
  const programs = await lower(`
export function negative(): bigint { return 2n ** -1n; }
export function zero(): bigint { return 0n ** 0n; }
`, [{ symbol: 'negative' }, { symbol: 'zero', ensures: ['result === 1n'] }]);
  const { text, obligations } = together(programs);
  const got = await run(folder, 'power_negative', text);
  assert.equal(got.outcome, 'verification_failure', why(got));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], why(got));
  const rejected = judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [[obligations[i]!.member, o.kind]] : []));
  assert.deepEqual(rejected, [['m_negative', 'source_exponent']]);
});

const LOOP = `export function f(x: bigint, n: bigint): bigint {
  let r = 1n;
  let i = 0n;
  while (i < n) { r = r * x; i = i + 1n; }
  return r;
}`;
for (const [name, ensures, outcome] of [
  ['the power loop', 'result === x ** n', 'success'],
  ['one factor more than the power loop has', 'result === x ** (n + 1n)', 'verification_failure'],
] as const) {
  test(`${name}: ${outcome}`, LIMIT, async () => {
    const programs = await lowerControl(LOOP,
      [{ symbol: 'f', requires: ['n >= 0n'], ensures: [ensures], invariants: [['i >= 0n', 'i <= n', 'r === x ** i']] }]);
    const got = await run(folder, `power_loop_${outcome}`, together(programs).text);
    assert.equal(got.outcome, outcome, why(got));
    if (outcome === 'verification_failure') assert.deepEqual(got.result!.errors.map((error) => error.kind), ['postcondition.violated']);
  });
}

// doc/support.md names this contract as not proved: the program has the product of 64 factors beside the recursion.
test('an exponent above 64 beside one of 64 is not related to it', LIMIT, async () => {
  const programs = await lower('export function f(x: bigint): bigint { return x ** 65n; }',
    [{ symbol: 'f', ensures: ['result === x ** 64n * x'] }]);
  const got = await run(folder, 'power_mixed', together(programs).text);
  assert.equal(got.outcome, 'verification_failure', why(got));
  assert.deepEqual(got.result!.errors.map((error) => error.kind), ['postcondition.violated']);
});
