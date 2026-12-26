// Arrays, the whole way: parser, typed form, Viper, Silicon (M6 design). Every true clause has a false twin,
// and a method whose end is to be reachable fails with `assert false` there, so no assumption is contradictory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

/** Runs the methods in one program and gives the clauses that Silicon rejected. */
async function rejected(name: string, programs: FunctionIr[], edit?: (method: string) => string): Promise<string[]> {
  const { text, obligations } = together(programs, edit);
  const got = await run(folder, name, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', got.log.toString());
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], got.log.toString());
  return judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [`${obligations[i]!.member} ${o.clauseId ?? o.kind}`] : []));
}

const SOURCE = `
  export function length(a: number[]): number { return a.length; }
  export function lengthWrong(a: number[]): number { return a.length; }
  export function pair(t: [bigint, bigint]): number { return t.length; }
  export function pairWrong(t: [bigint, bigint]): number { return t.length; }
  export function same(a: string[], b: string[]): boolean { const c = a; return c === a && a === b; }
  export function sameWrong(a: string[], b: string[]): boolean { return a === b; }
  export function known(t: [bigint, bigint]): number { return t.length; }
  export function knownWrong(t: [bigint, bigint]): number { return t.length; }
  export function given(a: number[]): number { return a.length; }
  export function givenWrong(a: number[]): number { return a.length; }
  export function tested(a: number[]): number { if (a.length === 3) return a.length; return 3; }
  export function testedWrong(a: number[]): number { if (a.length === 3) return a.length; return 3; }
`;

test('lengths and identity of arrays: each true clause is proved, and its twin is rejected', LIMIT, async () => {
  const programs = await lower(SOURCE, [
    { symbol: 'length', ensures: ['result === a.length', 'result >= 0 && result <= 4294967295', 'a.length >= 0'] },
    { symbol: 'lengthWrong', ensures: ['result === a.length && a.length > 0'] },
    // A length that is read as a number is equal to no literal: only `.length` itself is compared on integers.
    { symbol: 'pair', ensures: ['result === t.length', 't.length === 2'] },
    { symbol: 'pairWrong', ensures: ['t.length === 3'] },
    { symbol: 'same', ensures: ['result === (a === b)'] },
    { symbol: 'sameWrong', ensures: ['result'] },
    // The source gives these lengths as constants, so the length that is returned is the number.
    { symbol: 'known', ensures: ['result === 2'] },
    { symbol: 'knownWrong', ensures: ['result === 3'] },
    { symbol: 'given', requires: ['a.length === 2'], ensures: ['result === 2'] },
    { symbol: 'givenWrong', requires: ['a.length === 2'], ensures: ['result === 3'] },
    { symbol: 'tested', ensures: ['result === 3'] },
    { symbol: 'testedWrong', ensures: ['result === 2'] },
  ]);
  assert.deepEqual(await rejected('lengths', programs),
    ['m_lengthWrong ensures[0]', 'm_pairWrong ensures[0]', 'm_sameWrong ensures[0]', 'm_knownWrong ensures[0]',
      'm_givenWrong ensures[0]', 'm_testedWrong ensures[0]']);
});

test('what an array parameter states is not contradictory', LIMIT, async () => {
  const programs = await lower(SOURCE, [{ symbol: 'length' }, { symbol: 'pair' }, { symbol: 'same' }, { symbol: 'known' },
    { symbol: 'given', requires: ['a.length === 2'] }, { symbol: 'tested' }]);
  const { text } = together(programs, (method) => method.replace(/^ {2}label l_end$/m, '  label l_end\n  assert false'));
  const got = await run(folder, 'vacuity', text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  assert.equal(got.result!.errors.length, programs.length, got.log.toString());
});

// What `a[i]` gives for an index of an array of two elements: an element, or `undefined`.
const INDEXES: Record<string, number> = { zero: 0, negativeZero: -0, one: 1, half: 0.5, minusOne: -1, nan: NaN, infinity: Infinity, length: 2 };
const given = (value: number) => (value !== value ? 'i !== i'
  : value === Infinity ? 'i > 1.7976931348623157e308' : `i === ${Object.is(value, -0) ? '-0' : value}`);

test('an element is read where Node gives one, and nowhere else', LIMIT, async () => {
  const names = Object.keys(INDEXES);
  const source = names.map((name) => `export function ${name}(a: number[], i: number): number { return a[i]!; }`).join('\n');
  const programs = await lower(source, names.map((symbol) =>
    ({ symbol, requires: ['a.length === 2', given(INDEXES[symbol]!)], effects: ['r a.[]'] })));
  const outside = names.filter((name) => [10, 11][INDEXES[name]!] === undefined);
  assert.deepEqual(outside, ['half', 'minusOne', 'nan', 'infinity', 'length']);
  assert.deepEqual(await rejected('indexes', programs), outside.map((name) => `m_${name} index_bounds`));
});

const READS = `
  export function get(a: bigint[], i: number): bigint { return a[i]!; }
  export function getAny(a: bigint[], i: number): bigint { return a[i]!; }
  export function first(a: string[]): string { return a[0]!; }
  export function firstOfAny(a: string[]): string { return a[0]!; }
  export function guarded(a: boolean[], i: number): boolean { return i < a.length && a[i]!; }
  export function guardedPast(a: boolean[], i: number): boolean { return i <= a.length && a[i]!; }
  export function through(a: number[], b: number[]): number { return b[0]!; }
  export function other(a: number[], b: number[]): number { return b[0]!; }
`;
const whole = 'Math.trunc(i) === i && i >= 0';

test('the bound and the effect of a read: each proved case has a rejected twin', LIMIT, async () => {
  const read = ['r a.[]'];
  const programs = await lower(READS, [
    { symbol: 'get', requires: [whole, 'i < a.length'], effects: read },
    { symbol: 'getAny', requires: ['i >= 0 && i < a.length'], effects: read },
    { symbol: 'first', requires: ['a.length >= 1'], effects: read },
    { symbol: 'firstOfAny', effects: read },
    { symbol: 'guarded', requires: [whole], effects: read },
    { symbol: 'guardedPast', requires: [whole], effects: read },
    { symbol: 'through', requires: ['a === b && b.length === 1'], effects: read },
    { symbol: 'other', requires: ['b.length === 1'], effects: read },
  ]);
  assert.deepEqual(await rejected('reads', programs),
    ['m_getAny index_bounds', 'm_firstOfAny index_bounds', 'm_guardedPast index_bounds', 'm_other read_effect']);
});

test('what a read assumes is not contradictory', LIMIT, async () => {
  const programs = await lower(READS, [
    { symbol: 'get', requires: [whole, 'i < a.length'], effects: ['r a.[]'] },
    { symbol: 'first', requires: ['a.length >= 1'], effects: ['r a.[]'] },
    { symbol: 'through', requires: ['a === b && b.length === 1'], effects: ['r a.[]'] },
  ]);
  const { text } = together(programs, (method) => method.replace(/^ {2}label l_end$/m, '  label l_end\n  assert false'));
  const got = await run(folder, 'reads-vacuity', text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  assert.equal(got.result!.errors.length, programs.length, got.log.toString());
});
