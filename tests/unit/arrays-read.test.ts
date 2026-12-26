// Reads of elements, `a[e]`: what is accepted, and the program that reads (M6 design "Indexes", "Permissions").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { neededOf } from '../../src/analysis.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { lower } from './fixtures/lowered.ts';
import { checkSource } from './helpers/check.ts';

const LIMIT = { timeout: 600_000 };
const read = (a: string) => ({ symbol: 'f', effects: [`r ${a}`] });

test('an element of an array of each plain type is read, with ! or without', LIMIT, async () => {
  for (const type of ['bigint', 'number', 'boolean', 'string']) {
    const found = await checkSource(`export function f(a: ${type}[], i: number): ${type} { const x = a[i]!; return a[0]; }`,
      [], {}, { arrays: true });
    assert.deepEqual(found.rejections, [], type);
    const suffix = type === 'bigint' ? '' : `-${type}`;
    assert.ok(found.rules.includes(`read-element${suffix}`), found.rules.join());
  }
});

const REFUSED: Record<string, [body: string, message: RegExp]> = {
  'a bigint index': ['return a[0n];', /index/],
  'a string index': ["return a['0'];", /index/],
  'an index of a number': ['return n[0];', /is not supported|no array/],
  'an optional element access': ['return a?.[0];', /\?\./],
  '! on something else': ['return n!;', /not supported/],
};
for (const [name, [body, message]] of Object.entries(REFUSED)) {
  test(`refused element access: ${name}`, LIMIT, async () => {
    const found = await checkSource(`export function f(a: bigint[], n: bigint): bigint { ${body} }`, [], {}, { arrays: true });
    assert.equal(found.rejections.length > 0, true);
    assert.match(found.rejections.map(({ message: one }) => one).join('; '), message);
  });
}

const FIELD = 'field js_el_bigint: Int\n';

test('a read checks the effect, then the facts of the index and the bound, and reads the slot', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[], b: bigint[], i: number): bigint { return a[i]!; }', [read('a.[]')]);
  const { text, obligations } = emitProgram(fn!);
  assert.ok(text.includes(FIELD), text);
  assert.ok(text.includes('method m_f(v0_a: Ref, v1_b: Ref, v2_i: JSNumber, js_locs_bigint: Set[Ref]) returns (r_result: Int)\n'), text);
  assert.ok(text.includes('\n  requires forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint ==> acc(l.js_el_bigint)\n'), text);
  for (const a of ['v0_a', 'v1_b']) {
    assert.ok(text.includes(`\n  requires forall k: Int :: {js_slot(${a}, k)} 0 <= k && k < js_length(${a}) ==> js_slot(${a}, k) in js_locs_bigint\n`), text);
  }
  assert.ok(text.includes('\n  ensures forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint ==> acc(l.js_el_bigint)\n'), text);
  assert.ok(text.includes(`
  assert (v0_a == v0_a || (v0_a != v0_a && v0_a != v1_b))
  assert js_ix_whole(v2_i) && js_ix_compare(v2_i, js_length(v0_a))
  assert !(!js_num_eq(v2_i, js_of_index(js_to_index(v2_i))) || 0 > js_to_index(v2_i) || js_to_index(v2_i) >= js_length(v0_a))
  t0 := js_slot(v0_a, js_to_index(v2_i)).js_el_bigint
`), text);
  assert.equal(textProblem(text, fn!), undefined);
  assert.deepEqual(obligations.map(({ kind }) => kind).sort(),
    ['element_frame', 'frame', 'index_bounds', 'permission_return', 'read_effect', 'translation_check']);
  assert.deepEqual(neededOf(fn!).map(({ kind }) => kind), ['read_effect', 'index_bounds']);
});

test('a literal index is the slot itself, and one that is no index is never inside', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[]): bigint { const x = a[0]!; const y = a[1.5]!; return a[-1]!; }', [read('a.[]')]);
  const { text } = emitProgram(fn!);
  assert.match(text, /\n  assert 0 < js_length\(v0_a\)\n  t0 := js_slot\(v0_a, 0\)\.js_el_bigint\n/);
  assert.equal(text.match(/\n  assert false\n/g)?.length, 2, text);
});

test('an element read below && stands in the branch that reads it', LIMIT, async () => {
  const [fn] = await lower('export function f(a: boolean[], i: number): boolean { return i < a.length && a[i]!; }', [read('a.[]')]);
  const { text } = emitProgram(fn!);
  const body = text.slice(text.indexOf('method m_f('));
  assert.match(body, /\n  if \(t\d+\) \{\n {4}assert [^\n]*\n {4}assert js_ix_whole\(/);
});
