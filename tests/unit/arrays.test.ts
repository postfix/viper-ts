// Arrays of bigint, boolean, number and string (doc/viper-ts-m6-design.md), with the gate heap.array open only
// here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { lower } from './fixtures/lowered.ts';
import { checkSource } from './helpers/check.ts';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
const open = (source: string) => checkSource(source, [], {}, { arrays: true });

test('each written form of an array type is read, with the length of a tuple', LIMIT, async () => {
  const found = await open(`export function f(a: bigint[], b: Array<boolean>, c: readonly number[], d: ReadonlyArray<string>,
    e: [bigint, bigint], g: readonly [number], h: Xs): number { return a.length; }
  type Xs = Ys; type Ys = readonly bigint[];`);
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.parameters, [
    { name: 'a', type: 'array', element: 'bigint' }, { name: 'b', type: 'array', element: 'boolean' },
    { name: 'c', type: 'array', element: 'number' }, { name: 'd', type: 'array', element: 'string' },
    { name: 'e', type: 'array', element: 'bigint', length: 2 }, { name: 'g', type: 'array', element: 'number', length: 1 },
    { name: 'h', type: 'array', element: 'bigint' },
  ]);
  assert.deepEqual(found.rules, ['array-length', 'return-number']);
});

test('=== , !== , ? : , const and assignment of an array are read', LIMIT, async () => {
  const found = await open(`export function f(a: bigint[], b: bigint[], p: boolean): boolean {
    const c = p ? a : b; let d: bigint[] = c; d = a; return c === d || a !== b; }`);
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.rules,
    ['assign-array', 'conditional-array', 'declare-array', 'equal-array', 'not-equal-array', 'or', 'return-boolean']);
});

const closed = 'the capability heap.array is closed: its rules are not qualified, see semantics/qualification.json';

test('with the gate closed, each array type is refused by the gate and nothing that only the gate brings', LIMIT, async () => {
  const found = await checkSource(`export function f(a: bigint[], t: [number]): number { const c = a; return c.length + t.length; }`);
  assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE');
  assert.deepEqual(found.rejections.map(({ message }) => message), [closed, closed]);
});

const refused: Record<string, [source: string, reason: string, message: RegExp]> = {
  'array of arrays': ['(a: bigint[][]): number { return 0; }', 'UNSUPPORTED_TYPE', /array of arrays/],
  'array of records': ['(a: { v: bigint }[]): number { return 0; }', 'UNSUPPORTED_TYPE', /array of records/],
  'array of a nullable type': ['(a: (bigint | null)[]): number { return 0; }', 'UNSUPPORTED_TYPE', /nullable/],
  'array of a literal union': ['(a: ("x" | "y")[]): number { return 0; }', 'UNSUPPORTED_TYPE', /literal union/],
  'tuple of two types': ['(a: [bigint, number]): number { return 0; }', 'UNSUPPORTED_TYPE', /tuple/],
  'optional member': ['(a: [bigint, bigint?]): number { return 0; }', 'UNSUPPORTED_TYPE', /tuple/],
  'rest member': ['(a: [bigint, ...bigint[]]): number { return 0; }', 'UNSUPPORTED_TYPE', /tuple/],
  'empty tuple': ['(a: []): number { return 0; }', 'UNSUPPORTED_TYPE', /tuple/],
  'typed array': ['(a: Float64Array): number { return 0; }', 'UNSUPPORTED_TYPE', /type/],
  ArrayLike: ['(a: ArrayLike<bigint>): number { return 0; }', 'UNSUPPORTED_TYPE', /type/],
  Iterable: ['(a: Iterable<bigint>): number { return 0; }', 'UNSUPPORTED_TYPE', /type/],
  'own Array': ['(a: Array<bigint>): number { return 0; } interface Array<T> { extra: T }', 'UNSUPPORTED_TYPE', /library/],
  'array result': ['(a: bigint[]): bigint[] { return a; }', 'UNSUPPORTED_TYPE', /cannot be the result/],
  'array in a field': ['(p: { v: bigint[] }): bigint { return p.v; }', 'UNSUPPORTED_TYPE', /the field v/],
  method: ['(a: bigint[]): number { a.push(1n); return 0; }', 'UNSUPPORTED_SYNTAX', /call/],
  'for of': ['(a: bigint[]): number { for (const x of a) { return 0; } return 1; }', 'UNSUPPORTED_SYNTAX', /ForOfStatement/],
  spread: ['(a: bigint[]): number { const c = [...a]; return 0; }', 'UNSUPPORTED_SYNTAX', /spread is not supported/],
  'length written': ['(a: bigint[]): number { a.length = 0; return 0; }', 'UNSUPPORTED_SYNTAX', /length of an array/],
  'length updated': ['(a: bigint[]): number { a.length++; return 0; }', 'UNSUPPORTED_SYNTAX', /length of an array/],
  'another property': ['(a: bigint[]): number { return a.size; }', 'UNSUPPORTED_SYNTAX', /only the property length/],
  'arrays of two types compared': ['(a: bigint[], b: number[]): boolean { return a === b; }', 'UNSUPPORTED_TYPE', /does not accept/],
  'array added': ['(a: bigint[]): boolean { let c = a; c += a; return true; }', 'UNSUPPORTED_TYPE', /does not accept/],
};
for (const [name, [source, reason, message]] of Object.entries(refused)) {
  test(`refused array form: ${name}`, LIMIT, async () => {
    const found = await open(`export function f${source}`);
    assert.equal(found.reasonCode, reason, JSON.stringify(found.rejections));
    assert.match(found.rejections[0]!.message, message);
  });
}

