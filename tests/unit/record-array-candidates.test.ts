import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidates } from '../../src/evidence/witness.ts';
import { checkInput } from '../../src/evidence/input.ts';
import type { Parameter } from '../../src/frontend/subset.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';

const ref = (name: string) => ({ type: 'record' as const, ref: name });

test('record-array candidates model fields and canonical distinct or aliased element records', async () => {
  const fn = {
    name: 'f', span: { file: 'test', startUtf16: 0, endUtf16: 0, startByte: 0, endByte: 0 },
    parameters: [
      { kind: 'parameter', index: 0, name: 'direct', type: 'record', fields: ['value'] },
      { kind: 'parameter', index: 1, name: 'left', type: 'record[]', fields: ['value', 'active'] },
      { kind: 'parameter', index: 2, name: 'right', type: 'record[]', fields: ['value'] },
    ],
    locals: [], returnType: 'boolean', requires: [], ensures: [],
    fields: [{ name: 'value', type: 'bigint' }, { name: 'active', type: 'boolean' }], effects: [], callees: [], body: [],
  } as FunctionIr;
  const inputs = [...candidates(fn)];
  const domain: Parameter[] = [
    { name: 'direct', type: 'record', fields: [{ name: 'value', type: 'bigint' }] },
    { name: 'left', type: 'array', element: 'record', fields: [{ name: 'value', type: 'bigint' }, { name: 'active', type: 'boolean' }] },
    { name: 'right', type: 'array', element: 'record', fields: [{ name: 'value', type: 'bigint' }] },
  ];
  assert.ok(inputs.length > 0);
  assert.ok(inputs.length <= 1000, 'the existing witness candidate cap applies');
  assert.ok(inputs.every(({ arguments: args, objects }) => {
    const used = new Set<string>();
    for (const argument of args) if (argument.type === 'record') used.add(argument.ref);
    for (const object of objects) {
      if (object.elements) for (const element of object.elements) {
        assert.ok(element, 'every generated array element has a value or record reference');
        if (element.type === 'record') used.add(element.ref);
      }
      if (object.fields) for (const value of Object.values(object.fields)) assert.notEqual(value.type, 'record');
    }
    return used.size === objects.length && objects.every(({ id }, i) => id === `o${i}`);
  }), 'objects are used and IDs are contiguous');
  assert.ok(inputs.every((input) => checkInput(input, domain) === null), 'every candidate satisfies the merged record-array input domain');
  assert.ok(inputs.every(({ objects }) => objects.every(({ fields }) =>
    fields === undefined || fields.value?.type === 'bigint' && (fields.active === undefined || fields.active.type === 'boolean'))),
  'every modeled record has the values of its required fields');
  assert.ok(inputs.some(({ objects }) => objects.some(({ elements }) => elements?.some((element) => element.type === 'record'))),
    'array elements refer to modeled record objects');
  assert.ok(inputs.some(({ arguments: args, objects }) => {
    const arrays = args.slice(1);
    const refs = arrays.map((array) => array.type === 'record'
      ? objects.find(({ id }) => id === array.ref)?.elements?.map((element) => element.type === 'record' ? element.ref : '') ?? []
      : []);
    return refs.some((one) => one.length > 0) && new Set(refs.flat()).size === refs.flat().length;
  }), 'a candidate has distinct record objects for elements');
  assert.ok(inputs.some(({ arguments: args, objects }) => {
    const direct = args[0];
    return direct?.type === 'record' && objects.some(({ id, fields }) => id === direct.ref && fields?.active !== undefined) &&
      objects.some(({ elements }) => elements?.some((element) => element.type === 'record' && element.ref === direct.ref));
  }), 'an array element can alias a direct record argument');
  assert.ok(inputs.some(({ arguments: args, objects }) => {
    const left = args[1];
    const right = args[2];
    if (left?.type !== 'record' || right?.type !== 'record' || left.ref === right.ref) return false;
    const a = objects.find(({ id }) => id === left.ref);
    const b = objects.find(({ id }) => id === right.ref);
    return a?.elements?.some((one) => one.type === 'record') === true &&
      b?.elements?.some((one) => one.type === 'record' && one.ref === a.elements?.find((x) => x.type === 'record')?.ref) === true;
  }), 'elements in distinct arrays can alias');
});

test('record-array candidates preserve scalar arrays and prioritize an element field precondition', async () => {
  const { lower } = await import('./fixtures/lowered.ts');
  const { satisfies } = await import('../../src/evaluate.ts');
  const [fn] = await lower(`
type Cell = { value: bigint };
export function f(a: [Cell], b: [bigint]): bigint { return a[0].value + b[0]; }
`, [{ symbol: 'f', effects: ['r a.[].value', 'r b.[]'], requires: ['a[0].value === 123456n'] }],
  { recordArrays: true });
  const fresh = candidates(fn!).next().value;
  assert.ok(fresh);
  assert.equal(satisfies(fn!.requires, fresh), true);
  assert.equal(fresh.objects[0]!.elements![0]!.type, 'record');
  assert.equal(fresh.objects[1]!.elements![0]!.type, 'bigint');
});
