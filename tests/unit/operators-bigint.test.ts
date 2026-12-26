// The bitwise operators and shifts on bigint (doc/viper-ts-operators-design.md).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clauseEnvironment, evaluate } from '../../src/evaluate.ts';
import type { BinaryOperator, Expression } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';

const span = { file: 'contracts.json', startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const literal = (value: bigint): Expression => ({ kind: 'literal', type: 'bigint', value, span });
const NONE = clauseEnvironment([]);
const LIMIT = { timeout: 600_000 };
const of = (operator: BinaryOperator, a: bigint, b: bigint) =>
  evaluate({ kind: 'binary', operator, left: literal(a), right: literal(b), type: 'bigint', span }, NONE);

test('a clause computes the bigint bit operators and shifts as Node does', () => {
  const values = [0n, 1n, -1n, 5n, -5n, 255n, -256n, 2n ** 64n + 3n, -(2n ** 70n)];
  for (const a of values) {
    assert.equal(evaluate({ kind: 'unary', operator: '~', operand: literal(a), type: 'bigint', span }, NONE), ~a, `~${a}`);
    for (const k of [0n, 1n, -1n, 3n, -3n, 200n, -200n]) {
      assert.equal(of('<<', a, k), a << k, `${a} << ${k}`);
      assert.equal(of('>>', a, k), a >> k, `${a} >> ${k}`);
    }
    for (const mask of [0n, 1n, 255n, 2n ** 80n - 1n]) assert.equal(of('&', a, mask), a & mask, `${a} & ${mask}`);
  }
});

test('a shift by a huge count is computed where its result is small, and else is too large', () => {
  const huge = 2n ** 64n;
  assert.deepEqual([of('<<', 0n, huge), of('>>', 0n, -huge), of('>>', 7n, huge), of('>>', -7n, huge), of('<<', 7n, -huge)], [0n, 0n, 0n, -1n, 0n]);
  assert.deepEqual([of('<<', 1n, huge), of('>>', -1n, -huge), of('<<', 1n, 2_000_000n)], [undefined, undefined, undefined]);
});

const f = (statement: string) => `export function f(x: bigint, n: bigint): bigint { ${statement} }`;
const ACCEPTED: [string, string][] = [
  ['return ~x;', 'bit-not'], ['return x & 255n;', 'bit-and-mask'], ['return (255n) & x;', 'bit-and-mask'], ['return x & 0n;', 'bit-and-mask'],
  ['return x << 3n;', 'shift-left'], ['return x >> -3n;', 'shift-right'], ['return x << n;', 'shift-left'], ['return x >> n;', 'shift-right'],
  ['let r = x; r &= 7n; return r;', 'bit-and-mask-assign'], ['let r = x; r <<= n; return r;', 'shift-left-assign'],
  ['let r = x; r >>= 2n; return r;', 'shift-right-assign'],
];
const MASK = 'the operator & on bigint values is supported only with a mask of the form 2^k - 1';
const REFUSED: [string, string][] = [
  ['return x & n;', MASK], ['return x & 254n;', MASK], ['return x & -1n;', MASK], ['let r = x; r &= n; return r;', MASK],
  ['return x | 255n;', 'the operator | on bigint values is not supported'], ['return x ^ 255n;', 'the operator ^ on bigint values is not supported'],
  ['let r = x; r |= 1n; return r;', 'the operator |= is not supported'], ['let r = x; r ^= 1n; return r;', 'the operator ^= is not supported'],
];

test('each form on bigint with an exact integer meaning is accepted under its own rule', LIMIT, async (t) => {
  for (const [statement, rule] of ACCEPTED) {
    const found = await checked(t, f(statement), {}, {});
    assert.deepEqual(found.rejections, [], statement);
    assert.ok(found.rules.includes(rule), `${statement}: ${found.rules.join()}`);
  }
});

test('the other bit operations on bigint are refused', LIMIT, async (t) => {
  for (const [statement, message] of REFUSED) {
    const found = await checked(t, f(statement), {}, {});
    assert.deepEqual(found.rejections.map((one) => [one.reasonCode, one.message]), [['UNSUPPORTED_SYNTAX', message]], statement);
  }
});

const FORMS: [string, RegExp][] = [
  ['~x', /\(-\w+ - 1\)/], ['x & 255n', /\(\w+ % 256\)/], ['255n & x', /\(\w+ % 256\)/],
  ['x << 3n', /\(\w+ \* 8\)/], ['x >> 3n', /\(\w+ \\ 8\)/], ['x << -3n', /\(\w+ \\ 8\)/], ['x >> -3n', /\(\w+ \* 8\)/],
  ['x << 0n', /\(\w+ \* 1\)/], ['x >> 1024n', new RegExp(`\\(\\w+ \\\\ ${2n ** 1024n}\\)`)],
  ['x << n', /js_bigint_shl\(\w+, \w+\)/], ['x >> n', /js_bigint_shl\(\w+, -\w+\)/], ['x << 1025n', /js_bigint_shl\(\w+, 1025\)/],
];

test('a mask and a literal count are written as integer arithmetic, another count as a function call', LIMIT, async () => {
  const source = FORMS.map(([value], i) => `export function f${i}(x: bigint, n: bigint): bigint { return ${value}; }`).join('\n');
  const lowered = await lower(source, FORMS.map((_, i) => ({ symbol: `f${i}`, ensures: [`result === (${FORMS[i]![0]})`] })));
  for (const [i, [value, form]] of FORMS.entries()) {
    const program = emitProgram(lowered[i]!);
    assert.match(program.text, new RegExp(`:= ${form.source}`), value);
    assert.match(program.text, new RegExp(`ensures .*r_result == ${form.source}`), value);
    const helpers = form.source.includes('js_bigint_shl') ? ['js_bigint_shl', 'js_bigint_two_to'] : [];
    assert.deepEqual(program.members.slice(0, -1).sort(), helpers, value);
  }
});
