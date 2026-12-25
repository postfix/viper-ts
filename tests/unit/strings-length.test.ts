// `.length` (doc/viper-ts-strings-design.md, "`.length` and concatenation"): the number is converted from the
// integer length, and a comparison of lengths with each other or with an integral constant stays on integers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../../src/evaluate.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { inTemporaries } from '../../src/lower/temporaries.ts';
import { emitPrecondition, emitProgram } from '../../src/silver/emit.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
const CONVERTED = 'js_num_u(js_bits64(js_str_len(v0_s)))';
const OPERATORS = { '===': '==', '!==': '!=', '<': '<', '<=': '<=', '>': '>', '>=': '>=' } as const;
type Operator = keyof typeof OPERATORS;
const NODE: Record<Operator, (a: number, b: number) => boolean> = {
  '===': (a, b) => a === b, '!==': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
};
const INTEGERS: Record<Operator, (a: bigint, b: bigint) => boolean> = {
  '===': (a, b) => a === b, '!==': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
};
// Integral constants, as they are written. Above 2^53 the text is another number than its digits.
const CONSTANTS = ['0', '-0', '-1', '1', '2', '1000', '4294967296', '9007199254740991', '9007199254740992',
  '9007199254740993', '1e300', '-9007199254740994', '- -3'];
const LENGTHS = [0, 1, 2, 3, 999, 1000, 1001, 2 ** 31, 2 ** 32, 2 ** 52, 2 ** 53 - 2, 2 ** 53 - 1];
const value = (text: string): number => Number(new Function(`return (${text});`)());

test('a comparison of a length with an integral constant is written on integers, and Node agrees', LIMIT, async () => {
  const cases = (Object.keys(OPERATORS) as Operator[])
    .flatMap((operator) => CONSTANTS.flatMap((constant) => [[operator, constant, false], [operator, constant, true]] as const));
  const source = cases.map(([operator, constant, swapped], i) => {
    const [a, b] = swapped ? [constant, 's.length'] : ['s.length', constant];
    return `export function f${i}(s: string): boolean { return ${a} ${operator} ${b}; }`;
  }).join('\n');
  const functions = await lower(source, cases.map((_, i) => ({ symbol: `f${i}` }))) as FunctionIr[];
  for (const [i, [operator, constant, swapped]] of cases.entries()) {
    const { text } = emitProgram(functions[i]!);
    const side = '(js_str_len\\(v0_s\\)|\\d+|\\(-\\d+\\))';
    const found = new RegExp(` := \\(${side} (==|!=|<|<=|>|>=) ${side}\\)\\n`).exec(text);
    assert.ok(found, `${operator} ${constant}\n${text}`);
    assert.equal(found[2], OPERATORS[operator]);
    assert.doesNotMatch(text, /js_num|JSNumber/, `${operator} ${constant}`);
    const read = (one: string, length: number) => (one === 'js_str_len(v0_s)' ? BigInt(length) : BigInt(one.replace(/[()]/g, '')));
    for (const length of [...LENGTHS, Math.abs(value(constant))].filter((one) => one <= 2 ** 53 - 1)) {
      const [a, b] = swapped ? [value(constant), length] : [length, value(constant)];
      assert.equal(INTEGERS[operator](read(found[1]!, length), read(found[3]!, length)), NODE[operator](a, b),
        `${a} ${operator} ${b}: ${found[0]}`);
    }
  }
});

const CONVERTING: Record<string, string> = {
  'a fraction': 'return s.length < 0.5;',
  'infinity': 'return s.length < 1e400;',
  'a number variable': 'return s.length === n;',
  'a stored length': 'const m = s.length; return m === 0;',
  'a choice of a length': 'return (n > 0 ? s.length : 0) === 0;',
  'arithmetic on a length': 'return s.length + 1 > 0;',
  'arithmetic on the constant': 'return s.length === 1 + 1;',
  'a division by zero as constant': 'return s.length === 0 / 0;',
};

for (const [name, body] of Object.entries(CONVERTING)) {
  test(`a length is converted: ${name}`, LIMIT, async () => {
    const [fn] = await lower(`export function f(s: string, n: number): boolean { ${body} }`, [{ symbol: 'f' }]) as FunctionIr[];
    const { text } = emitProgram(fn!);
    assert.ok(text.includes(CONVERTED), text);
    assert.ok(text.includes('function js_num_u(b: JSBits64): JSNumber interpretation "(_ to_fp_unsigned 11 53) RNE"'), text);
  });
}

test('lengths of two strings, in clauses, of a literal and of a narrowed string', LIMIT, async (t) => {
  const source = `interface C { t: string }
export function f(s: string, u: string | null, c: C): number { return u !== null && u.length < c.t.length ? s.length : "ab".length; }`;
  const found = await checked(t, `interface C { t: string }
export function f(s: string): boolean { return s.length > 0; }`);
  assert.deepEqual(found.rejections, []);
  assert.ok(found.rules.includes('length-string'), found.rules.join());
  const [f] = await lower(source, [{ symbol: 'f', effects: ['r c.t'],
    requires: ['s.length > 0', 's.length >= c.t.length'], ensures: ['u !== null || result === 2'] }]) as FunctionIr[];
  const { text } = emitProgram(f!);
  assert.match(text, /\n {2}requires \(js_str_len\(v0_s\) > 0\)\n/);
  assert.match(text, /\n {2}requires \(js_str_len\(v0_s\) >= js_str_len\(v2_c\.f\d+_t\)\)\n/);
  assert.match(text, /\(js_str_len\(t\d+\) < js_str_len\(t\d+\)\)/);
  assert.match(text, /:= js_narrow_string\(v1_u_t, v1_u\)/);
  // The language: no string is longer. It is stated for the string inputs, also in the precondition program.
  for (const program of [text, emitPrecondition(f!).text]) {
    assert.match(program, /\n {2}requires js_str_len\(v0_s\) <= 9007199254740991\n/);
    assert.match(program, /\n {2}requires js_str_len\(v1_u\) <= 9007199254740991\n/);
    assert.match(program, /\n {2}requires js_str_len\(v2_c\.f\d+_t\) <= 9007199254740991\n/);
  }
});

test('a target without .length states no bound', LIMIT, async () => {
  const [f] = await lower('export function f(s: string): string { return s; }', [{ symbol: 'f' }]) as FunctionIr[];
  assert.doesNotMatch(emitProgram(f!).text, /js_str_len\(v0_s\)|js_num_u/);
});

test('the value of .length in the evaluation is that of JavaScript', LIMIT, async () => {
  const [f] = await lower('export function f(s: string): number { return s.length + 1; }', [{ symbol: 'f' }]) as FunctionIr[];
  const statement = inTemporaries(f!.body).body.find((one) => one.kind === 'assign')!;
  assert.ok(statement.kind === 'assign' && statement.value.kind === 'length');
  assert.equal(evaluate(statement.value, { variable: () => '\ud800\udc00' }), 2);
});

test('a field named length is a field', LIMIT, async () => {
  const source = 'interface C { length: number }\nexport function f(c: C): number { return c.length; }';
  const [f] = await lower(source, [{ symbol: 'f', effects: ['r c.length'] }]) as FunctionIr[];
  assert.doesNotMatch(emitProgram(f!).text, /js_str_len|js_num_u/);
});
