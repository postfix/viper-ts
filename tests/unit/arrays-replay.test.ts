// The replay of a target with arrays: the compiled function, the harness and the judging together, without a
// container, as the sources are this test's own (M6 design "Replay").
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DIRECT } from '../../src/confine.ts';
import { writeWorkFolder, type Outcome, type ReplayRequest, type ReplayResult } from '../../src/evidence/container.ts';
import { followsFrom, type Input } from '../../src/evidence/input.ts';
import { replayTarget } from '../../src/evidence/replay.ts';
import { traceFunction } from '../../src/evidence/trace.ts';
import { Work } from '../../src/evaluate.ts';
import { openProject } from '../../src/frontend/project.ts';
import { loadSchema } from '../../src/json.ts';
import type { Value } from '../../src/values.ts';
import { lower } from './fixtures/lowered.ts';
import { HANG_MS } from './helpers/hang.ts';

const LIMIT = { timeout: 600_000 };
const CLOCK = `data:text/javascript,${encodeURIComponent('globalThis.setTimeout = () => 0;')}`;
const valid = loadSchema('replay');
const identity = { image: `docker.io/library/node@sha256:${'a'.repeat(64)}`, moduleSha256: 'b'.repeat(64), harnessSha256: 'c'.repeat(64), files: [] };

const big = (value: number): Value => ({ type: 'bigint', value: String(value) });
const ref = (name: string) => ({ type: 'record' as const, ref: name });
const array = (id: string, ...values: number[]) => ({ id, elements: values.map(big) });
const access = (operation: 'read' | 'write', object: string, field: string) => ({ operation, object, field });

// The compiled `source` run on `input` alone, judged by the contract of a function of the same signature, which
// reads only: writes are not lowered yet.
async function replayed(
  t: TestContext, source: string, contract: { requires?: string[]; ensures?: string[]; effects?: string[] }, input: Input,
) {
  const signature = source.slice(0, source.indexOf('{'));
  const [fn] = await lower(`${signature}{ return 0n; }`, [{ symbol: 'f', ...contract }]);
  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-arrays-replay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true,"target":"es2022","module":"es2022","noEmit":true}}');
  writeFileSync(join(dir, 'src/a.ts'), source);
  const project = await openProject({ projectFile: join(dir, 'tsconfig.json'), projectCompiler: 'skip', start: DIRECT });
  t.after(() => project.close());
  const found = await project.target('src/a.ts', 'f');
  const work = join(dir, 'work');
  mkdirSync(work);
  let outcomes: Outcome[] = [];
  const run = (request: ReplayRequest): Promise<ReplayResult> => {
    writeWorkFolder(work, request.module);
    const stdout = execFileSync(process.execPath, ['--import', CLOCK, join(work, 'harness.mjs')], {
      input: JSON.stringify({ schemaVersion: 1, export: request.export, inputs: request.inputs }),
      encoding: 'utf8', timeout: HANG_MS,
    });
    outcomes = stdout.trimEnd().split('\n').map((line) => {
      const { index: _, ...outcome } = JSON.parse(line);
      return outcome as Outcome;
    });
    return Promise.resolve({ identity, started: true, outcomes, failure: null });
  };
  const got = await replayTarget({ fn: fn!, target: found, start: DIRECT, counterexamples: [], model: [], folder: '/work', userInputs: [input], run });
  if (got.record) assert.equal(valid(got.record), null);
  return { replay: got.replay, outcome: outcomes[0]!, fn: fn! };
}

const COPY = 'export function f(a: bigint[], b: bigint[]): bigint { a[0] = 1n; return b[0]!; }';
const SHARED = { arguments: [ref('o0'), ref('o0')], objects: [array('o0', 5)] };

