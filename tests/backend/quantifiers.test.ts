// Direct method contracts sent through the real lowerer, emitter, and Silicon runner while the qualification gate
// remains closed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lowerControl } from '../unit/fixtures/controlled.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { judged, one, vacuity, type Case } from './fixtures/cases.ts';
import { run } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };
const read = ['r a.[]'];

const SCALAR: Record<string, Case> = {
  forall: {
    source: one('return 0n;'), requires: ['forall(i, 0, a.length, a[i] >= 0n)'],
    ensures: ['forall(i, 0, a.length, a[i] >= 0n)'], effects: read,
  },
  forallWrong: {
    source: one('return 0n;'), requires: ['forall(i, 0, a.length, a[i] >= 0n)'],
    ensures: ['forall(i, 0, a.length, a[i] > 0n)'], effects: read, rejected: ['postcondition'],
  },
  exists: {
    source: one('return 0n;'), requires: ['exists(i, 0, a.length, a[i] === 7n)'],
    ensures: ['exists(i, 0, a.length, a[i] === 7n)'], effects: read,
  },
  existsWrong: {
    source: one('return 0n;'), requires: ['exists(i, 0, a.length, a[i] === 7n)'],
    ensures: ['exists(i, 0, a.length, a[i] === 8n)'], effects: read, rejected: ['postcondition'],
  },
};

const INDEX_BOUNDS: Record<string, Case> = {
  parameter: {
    source: one('return 0n;', 'a: bigint[], n: number'),
    requires: ['n === a.length', 'forall(i, 0, n, a[i] >= 0n)'],
    ensures: ['forall(i, 0, n, a[i] >= 0n)'], effects: read,
  },
  parameterWrong: {
    source: one('return 0n;', 'a: bigint[], n: number'),
    requires: ['n === a.length', 'forall(i, 0, n, a[i] >= 0n)'],
    ensures: ['forall(i, 0, n, a[i] > 0n)'], effects: read, rejected: ['postcondition'],
  },
  result: {
    source: '(a: bigint[]): number { return a.length; }',
    requires: ['forall(i, 0, a.length, a[i] >= 0n)'],
    ensures: ['result === a.length', 'forall(i, 0, result, a[i] >= 0n)'], effects: read,
  },
  resultWrong: {
    source: '(a: bigint[]): number { return a.length; }',
    requires: ['forall(i, 0, a.length, a[i] >= 0n)'],
    ensures: ['result === a.length', 'forall(i, 0, result, a[i] > 0n)'], effects: read, rejected: ['postcondition'],
  },
};

test('forall and exists scalar contracts prove, and each false postcondition is rejected', LIMIT,
  () => judged(folder, 'scalar', SCALAR));

test('number parameters and results work as quantified index bounds', LIMIT,
  () => judged(folder, 'index-bounds', INDEX_BOUNDS));

test('a quantified requires read past the end maps to well_formed', LIMIT, async () => {
  const [fn] = await lowerControl('export function pastEnd(a: bigint[]): bigint { return 0n; }', [{
    symbol: 'pastEnd', requires: ['forall(i, 0, a.length + 1, a[i] === a[i])'],
    ensures: ['result === 0n'], effects: read,
  }]);
  const emitted = emitProgram(fn!);
  const got = await run(folder, 'past-end', emitted.text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  const found = judgeProof([...emitted.obligations, ...emitted.added], got);
  assert.deepEqual(found.unmatched, [], got.log.toString());
  assert.deepEqual(found.obligations.filter(({ state }) => state === 'REJECTED').map(({ kind, clauseId }) => [kind, clauseId]),
    [['well_formed', 'requires[0]']]);
});

test('quantified requires and ensured claims are nonvacuous', LIMIT, async () => {
  await vacuity(folder, 'scalar-vacuity', SCALAR);
  await vacuity(folder, 'index-bounds-vacuity', INDEX_BOUNDS);
});
