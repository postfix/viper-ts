// Calls with arrays: the arguments, the effects and clauses at the call, and the sets of locations
// (M6 design "Calls").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceFunction } from '../../src/evidence/trace.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { Work } from '../../src/evaluate.ts';
import { lowerControl, type Controlled } from './fixtures/controlled.ts';

const LIMIT = { timeout: 600_000 };

async function programOf(source: string, contracts: Controlled[]) {
  const all = await lowerControl(source, contracts);
  const fn = all.at(-1)!;
  const program = emitProgram(fn);
  assert.equal(textProblem(program.text, fn), undefined, program.text);
  return { ...program, fn, body: program.text.slice(program.text.indexOf('method m_f(')),
    header: program.text.slice(program.text.indexOf('method m0_'), program.text.indexOf('method m_f(')) };
}
const lines = (body: string, ...wanted: RegExp[]) => {
  let at = 0;
  for (const line of wanted) {
    const found = line.exec(body.slice(at));
    assert.ok(found, `${line}\n${body}`);
    at += found.index + found[0].length;
  }
};
const kinds = (obligations: { kind: string }[], kind: string) => obligations.filter((one) => one.kind === kind).length;

const SET0 = 'export function set0(a: bigint[]): bigint { a[0] = 0n; return 0n; }\n';
const set0: Controlled = { symbol: 'set0', requires: ['a.length > 0'], effects: ['w a.[]'] };

test('a call passes the set of locations and checks the effects on elements for the argument', LIMIT, async () => {
  const { body, header, obligations } = await programOf(
    `${SET0}export function f(a: bigint[], b: bigint[]): bigint { set0(a); return b[0]!; }`,
    [set0, { symbol: 'f', requires: ['a.length > 0 && b.length > 0'], effects: ['w a.[]', 'r b.[]'] }]);
  lines(body, /assert \(v0_a == v0_a \|\| \(v0_a != v0_a && v0_a != v1_b\)\)\n/, /:= m0_set0\(v0_a, js_locs_bigint\)\n/);
  assert.deepEqual([kinds(obligations, 'call_effect'), kinds(obligations, 'call_requires'), kinds(obligations, 'call_transfer')], [1, 1, 1]);
  // What the callee does not write stays, in its header and so in its own program.
  const kept = 'ensures forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint && !(l == js_slot(v0_a, js_slot_k(l)) && 0 <= js_slot_k(l) && js_slot_k(l) < js_length(v0_a)) ==> l.js_el_bigint == old(l.js_el_bigint)\n';
  assert.ok(header.includes(kept), header);
  assert.ok(emitProgram((await lowerControl(SET0, [set0]))[0]!).text.includes(kept));
  // And in the caller, which writes through a call.
  assert.ok(body.includes('!(l == js_slot(v0_a, js_slot_k(l)) && 0 <= js_slot_k(l) && js_slot_k(l) < js_length(v0_a)) ==> l.js_el_bigint == old('), body);
});

test('a callee that writes nothing keeps every location', LIMIT, async () => {
  const { header } = await programOf(
    'export function first(a: bigint[]): bigint { return a[0]!; }\n' +
    'export function f(a: bigint[]): bigint { return first(a); }',
    [{ symbol: 'first', requires: ['a.length > 0'], effects: ['r a.[]'] }, { symbol: 'f', requires: ['a.length > 0'], effects: ['r a.[]'] }]);
  assert.ok(header.includes('ensures forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint ==> l.js_el_bigint == old(l.js_el_bigint)\n'), header);
});

test('a callee that makes arrays gets no set of the caller, and the program declares its field', LIMIT, async () => {
  const MAKE = 'export function make(x: bigint): bigint { const c = [x]; return c[0]!; }\n';
  const make: Controlled = { symbol: 'make', ensures: ['result === x'] };
  const { body, text } = await programOf(`${MAKE}export function f(x: bigint): bigint { return make(x); }`, [make, { symbol: 'f' }]);
  assert.match(body, /:= m0_make\(v0_x, Set\[Ref\]\(\)\)\n/);
  assert.ok(text.includes('field js_el_bigint: Int\n') && !text.includes('js_init_array'), text);
});

