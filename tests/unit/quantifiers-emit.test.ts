import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emitPrecondition, emitProgram } from '../../src/silver/emit.ts';
import { MapBuilder, stripNodes } from '../../src/silver/map.ts';
import { lowerControl } from './fixtures/controlled.ts';

test('a scalar forall clause lowers to a guarded Viper quantifier with its slot trigger', async () => {
  const [fn] = await lowerControl(
    'export function f(a: bigint[]): bigint { return 0n; }',
    [{ symbol: 'f', ensures: ['forall(i, 0, a.length, a[i] > 0n)'], effects: ['r a.[]'] }],
  );

  const program = stripNodes(emitProgram(fn!).text);
  assert.ok(program.includes(
    'forall q0_i: Int :: {js_slot(v0_a, q0_i)} 0 <= q0_i && q0_i < js_length(v0_a) ==> ((js_slot(v0_a, q0_i).js_el_bigint > 0))',
  ), program);
});

test('a quantified loop invariant emits one Viper clause for entry and preservation checks', async () => {
  const [fn] = await lowerControl(
    'export function f(a: bigint[]): number { let i = 0; while (i < a.length) { i++; } return i; }',
    [{ symbol: 'f', invariants: [['forall(k, 0, a.length, a[k] > 0n)']], effects: ['r a.[]'] }],
  );

  const emitted = emitProgram(fn!);
  const invariant = emitted.obligations.filter(({ kind }) => kind === 'invariant_entry' || kind === 'invariant_kept');
  assert.deepEqual(invariant.map(({ kind }) => kind), ['invariant_entry', 'invariant_kept']);
  assert.equal(invariant[0]!.silverSpan.startLine, invariant[1]!.silverSpan.startLine);
  assert.equal(invariant[0]!.silverSpan.startColumn, invariant[1]!.silverSpan.startColumn);
  assert.deepEqual(emitted.quantifiedPermissionSites, invariant.map(({ id, kind, silverSpan }) => ({ id, kind, silverSpan })));
  const line = emitted.text.split('\n')[invariant[0]!.silverSpan.startLine - 1]!;
  assert.match(line, /forall q0_k: Int :: \{js_slot\(v0_a, q0_k\)\} 0 <= q0_k && q0_k < js_length\(v0_a\) ==>/);
});

test('a quantified postcondition span excludes the emitter wrapper parentheses', async () => {
  const [fn] = await lowerControl(
    'export function f(a: bigint[]): bigint { return 0n; }',
    [{ symbol: 'f', ensures: ['forall(i, 0, a.length, a[i] > 0n)'], effects: ['r a.[]'] }],
  );

  const emitted = emitProgram(fn!);
  const postcondition = emitted.obligations.find(({ kind }) => kind === 'postcondition')!;
  const line = emitted.text.split('\n')[postcondition.silverSpan.startLine - 1]!;
  assert.equal(line.slice(postcondition.silverSpan.startColumn - 1, postcondition.silverSpan.endColumn - 1),
    'forall q0_i: Int :: {js_slot(v0_a, q0_i)} 0 <= q0_i && q0_i < js_length(v0_a) ==> ((js_slot(v0_a, q0_i).js_el_bigint > 0))');
});

test('the precondition program carries only quantified requires spans with their target member', async () => {
  const [fn] = await lowerControl(
    'export function f(a: bigint[]): bigint { return 0n; }',
    [{ symbol: 'f', requires: ['a.length >= 0', 'forall(i, 0, a.length, a[i] > 0n)'], effects: ['r a.[]'] }],
  );

  const precondition = emitPrecondition(fn!);
  assert.equal(precondition.preconditionClauses?.length, 1);
  const clause = precondition.preconditionClauses![0]!;
  assert.equal(clause.member, 'm_f');
  const line = precondition.text.split('\n')[clause.silverSpan.startLine - 1]!;
  assert.match(line.slice(clause.silverSpan.startColumn - 1, clause.silverSpan.endColumn - 1), /forall q0_i: Int/);
});

