// Concatenation of strings (doc/viper-ts-strings-design.md, "`.length` and concatenation"): `+` and `+=` on two
// strings are the solver's concatenation of their code units.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../../src/evaluate.ts';
import type { Expression, FunctionIr } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };

test('+ and += on strings, also of a narrowed one, with rules of their own', LIMIT, async (t) => {
  const source = `export function f(s: string, u: string | null): string {
  let out = s + "a";
  out += s;
  return u === null ? out : out + u;
}`;
  const found = await checked(t, source);
  assert.deepEqual(found.rejections, []);
  for (const id of ['add-string', 'add-assign-string', 'narrow']) assert.ok(found.rules.includes(id), found.rules.join());
  assert.ok(!found.rules.some((id) => id === 'add' || id === 'add-assign'), found.rules.join());
  const [f] = await lower(source, [{ symbol: 'f', ensures: ['result.length >= s.length + 0', '(s + s).length >= s.length'] }]) as FunctionIr[];
  const { text } = emitProgram(f!);
  assert.match(text, /:= js_str_cat\(v0_s, js_str_one\(js_unit\(97\)\)\)\n/);
  assert.match(text, /:= js_str_cat\(v\d+_out, v0_s\)\n/);
  assert.match(text, /\(js_str_len\(js_str_cat\(v0_s, v0_s\)\) >= js_str_len\(v0_s\)\)/);
});

const REFUSED: Record<string, [string, string]> = {
  'a number': ['return s + 1;', 'add does not accept string and number'],
  'a bigint added to it': ['let t = s; t += 1n; return t;', 'add does not accept string and bigint'],
  'a subtraction': ['return s - s;', 'subtract does not accept string and string'],
  'another update': ['let t = s; t -= s; return t;', '-= needs a bigint or a number, not a string'],
  'an increment': ['let t = s; t++; return t;', '++ needs a bigint or a number, not a string'],
};

for (const [name, [body, message]] of Object.entries(REFUSED)) {
  test(`concatenation, refused: ${name}`, LIMIT, async (t) => {
    // The compiler refuses some of these itself, so it is not asked.
    const found = await checked(t, `export function f(s: string): string {\n  // @ts-nocheck\n  ${body} }`).catch((error) => error);
    const messages = found.rejections?.map((one: { message: string }) => one.message) ?? found.diagnostics.map((one: { message: string }) => one.message);
    assert.ok(messages.some((one: string) => one.includes(message) || one.includes('TS2')), messages.join());
  });
}

// JavaScript would convert `null` or `undefined` to text, and the subset has no implicit coercion (doc/SPEC-DRAFT.md).
const COERCED: Record<string, string> = {
  '+= on such a variable': 'let t = x; t += "b"; return s;',
  '+= on such a parameter': 'x += "a"; return s;',
  '+= of such a value': 'let t = s; t += x; return t;',
  'the left operand': 'return x + "b";',
  'the right operand': 'return s + x;',
  'a ? : with such a side': 'return s + (s === "a" ? x : "b");',
  'a field': 'return c.u + "a";',
  '+= on a field': 'c.u += "a"; return s;',
  'behind a guard of another variable': 'return y === null ? s : s + x;',
};

test('concatenation is refused as unsupported code where a side can be null or undefined', LIMIT, async (t) => {
  for (const [name, body] of Object.entries(COERCED)) {
    const found = await checked(t, `export interface C { u: string | null }
export function f(s: string, x: string | undefined, y: string | null, c: C): string { ${body} }`,
    { f: { effects: [{ root: 'c', field: 'u', mode: 'write' }], invariants: [] } });
    assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE', `${name}: ${JSON.stringify(found.rejections)}`);
    assert.match(found.rejections[0]!.message, /can be null or undefined/, name);
  }
});

test('a guard or an assignment in the source lets a value that can be null or undefined be concatenated', LIMIT, async (t) => {
  const found = await checked(t, `export function f(s: string, x: string | undefined, y: string | null): string {
  let t = s;
  if (x !== undefined) t += x;
  let u = y;
  u = "a";
  u += "b";
  return y === null ? t + u : y + t;
}`);
  assert.deepEqual(found.rejections, []);
});

test('the evaluation concatenates, up to a length', () => {
  const literal = (value: string): Expression => ({ kind: 'literal', type: 'string', value } as Expression);
  const add = (left: Expression, right: Expression): Expression => ({ kind: 'binary', operator: '+', type: 'string', left, right } as Expression);
  const environment = { variable: () => undefined };
  assert.equal(evaluate(add(literal('\ud800'), literal('\udc00')), environment), '\ud800\udc00');
  assert.equal(evaluate(add(literal('a'.repeat(65_535)), literal('b')), environment), `${'a'.repeat(65_535)}b`);
  assert.equal(evaluate(add(literal('a'.repeat(65_536)), literal('b')), environment), undefined);
});