test('an array that was made is passed with the set that holds its locations', LIMIT, async () => {
  const { body } = await programOf(
    `${SET0}export function f(): bigint { const c = [1n]; set0(c); return c[0]!; }`, [set0, { symbol: 'f' }]);
  lines(body, /js_set_bigint := js_set_bigint union /, /:= m0_set0\(v0_c, js_set_bigint\)\n/);
});

test('a clause of a callee that reads an element is asserted behind the facts of its index', LIMIT, async () => {
  const { body, obligations } = await programOf(
    'export function at(a: bigint[], i: number): bigint { return a[i]!; }\n' +
    'export function f(a: bigint[], j: number): bigint { return at(a, j); }',
    [{ symbol: 'at', requires: ['i >= 0 && i < a.length', 'a[i] > 0n'], effects: ['r a.[]'] },
      { symbol: 'f', requires: ['a.length > 0'], effects: ['r a.[]'] }]);
  const asserted = /assert (js_ix_whole\(v1_j\) && js_ix_compare\(v1_j, js_length\(v0_a\)\) && [^\n]*js_ix_get_bigint\(v0_a, js_ix_key\(v1_j\)\)[^\n]*)\n/.exec(body);
  assert.ok(asserted, body);
  // The read inside fails with an error of its own, which belongs to the clause at this call.
  const found = obligations.find((one) => one.kind === 'call_requires' && one.callee!.id === 'requires[1]')!;
  const line = body.split('\n').findIndex((one) => one.includes(asserted[1]!));
  assert.equal(found.silverSpan.endColumn - found.silverSpan.startColumn, asserted[1]!.length, `${line}`);
  const read = body.split('\n')[line]!.indexOf('js_ix_get_bigint') + 1;
  const error = {
    kind: 'application.precondition', reason: 'assertion.false', member: 'm_f', message: '',
    start: { line: found.silverSpan.startLine, column: read }, end: { line: found.silverSpan.startLine, column: read + 10 },
  };
  const judged = judgeProof(obligations, { outcome: 'verification_failure', result: { errors: [error] } } as never);
  assert.deepEqual(judged.unmatched, []);
  assert.deepEqual(judged.obligations.filter((one) => one.state === 'REJECTED').map((one) => one.callee?.id), ['requires[1]']);
});

test('a loop that calls a writer keeps the permissions and names the passed array in its frame line', LIMIT, async () => {
  const { body } = await programOf(
    `${SET0}export function f(a: bigint[], b: bigint[]): bigint { let i = 0n; while (i < 3n) { set0(a); i++; } return b[0]!; }`,
    [set0, { symbol: 'f', requires: ['a.length > 0 && b.length > 0'], effects: ['w a.[]', 'r b.[]'], invariants: [['i >= 0n']] }]);
  assert.ok(body.includes('invariant forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint ==> acc(l.js_el_bigint)\n'), body);
  // In the loop: the line of the requires has the same text.
  assert.match(body, /\n +invariant forall k: Int :: \{js_slot\(v0_a, k\)\} [^\n]*js_slot\(v0_a, k\) in js_locs_bigint\n/);
  assert.ok(body.includes('invariant forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint && !(l == js_slot(v0_a, js_slot_k(l)) && 0 <= js_slot_k(l) && js_slot_k(l) < js_length(v0_a)) ==> l.js_el_bigint == old[l_loop0]('), body);
});

test('an array argument is a name of an array of the same elements', LIMIT, async () => {
  for (const [body, message] of [
    ['return set0([1n]);', /whole value|variable/], ['return set0(p ? a : b);', /must be a variable/],
  ] as const) {
    await assert.rejects(programOf(`${SET0}export function f(a: bigint[], b: bigint[], p: boolean): bigint { ${body} }`,
      [set0, { symbol: 'f' }]), message, body);
  }
});

test('a trace runs the callee on the same array', LIMIT, async () => {
  const [, fn] = await lowerControl(`${SET0}export function f(a: bigint[]): bigint { set0(a); return a[0]!; }`,
    [set0, { symbol: 'f', effects: ['w a.[]'] }]);
  const got = traceFunction(fn!, {
    arguments: [{ type: 'record', ref: 'o0' }], objects: [{ id: 'o0', elements: [{ type: 'bigint', value: '7' }] }],
  }, new Work(1e9));
  assert.deepEqual(got, { end: 'returned', value: { type: 'bigint', value: '0' },
    heap: [{ id: 'o0', length: 1, elements: { 0: { type: 'bigint', value: '0' } } }] });
});

