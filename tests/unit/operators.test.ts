// The bitwise operators and shifts on numbers (doc/viper-ts-operators-design.md).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clauseEnvironment, evaluate } from '../../src/evaluate.ts';
import { candidates as inputsOf } from '../../src/evidence/witness.ts';
import type { BinaryOperator, Expression } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { rules } from '../../src/lower/lower.ts';
import { EDGES, randomNumbers } from '../backend/fixtures/bit-values.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';
import { numberText } from '../../src/values.ts';

const span = { file: 'contracts.json', startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const literal = (value: number): Expression => ({ kind: 'literal', type: 'number', value, span });
const NONE = clauseEnvironment([]);
const BINARY = ['&', '|', '^', '<<', '>>', '>>>'] as const;
// The edges of ToInt32 and of the shift count, with what each operator does to them in Node.
const VALUES = [0, -0, 1, -1, 1.9, -1.9, 31, 32, 33, 2 ** 31 - 1, 2 ** 31, -(2 ** 31) - 1, 2 ** 32 + 5, 2 ** 53 + 2,
  2 ** 84, 1e308, 5e-324, NaN, Infinity, -Infinity];
const node = (operator: string, ...of: number[]) =>
  new Function('a', 'b', of.length === 1 ? `return ${operator}a;` : `return a ${operator} b;`)(...of) as number;

test('a clause computes the bitwise operators and shifts as Node does', () => {
  for (const a of VALUES) {
    const not: Expression = { kind: 'unary', operator: '~', operand: literal(a), type: 'number', span };
    assert.equal(evaluate(not, NONE), node('~', a), `~${a}`);
    for (const b of VALUES) {
      for (const operator of BINARY) {
        const expression: Expression = { kind: 'binary', operator: operator as BinaryOperator, left: literal(a), right: literal(b), type: 'number', span };
        assert.ok(Object.is(evaluate(expression, NONE), node(operator, a, b)), `${a} ${operator} ${b}`);
      }
    }
  }
});

const LIMIT = { timeout: 600_000 };
const body = (value: string, type = 'number') => `export function f(x: ${type}, y: ${type}): ${type} { return ${value}; }`;
const ACCEPTED: [string, string][] = [
  ['x & y', 'bit-and-number'], ['x | y', 'bit-or-number'], ['x ^ y', 'bit-xor-number'], ['~x', 'bit-not-number'],
  ['x << y', 'shift-left-number'], ['x >> y', 'shift-right-number'], ['x >>> y', 'shift-right-unsigned-number'],
];
const statements = (statement: string, type = 'number') => `export function f(x: ${type}, y: ${type}): ${type} { let r: ${type} = x; ${statement} return r; }`;
const COMPOUND: [string, string, string][] = [
  ['&=', 'bit-and-assign-number', 'bit-and-number'], ['|=', 'bit-or-assign-number', 'bit-or-number'],
  ['^=', 'bit-xor-assign-number', 'bit-xor-number'], ['<<=', 'shift-left-assign-number', 'shift-left-number'],
  ['>>=', 'shift-right-assign-number', 'shift-right-number'], ['>>>=', 'shift-right-unsigned-assign-number', 'shift-right-unsigned-number'],
];

test('each operator on numbers is accepted under its own rule', LIMIT, async (t) => {
  for (const [value, rule] of ACCEPTED) {
    const found = await checked(t, body(value), {}, {});
    assert.deepEqual(found.rejections, [], value);
    assert.ok(found.rules.includes(rule), `${value}: ${found.rules.join()}`);
  }
});

test('each compound form on a number counts under its own ID and that of the operator', LIMIT, async (t) => {
  for (const [token, own, rule] of COMPOUND) {
    const found = await checked(t, statements(`r ${token} y;`), {}, {});
    assert.deepEqual(found.rejections, [], token);
    assert.ok(found.rules.includes(own) && found.rules.includes(rule), `${token}: ${found.rules.join()}`);
  }
});

test('each compound form on a number field of a record is accepted too, and its edges are tried', LIMIT, async (t) => {
  const field = (token: string) => `interface Cell { n: number }\nexport function f(c: Cell, y: number): number { c.n ${token} y; return c.n; }`;
  for (const [token, own, rule] of COMPOUND) {
    const found = await checked(t, field(token), {}, {});
    assert.deepEqual(found.rejections, [], token);
    assert.ok(found.rules.includes(own) && found.rules.includes(rule), `${token}: ${found.rules.join()}`);
  }
  const [fn] = await lower(field('&='), [{ symbol: 'f' }]);
  const tried = new Set<string>();
  for (const input of inputsOf(fn!)) tried.add((input.arguments[1] as { value: string }).value);
  assert.ok(tried.has(numberText(2 ** 32 + 1)));
});

const bits = () => readFileSync(new URL('../../semantics/bits.vpr', import.meta.url), 'utf8');
const source = `
export function ops(x: number, y: number): number { let r = x; r >>>= y; return (r & y) | ~x ^ (x << y) >> y; }
export function plain(x: number): number { return x + 1; }
`;

test('a program holds the functions of its bit operators, with those that they call, and no other', LIMIT, async () => {
  const [ops, plain] = await lower(source, [{ symbol: 'ops', ensures: ['result === (result | 0)'] }, { symbol: 'plain' }]);
  const program = emitProgram(ops!);
  const prelude = bits().slice(0, bits().indexOf('\nfunction ') + 1);
  assert.equal(program.text.split(prelude).length, 2, 'the domains, once');
  assert.deepEqual(program.members.slice(0, -1).sort(), ['js_bit_and', 'js_bit_not', 'js_bit_or', 'js_bit_xor', 'js_int32_magnitude',
    'js_shift_left', 'js_shift_right', 'js_shift_right_unsigned', 'js_to_int32']);
  for (const name of program.members.slice(0, -1)) assert.equal(program.text.split(`\nfunction ${name}(`).length, 2, name);
  assert.match(program.text, /:= js_shift_right_unsigned\(/);
  assert.match(program.text, /ensures .*js_bit_or\(r_result, /);
  const other = emitProgram(plain!);
  assert.deepEqual(other.members.slice(0, -1), []);
  assert.doesNotMatch(other.text, /BitVec 32|js_to_int32/);
});

// The conversion of semantics/bits.vpr, step by step in Node: the cases of its exponent against ToInt32, on the
// edges and on random numbers. Silicon is held to the same in tests/backend/operators-prelude.test.ts.
function fromBits(x: number): number {
  if (Number.isNaN(x)) return 0;
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const word = view.getBigUint64(0);
  const e = (word >> 52n) & 2047n;
  const m = (word & 4503599627370495n) | 4503599627370496n;
  const low = e >= 1075n ? (e >= 1107n ? 0n : BigInt.asUintN(64, m << (e - 1075n))) : (e >= 1023n ? m >> (1075n - e) : 0n);
  const magnitude = Number(BigInt.asIntN(32, low));
  return (word >= 2n ** 63n ? -magnitude : magnitude) | 0;
}

test('the cases of the exponent give ToInt32, on the edges and on random numbers', () => {
  for (const x of [...EDGES, ...randomNumbers(200_000, 7)]) assert.equal(fromBits(x), x | 0, String(x));
});

test('the rules of the bit operators use functions of bits.vpr, and each domain function there is used', () => {
  const text = bits();
  const domain = [...text.matchAll(/^ {2}function (js_\w+)\([^()]*\): \w+ interpretation "[^"]+"$/gm)].map((found) => found[1]!);
  const bodies = [...text.matchAll(/^function (js_\w+)\(/gm)].map((found) => found[1]!);
  const used = rules.filter((rule) => rule.capability === 'scalar.number-bits' || rule.capability === 'scalar.number-shift')
    .flatMap((rule) => rule.viper?.match(/js_\w+/g) ?? []);
  assert.deepEqual([...used, 'js_to_int32', 'js_int32_magnitude'].sort(), [...bodies].sort());
  const code = text.slice(text.indexOf('\nfunction '));
  for (const name of domain) assert.ok(code.includes(`${name}(`), name);
});
