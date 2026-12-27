// Writes of elements and the write mode of element effects (M6 design "Permissions", "Effects", "Loops").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceFunction } from '../../src/evidence/trace.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { Work } from '../../src/evaluate.ts';
import { lowerControl } from './fixtures/controlled.ts';

const LIMIT = { timeout: 600_000 };

async function programOf(source: string, effects: string[], rest: { ensures?: string[]; invariants?: string[][] } = {}) {
  const [fn] = await lowerControl(source, [{ symbol: 'f', effects, ...rest }]);
  const program = emitProgram(fn!);
  assert.equal(textProblem(program.text, fn!), undefined);
  return { ...program, fn: fn!, body: program.text.slice(program.text.indexOf('method m_f(')) };
}
const kinds = (obligations: { kind: string }[], kind: string) => obligations.filter((one) => one.kind === kind).length;
const lines = (body: string, ...wanted: RegExp[]) => {
  let at = 0;
  for (const line of wanted) {
    const found = line.exec(body.slice(at));
    assert.ok(found, `${line}\n${body}`);
    at += found.index + found[0].length;
  }
};

test('a write checks the effect and the index and then stores in the location', LIMIT, async () => {
  const { body, obligations } = await programOf(
    'export function f(a: bigint[], b: bigint[]): bigint { a[0] = 1n; return b[0]!; }', ['w a.[]', 'r b.[]']);
  lines(body, /assert \(v0_a == v0_a \|\| \(v0_a != v0_a && v0_a != v1_b\)\)\n/, /assert 0 < js_length\(v0_a\)\n/,
    /js_slot\(v0_a, 0\)\.js_el_bigint := 1\n/);
  assert.equal(kinds(obligations, 'write_effect'), 1);
  assert.equal(kinds(obligations, 'index_bounds'), 2);
  // Only the array that is only read is said to keep its elements, and only where it is not the written one.
  assert.equal(kinds(obligations, 'frame'), 1);
  assert.ok(body.includes('\n  ensures (v1_b != v0_a) ==> forall k: Int :: {js_slot(v1_b, k)}'), body);
  assert.ok(!/ensures [^\n]*forall k: Int :: \{js_slot\(v0_a, k\)\}/.test(body), body);
});