test('number range bounds and comparisons use checked Int keys and emit range obligations', async () => {
  const [fn] = await lowerControl(
    'export function f(a: bigint[], b: bigint[], n: number): bigint { return 0n; }',
    [{ symbol: 'f', requires: ['forall(i, 0, n + 1, i <= n && a[i] > 0n && b[i] > 0n)'], effects: ['r a.[]', 'r b.[]'] }],
  );

  const emitted = emitProgram(fn!);
  const program = stripNodes(emitted.text);
  assert.ok(program.includes('requires js_ix_whole(v2_n) && js_ix_compare(v2_n, js_length(v0_a)) && js_ix_compare(v2_n, js_length(v1_b)) &&'), program);
  assert.ok(program.includes('q0_i < (js_ix_bound(v2_n) + 1) ==> ((((q0_i <= js_ix_bound(v2_n))'), program);
  assert.equal(emitted.obligations.filter(({ kind }) => kind === 'contract_range').length, 2);
  assert.equal(emitted.added.filter(({ kind, clauseId }) => kind === 'well_formed' && clauseId === 'requires[0]').length, 1);
  const precondition = stripNodes(emitPrecondition(fn!).text);
  assert.ok(precondition.includes('js_ix_bound(v2_n) + 1'));
  assert.ok(precondition.indexOf('function js_ix_bound') > precondition.indexOf('define js_ix_rep'));
  const map = new MapBuilder(() => 'source-hash');
  map.add('program.vpr', emitted, [...emitted.obligations, ...emitted.added]);
  assert.ok(map.file().sources.some(({ file }) => file === 'semantics/quantifier.vpr'));
});

test('exists and two nested forall ranges keep separate slot triggers and entry reads', async () => {
  const [fn] = await lowerControl(
    'export function f(a: bigint[], b: bigint[]): boolean { return true; }',
    [{ symbol: 'f', ensures: [
      'exists(i, 0, a.length, a[i] === b[i])',
      'forall(i, 0, a.length, forall(j, i + 1, a.length, a[i] <= b[j]))',
      'forall(i, 0, a.length, a[i] === old(a[i]))',
    ], effects: ['r a.[]', 'r b.[]'] }],
  );

  const emitted = emitProgram(fn!);
  const program = stripNodes(emitted.text);
  assert.ok(program.includes('exists q0_i: Int :: {js_slot(v0_a, q0_i)} {js_slot(v1_b, q0_i)} 0 <= q0_i'), program);
  assert.ok(program.includes('q0_i < js_length(v0_a) && ((js_slot(v0_a, q0_i).js_el_bigint == js_slot(v1_b, q0_i).js_el_bigint))'), program);
  assert.ok(program.includes('forall q0_i: Int, q0_j: Int :: {js_slot(v0_a, q0_i), js_slot(v1_b, q0_j)}'), program);
  assert.ok(program.includes('(q0_i + 1) <= q0_j && q0_j < js_length(v0_a) ==> ((js_slot(v0_a, q0_i).js_el_bigint <= js_slot(v1_b, q0_j).js_el_bigint))'), program);
  assert.ok(program.includes('old(js_slot(v0_a, q0_i).js_el_bigint)'), program);
  assert.equal(emitted.obligations.filter(({ kind }) => kind === 'contract_index').length, 0);
});

