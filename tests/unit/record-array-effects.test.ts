// Field effects on array elements use the modeled RecordType of the array's element.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readContracts } from '../../src/frontend/contracts.ts';
import { checkEffects, covers } from '../../src/frontend/effects.ts';
import { checkSource } from './helpers/check.ts';

const LIMIT = { timeout: 600_000 };
const SOURCE = `interface Cell { value: bigint; id: number; next?: bigint; show(): string }
export function f(a: bigint[], c: Cell): bigint { return c.value; }`;

const effectFile = (effects: object[]) => Buffer.from(JSON.stringify({ schemaVersion: 2,
  targets: [{ file: 'a.ts', symbol: 'f', requires: [], ensures: [], effects, invariants: [] }] }));
const fieldEffect = (field: string, mode = 'read') => ({ root: 'a', elements: true, field, mode });

test('accepts a valid field effect on record array elements', LIMIT, async () => {
  const bytes = effectFile([fieldEffect('value', 'write')]);
  const [contract] = await readContracts(bytes);
  const found = await checkSource(SOURCE, contract!.effects, {}, { arrays: true });
  assert.deepEqual(found.rejections, []);
  const element = found.records.get('c');
  assert.ok(element);
  const records = new Map(found.records).set('a', element);

  assert.deepEqual(checkEffects(contract!, found.parameters, records), []);
});

test('a whole-element effect and different field effects can share one array root', LIMIT, async () => {
  const effects = [{ root: 'a', elements: true, mode: 'write' }, fieldEffect('value'), fieldEffect('id')];
  const bytes = effectFile(effects);
  const [contract] = await readContracts(bytes);
  const found = await checkSource(SOURCE, contract!.effects, {}, { arrays: true });
  const records = new Map(found.records).set('a', found.records.get('c')!);

  assert.deepEqual(checkEffects(contract!, found.parameters, records), []);
});

test('rejects a field effect when the array has no element record', LIMIT, async () => {
  const bytes = effectFile([fieldEffect('value')]);
  const [contract] = await readContracts(bytes);
  const found = await checkSource(SOURCE, contract!.effects, {}, { arrays: true });

  assert.deepEqual(checkEffects(contract!, found.parameters, found.records), [
    { span: contract!.effectSpans![0]!.field!, message: 'effects[0]: the elements of a are no records' },
  ]);
});

test('rejects a duplicate field effect with the second field span', LIMIT, async () => {
  const bytes = effectFile([fieldEffect('value'), fieldEffect('value', 'write')]);
  const [contract] = await readContracts(bytes);
  const found = await checkSource(SOURCE, contract!.effects, {}, { arrays: true });
  const records = new Map(found.records).set('a', found.records.get('c')!);

  assert.deepEqual(checkEffects(contract!, found.parameters, records), [
    { span: contract!.effectSpans![1]!.field!, message: 'effects[1]: the field value of a is already in effects[0]' },
  ]);
});

test('covers recognizes the field form for array elements', () => {
  const effects = [{ root: 'a', elements: true as const, field: 'value', mode: 'write' as const }];
  assert.equal(covers(effects, 'a', 'value'), true);
  assert.equal(covers(effects, 'a', 'next'), false);
});