test('the array, the index and the value are evaluated before the checks of the write', LIMIT, async () => {
  const { body } = await programOf(
    'export function f(a: bigint[], b: bigint[], i: number): bigint { a[i] = b[0]! + 1n; return 0n; }', ['w a.[]', 'r b.[]']);
  lines(body, /t\d+ := js_slot\(v1_b, 0\)\.js_el_bigint\n/, /t\d+ := \(t\d+ \+ 1\)\n/, /assert \(v0_a == v0_a /,
    /assert js_ix_whole\(v2_i\) && js_ix_compare\(v2_i, js_length\(v0_a\)\)\n/,
    /js_slot\(v0_a, js_to_index\(v2_i\)\)\.js_el_bigint := t\d+\n/);
});

test('an update reads and writes one location, with the index evaluated once', LIMIT, async () => {
  for (const [statement, value] of [['a[i] += 2n;', '2'], ['a[i]! += 2n;', '2'], ['a[i]++;', '1'], ['++a[i]!;', '1']] as const) {
    const { body, obligations } = await programOf(
      `export function f(a: bigint[], i: number): bigint { ${statement} return 0n; }`, ['w a.[]']);
    lines(body, /assert \(v0_a == v0_a [^\n]*\n/, /t\d+ := js_slot\(v0_a, js_to_index\(v1_i\)\)\.js_el_bigint\n/,
      new RegExp(`t\\d+ := \\(t\\d+ \\+ ${value}\\)\\n`), /assert \(v0_a == v0_a [^\n]*\n/,
      /js_slot\(v0_a, js_to_index\(v1_i\)\)\.js_el_bigint := t\d+\n/);
    assert.deepEqual([kinds(obligations, 'read_effect'), kinds(obligations, 'write_effect'), kinds(obligations, 'index_bounds')], [1, 1, 2], statement);
  }
});

test('an index that is computed is computed once', LIMIT, async () => {
  const { body } = await programOf(
    'export function f(a: number[], i: number): number { a[i + 1] += 2; return 0; }', ['w a.[]']);
  assert.equal(body.match(/js_num_add\(v1_i/g)?.length, 1, body);
});

test('a write without the write effect is an obligation that fails, not a refusal', LIMIT, async () => {
  const { body, obligations } = await programOf('export function f(a: bigint[]): bigint { a[0] = 1n; return 0n; }', ['r a.[]']);
  assert.equal(kinds(obligations, 'write_effect'), 1);
  assert.match(body, /\n {2}assert \(\(v0_a != v0_a\)\)\n/);
});

test('what is no element of a named array, or no number or bigint element, is refused', LIMIT, async () => {
  for (const [parameters, statement] of [
    ['a: bigint[]', 'a.length = 0;'], ['a: boolean[]', 'a[0] &&= true;'], ['a: string[]', 'a[0] += "x";'],
    ['a: bigint[], b: bigint[], p: boolean', '(p ? a : b)[0] = 1n;'], ['a: bigint[]', 'a![0] = 1n;'],
  ] as const) {
    await assert.rejects(programOf(`export function f(${parameters}): bigint { ${statement} return 0n; }`, ['w a.[]']),
      /cannot be assigned|is not supported|written only as|needs a bigint or a number|assignments with/, statement);
  }
});

const FRAME = (type: string, unless: string) =>
  `invariant forall l: Ref :: {l.js_el_${type}} l in js_locs_${type}${unless} ==> l.js_el_${type} == old[l_loop0](l.js_el_${type})\n`;

test('a loop that writes elements names the written arrays in its frame line', LIMIT, async () => {
  const { body, obligations } = await programOf(
    'export function f(a: bigint[], b: bigint[]): bigint { for (let i = 0; i < a.length; i++) { a[i] = b[i]!; } return 0n; }',
    ['w a.[]', 'r b.[]'], { invariants: [['i >= 0']] });
  assert.ok(body.includes(FRAME('bigint', ' && !(l == js_slot(v0_a, js_slot_k(l)) && 0 <= js_slot_k(l) && js_slot_k(l) < js_length(v0_a))')), body);
  for (const root of ['v0_a', 'v1_b']) assert.ok(body.includes(`js_slot(${root}, k) in js_locs_bigint\n`), body);
  assert.ok(kinds(obligations, 'loop_frame_entry') > 0);
  assert.equal(kinds(obligations, 'loop_frame_entry'), kinds(obligations, 'loop_frame_kept'));
});

test('a loop that only writes has the permission, the location and the frame lines', LIMIT, async () => {
  const { body } = await programOf(
    'export function f(a: bigint[]): bigint { for (let i = 0; i < 2; i++) { a[i] = 0n; } return 0n; }',
    ['w a.[]'], { invariants: [['i >= 0']] });
  assert.ok(body.includes('invariant forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint ==> acc(l.js_el_bigint)\n'), body);
  assert.ok(body.includes('js_slot(v0_a, k) in js_locs_bigint\n'), body);
  assert.ok(body.includes(FRAME('bigint', ' && !(l == js_slot(v0_a, js_slot_k(l)) && 0 <= js_slot_k(l) && js_slot_k(l) < js_length(v0_a))')), body);
});

test('a written array variable that the loop assigns cannot be named: no frame line', LIMIT, async () => {
  const { body } = await programOf(
    'export function f(a: bigint[], b: bigint[]): bigint { let c = a; for (let i = 0; i < 2; i++) { c[i] = 0n; c = b; } return 0n; }',
    ['w a.[]', 'w b.[]'], { invariants: [['i >= 0']] });
  assert.ok(!body.includes('== old[l_loop0](l.js_el_bigint)'), body);
  // The write effect still has to hold of the variable in each round.
  assert.ok(body.includes('invariant (v2_c == v0_a || v2_c == v1_b || (v2_c != v0_a && v2_c != v1_b))\n'), body);
});

test('a trace writes into the current array and leaves the one at entry', LIMIT, async () => {
  const [fn] = await lowerControl('export function f(a: bigint[], i: number): bigint { a[i] = 5n; return a[i]!; }',
    [{ symbol: 'f', effects: ['w a.[]'] }]);
  const input = (index: string) => ({
    arguments: [{ type: 'record' as const, ref: 'o0' }, { type: 'number' as const, value: index }],
    objects: [{ id: 'o0', elements: [{ type: 'bigint' as const, value: '1' }] }],
  });
  const inside = traceFunction(fn!, input('0000000000000000'), new Work(1e9));
  assert.deepEqual(inside, { end: 'returned', value: { type: 'bigint', value: '5' },
    heap: [{ id: 'o0', length: 1, elements: { 0: { type: 'bigint', value: '5' } } }] });
  assert.equal(input('0000000000000000').objects[0]!.elements[0]!.value, '1');
  // Outside the array JavaScript makes a property; the trace says nothing about that run.
  assert.deepEqual(traceFunction(fn!, input('3ff0000000000000'), new Work(1e9)), { end: 'no-value' });
});

// The header says what a call keeps. A loop whose frame cannot name the written array still has to carry that.
test('a loop that writes an array that no line can name keeps the line of the header', LIMIT, async () => {
  const kept = (body: string) => body.split('\n').filter((line) => line.includes('invariant forall l: Ref') && line.includes('== old(l.js_el_bigint)'));
  const out = '!(l == js_slot(v0_a, js_slot_k(l)) && 0 <= js_slot_k(l) && js_slot_k(l) < js_length(v0_a))';
  const { body, obligations } = await programOf(
    'export function f(a: bigint[]): bigint { const d = [0n]; let i = 0; while (i < 2) { const c = d; c[0] = 1n; i++; } return a[0]!; }',
    ['w a.[]'], { invariants: [['i >= 0']] });
  assert.deepEqual(kept(body).map((line) => line.trim()),
    [`invariant forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint && ${out} ==> l.js_el_bigint == old(l.js_el_bigint)`]);
  assert.equal(kinds(obligations, 'loop_frame_entry'), kinds(obligations, 'loop_frame_kept'));
  // Silicon needs to be told that a new array has none of those locations, or the line is not kept.
  assert.match(body, /js_init_array_bigint_1\((t\d+)\)\n {2}assert js_ix_literal\(1\)\n {2}assert acc\(js_slot\(\1, 0\)\.js_el_bigint\)\n {2}assert !\(js_slot\(\1, 0\) in js_locs_bigint\)\n/);
  // Also where no loop has the line: a callee or the end of the method can need it. Not without a given array.
  const straight = await programOf('export function f(a: bigint[]): bigint { const d = [0n]; d[0] = 1n; return a[0]!; }', ['r a.[]']);
  assert.ok(straight.body.includes('assert !(js_slot('), straight.body);
  const [alone] = await lowerControl('export function f(): bigint { const d = [0n]; return d[0]!; }', [{ symbol: 'f' }]);
  assert.ok(!emitProgram(alone!).text.includes('assert !(js_slot('));
});
