// What a quantifier adds beside the Viper text: the counters that reach an index through it, the obligation that a
// number variable brings and the sentence about what is trusted (doc/viper-ts-quantifiers-design.md).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { divisionsOf } from '../../src/analysis.ts';
import { assumptionsOf, closureOf } from '../../src/evidence/receipt.ts';
import { countersOf } from '../../src/lower/counters.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { inTemporaries } from '../../src/lower/temporaries.ts';
import { lowerControl } from './fixtures/controlled.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };

const LOOP = `export function f(a: bigint[], n: number): number {
  let j = 0; while (j < n) { j = j + 1; } return j; }`;

/** The names of the index counters of `f`. */
function counters(fn: FunctionIr): string[] {
  return [...new Set([...countersOf(fn, inTemporaries(fn.body).body).values.keys()].map(({ variable }) => variable.name))];
}

test('a counter in a range bound, or compared with a bound name, reaches an index', LIMIT, async () => {
  const of = async (invariant: string) => {
    const [fn] = await lowerControl(LOOP, [{ symbol: 'f', effects: ['r a.[]'], invariants: [[invariant]] }]);
    return counters(fn!);
  };
  assert.deepEqual(await of('j >= 0'), []);
  assert.deepEqual(await of('forall(k, 0, j, a[k] > 0n)'), ['j']);
  assert.deepEqual(await of('forall(k, j - 1, a.length, a[k] > 0n)'), ['j']);
  assert.deepEqual(await of('exists(k, 0, a.length, k < j && a[k] > 0n)'), ['j']);
  assert.deepEqual(await of('forall(k, 0, a.length, j <= k || a[k] > 0n)'), ['j']);
  assert.deepEqual(await of('forall(k, 0, a.length, forall(m, k, j, a[k] > a[m]))'), ['j']);
});

test('a returned counter reaches an index when an ensures has result in a range or beside a bound name', LIMIT, async () => {
  for (const ensures of ['forall(k, 0, result, a[k] > 0n)', 'forall(k, 0, a.length, k !== result || a[k] > 0n)']) {
    const [fn] = await lowerControl(LOOP, [{ symbol: 'f', effects: ['r a.[]'], ensures: [ensures], invariants: [['j >= 0']] }]);
    assert.deepEqual(counters(fn!), ['j'], ensures);
  }
});

test('each use of a number variable in a range or beside a bound name needs one contract_range', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[], n: number, m: number): boolean { return true; }', [{
    symbol: 'f', effects: ['r a.[]'],
    requires: [
      'forall(i, 0, a.length, a[i] > 0n && i < a.length)',
      'forall(i, n, m - 1, a[i] > 0n)',
      'forall(i, 0, a.length, i >= n || a[i] > 0n)',
      'exists(i, 0, n, forall(j, i, a.length, a[i] > 0n && a[j] > 0n))'.replace('forall', 'exists'),
      'n < m',
    ],
  }]);
  const found = divisionsOf({ requires: fn!.requires, ensures: [], body: [] });
  assert.deepEqual(found.map(({ kind, clauseId }) => `${kind} ${clauseId}`),
    ['contract_range requires[1]', 'contract_range requires[1]', 'contract_range requires[2]', 'contract_range requires[3]']);
});

test('a target with a quantifier trusts the meaning of the two forms', () => {
  const trusted = (quantifiers: boolean) => {
    // By the features of the target itself, or of a callee.
    const closure = closureOf(0, (at) => [
      { file: 'a.ts', symbol: 'f', claim: { features: [], callees: [{ target: 1 } as never] } },
      { file: 'a.ts', symbol: 'g', claim: { features: quantifiers ? ['contract.quantifier'] : [] } },
    ][at]);
    return assumptionsOf('a.ts', [], [], [], closure, false, true).find(({ id }) => id === 'trusted-tools')!.text;
  };
  assert.equal(trusted(true), `${trusted(false)}. The same holds for the meaning of semantics/quantifier.vpr and of forall and exists as `
    + 'the quantifier design states them');
});
