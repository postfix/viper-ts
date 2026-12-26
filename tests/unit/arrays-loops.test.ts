// Loops over arrays: the lines of a loop that reads elements, and the counters (M6 design "Loops", "Indexes").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { lowerControl } from './fixtures/controlled.ts';

const LIMIT = { timeout: 600_000 };
const ONE = 4607182418800017408n;

async function programOf(source: string, effects: string[] = ['r a.[]'], loops = 1) {
  const [fn] = await lowerControl(source, [{ symbol: 'f', effects, invariants: Array(loops).fill(['true']) }]);
  const program = emitProgram(fn!);
  assert.equal(textProblem(program.text, fn!), undefined);
  return { ...program, body: program.text.slice(program.text.indexOf('method m_f(')), fn: fn! };
}
const count = (obligations: { kind: string }[], kind: string) => obligations.filter((one) => one.kind === kind).length;

const SUM = `export function f(a: bigint[]): bigint {
  let s = 0n;
  for (let i = 0; i < a.length; i++) s += a[i]!;
  return s;
}`;

test('a loop that reads elements keeps their permission, the array\'s locations and the values', LIMIT, async () => {
  const { body, obligations } = await programOf(SUM);
  for (const line of [
    'invariant forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint ==> acc(l.js_el_bigint)',
    'invariant forall k: Int :: {js_slot(v0_a, k)} 0 <= k && k < js_length(v0_a) ==> js_slot(v0_a, k) in js_locs_bigint',
    'invariant forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint ==> l.js_el_bigint == old[l_loop0](l.js_el_bigint)',
    'invariant (js_ix_rep(v2_i) || js_num_lt(v2_i, js_num(js_bits64(0))))',
  ]) assert.ok(body.includes(`\n    ${line}\n`) || body.includes(`\n  ${line}\n`), `${line}\n${body}`);
  for (const kind of ['loop_permission', 'loop_frame', 'loop_index']) {
    assert.ok(count(obligations, `${kind}_entry`) > 0, kind);
    assert.equal(count(obligations, `${kind}_entry`), count(obligations, `${kind}_kept`), kind);
  }
  assert.equal(count(obligations, 'loop_index_entry'), 1);
  // The key of the value that the counter starts at, and of each step before it is taken.
  assert.match(body, /\n {2}assert js_ix_literal\(0\)\n {2}v2_i := /);
  assert.match(body, /\n +assert js_ix_literal\(1\) && js_ix_add\(v2_i, 1\)\n +v2_i := t\d+\n/);
});

test('a counter from a.length counts down', LIMIT, async () => {
  const { body } = await programOf(`export function f(a: bigint[]): bigint {
    let s = 0n;
    for (let i = a.length - 1; i >= 0; i -= 2) s += a[i]!;
    return s;
  }`);
  assert.match(body, /assert js_ix_length\(js_length\(v0_a\)\) && js_ix_literal\(1\) && js_ix_sub\(js_of_index\(js_length\(v0_a\)\), 1\)\n +v2_i := /);
  assert.match(body, /assert js_ix_literal\(2\) && js_ix_sub\(v2_i, 2\)\n +v2_i := /);
  assert.ok(body.includes('invariant (js_ix_rep(v2_i) || '), body);
});

test('a number that gets any other value is no counter, and neither is a parameter', LIMIT, async () => {
  for (const update of ['i = i * 2', 'i = i + n', 'i = n', 'i = i + 0.5', 'i = 1 - i']) {
    const { body, obligations } = await programOf(`export function f(a: bigint[], n: number): bigint {
      let i = 0;
      while (i < n) { ${update}; }
      return a[0]!;
    }`);
    assert.equal(count(obligations, 'loop_index_entry'), 0, update);
    assert.ok(!body.includes('js_ix_rep') && !body.includes('js_ix_add') && !body.includes('js_ix_literal'), `${update}\n${body}`);
  }
  const { obligations } = await programOf(`export function f(a: bigint[], i: number): bigint {
    while (i < a.length) { i++; }
    return a[0]!;
  }`);
  assert.equal(count(obligations, 'loop_index_entry'), 0);
});

test('a condition that compares a length with a constant has the constant\'s key', LIMIT, async () => {
  const { body } = await programOf(`export function f(a: bigint[]): bigint {
    let s = 0n;
    while (a.length > 2) s += 1n;
    while (s < 5n && a.length > 3) s += 1n;
    return s;
  }`, ['r a.[]'], 2);
  // The lowering computes each comparison in a statement of its own, before which the key stands.
  assert.match(body, /\n +assert js_ix_literal\(2\)\n +t\d+ := \(js_length\(v0_a\) > 2\)\n/);
  assert.match(body, /\n +assert js_ix_literal\(3\)\n +t\d+ := \(js_length\(v0_a\) > 3\)\n/);
});

test('a loop that gives an array variable another array says what the variable is', LIMIT, async () => {
  const { body } = await programOf(`export function f(a: bigint[], b: bigint[]): bigint {
    let s = 0n;
    let c = a;
    for (let i = 0; i < c.length; i++) { s += c[i]!; c = b; }
    return s;
  }`, ['r a.[]', 'r b.[]']);
  for (const line of [
    'invariant (v3_c != null)',
    'invariant !(0 > js_length(v3_c) || js_length(v3_c) > 4294967295)',
    'invariant js_ix_length(js_length(v3_c))',
    'invariant forall k: Int :: {js_slot(v3_c, k)} 0 <= k && k < js_length(v3_c) ==> js_slot(v3_c, k) in js_locs_bigint',
    'invariant (v3_c == v0_a || v3_c == v1_b || (v3_c != v0_a && v3_c != v1_b))',
  ]) assert.ok(body.includes(`${line}\n`), `${line}\n${body}`);
});

test('a loop without arrays has none of these lines', LIMIT, async () => {
  const { text } = await programOf('export function f(n: number): number { let i = 0; while (i < n) i++; return i; }', []);
  assert.ok(!text.includes('js_ix') && !text.includes('js_length'), text);
});

test('a loop variable declared inside the loop has no line at its start', LIMIT, async () => {
  const { obligations } = await programOf(`export function f(a: bigint[]): bigint {
    let s = 0n;
    while (s < 3n) { const k = 0; s += a[k]!; }
    return s;
  }`);
  assert.equal(count(obligations, 'loop_index_entry'), 0);
});
