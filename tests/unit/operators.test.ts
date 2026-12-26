// The bitwise operators and shifts on numbers (doc/viper-ts-operators-design.md).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clauseEnvironment, evaluate } from '../../src/evaluate.ts';
import type { BinaryOperator, Expression } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';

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

test('on bigint the operators and their compound forms stay refused', LIMIT, async (t) => {
  // TypeScript itself refuses `>>>` on bigint.
  for (const [value] of ACCEPTED.filter(([value]) => !value.includes('>>>'))) {
    const found = await checked(t, body(value, 'bigint'), {}, {});
    assert.match(found.rejections.map((one) => one.message).join(), /does not accept bigint/, value);
  }
  for (const [token] of COMPOUND.filter(([token]) => token !== '>>>=')) {
    const found = await checked(t, statements(`r ${token} y;`, 'bigint'), {}, {});
    assert.match(found.rejections.map((one) => one.message).join(), /does not accept bigint/, token);
  }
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
