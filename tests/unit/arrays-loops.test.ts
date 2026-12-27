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
    'invariant js_ix_rep(v2_i)',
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

test('subtractions that become insertion-sort indexes have checked key facts', LIMIT, async () => {
  const { body } = await programOf(`export function f(a: bigint[]): bigint {
    let i = 1;
    while (i < a.length) {
      const key = a[i]!;
      let j = i;
      while (j > 0 && a[j - 1]! > key) {
        a[j] = a[j - 1]!;
        j--;
      }
      a[j] = key;
      i++;
    }
    return 0n;
  }`, ['w a.[]'], 2);
  const facts = body.match(new RegExp(String.raw`
    assert js_ix_literal\(1\) && js_ix_sub\(v\d+_j, 1\)\n +t\d+ := js_num_sub\(v\d+_j, js_num\(js_bits64\(${ONE}\)\)\)
  `.trim(), 'g')) ?? [];
  assert.equal(facts.length, 3, body);
});

test('a lazy conditional index keeps the offset fact in its selected branch', LIMIT, async () => {
  const { body } = await programOf(`export function f(a: bigint[], b: number[], flag: boolean, i: number): bigint {
    return a[flag ? i - 1 : b[0]!]!;
  }`, ['r a.[]', 'r b.[]'], 0);
  assert.match(body, /if \(v\d+_flag\) \{\n +assert js_ix_literal\(1\) && js_ix_sub\(v\d+_i, 1\)\n +t\d+ := js_num_sub\(v\d+_i,/);
});

test('an eager conditional index keeps both offset facts', LIMIT, async () => {
  const { body } = await programOf(`export function f(a: bigint[], flag: boolean, i: number): bigint {
    return a[flag ? i - 1 : i + 1]!;
  }`, ['r a.[]'], 0);
  assert.match(body, /js_ix_literal\(1\) && js_ix_sub\(v\d+_i, 1\)/);
  assert.match(body, /js_ix_literal\(1\) && js_ix_add\(v\d+_i, 1\)/);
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

// What the variable holds after the loop can be read only with the line that says where its locations are.
test('every array variable that a loop assigns has its lines, also one that the loop does not read', LIMIT, async () => {
  for (const [source, effects, loops] of [
    ['let c = a; let i = 0; while (i < 3) { c = b; i++; } return c[0]!;', ['r a.[]', 'r b.[]'], 1],
    ['let c = a; let s = 0n; let i = 0; while (i < 3) { const d = c; c = b; s = d[0]!; i++; } return c[0]!;', ['r a.[]', 'r b.[]'], 1],
    ['let c = a; let s = 0n; let i = 0; while (i < 3) { let j = 0; while (j < 2) { c = b; j++; } s = c[0]!; i++; } return s;', ['r a.[]', 'r b.[]'], 2],
  ] as const) {
    const { body } = await programOf(`export function f(a: bigint[], b: bigint[]): bigint { ${source} }`, [...effects], loops);
    const within = 'invariant forall k: Int :: {js_slot(v2_c, k)} 0 <= k && k < js_length(v2_c) ==> js_slot(v2_c, k) in js_locs_bigint\n';
    assert.equal(body.split(within).length - 1, loops, `${source}\n${body}`);
    assert.equal(body.split('invariant (v2_c != null)\n').length - 1, loops, body);
    assert.equal(body.split('invariant (v2_c == v0_a || v2_c == v1_b || (v2_c != v0_a && v2_c != v1_b))\n').length - 1, loops, body);
  }
  // Of an array whose elements nothing reaches, no set holds locations.
  const { body } = await programOf(
    'export function f(a: bigint[], b: bigint[]): number { let c = a; let i = 0; while (i < 3) { c = b; i++; } return c.length; }', [], 1);
  assert.ok(body.includes('invariant (v2_c != null)\n') && !body.includes('js_locs'), body);
});

// The check of a write through the variable has to hold wherever the loop or what follows it writes.
test('a variable that is written after the loop keeps the write effect in its line', LIMIT, async () => {
  const { body } = await programOf(
    'export function f(a: bigint[], b: bigint[]): bigint { let c = a; let i = 0; while (i < 3) { c = b; i++; } c[0] = 1n; return 0n; }',
    ['w a.[]', 'w b.[]'], 1);
  assert.ok(body.includes('invariant (v2_c == v0_a || v2_c == v1_b || (v2_c != v0_a && v2_c != v1_b))\n'), body);
  const read = await programOf(
    'export function f(a: bigint[], b: bigint[]): bigint { let c = a; c[0] = 1n; let i = 0; while (i < 3) { c = b; i++; } return c[0]!; }',
    ['w a.[]', 'r b.[]'], 1);
  assert.ok(read.body.includes('invariant (v2_c == v0_a || v2_c == v1_b || (v2_c != v0_a && v2_c != v1_b))\n'), read.body);
});

test('a counter that starts at -0 has the facts that give it a key', LIMIT, async () => {
  const { body } = await programOf(`export function f(a: bigint[]): bigint {
    let s = 0n;
    for (let i = -0; i < a.length; i++) s += a[i]!;
    return s;
  }`);
  assert.match(body, /\n {2}assert js_ix_literal\(0\) && js_ix_whole\(t\d+\)\n {2}v2_i := t\d+\n/);
});

// A write through a copy of an array that stood before the loop changes that array.
test('a loop has no frame line for a write that can reach an array from before it', LIMIT, async () => {
  const frame = /==> l\.js_el_bigint == old\[l_loop0\]\(l\.js_el_bigint\)\n/;
  for (const source of [
    'export function f(): bigint { const d = [0n]; let n = 0n; while (n < 2n) { const c = d; c[0] = n; n++; } return d[0]!; }',
    'export function f(): bigint { let n = 0n; let p = [0n]; while (n < 3n) { const q = p; p = [n, n]; q[0] = 7n; n++; } return p[1]! + n; }',
    'export function f(): bigint { let p = [0n]; let n = 0n; while (n < 2n) { let q = [n]; if (n > 0n) q = p; q[0] = 7n; n++; } return p[0]!; }',
  ]) {
    const { body } = await programOf(source, []);
    assert.ok(!frame.test(body), `${source}\n${body}`);
  }
  // Every value of the written variable comes from a literal in the loop.
  const { body } = await programOf(
    'export function f(): bigint { let n = 0n; while (n < 2n) { let c = [0n]; const q = c; c = [n]; q[0] = n; c[0] = n; n++; } return n; }', []);
  assert.match(body, frame);
});

test('an array that a branch may take from before the loop is not one of its new arrays', LIMIT, async () => {
  const frame = /==> l\.js_el_bigint == old\[l_loop0\]\(l\.js_el_bigint\)\n/;
  for (const chosen of [
    'n > 0n ? (a[0]! > 0n ? e : d) : e',
    'a[0]! > 0n ? (a[0]! > 1n ? d : e) : e',
  ]) {
    const { body } = await programOf(
      `export function f(a: bigint[]): bigint { const d = [5n]; let n = 0n; while (n < 2n) { const e = [1n]; const c = ${chosen}; c[0] = n; n++; } return d[0]!; }`);
    assert.ok(!frame.test(body), `${chosen}\n${body}`);
  }
});

// Without this fact the line of the counter is not kept: nothing says that one more is still a key.
test('a comparison of a counter with a literal or a length has its fact', LIMIT, async () => {
  const { body } = await programOf(`export function f(a: bigint[]): bigint {
    let i = 0;
    while (i < 3) { i++; }
    let j = 0;
    while (a.length >= j) { j++; }
    let n = 0;
    if (i === 3) n++;
    return a[i]! + a[j]!;
  }`, ['r a.[]'], 2);
  assert.match(body, /\n +assert js_ix_literal\(3\) && js_ix_compare\(v1_i, 3\)\n +t\d+ := js_num_lt\(v1_i, /);
  assert.match(body, /\n +assert js_ix_compare\(v2_j, js_length\(v0_a\)\)\n/);
  assert.match(body, /\n +assert js_ix_literal\(3\) && js_ix_compare\(v1_i, 3\)\n +t\d+ := js_num_eq\(v1_i, /);
});

// The line of a counter that no access needs would only fail a function that is true.
test('only a counter that reaches an index has a line and facts', LIMIT, async () => {
  const lines = async (body: string, ensures: string[] = []) => {
    const all = await lowerControl(`export function f(a: bigint[]): number { ${body} }`,
      [{ symbol: 'f', requires: ['a.length > 0'], effects: ['r a.[]'], ensures, invariants: [['true']] }]);
    const { text } = emitProgram(all[0]!);
    return { text, has: (name: string) => text.includes(`invariant js_ix_rep(${name})\n`) };
  };
  const one = async (body: string) => (await lines(body)).has('v1_i');
  const loop = (use: string) => `let i = 0; while (i < 3) { ${use} i++; } return 0;`;
  assert.ok(await one(loop('const x = a[i]!;')));
  assert.ok(await one(loop('const k = i; const x = a[k]!;')), 'a copy');
  assert.ok(await one(loop('const k = i + 1; const x = a[k]!;')), 'a copy plus one');
  assert.ok(await one(loop('const k = i; const m = k; const x = a[m]!;')), 'two copies');
  assert.ok(await one(loop('const k = a.length > 1 ? i : 0; const x = a[k]!;')), 'a branch of a conditional');
  assert.ok(!(await one(loop('const k = i;'))));
  const counting = await lines('let i = 0; let n = 0; while (i < a.length) { if (a[i]! > 0n) n++; i++; } return n;');
  assert.ok(counting.has('v1_i'), counting.text);
  assert.ok(!counting.text.includes('js_ix_rep(v2_n)') && !counting.text.includes('js_ix_add(v2_n'), counting.text);
  const result = await lines('let i = 0; while (i < 3) { i++; } return i;', ['a[result] === a[result]']);
  assert.ok(result.has('v1_i'), result.text);
});

test('the line of a counter that can step down allows it to be below 0, and a clause has the facts too', LIMIT, async () => {
  const [fn] = await lowerControl('export function f(a: bigint[]): bigint { let i = 3; while (i > 0) { i--; } return a[i]!; }',
    [{ symbol: 'f', requires: ['a.length > 0'], effects: ['r a.[]'], invariants: [['i <= 3 && i < a.length + 4']] }]);
  const { text } = emitProgram(fn!);
  assert.ok(text.includes('invariant (js_ix_rep(v1_i) || js_num_lt(v1_i, '), text);
  assert.match(text, /invariant js_ix_literal\(3\) && js_ix_compare\(v1_i, 3\) && /);
});
