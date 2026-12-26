// The replay of a target whose contract has a quantifier: the compiled function, the harness and the judging
// together, without a container (doc/viper-ts-quantifiers-design.md, "Replay and witnesses").
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DIRECT } from '../../src/confine.ts';
import { writeWorkFolder, type ReplayRequest, type ReplayResult } from '../../src/evidence/container.ts';
import type { Input } from '../../src/evidence/input.ts';
import { replayTarget } from '../../src/evidence/replay.ts';
import { openProject } from '../../src/frontend/project.ts';
import { loadSchema } from '../../src/json.ts';
import type { Value } from '../../src/values.ts';
import { lower } from './fixtures/lowered.ts';
import { HANG_MS } from './helpers/hang.ts';

const LIMIT = { timeout: 600_000 };
const valid = loadSchema('replay');
const identity = { image: `docker.io/library/node@sha256:${'a'.repeat(64)}`, moduleSha256: 'b'.repeat(64), harnessSha256: 'c'.repeat(64), files: [] };
const big = (value: number): Value => ({ type: 'bigint', value: String(value) });

async function replayed(t: TestContext, source: string, ensures: string[], input: Input, resultBudget?: number) {
  const [fn] = await lower(`${source.slice(0, source.indexOf('{'))}{ return 0n; }`, [{ symbol: 'f', effects: ['r a.[]'], ensures }]);
  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-quantifiers-replay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true,"target":"es2022","module":"es2022","noEmit":true}}');
  writeFileSync(join(dir, 'src/a.ts'), source);
  const project = await openProject({ projectFile: join(dir, 'tsconfig.json'), projectCompiler: 'skip', start: DIRECT });
  t.after(() => project.close());
  const found = await project.target('src/a.ts', 'f');
  const work = join(dir, 'work');
  mkdirSync(work);
  const run = (request: ReplayRequest): Promise<ReplayResult> => {
    writeWorkFolder(work, request.module);
    const stdout = execFileSync(process.execPath, [join(work, 'harness.mjs')], {
      input: JSON.stringify({ schemaVersion: 1, export: request.export, inputs: request.inputs }),
      encoding: 'utf8', timeout: HANG_MS,
    });
    const outcomes = stdout.trimEnd().split('\n').map((line) => {
      const { index: _, ...outcome } = JSON.parse(line);
      return outcome;
    });
    return Promise.resolve({ identity, started: true, outcomes, failure: null });
  };
  const got = await replayTarget({ fn: fn!, target: found, start: DIRECT, counterexamples: [], model: [], folder: '/work', userInputs: [input], run,
    ...(resultBudget !== undefined && { resultBudget }) });
  if (got.record) assert.equal(valid(got.record), null);
  return got;
}

test('a false forall is a violation, and the report names its first failing key', LIMIT, async (t) => {
  const got = await replayed(t, 'export function f(a: bigint[]): bigint { return 0n; }', ['forall(i, 0, a.length, a[i] > 0n)'],
    { arguments: [{ type: 'record', ref: 'o0' }], objects: [{ id: 'o0', elements: [big(1), big(0), big(0)] }] });
  assert.equal(got.replay.status, 'violation_found');
  assert.equal(got.replay.status === 'violation_found' && got.replay.clauseId, 'ensures[0]');
  assert.equal(got.falseAt, 'ensures[0] is false for i = 1');
});

// Finding why a clause is false evaluates parts of it again, many times as much work as judging it.
// It has the budget of one clause, and past it the violation is reported without the key.
test('the reason for a false clause is looked for within the budget of work only', LIMIT, async (t) => {
  // Only the part in the middle is false, whatever the elements of an array that is not empty. 95 parts read it
  // twice each, under the 200 accesses that a contract can have.
  const parts = Array.from({ length: 95 }, (_, at) => `forall(i,0,6000,i>=a.length||a[i]${at === 47 ? '!==' : '==='}a[i])`);
  const got = await replayed(t, 'export function f(a: bigint[]): bigint { return 0n; }', [parts.join(' && ')],
    { arguments: [{ type: 'record', ref: 'o0' }], objects: [{ id: 'o0', elements: [big(0)] }] }, 10_000_000);
  assert.equal(got.replay.status, 'violation_found');
  assert.equal(got.replay.status === 'violation_found' && got.replay.clauseId, 'ensures[0]');
  assert.equal(got.falseAt, undefined);
});