test('one array for two parameters breaks what two arrays would keep', LIMIT, async (t) => {
  const { replay, outcome } = await replayed(t, COPY, { effects: ['w a.[]', 'r b.[]'], ensures: ['result === old(b[0])'] }, SHARED);
  assert.deepEqual([replay.status, replay.clauseId, replay.effect], ['violation_found', 'ensures[0]', undefined]);
  assert.deepEqual(outcome.heap, [{ id: 'o0', length: 1, elements: { 0: big(1) } }]);
  assert.deepEqual(outcome.accesses, [access('write', 'o0', '0'), access('read', 'o0', '0')]);
});

test('a write that no effect on the elements allows is found, also at the same array', LIMIT, async (t) => {
  const { replay } = await replayed(t, COPY, { effects: ['r a.[]', 'r b.[]'] }, SHARED);
  assert.deepEqual([replay.status, replay.effect], ['violation_found', access('write', 'o0', '0')]);
});

test('after a write outside the array the clauses see the new length, and a hole has no value', LIMIT, async (t) => {
  const grow = 'export function f(a: bigint[]): bigint { a[2] = 1n; return a.length === 3 ? 0n : 1n; }';
  const one = { arguments: [ref('o0')], objects: [array('o0', 5)] };
  const longer = await replayed(t, grow, { effects: ['w a.[]'], ensures: ['a.length === old(a.length)'] }, one);
  assert.deepEqual([longer.replay.status, longer.replay.clauseId], ['violation_found', 'ensures[0]']);
  assert.deepEqual(longer.outcome.heap, [{ id: 'o0', length: 3, elements: { 0: big(5), 2: big(1) } }]);
  assert.deepEqual(longer.outcome.accesses, [access('write', 'o0', '2'), access('read', 'o0', 'length')]);
  // A clause that reads the hole, or outside, says nothing.
  const hole = await replayed(t, grow, { effects: ['w a.[]'], requires: ['a.length === 1'], ensures: ['a[1] === 0n', 'a[3] === 0n'] }, one);
  assert.equal(hole.replay.status, 'no_violation_found');
});

test('a trace gives the arrays after the call as the harness does', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[], i: number): bigint { return a[i]!; }', [{ symbol: 'f', effects: ['r a.[]'] }]);
  const input = { arguments: [ref('o0'), { type: 'number', value: '8000000000000000' } as Value], objects: [array('o0', 5)] };
  assert.deepEqual(traceFunction(fn!, input, new Work()), { end: 'returned', value: big(5), heap: [{ id: 'o0', length: 1, elements: { 0: big(5) } }] });
});

test('the length of an array needs no effect', LIMIT, async (t) => {
  const source = 'export function f(a: bigint[]): bigint { return a.length === 1 ? 1n : 0n; }';
  const { replay, outcome } = await replayed(t, source, {}, { arguments: [ref('o0')], objects: [array('o0', 5)] });
  assert.equal(replay.status, 'no_violation_found');
  assert.deepEqual(outcome.accesses, [access('read', 'o0', 'length')]);
});

test('a written element of another type cannot follow from the entry', () => {
  const before = { id: 'o0', elements: [big(5)] };
  const after = (value: Value) => ({ id: 'o0', length: 1, elements: { 0: value } });
  assert.equal(followsFrom(before, after(big(1)), { element: 'bigint' }, new Set(['0'])), true);
  assert.equal(followsFrom(before, after({ type: 'boolean', value: true }), { element: 'bigint' }, new Set(['0'])), false);
});

test('a tagged array can change an element only through a recorded write within its domain', () => {
  const before = { id: 'o0', elements: [{ type: 'string', value: '0078' } as const] };
  const after = (value: Value) => ({ id: 'o0', length: 1, elements: { 0: value } });
  const domain = { element: 'string', nullable: ['null'], literals: ['0078'] } as const;
  const written = new Set(['0']);
  assert.equal(followsFrom(before, after({ type: 'null' }), domain, written), true);
  assert.equal(followsFrom(before, after({ type: 'null' }), domain, new Set()), false);
  assert.equal(followsFrom(before, after({ type: 'undefined' }), domain, written), false);
  assert.equal(followsFrom(before, after({ type: 'string', value: '0079' }), domain, written), false);
});
