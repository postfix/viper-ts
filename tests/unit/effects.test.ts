// The rows of "Effects" in the M3 design, each with its span.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readContracts } from '../../src/frontend/contracts.ts';
import { checkEffects, covers } from '../../src/frontend/effects.ts';
import { checkSource } from './helpers/check.ts';

const LIMIT = { timeout: 600_000 };
const SOURCE = `interface Cell { value: bigint; readonly id: number; name: symbol; next?: bigint; show(): string }
export function f(a: Cell, b: Cell, n: bigint): bigint { a = b; return n; }`;

async function check(effects: { root: string; field?: string; mode: string }[], escape = false) {
  let text = JSON.stringify({ schemaVersion: 1, targets: [{ file: 'a.ts', symbol: 'f', requires: [], ensures: [], effects, invariants: [] }] });
  if (escape) text = text.replace('"field":"name"', '"field":"n\\u0061me"');
  const [contract] = await readContracts(Buffer.from(text));
  const found = await checkSource(SOURCE, contract!.effects);
  assert.deepEqual(found.rejections, []);
  const rejections = checkEffects(contract!, found.parameters, found.records);
  // The span as the text of the file that it covers.
  return rejections.map(({ span, message }) => [span && text.slice(span.startUtf16, span.endUtf16), message]);
}

const effect = (root: string, field: string, mode = 'read') => ({ root, field, mode });

test('accepted effects: write on a readonly field, both modes, an unused one', LIMIT, async () => {
  assert.deepEqual(await check([effect('a', 'value', 'write'), effect('a', 'id', 'write'), effect('b', 'value')]), []);
  assert.deepEqual(await check([]), []);
});

const REFUSED: [name: string, effects: ReturnType<typeof effect>[], span: string, message: RegExp][] = [
  ['no parameter', [effect('c', 'value')], '"c"', /effects\[0\]: c is not a parameter/],
  ['a parameter that is not a record', [effect('n', 'value')], '"n"', /n is not a record/],
  ['an undeclared field', [effect('a', 'more')], '"more"', /no field more/],
  ['a field of Object.prototype', [effect('a', 'constructor')], '"constructor"', /no field constructor/],
  ['an optional field', [effect('a', 'next')], '"next"', /optional/],
  ['a method', [effect('a', 'show')], '"show"', /method/],
  ['a string field', [effect('a', 'name')], '"name"', /not a bigint, boolean or number/],
  ['the same pair twice', [effect('a', 'value'), effect('a', 'value', 'write')], '"value"', /effects\[1\]: .*effects\[0\]/],
];
for (const [name, effects, span, message] of REFUSED) {
  test(`refused effect: ${name}`, LIMIT, async () => {
    const found = await check(effects);
    assert.equal(found.length, 1);
    assert.equal(found[0]![0], span);
    assert.match(found[0]![1]!, message);
  });
}

test('the span covers an escaped string as it is written', LIMIT, async () => {
  assert.equal((await check([effect('a', 'name')], true))[0]![0], '"n\\u0061me"');
});

test('the second entry gives the span', LIMIT, async () => {
  const effects = [effect('a', 'value'), effect('a', 'value')];
  const text = JSON.stringify({ schemaVersion: 1, targets: [{ file: 'a.ts', symbol: 'f', requires: [], ensures: [], effects, invariants: [] }] });
  const [contract] = await readContracts(Buffer.from(text));
  const found = await checkSource(SOURCE, effects);
  const [rejection] = checkEffects(contract!, found.parameters, found.records);
  assert.equal(rejection!.span!.startUtf16, text.lastIndexOf('"value"'));
});

test('an effect covers its root and field, with either mode', () => {
  const effects = [{ root: 'a', field: 'value', mode: 'read' as const }, { root: 'b', field: 'id', mode: 'write' as const }];
  assert.deepEqual([covers(effects, 'a', 'value'), covers(effects, 'b', 'id'), covers(effects, 'b', 'value'), covers(effects, 'a', 'id')],
    [true, true, false, false]);
});
