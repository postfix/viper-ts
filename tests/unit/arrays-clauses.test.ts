// Elements in clauses, `a[e]` and `old(a[e])`: what is accepted, what is written and what has to be shown
// (M6 design "Clauses").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { divisionsOf } from '../../src/analysis.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { lowerControl } from './fixtures/controlled.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };

test('a clause reads an element through a function that needs the index to be inside the array', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[], i: number): bigint { return a[i]!; }', [{
    symbol: 'f', effects: ['r a.[]'],
    requires: ['i >= 0 && i < a.length && Math.trunc(i) === i', 'a[i] > 0n'],
    ensures: ['result === old(a[i])'],
  }]);
  const { text, obligations } = emitProgram(fn!);
  const read = 'js_ix_get_bigint(v0_a, js_ix_key(v1_i))';
  const facts = 'js_ix_whole(v1_i) && js_ix_compare(v1_i, js_length(v0_a)) && ';
  assert.ok(text.includes(`\n  requires ${facts}(${read} > 0)\n`), text);
  assert.ok(text.includes(`\n  ensures ${facts}(r_result == old(${read}))\n`), text);
  assert.match(text, /\nfunction js_ix_get_bigint\(a: Ref, k: Int\): Int\n {2}requires !\(0 > k \|\| k >= js_length\(a\)\)\n {2}requires acc\(js_slot\(a, k\)\.js_el_bigint, wildcard\)\n/);
  assert.match(text, /\nfunction js_ix_key\(x: JSNumber\): Int\n/);
  assert.equal(textProblem(text, fn!), undefined);
  assert.deepEqual(obligations.filter(({ kind }) => kind === 'contract_index').map(({ clauseId }) => clauseId),
    ['requires[1]', 'ensures[0]']);
  assert.deepEqual(divisionsOf(fn!).map(({ kind, clauseId }) => `${kind} ${clauseId}`),
    ['contract_index requires[1]', 'contract_index ensures[0]']);
});

test('a constant index is its own key, and one that is no index has the key -1', LIMIT, async () => {
  const [fn] = await lower('export function f(a: boolean[]): boolean { return true; }', [{
    symbol: 'f', effects: ['r a.[]'], requires: ['a.length > 0'], ensures: ['a[0]', 'a[-0]', 'a[1.5] || a[-1]'],
  }]);
  const { text, obligations } = emitProgram(fn!);
  assert.ok(text.includes('\n  ensures js_ix_get_boolean(v0_a, 0)\n  ensures js_ix_get_boolean(v0_a, 0)\n'), text);
  assert.ok(text.includes('(js_ix_get_boolean(v0_a, -1) || js_ix_get_boolean(v0_a, -1))'), text);
  assert.equal(obligations.filter(({ kind }) => kind === 'contract_index').length, 4);
  assert.equal(textProblem(text, fn!), undefined);
});

test('an index that itself reads an element has no facts, so that nothing is read outside its clause', LIMIT, async () => {
  const [fn] = await lower('export function f(a: number[], b: number[]): boolean { return true; }', [{
    symbol: 'f', effects: ['r a.[]', 'r b.[]'], requires: ['b.length > 0', 'a[b[0]!]! > 0'],
  }]);
  const { text, obligations } = emitProgram(fn!);
  assert.ok(text.includes('\n  requires js_num_lt(js_num(js_bits64(0)), js_ix_get_number(v0_a, js_ix_key(js_ix_get_number(v1_b, 0))))\n')
    || text.includes('js_ix_get_number(v0_a, js_ix_key(js_ix_get_number(v1_b, 0)))'), text);
  assert.ok(!text.includes('js_ix_whole(js_ix_get_number'), text);
  assert.equal(obligations.filter(({ kind }) => kind === 'contract_index').length, 2);
});

test('a clause needs the effect on the elements that it reads, and reads them from a name', LIMIT, async () => {
  const source = 'export function f(a: bigint[]): bigint { return 0n; }';
  await assert.rejects(lower(source, [{ symbol: 'f', requires: ['a[0] > 0n'] }]),
    /a\[\.\.\.\] needs \{ \\?"root\\?": \\?"a\\?", \\?"elements\\?": true/);
  await assert.rejects(lower(source, [{ symbol: 'f', effects: ['r a.[]'], ensures: ['old(a)[0] > 0n'] }]),
    /read from a name/);
});

// Under the tag of a value, and in a tagged `? :`, the program has a path that never reads the element, so its
// bound would not be checked: with `n === undefined`, `n !== a[1.5]` would hold without a read.
test('a read of an element is refused where a tag decides whether the program reads it', LIMIT, async () => {
  const source = 'export function f(a: bigint[], n: bigint | undefined, m: bigint | undefined, i: number): boolean { return true; }';
  for (const clause of ['n !== a[1.5]', 'n === a[i]', 'n !== old(a[i])', '(a[0] > 0n ? n : m) === n || a[0] <= 0n']) {
    await assert.rejects(lower(source, [{ symbol: 'f', effects: ['r a.[]'], ensures: [clause] }]), /a read of an element/, clause);
  }
  await assert.rejects(lower(source, [{ symbol: 'f', effects: ['r a.[]'], requires: ['n === a[1.5]'] }]), /a read of an element/);
  // Where no tag stands in the way, a read is accepted beside a tagged value.
  const [fn] = await lower(source, [{ symbol: 'f', effects: ['r a.[]'], requires: ['a.length > 0'], ensures: ['n === undefined || a[0] > 0n'] }]);
  assert.equal(emitProgram(fn!).obligations.filter(({ kind }) => kind === 'contract_index').length, 1);
});

test('a field that is no element is read under a tagged comparison', LIMIT, async () => {
  const source = 'export function f(p: { v: bigint }, n: bigint | undefined): boolean { return true; }';
  const [fn] = await lower(source, [{ symbol: 'f', effects: ['r p.v'], ensures: ['n !== p.v'] }]);
  assert.ok(emitProgram(fn!).text.includes('ensures '));
});

// Silicon gives the position of an assertion as a whole, the facts in front of the clause included: with any
// other position its error is that of no obligation.
test('the obligation of a clause stands at the whole assertion, facts included', LIMIT, async () => {
  const [fn] = await lowerControl('export function f(a: bigint[]): boolean { for (let i = 0; i < 2; i++) {} return true; }', [{
    symbol: 'f', effects: ['r a.[]'], invariants: [['a.length >= 0', 'a.length >= 0 && i >= 0', 'i >= 0']],
    ensures: ['a.length === 3', 'a.length > 0 && a.length < 3', 'result'],
  }]);
  const { text, obligations } = emitProgram(fn!);
  const lines = text.split('\n');
  const found = obligations.filter(({ kind }) => kind === 'postcondition' || kind === 'invariant_entry' || kind === 'invariant_kept');
  assert.equal(found.length, 9);
  for (const { silverSpan } of found) {
    const line = lines[silverSpan.startLine - 1]!;
    const written = line.trim().replace(/^(ensures|invariant) /, '');
    const whole = written.includes('js_ix_literal') ? written : written.replace(/^\((.*)\)$/, '$1');
    assert.equal(line.slice(silverSpan.startColumn - 1, silverSpan.endColumn - 1), whole);
  }
});
