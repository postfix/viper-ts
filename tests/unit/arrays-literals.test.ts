// Array literals: the new object, its length and permissions, and the set of locations (M6 design "Literals").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceFunction } from '../../src/evidence/trace.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { Work } from '../../src/evaluate.ts';
import { lowerControl } from './fixtures/controlled.ts';

const LIMIT = { timeout: 600_000 };

async function programOf(source: string, effects: string[] = [], invariants?: string[][]) {
  const [fn] = await lowerControl(source, [{ symbol: 'f', effects, ...(invariants && { invariants }) }]);
  const program = emitProgram(fn!);
  assert.equal(textProblem(program.text, fn!), undefined, program.text);
  return { ...program, fn: fn!, body: program.text.slice(program.text.indexOf('method m_f(')) };
}
const lines = (body: string, ...wanted: RegExp[]) => {
  let at = 0;
  for (const line of wanted) {
    const found = line.exec(body.slice(at));
    assert.ok(found, `${line}\n${body}`);
    at += found.index + found[0].length;
  }
};
const method = (type: string, n: number) => `method js_init_array_${type}_${n}(c: Ref)\n  ensures js_length(c) == ${n}\n`
  + Array.from({ length: n }, (_, k) => `  ensures acc(js_slot(c, ${k}).js_el_${type})\n`).join('');

test('a literal makes a new object, gives it its length and writes the values in order', LIMIT, async () => {
  const { body, text } = await programOf(
    'export function f(a: bigint[], x: bigint): bigint { const c = [x, a[0]!]; const d = [1n, 2n]; return c[1]! + d[0]!; }', ['r a.[]']);
  lines(body, /var js_set_bigint: Set\[Ref\]\n/, /js_set_bigint := js_locs_bigint\n/,
    /(t\d+) := js_slot\(v0_a, 0\)\.js_el_bigint\n/, /(t\d+) := new\(\)\n {2}js_init_array_bigint_2\(t\d+\)\n {2}assert js_ix_literal\(2\)\n/,
    /js_slot\(t\d+, 0\)\.js_el_bigint := v1_x\n/, /js_slot\(t\d+, 1\)\.js_el_bigint := t\d+\n/,
    /js_set_bigint := js_set_bigint union Set\(js_slot\(t\d+, 0\), js_slot\(t\d+, 1\)\)\n/, /v\d_c := t\d+\n/,
    /assert 1 < js_length\(v\d_c\)\n/);
  // One method for a type and a length, however many literals use it.
  assert.equal(text.split(method('bigint', 2)).length, 2, text);
  assert.equal(text.match(/^method js_init_array_/gm)?.length, 1, text);
  // What the method promises to its caller stays about the locations that it was given.
  assert.ok(body.includes('\n  ensures forall l: Ref :: {l.js_el_bigint} l in js_locs_bigint ==> acc(l.js_el_bigint)\n'), body);
});

test('a literal of each element type, with as const, in parentheses and on the right of an assignment', LIMIT, async () => {
  for (const [source, type] of [
    ['export function f(x: number): number { const c = [x, 2]; return c[0]!; }', 'number'],
    ['export function f(x: boolean): boolean { const c = ([x, true] as const); return c[1]; }', 'boolean'],
    ['export function f(x: string): string { let c: string[] = []; c = (["a", x]); return c[0]!; }', 'string'],
  ] as const) {
    const { text, body } = await programOf(source);
    assert.ok(text.includes(`method js_init_array_${type}_2(c: Ref)\n`), text);
    assert.match(body, new RegExp(`js_set_${type} := js_set_${type} union Set\\(`));
  }
});

test('a literal without a value needs a written type and has no location', LIMIT, async () => {
  const { text, body } = await programOf('export function f(): number { const c: bigint[] = []; return c.length; }');
  assert.ok(text.includes('method js_init_array_bigint_0(c: Ref)\n  ensures js_length(c) == 0\n'), text);
  assert.match(body, /js_init_array_bigint_0\(t\d+\)\n {2}assert js_ix_literal\(0\)\n/);
  assert.ok(!text.includes('js_locs') && !text.includes('union') && !text.includes('field js_el_'), text);
});

test('what is no literal of 0 to 32 values of one type, as a whole value, is refused', LIMIT, async () => {
  for (const [body, message] of [
    ['return [1n][0]!;', /whole value of a variable/], ['const c = [1n, , 2n]; return 0n;', /hole|spread/],
    ['const c = [1n, ...a]; return 0n;', /hole|spread/], [`const c = [${'1n,'.repeat(33)}]; return 0n;`, /more than 32/],
    ['const c = []; return 0n;', /written type|implicitly|any/], ['const c = [1n, true]; return 0n;', /one type|expected/],
    ['const c = [[1n]]; return 0n;', /array/], ['const c = [1n, null]; return 0n;', /null|nullable/],
  ] as const) {
    await assert.rejects(programOf(`export function f(a: bigint[]): bigint { ${body} }`), message, body);
  }
});

