// The limits that the receipt has for a target with arrays, and the one order of its obligations.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { inputText, isTooLarge, MAX_ELEMENTS, type Input } from '../../src/evidence/input.ts';
import { KINDS } from '../../src/evidence/receipt.ts';
import { judgeable, MAX_ACCESSES } from '../../src/evidence/replay.ts';
import { ORDER } from '../../src/silver/obligations.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };

test('the list of a program and the receipt that takes it have one order of kinds', () => {
  assert.deepEqual(ORDER, [...KINDS]);
});

test('an outcome with more accesses than a receipt takes is not judged', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[]): bigint { return a[0]!; }', [{ symbol: 'f', effects: ['r a.[]'] }]);
  const input: Input = { arguments: [{ type: 'record', ref: 'o0' }], objects: [{ id: 'o0', elements: [{ type: 'bigint', value: '1' }] }] };
  const outcome = (accesses: number) => ({
    returned: { type: 'bigint', value: '1' }, heap: [{ id: 'o0', length: 1, elements: { 0: { type: 'bigint', value: '1' } } }],
    accesses: Array.from({ length: accesses }, () => ({ operation: 'read', object: 'o0', field: '0' })), agree: true,
  } as Parameters<typeof judgeable>[2]);
  assert.equal(judgeable(fn!, input, outcome(MAX_ACCESSES)), true);
  assert.equal(judgeable(fn!, input, outcome(MAX_ACCESSES + 1)), false);
  const limits = [...readFileSync(new URL('../../schemas/receipt.schema.json', import.meta.url), 'utf8')
    .matchAll(/"accesses": \{ "type": "array", "maxItems": (\d+)/g)].map((found) => Number(found[1]));
  assert.deepEqual(limits, [MAX_ACCESSES, MAX_ACCESSES]);
});

test('no input that is small enough has more elements than the most that is counted on', () => {
  const input = (n: number): Input => ({
    arguments: [{ type: 'record', ref: 'o0' }],
    objects: [{ id: 'o0', elements: Array.from({ length: n }, () => ({ type: 'string', value: '' })) }],
  });
  let n = 0;
  while (!isTooLarge(input(n + 1))) n++;
  assert.ok(n <= MAX_ELEMENTS, `${n} elements take ${inputText(input(n))} bytes`);
});
