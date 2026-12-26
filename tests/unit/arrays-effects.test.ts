// Effects on the elements of arrays: contracts.json version 2 (M6 design "Effects").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readContracts } from '../../src/frontend/contracts.ts';
import { checkEffects } from '../../src/frontend/effects.ts';
import { checkSource } from './helpers/check.ts';

const LIMIT = { timeout: 600_000 };
const SOURCE = `interface Cell { value: bigint }
export function f(a: bigint[], c: Cell, n: bigint): bigint { return n; }`;

const file = (effects: object[], schemaVersion: number) => Buffer.from(JSON.stringify(
  { schemaVersion, targets: [{ file: 'a.ts', symbol: 'f', requires: [], ensures: [], effects, invariants: [] }] }));

async function check(effects: object[]) {
  const text = file(effects, 2);
  const [contract] = await readContracts(text);
  const found = await checkSource(SOURCE, [], {}, { arrays: true });
  assert.deepEqual(found.rejections, []);
  return checkEffects(contract!, found.parameters, found.records)
    .map(({ span, message }) => [span && text.toString().slice(span.startUtf16, span.endUtf16), message]);
}

const elements = (root: string, mode = 'read', more: object = {}) => ({ root, elements: true, ...more, mode });

test('version 2 takes an effect on the elements beside one on a field', LIMIT, async () => {
  const [contract] = await readContracts(file([elements('a'), { root: 'c', field: 'value', mode: 'write' }], 2));
  assert.deepEqual(contract!.effects, [elements('a'), { root: 'c', field: 'value', mode: 'write' }]);
  assert.deepEqual(await check([elements('a', 'write'), { root: 'c', field: 'value', mode: 'read' }]), []);
});

test('elements stands in no version 1 file, and is true', LIMIT, async () => {
  const refused = { reasonCode: 'INVALID_CONTRACT', message: /effects/ };
  await assert.rejects(readContracts(file([elements('a')], 1)), refused);
  await assert.rejects(readContracts(file([{ root: 'a', elements: false, mode: 'read' }], 2)), refused);
  await assert.rejects(readContracts(file([{ root: 'a', mode: 'read' }], 2)), refused);
});

test('the rows of the table of refused effects', LIMIT, async () => {
  assert.deepEqual(await check([elements('n')]), [['"n"', 'effects[0]: n is not a record or an array']]);
  assert.deepEqual(await check([elements('x')]), [['"x"', 'effects[0]: x is not a parameter']]);
  assert.deepEqual(await check([elements('c')]), [['"c"', 'effects[0]: c is not an array']]);
  assert.deepEqual(await check([{ root: 'a', field: 'value', mode: 'read' }]),
    [['"value"', 'effects[0]: a is an array: its elements are named with "elements": true']]);
  assert.deepEqual(await check([elements('a', 'read', { field: 'value' })]),
    [['"value"', 'effects[0]: the elements of a are no records']]);
  assert.deepEqual(await check([elements('a'), elements('a', 'write')]),
    [['"a"', 'effects[1]: the elements of a are already in effects[0]']]);
});
