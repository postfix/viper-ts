import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emitPrecondition, emitProgram, NotLoweredError } from '../../src/silver/emit.ts';
import { MapBuilder, stripNodes } from '../../src/silver/map.ts';
import { lowerControl } from './fixtures/controlled.ts';

const NOT_LOWERED = "a quantifier in this target's loop invariants or callees is not lowered to Viper in this version, so nothing about this target is proved";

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

test('quantifiers in loop invariants remain refused until invariant lowering', async () => {
  const [fn] = await lowerControl(
    'export function f(a: bigint[], n: number): number { let j = 0; while (j < n) { j = j + 1; } return j; }',
    [{ symbol: 'f', invariants: [['forall(k, 0, a.length, a[k] > 0n)']], effects: ['r a.[]'] }],
  );
  assert.throws(() => emitProgram(fn!), (error: unknown) => error instanceof NotLoweredError && error.message === NOT_LOWERED);
});

test('quantified callee clauses remain refused until call-site substitution is implemented', async () => {
  const [callee, caller] = await lowerControl(
    'export function positive(a: bigint[]): boolean { return true; } export function f(a: bigint[]): boolean { return positive(a); }',
    [
      { symbol: 'positive', requires: ['forall(i, 0, a.length, a[i] > 0n)'], effects: ['r a.[]'] },
      { symbol: 'f', effects: ['r a.[]'] },
    ],
  );
  assert.ok(caller!.callees.length > 0);
  assert.throws(() => emitProgram(caller!), (error: unknown) => error instanceof NotLoweredError && error.message === NOT_LOWERED);
  assert.ok(stripNodes(emitProgram(callee!).text).includes('forall q0_i: Int'));
});
