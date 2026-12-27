import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInput } from '../../src/evidence/input.ts';
import { readCounterexample } from '../../src/evidence/model.ts';
import type { ModelParameter } from '../../src/evidence/model.ts';
import type { Parameter } from '../../src/frontend/subset.ts';

const array: ModelParameter = {
  name: 'v0_cells', type: 'record[]', length: 's0_length',
  slots: [
    { index: 0, reference: 's0_ref0', fields: [{ name: 'value', type: 'bigint', entry: 's0_value0' }] },
    { index: 1, reference: 's0_ref1', fields: [{ name: 'value', type: 'bigint', entry: null }] },
  ],
};
const otherArray: ModelParameter = {
  name: 'v2_alias', type: 'record[]', length: 's2_length',
  slots: [{ index: 0, reference: 's2_ref0', fields: [{ name: 'value', type: 'bigint', entry: 's2_value0' }] }],
};
const cell: ModelParameter = {
  name: 'v1_cell', type: 'record', fields: [{ name: 'value', type: 'bigint', entry: 's1_value' }],
};
type Slot = Extract<ModelParameter, { type: 'record[]' }>['slots'][number];
const slot = (index: number, reference: string, entry: string | null = 's0_value0'): Slot =>
  ({ index, reference, fields: [{ name: 'value', type: 'bigint', entry }] });
const ref = (id: string) => ({ type: 'record' as const, ref: id });
const int = (value: string) => ({ type: 'bigint' as const, value });

test('record array slots keep shared record identities and merge direct argument fields', () => {
  const input = readCounterexample({
    v0_cells: '$Ref!val!0', s0_length: '2', s0_ref0: '$Ref!val!8', s0_ref1: '$Ref!val!9',
    s0_value0: '7', v1_cell: '$Ref!val!8', s1_value: '7',
    v2_alias: '$Ref!val!3', s2_length: '1', s2_ref0: '$Ref!val!8', s2_value0: '7',
  }, [array, cell, otherArray]);
  assert.deepEqual(input, {
    arguments: [ref('o0'), ref('o1'), ref('o2')],
    objects: [
      { id: 'o0', elements: [ref('o1'), ref('o3')] },
      { id: 'o1', fields: { value: int('7') } },
      { id: 'o2', elements: [ref('o1')] },
      { id: 'o3', fields: { value: int('0') } },
    ],
  });
  const field = { name: 'value', type: 'bigint' as const };
  const recordArray = (name: string): Parameter => ({ name, type: 'array', element: 'record', fields: [field] });
  const record: Parameter = { name: 'cell', type: 'record', fields: [field] };
  assert.equal(checkInput(input!, [recordArray('cells'), record, recordArray('alias')]), null);
});

test('record array models with missing or inconsistent slot pieces are discarded', () => {
  const base = {
    v0_cells: '$Ref!val!0', s0_length: '2', s0_ref0: '$Ref!val!8', s0_ref1: '$Ref!val!9',
    s0_value0: '7',
  };
  const cases: [string, Record<string, string>, ModelParameter[]][] = [
    ['missing length', { ...base, s0_length: '' }, [array]],
    ['wrong slot count', base, [{ ...array, slots: [slot(0, 's0_ref0')] }]],
    ['duplicate indexes', base, [{ ...array, slots: [slot(0, 's0_ref0'), slot(0, 's0_ref1')] }]],
    ['out of range index', base, [{ ...array, slots: [slot(0, 's0_ref0'), slot(2, 's0_ref1')] }]],
    ['missing slot reference', { ...base, s0_ref1: '' }, [array]],
    ['malformed slot reference', { ...base, s0_ref1: '$Ref!val!01' }, [array]],
    ['missing required field value', { ...base, s0_value0: '' }, [array]],
    ['inconsistent slot field representations', base, [{ ...array, slots: [slot(0, 's0_ref0'), {
      index: 1, reference: 's0_ref1', fields: [{ name: 'other', type: 'bigint', entry: null }],
    }] }]],
    ['array contains itself', { ...base, s0_ref0: '$Ref!val!0' }, [array]],
    ['array reference appears as an element before its own argument', {
      ...base, s0_ref1: '$Ref!val!2', s1_length: '0',
    }, [array, { name: 'v1_array', type: 'bigint[]', length: 's1_length' }]],
    ['shared array has mismatched lengths', { ...base, s1_length: '1', s1_ref0: '$Ref!val!8' },
      [array, { name: 'v1_cells', type: 'record[]', length: 's1_length', slots: [slot(0, 's1_ref0', null)] }]],
    ['shared array has a mismatched record field domain', {
      ...base, v1_cells: '$Ref!val!0', s1_length: '2', s1_ref0: '$Ref!val!8', s1_ref1: '$Ref!val!9',
    }, [array, { name: 'v1_cells', type: 'record[]', length: 's1_length', slots: [
      { index: 0, reference: 's1_ref0', fields: [{ name: 'value', type: 'number', entry: null }] },
      { index: 1, reference: 's1_ref1', fields: [{ name: 'value', type: 'number', entry: null }] },
    ] }]],
    ['shared record field values disagree', { ...base, v1_cell: '$Ref!val!8', s1_value: '8' }, [array, cell]],
  ];
  for (const [name, model, parameters] of cases) assert.equal(readCounterexample(model, parameters), null, name);
});

test('scalar array models still use their original values and domains', () => {
  assert.deepEqual(readCounterexample({ v0_values: '$Ref!val!4', s0_length: '2' }, [
    { name: 'v0_values', type: 'bigint[]', length: 's0_length' },
  ]), {
    arguments: [ref('o0')], objects: [{ id: 'o0', elements: [int('0'), int('0')] }],
  });
  assert.equal(readCounterexample({ v0_values: '$Ref!val!4', s0_length: '1', v1_values: '$Ref!val!4', s1_length: '2' }, [
    { name: 'v0_values', type: 'bigint[]', length: 's0_length' },
    { name: 'v1_values', type: 'number[]', length: 's1_length' },
  ]), null);
});

test('the model reader ignores inactive guards and merges the fields of matching array slots', () => {
  const shared = { name: 'v1_cells', type: 'record[]' as const, length: 's1_length', slots: [
    { index: 0, reference: 's1_ref0', fields: [{ name: 'active', type: 'boolean' as const, entry: 'active0' }] },
    { index: 1, reference: 's1_ref1', fields: [{ name: 'active', type: 'boolean' as const, entry: 'active1' }] },
  ] };
  assert.deepEqual(readCounterexample({
    v0_cells: '$Ref!val!0', s0_length: '1', s0_ref0: '$Ref!val!8', s0_value0: '7',
    v1_cells: '$Ref!val!0', s1_length: '1', s1_ref0: '$Ref!val!8', active0: 'true',
  }, [array, shared]), {
    arguments: [ref('o0'), ref('o0')],
    objects: [{ id: 'o0', elements: [ref('o1')] }, { id: 'o1', fields: { value: int('7'), active: { type: 'boolean', value: true } } }],
  });
});
