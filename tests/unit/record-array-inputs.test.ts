// The input-domain rules for arrays whose elements are record references.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInput, elementDomainsOf, type Input } from '../../src/evidence/input.ts';
import type { Parameter } from '../../src/frontend/subset.ts';
import type { Value } from '../../src/values.ts';

const ref = (name: string) => ({ type: 'record' as const, ref: name });
const big = (value: bigint): Value => ({ type: 'bigint', value: String(value) });
const field = (name: string, type: 'bigint' | 'boolean') => ({ name, type });
const record = (name: string, ...fields: ReturnType<typeof field>[]): Parameter => ({ name, type: 'record', fields });
const recordArray = (name: string, ...fields: ReturnType<typeof field>[]): Parameter => ({ name, type: 'array', element: 'record', fields });

test('accepts an array element shared with a record argument and combines field requirements', () => {
  const parameters: Parameter[] = [
    recordArray('items', field('value', 'bigint')),
    record('selected', field('active', 'boolean')),
  ];
  const input = {
    arguments: [ref('o0'), ref('o1')],
    objects: [
      { id: 'o0', elements: [ref('o1')] },
      { id: 'o1', fields: { value: big(7n), active: { type: 'boolean' as const, value: true } } },
    ],
  } satisfies Input;

  assert.equal(checkInput(input, parameters), null);
});

test('shares an element across arrays and checks each array element record type', () => {
  const parameters = [recordArray('left', field('value', 'bigint')), recordArray('right', field('active', 'boolean'))];
  const input: Input = {
    arguments: [ref('o0'), ref('o1')],
    objects: [
      { id: 'o0', elements: [ref('o2'), ref('o3')] },
      { id: 'o1', elements: [ref('o2')] },
      { id: 'o2', fields: { value: big(1n), active: { type: 'boolean', value: true } } },
      { id: 'o3', fields: { value: big(2n) } },
    ],
  };

  assert.equal(checkInput(input, parameters), null);
});

test('combines field requirements when two array arguments share the same array object', () => {
  const parameters = [recordArray('left', field('value', 'bigint')), recordArray('right', field('active', 'boolean'))];
  const input: Input = {
    arguments: [ref('o0'), ref('o0')],
    objects: [
      { id: 'o0', elements: [ref('o1')] },
      { id: 'o1', fields: { value: big(1n), active: { type: 'boolean', value: true } } },
    ],
  };

  assert.equal(checkInput(input, parameters), null);
  assert.equal(checkInput(input, [parameters[0]!, recordArray('right', field('value', 'boolean'), field('active', 'boolean'))]),
    'needs a boolean for the field value of o1');
});

test('rejects missing and unused objects in the array element graph', () => {
  const parameters = [recordArray('items', field('value', 'bigint'))];
  const missing: Input = { arguments: [ref('o0')], objects: [{ id: 'o0', elements: [ref('o1')] }] };
  const unused: Input = {
    arguments: [ref('o0')],
    objects: [
      { id: 'o0', elements: [ref('o1')] },
      { id: 'o1', fields: { value: big(1n) } },
      { id: 'o2', fields: { value: big(2n) } },
    ],
  };
  const outOfOrder: Input = {
    arguments: [ref('o0')],
    objects: [
      { id: 'o0', elements: [ref('o2')] },
      { id: 'o1', fields: { value: big(1n) } },
      { id: 'o2', fields: { value: big(2n) } },
    ],
  };
  assert.equal(checkInput(missing, parameters), 'refers to the unknown object o1');
  assert.equal(checkInput(unused, parameters), 'has the unused object o2');
  assert.equal(checkInput(outOfOrder, parameters), 'needs the IDs of the objects in order of first use by arguments and array elements');
});

test('requires record references and the exact fields declared for each element', () => {
  const parameters = [recordArray('items', field('value', 'bigint'))];
  const input = (element: Value | ReturnType<typeof ref>, fields: Record<string, Value>): Input => ({
    arguments: [ref('o0')], objects: [{ id: 'o0', elements: [element] }, { id: 'o1', fields }],
  });

  assert.equal(checkInput(input(big(1n), { value: big(1n) }), parameters), 'needs a record for element 0 of o0');
  assert.equal(checkInput(input(ref('o1'), {}), parameters), 'needs the field value in o1');
  assert.equal(checkInput(input(ref('o1'), { value: big(1n), extra: big(2n) }), parameters), 'has the extra field extra in o1');
  assert.equal(checkInput(input(ref('o1'), { value: { type: 'boolean', value: true } }), parameters),
    'needs a bigint for the field value of o1');
});

test('rejects array elements that point at an array, including a self reference', () => {
  const parameters = [recordArray('items', field('value', 'bigint'))];
  const nested: Input = {
    arguments: [ref('o0')], objects: [{ id: 'o0', elements: [ref('o1')] }, { id: 'o1', elements: [] }],
  };
  const cycle: Input = { arguments: [ref('o0')], objects: [{ id: 'o0', elements: [ref('o0')] }] };

  assert.equal(checkInput(nested, parameters), 'an array cannot be an element of o0');
  assert.equal(checkInput(cycle, parameters), 'an array cannot be an element of o0');
});

test('elementDomainsOf retains each record field set for shared array arguments', () => {
  const leftFields = [field('value', 'bigint')];
  const rightFields = [field('active', 'boolean')];
  const parameters = [recordArray('left', ...leftFields), recordArray('right', ...rightFields)];
  const input: Input = { arguments: [ref('o0'), ref('o0')], objects: [{ id: 'o0', elements: [] }] };

  assert.deepEqual(elementDomainsOf(input, parameters).get('o0'), {
    element: 'record', fields: [leftFields, rightFields],
  });
});

test('uses argument objects before array elements when checking canonical IDs', () => {
  const parameters = [recordArray('items', field('value', 'bigint')), record('selected', field('active', 'boolean'))];
  const input: Input = {
    arguments: [ref('o0'), ref('o2')],
    objects: [
      { id: 'o0', elements: [ref('o1')] },
      { id: 'o1', fields: { value: big(1n) } },
      { id: 'o2', fields: { active: { type: 'boolean', value: true } } },
    ],
  };

  assert.equal(checkInput(input, parameters), 'needs the IDs of the objects in order of first use by arguments and array elements');
});