test('a quantified callee precondition substitutes arguments without capturing its bound names', async () => {
  const [, fn] = await lowerControl(
    'export function positive(a: bigint[], limit: number): boolean { return true; } export function f(b: bigint[], n: number): boolean { return positive(b, n); }',
    [
      { symbol: 'positive', requires: ['forall(i, 0, limit, forall(j, i + 1, limit, a[i] <= a[j]))'], effects: ['r a.[]'] },
      { symbol: 'f', effects: ['r b.[]'] },
    ],
  );

  assert.ok(fn!.callees.length > 0);
  const emitted = emitProgram(fn!);
  const call = emitted.obligations.find(({ kind }) => kind === 'call_requires');
  assert.ok(call);
  const line = emitted.text.split('\n')[call.silverSpan.startLine - 1]!;
  assert.match(line, /forall q0_i: Int, q0_j: Int :: \{js_slot\(v0_b, q0_i\), js_slot\(v0_b, q0_j\)\}/);
  assert.match(line, /q0_i \+ 1\) <= q0_j && q0_j < js_ix_bound\(v1_n\)/);
  assert.match(line, /js_slot\(v0_b, q0_i\)\.js_el_bigint <= js_slot\(v0_b, q0_j\)\.js_el_bigint/);
  assert.deepEqual(call.callee, { index: 0, id: 'requires[0]' });
  assert.deepEqual(emitted.quantifiedPermissionSites, [{ id: call.id, kind: 'call_requires', silverSpan: call.silverSpan }]);
});

test('a substituted whole numeric bound becomes an Int and other numeric literals stay checked', async () => {
  const emitCall = async (argument: string) => {
    const [, caller] = await lowerControl(
      `export function positive(a: bigint[], limit: number): boolean { return true; } export function f(a: bigint[]): boolean { return positive(a, ${argument}); }`,
      [
        { symbol: 'positive', requires: ['forall(i, 0, limit, a[i] > 0n)'], effects: ['r a.[]'] },
        { symbol: 'f', effects: ['r a.[]'] },
      ],
    );
    return stripNodes(emitProgram(caller!).text);
  };

  assert.match(await emitCall('4'), /q0_i < 4/);
  assert.match(await emitCall('1.5'), /q0_i < js_ix_bound\(js_num\(js_bits64\(4609434218613702656\)\)\)/);

  const [, caller] = await lowerControl(
    'export function positive(a: bigint[], limit: number): boolean { return true; } export function f(a: bigint[], n: number): boolean { return positive(a, n); }',
    [
      { symbol: 'positive', requires: ['forall(i, 0, limit, a[i] > 0n)'], effects: ['r a.[]'] },
      { symbol: 'f', effects: ['r a.[]'] },
    ],
  );
  const statement = caller!.body.find((one) => one.kind === 'return');
  assert.ok(statement?.kind === 'return' && statement.value.kind === 'call');
  if (!statement || statement.kind !== 'return' || statement.value.kind !== 'call') return;
  statement.value.arguments[1] = { kind: 'literal', type: 'number', value: NaN, span: statement.value.arguments[1]!.span };
  assert.match(stripNodes(emitProgram(caller!).text), /q0_i < js_ix_bound\(js_num\(js_bits64\(9221120237041090560\)\)\)/);
});

test('distinct Unicode binders stay distinct in a paired Viper quantifier', async () => {
  const [fn] = await lowerControl(
    'export function f(a: bigint[]): boolean { return true; }',
    [{ symbol: 'f', ensures: ['forall(α, 0, a.length, forall(β, α + 1, a.length, a[α] <= a[β]))'], effects: ['r a.[]'] }],
  );

  const program = stripNodes(emitProgram(fn!).text);
  const names = /forall (\w+): Int, (\w+): Int :: \{js_slot\(v0_a, (\w+)\), js_slot\(v0_a, (\w+)\)\}/.exec(program);
  assert.ok(names, program);
  assert.equal(names[1], names[3]);
  assert.equal(names[2], names[4]);
  assert.notEqual(names[1], names[2]);
  assert.ok(program.includes(`${names[1]} + 1) <= ${names[2]}`), program);
  assert.ok(program.includes(`js_slot(v0_a, ${names[1]}).js_el_bigint <= js_slot(v0_a, ${names[2]}).js_el_bigint`), program);
});