test('a literal index in a clause of a callee is a constant at the call', LIMIT, async () => {
  const { body } = await programOf(
    'export function at(a: bigint[], i: number): bigint { return a[i]!; }\n' +
    'export function f(a: bigint[]): bigint { const j = 0; return at(a, j); }',
    [{ symbol: 'at', requires: ['i >= 0 && i < a.length && a[i] > 0n', 'a[0] > 0n'], effects: ['r a.[]'] },
      { symbol: 'f', requires: ['a.length > 0'], effects: ['r a.[]'] }]);
  lines(body, /assert js_ix_whole\(v1_j\) [^\n]*js_ix_get_bigint\(v0_a, js_ix_key\(v1_j\)\)/, /assert \(js_ix_get_bigint\(v0_a, 0\) > 0\)\n/, /:= m0_at\(v0_a, v1_j, js_locs_bigint\)\n/);
});

const BUMP = 'export function bump(x: number[]): number { x[0]! += 1; return 0; }\n';
const bump: Controlled = { symbol: 'bump', requires: ['x.length > 0'], ensures: ['result === 0'], effects: ['w x.[]'] };

// JavaScript computes the array and the index of an update once.
test('a trace computes the index of an update once, also when it is a call that writes', LIMIT, async () => {
  const zero = { type: 'number', value: '0000000000000000' } as const;
  const input = { arguments: [{ type: 'record', ref: 'o0' } as const], objects: [{ id: 'o0', elements: [zero] }] };
  for (const [body, value, invariants] of [
    ['a[bump(a)]! += 10; return a[0]!;', 11, []],
    ['a[bump(a)]!++; return a[0]!;', 2, []],
    ['let n = 0; while (n < 1) { a[bump(a)]! += 10; n++; } return a[0]!;', 11, [['a[0] === old(a[0]) + 11 * n']]],
  ] as const) {
    const [, fn] = await lowerControl(`${BUMP}export function f(a: number[]): number { ${body} }`,
      [bump, { symbol: 'f', requires: ['a.length > 0'], effects: ['w a.[]'], invariants: invariants.map((one) => [...one]) }]);
    const got = traceFunction(fn!, input, new Work(1e9));
    assert.equal(got.end, 'returned', `${body} ${JSON.stringify(got)}`);
    // The invariant of the loop holds in Node, so no clause is false.
    assert.equal(got.first, undefined, body);
    assert.equal(Buffer.from((got as { value: { value: string } }).value.value, 'hex').readDoubleBE(), value, body);
  }
});

test('what an update holds is no variable of the state at a false clause', LIMIT, async () => {
  const [, fn] = await lowerControl(
    'export function id(x: number): number { return x; }\n' +
    'export function f(a: number[]): number { let n = 0; while (n < 1) { a[0]! += id(n); n++; } return a[0]!; }',
    [{ symbol: 'id', requires: ['x > 0'], ensures: ['result === x'] }, { symbol: 'f', requires: ['a.length > 0'], effects: ['w a.[]'], invariants: [['true']] }]);
  const got = traceFunction(fn!, { arguments: [{ type: 'record', ref: 'o0' }], objects: [{ id: 'o0', elements: [{ type: 'number', value: '0000000000000000' }] }] }, new Work(1e9));
  assert.ok(got.first, JSON.stringify(got));
  assert.deepEqual(got.first.state.map(({ name }) => name).filter((name) => name === ''), []);
});

test('a variable that the loop assigns and passes to a writer keeps the write effect in its line', LIMIT, async () => {
  const { body } = await programOf(
    `${SET0}export function f(a: bigint[], b: bigint[]): bigint { let c = a; let i = 0; while (i < 3) { set0(c); c = c === a ? b : a; i++; } return 0n; }`,
    [set0, { symbol: 'f', requires: ['a.length > 0 && b.length > 0'], effects: ['w a.[]', 'r b.[]'], invariants: [['c.length > 0']] }]);
  // Only a has the write effect: a line in the mode read would take b too.
  assert.ok(body.includes('invariant (v2_c == v0_a || (v2_c != v0_a && v2_c != v1_b))\n'), body);
});
