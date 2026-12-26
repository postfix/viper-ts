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
  return judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [`${obligations[i]!.member} ${o.clauseId}`] : []));
}

const SOURCE = `
  export function length(a: number[]): number { return a.length; }
  export function lengthWrong(a: number[]): number { return a.length; }
  export function pair(t: [bigint, bigint]): number { return t.length; }
  export function pairWrong(t: [bigint, bigint]): number { return t.length; }
  export function same(a: string[], b: string[]): boolean { const c = a; return c === a && a === b; }
  export function sameWrong(a: string[], b: string[]): boolean { return a === b; }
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
  ]);
  assert.deepEqual(await rejected('lengths', programs),
    ['m_lengthWrong ensures[0]', 'm_pairWrong ensures[0]', 'm_sameWrong ensures[0]']);
});

test('what an array parameter states is not contradictory', LIMIT, async () => {
  const programs = await lower(SOURCE, [{ symbol: 'length' }, { symbol: 'pair' }, { symbol: 'same' }]);
  const { text } = together(programs, (method) => method.replace(/^ {2}label l_end$/m, '  label l_end\n  assert false'));
  const got = await run(folder, 'vacuity', text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  assert.equal(got.result!.errors.length, programs.length, got.log.toString());
});