test('an array can be an argument of a call', LIMIT, async (t) => {
  const found = await checked(t, `export function f(a: bigint[], b: [bigint, bigint]): number { return g(a) + g(b); }
    export function g(x: bigint[]): number { return 0; }`, {}, {}, { arrays: true });
  assert.equal(found.reasonCode, null, JSON.stringify(found.rejections));
});

const vpr = (name: string) => readFileSync(new URL(`../../semantics/${name}.vpr`, import.meta.url), 'utf8');
const [MATH_DOMAIN] = vpr('math').split(/^(?=function )/m);
const TRUNC = /^function js_math_trunc\([^]*?^}\n/m.exec(vpr('math'))![0];
const PREFIX = `${['number', 'length'].map((name) => `${vpr(name)}\n`).join('')}${MATH_DOMAIN}\n${vpr('array')}\n${vpr('index')}\n${TRUNC}\n`;
const source = `export function f(a: bigint[], t: [boolean, boolean]): boolean { return a.length === t.length; }`;

test('a program with an array has the prelude, a reference and the length facts of each array', LIMIT, async () => {
  const [fn] = await lower(source, [{ symbol: 'f', ensures: ['result === (a.length === 2)', 'a.length >= 0'] }]);
  const { text } = emitProgram(fn!);
  const facts = (array: string) => `  requires ${array} != null
  requires js_ix_length(js_length(${array})) && 0 <= js_length(${array}) && js_length(${array}) <= 4294967295
`;
  assert.equal(text, `${PREFIX}method m_f(v0_a: Ref, v1_t: Ref) returns (r_result: Bool)
${facts('v0_a')}${facts('v1_t')}  requires js_length(v1_t) == 2 && js_ix_literal(2)
  ensures js_ix_literal(2) && (r_result == (js_length(v0_a) == 2))
  ensures js_ix_literal(0) && (js_length(v0_a) >= 0)
{
  var e_len0: Int
  var e_len1: Int
  var t0: Bool
  e_len0 := js_length(v0_a)
  e_len1 := js_length(v1_t)
  t0 := (js_length(v0_a) == js_length(v1_t))
  r_result := t0
  goto l_end
  label l_end
}
`);
  assert.equal(textProblem(text, fn!), undefined);
});

test('a length read as a number goes through the key of the length', LIMIT, async () => {
  const [fn] = await lower(`export function f(a: bigint[]): number { const n = a.length; const x = a[n]!; return n; }`,
    [{ symbol: 'f', effects: ['r a.[]'] }]);
  // `n` is an index counter, so the fact of the length stands before it gets one.
  assert.match(emitProgram(fn!).text, /\n  t0 := js_of_index\(js_length\(v0_a\)\)\n  assert js_ix_length\(js_length\(v0_a\)\)\n  v1_n := t0\n/);
});