test('a loop that allocates keeps the locations that it had, and its frame line is over those', LIMIT, async () => {
  const { body } = await programOf(
    'export function f(a: bigint[]): bigint { for (let i = 0; i < 3; i++) { const d = [0n]; d[0] = 1n; a[0] = d[0]!; } return 0n; }',
    ['w a.[]'], [['i >= 0']]);
  lines(body, /js_old0_bigint := js_set_bigint\n {2}label l_loop0\n/, /invariant js_old0_bigint subset js_set_bigint\n/,
    /invariant forall l: Ref :: \{l\.js_el_bigint\} l in js_set_bigint ==> acc\(l\.js_el_bigint\)\n/,
    /invariant forall l: Ref :: \{l\.js_el_bigint\} l in js_old0_bigint && \!\(l == js_slot\(v0_a, js_slot_k\(l\)\) && 0 <= js_slot_k\(l\) && js_slot_k\(l\) < js_length\(v0_a\)\) ==> l\.js_el_bigint == old\[l_loop0\]\(l\.js_el_bigint\)\n/);
  assert.match(body, /var js_old0_bigint: Set\[Ref\]\n/);
});

test('a variable that holds a new array in one round and an old one in another has no frame line', LIMIT, async () => {
  for (const source of [
    'let c = [0n]; for (let i = 0; i < 2; i++) { c[0] = 1n; c = [0n]; } return 0n;',
    'for (let i = 0; i < 2; i++) { let c = a; c[0] = 1n; c = [0n]; } return 0n;',
  ]) {
    const { body } = await programOf(`export function f(a: bigint[]): bigint { ${source} }`, ['w a.[]'], [['i >= 0']]);
    assert.ok(!body.includes('== old[l_loop0](l.js_el_bigint)'), body);
  }
});

test('a loop that does not allocate has no line about an earlier set of locations', LIMIT, async () => {
  const { body } = await programOf(
    'export function f(a: bigint[]): bigint { const d = [0n]; for (let i = 0; i < 2; i++) { d[0] = a[0]!; } return d[0]!; }',
    ['r a.[]'], [['i >= 0']]);
  assert.ok(!body.includes('js_old'), body);
  lines(body, /invariant forall l: Ref :: \{l\.js_el_bigint\} l in js_set_bigint ==> acc/,
    /invariant forall k: Int :: \{js_slot\(v\d_d, k\)\}[^\n]* in js_set_bigint\n/);
});

test('the text may call an initialiser only behind new, and declare only that method', LIMIT, async () => {
  const { fn, text } = await programOf('export function f(): bigint { const c = [1n]; return c[0]!; }');
  for (const [from, to] of [
    ['\n  js_init_array_bigint_1(', '\n  r_result := 0\n  js_init_array_bigint_1('],
    ['js_init_array_bigint_1(t0)', 'js_init_array_bigint_1(t1)'],
    ['  ensures js_length(c) == 1\n', '  ensures js_length(c) == 1\n  ensures false\n'],
    ['js_init_array_bigint_1(c: Ref)\n  ensures js_length(c) == 1', 'js_init_array_bigint_1(c: Ref)\n  ensures js_length(c) == 2'],
  ] as const) {
    assert.ok(text.includes(from), from);
    assert.notEqual(textProblem(text.replace(from, to), fn), undefined, to);
  }
});

test('a trace makes the array with the values of the literal', LIMIT, async () => {
  const [fn] = await lowerControl(
    'export function f(x: bigint): bigint { const c = [x, 2n]; c[0] = c[0]! + c[1]!; return c[0]!; }', [{ symbol: 'f' }]);
  assert.deepEqual(traceFunction(fn!, { arguments: [{ type: 'bigint', value: '5' }], objects: [] }, new Work(1e9)),
    { end: 'returned', value: { type: 'bigint', value: '7' }, heap: [] });
});

test('the element accesses of the clauses count to the limit of the body', LIMIT, async () => {
  const source = `export function f(a: bigint[]): bigint { let s = 0n; ${'s = a[0]!; '.repeat(199)}return s; }`;
  const within = await lowerControl(source, [{ symbol: 'f', effects: ['r a.[]'], requires: ['a.length > 0'], ensures: ['result === a[0]'] }]);
  assert.equal(within.length, 1);
  await assert.rejects(lowerControl(source, [{ symbol: 'f', effects: ['r a.[]'], requires: ['a.length > 0 && a[0] === a[0]'] }]),
    /more than 200 element accesses/);
});
