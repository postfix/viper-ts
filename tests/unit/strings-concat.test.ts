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

// JavaScript converts `null` and `undefined` to text. The model has no such conversion, so each side that can be one
// by its type has the obligation that it is a string there (R-SEM-03), also behind a guard or a precondition.
test('a side that can be null or undefined is accepted, with an obligation that it is a string there', LIMIT, async (t) => {
  const source = `export interface C { u: string | null }
export function f(s: string, x: string | undefined, c: C): string {
  let t: string = s;
  t += x;
  c.u += "a";
  return t + (s === "a" ? x : "b") + x + c.u;
}`;
  const contracts = { f: { effects: [{ root: 'c', field: 'u', mode: 'write' as const }], invariants: [] } };
  const found = await checked(t, source, contracts);
  assert.deepEqual(found.rejections, []);
  const [f] = await lower(source, [{ symbol: 'f', requires: ['x !== undefined'], effects: ['w c.u'] }]) as FunctionIr[];
  const narrowed = emitProgram(f!).obligations.filter(({ kind }) => kind === 'narrowing');
  assert.equal(narrowed.length, 5);
});

test('the evaluation concatenates, up to a length', () => {
  const literal = (value: string): Expression => ({ kind: 'literal', type: 'string', value } as Expression);
  const add = (left: Expression, right: Expression): Expression => ({ kind: 'binary', operator: '+', type: 'string', left, right } as Expression);
  const environment = { variable: () => undefined };
  assert.equal(evaluate(add(literal('\ud800'), literal('\udc00')), environment), '\ud800\udc00');
  assert.equal(evaluate(add(literal('a'.repeat(65_535)), literal('b')), environment), `${'a'.repeat(65_535)}b`);
  assert.equal(evaluate(add(literal('a'.repeat(65_536)), literal('b')), environment), undefined);
});

// An update stores its result in the target, which wraps it where the target can also be `null` or `undefined`.
test('an update of a variable or a field that can be null records the wrap', LIMIT, async (t) => {
  const sources = [
    'export function f(x: string | undefined): string { x += "b"; return "a"; }',
    'export function f(n: bigint | null): bigint { if (n !== null) n++; return 1n; }',
    'export interface C { n: bigint | null }\nexport function f(c: C): bigint { if (c.n !== null) c.n++; return 1n; }',
  ];
  for (const [i, source] of sources.entries()) {
    const contracts: Parameters<typeof checked>[2] = {};
    if (i === 2) contracts.f = { effects: [{ root: 'c', field: 'n', mode: 'write' }], invariants: [] };
    const found = await checked(t, source, contracts);
    assert.ok(found.rules.includes('wrap-tagged'), `${source}: ${found.rules.join()}`);
  }
});