test('a function or method without a body that is not the prelude’s is refused, as are assume and inhale', LIMIT, async () => {
  const [fn] = await lower(source, [{ symbol: 'f' }]);
  const { text } = emitProgram(fn!);
  const method = text.indexOf('method m_f(');
  for (const extra of ['function g(): Bool\n  ensures false\n', 'method g()\n  ensures false\n', 'method m0_g()\n  ensures false\n\n']) {
    assert.match(textProblem(text.slice(0, method) + extra + text.slice(method), fn!)!, /has no body/, extra);
  }
  // A prelude text that is changed is not the prelude.
  assert.match(textProblem(text.replace('==> js_ix_rep(x)', '==> false'), fn!)!, /has no body/);
  for (const statement of ['assume false', 'inhale false']) {
    assert.match(textProblem(text.replace('  t0 :=', `  ${statement}\n  t0 :=`), fn!)!, /nothing proves/, statement);
  }
});

// `.length` as a number is no known number; the fact of the constant says which one (M6 design "Indexes").
test('a constant that the source gives as a length is written as a key', LIMIT, async () => {
  const [fn] = await lower(`export function f(a: bigint[], s: string): number {
    if (a.length === 3 || s.length === 7) return a.length;
    return a.length < -1 ? 0 : 1;
  }`, [{ symbol: 'f', requires: ['a.length >= 1 && 5 > a.length', 'a.length !== 4294967296'], ensures: ['result >= 0'] }]);
  const { text } = emitProgram(fn!);
  assert.match(text, /\n  requires js_ix_literal\(1\) && js_ix_literal\(5\) && /);
  assert.match(text, /\n  requires \(js_length\(v0_a\) != 4294967296\)\n/);
  assert.match(text, /\n  assert js_ix_literal\(3\)\n  t\d+ := /);
  assert.doesNotMatch(text, /js_ix_literal\((7|-1|4294967296)\)/);
});

test('a target has at most 200 element accesses in the body and the clauses', LIMIT, async (t) => {
  const body = (n: number) => `export function f(a: bigint[]): bigint { let s = 0n; ${'s = a[0]!; '.repeat(n)}return s; }`;
  const within = await checked(t, body(200), {}, {}, { arrays: true });
  assert.equal(within.reasonCode, null, JSON.stringify(within.rejections));
  const over = await checked(t, body(201), {}, {}, { arrays: true });
  assert.equal(over.reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.match(over.rejections[0]!.message, /more than 200 element accesses/);
});

test('with arrays open, the message about statements names elements', LIMIT, async (t) => {
  const found = await checked(t, 'export function f(a: bigint[]): bigint { a[0]; return 0n; }', {}, {}, { arrays: true });
  assert.match(found.rejections[0]!.message, /to a variable, a field or an element of an array, and/);
});

test('literal-union arrays retain their domain and refuse incompatible array views', LIMIT, async () => {
  const tagged = (source: string) => checkSource(source, [], {}, { arrays: true, taggedArrays: true });
  const accepted = await tagged(`
type Choice = "x" | "y";
export function f(a: Choice[], b: ("y" | "x")[]): number {
  const c = true ? a : b;
  return c.length;
}`);
  assert.deepEqual(accepted.rejections, []);
  assert.deepEqual(accepted.parameters, [
    { name: 'a', type: 'array', element: 'string', literals: ['0078', '0079'] },
    { name: 'b', type: 'array', element: 'string', literals: ['0078', '0079'] },
  ]);
  const overlapping = await tagged('export function f(a: "x"[], b: ("x" | "y")[]): number { return a.length + b.length; }');
  assert.equal(overlapping.reasonCode, 'UNSUPPORTED_TYPE');
  assert.match(overlapping.rejections[0]!.message, /overlapping element domains/);
  const untypedView = await tagged('export function f(a: "x"[]): number { const b: string[] = a; return b.length; }');
  assert.equal(untypedView.reasonCode, 'UNSUPPORTED_TYPE');
  const disjoint = await tagged('export function f(a: "x"[], b: "y"[]): number { return a.length + b.length; }');
  assert.deepEqual(disjoint.rejections, []);
});
