import assert from 'node:assert/strict';
import { test } from 'node:test';
import { brokenClause, Work } from '../../src/evaluate.ts';
import { elementDomainsOf, followsFrom, type Input, type Reference } from '../../src/evidence/input.ts';
import { allowedAccess } from '../../src/evidence/receipt.ts';
import { traceFunction } from '../../src/evidence/trace.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { lowerControl } from './fixtures/controlled.ts';
import { lower } from './fixtures/lowered.ts';

const ref = (ref: string): Reference => ({ type: 'record', ref });
const value = (value: string) => ({ type: 'bigint' as const, value });

test('record-array traces preserve entry field values and aliases with direct arguments', async () => {
  const [program] = await lower(`
type Cell = { value: bigint };
export function f(a: [Cell], p: Cell): bigint { a[0].value += 1n; return p.value; }
`, [{ symbol: 'f', effects: ['w a.[].value', 'r p.value'], ensures: ['result === old(a[0].value) + 1n'] }], { recordArrays: true });
  const input: Input = { arguments: [ref('o0'), ref('o1')], objects: [
    { id: 'o0', elements: [ref('o1')] },
    { id: 'o1', fields: { value: value('4') } },
  ] };
  const trace = traceFunction(program!, input, new Work(500_000));
  assert.equal(trace.end, 'returned');
  if (trace.end !== 'returned') return;
  assert.deepEqual(trace.value, value('5'));
  assert.deepEqual(trace.heap, [
    { id: 'o0', length: 1, elements: { 0: ref('o1') } },
    { id: 'o1', fields: { value: value('5') } },
  ]);
  assert.equal(brokenClause(program!.ensures, input, trace.value, trace.heap), null);
});

test('a field effect follows entry references and grants no element write', () => {
  const input: Input = { arguments: [ref('o0'), ref('o1')], objects: [
    { id: 'o0', elements: [ref('o1')] },
    { id: 'o1', fields: { value: value('1') } },
  ] };
  const allowed = allowedAccess(input, [{ parameter: 0, elements: true, field: 'value', mode: 'write' }]);
  assert.equal(allowed({ operation: 'read', object: 'o0', field: '0' }), true);
  assert.equal(allowed({ operation: 'write', object: 'o1', field: 'value' }), true);
  assert.equal(allowed({ operation: 'write', object: 'o0', field: '0' }), false);
  const before = input.objects[0]!;
  assert.ok(before.elements);
  const entry = new Map(input.objects.map((object) => [object.id, object]));
  const domain = elementDomainsOf(input, [
    { type: 'array', element: 'record', fields: [{ name: 'value', type: 'bigint' }] },
  ]).get('o0')!;
  for (const target of ['o0', 'o2']) {
    assert.equal(followsFrom(before, { id: 'o0', length: 1, elements: { 0: ref(target) } },
      domain, new Set(['0']), entry), false);
  }
});

test('the text check requires independently stopping checks for each record-array field call', async () => {
  const [, program] = await lowerControl(`
type Cell = { value: bigint };
export function step(a: [Cell]): bigint { a[0].value = 1n; return 0n; }
export function f(a: [Cell], b: [Cell]): bigint { step(a); return step(b); }
`, [{ symbol: 'step', effects: ['w a.[].value'] },
    { symbol: 'f', effects: ['w a.[].value', 'w b.[].value'] }], { recordArrays: true });
  const { text } = emitProgram(program!);
  assert.equal(textProblem(text, program!), undefined);
  assert.match(textProblem(text.replace('if (js_stop1', 'if (js_stop0'), program!) ?? '', /independent stopping branch/);
});
