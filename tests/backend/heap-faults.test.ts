// One fault in the emitted text of a record program. The correct program must have the right result and the
// changed one the wrong result, which shows that the program detects the fault (M3 design "Backend tests").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerRun } from '../../src/backend/runner.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { FALSE_CASES, TRUE_CASES, type HeapCase } from './fixtures/heap.ts';
import { run } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));

async function emitted(one: HeapCase) {
  const [fn] = await lower(one.source, [{ symbol: 'f', effects: one.effects, requires: one.requires, ensures: one.ensures }]);
  return emitProgram(fn!);
}

let files = 0;
// The kinds and clauses that Silicon rejects; none when it proves the program.
async function prove(text: string, obligations: Parameters<typeof judgeProof>[0]): Promise<string[]> {
  const got = await run(folder, `fault${files++}`, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', why(got));
  const rejected = judgeProof(obligations, got).obligations.filter((o) => o.state === 'REJECTED')
    .map((o) => `${o.kind} ${o.clauseId ?? '-'}`);
  assert.equal(got.outcome === 'success', rejected.length === 0, why(got));
  return rejected;
}

// Every place of `from` is changed, and there must be one.
function replace(text: string, from: string | RegExp, to: string): string {
  const changed = text.replaceAll(from, to);
  assert.notEqual(changed, text, `${from} is not in\n${text}`);
  return changed;
}

/** The program is rejected as expected; with the fault it is proved, or the other way round. */
function fault(
  name: string, one: HeapCase, change: (text: string) => string, correct: string[], changed: string[],
): void {
  test(name, LIMIT, async () => {
    const { text, obligations } = await emitted(one);
    assert.deepEqual(await prove(text, obligations), correct, text);
    // The positions move with the text: the change keeps the lines that hold the obligations that count.
    const faulty = change(text);
    const got = await run(folder, `changed${files++}`, faulty);
    assert.equal(got.outcome, changed.length === 0 ? 'success' : 'verification_failure', why(got) + faulty);
  });
}

fault('the second permission without its condition proves a false claim', FALSE_CASES.update,
  (text) => replace(text, '(v1_b != v0_a) ==> acc(', 'acc('), ['postcondition ensures[0]'], []);

const THREE: HeapCase = {
  id: 'three-roots',
  source: 'export function f(a: { value: bigint }, b: { value: bigint }, c: { value: bigint }): bigint { b.value = 1n; return 0n; }',
  effects: ['w a.value', 'w b.value', 'w c.value'],
  requires: ['a !== b', 'b === c'],
  ensures: ['c.value === old(c.value)'],
};
fault('the third permission compared only with the first root proves a false claim', THREE,
  (text) => replace(text, '(v2_c != v0_a && v2_c != v1_b) ==> ', '(v2_c != v0_a) ==> '), ['postcondition ensures[0]'], []);

fault('a user precondition that two records differ proves a false claim', FALSE_CASES.update,
  (text) => replace(text, '  requires v1_b != null\n', '  requires v1_b != null\n  requires v0_a != v1_b\n'),
  ['postcondition ensures[0]'], []);

fault('old left out of a clause proves a false claim', FALSE_CASES.old,
  (text) => replace(text, /old\((v\d+_a\.f0_value)\)(?=\)\n\{)/g, '$1'), ['postcondition ensures[0]'], []);

const SWAP = TRUE_CASES.find(({ id }) => id === 'true-heap-swap')!;
test('a write sent to the other root is rejected', LIMIT, async () => {
  const { text, obligations } = await emitted(SWAP);
  assert.deepEqual(await prove(text, obligations), []);
  const got = await run(folder, 'other-root', replace(text, '  v0_a.f0_value := ', '  v1_b.f0_value := '));
  assert.equal(got.outcome, 'verification_failure', why(got));
});

// Takes out the check in front of each write.
const noWriteCheck = (text: string) => replace(text, / *assert .*\n(?= *v\d+_\w+\.f\d+_\w+ := )/g, '');
const noFrame = (text: string) => replace(text, / *ensures \(v0_\w\.f0_value == old\(v0_\w\.f0_value\)\)\n/g, '');

fault('without the check of a write, a restored write passes', FALSE_CASES.writeRestored, noWriteCheck,
  ['write_effect -'], []);

// A writer of one field allows no write of another one.
const OTHER_FIELD: HeapCase = {
  id: 'writer-of-another-field',
  source: 'export function f(a: { v: bigint; w: bigint }): bigint { const t = a.v; a.v = t + 1n; a.v = t; a.w = 1n; return 0n; }',
  effects: ['r a.v', 'w a.w'],
  ensures: ['result === 0n'],
};
fault('the writer of another field does not allow a write', OTHER_FIELD, noWriteCheck, ['write_effect -'], []);

const WRITE_READER: HeapCase = { ...FALSE_CASES.writeReader,
  source: 'interface Cell { value: bigint }\nexport function f(a: Cell): bigint { a.value = 1n; return 0n; }\n' };
test('without the check of a write and without the frame, a write through a reader passes', LIMIT, async () => {
  const { text, obligations } = await emitted(WRITE_READER);
  // Silicon reports the failed check, and may not report the frame behind it.
  assert.ok((await prove(text, obligations)).includes('write_effect -'));
  // Without the check alone, the frame still finds the write.
  const unchecked = await run(folder, 'no-check', noWriteCheck(text));
  assert.equal(unchecked.outcome, 'verification_failure', why(unchecked));
  assert.deepEqual(unchecked.result!.errors.map(({ kind }) => kind), ['postcondition.violated']);
  const got = await run(folder, 'no-check-no-frame', noFrame(noWriteCheck(text)));
  assert.equal(got.outcome, 'success', why(got));
});

const ZERO: HeapCase = {
  id: 'zero-sign',
  source: 'export function f(b: { value: number }): bigint { b.value = 0; return 0n; }',
  effects: ['r b.value'],
  requires: ['b.value === 0'],
  ensures: ['result === 0n'],
};
test('with JavaScript equality in the frame, a change from -0 to 0 would pass', LIMIT, async () => {
  const { text } = await emitted(ZERO);
  // Without the check of the write, only the frame can find it.
  const unchecked = noWriteCheck(text);
  const strict = await run(folder, 'viper-equality', unchecked);
  assert.equal(strict.outcome, 'verification_failure', why(strict));
  assert.deepEqual(strict.result!.errors.map(({ kind }) => kind), ['postcondition.violated']);
  const loose = replace(unchecked, '(v0_b.f0_value == old(v0_b.f0_value))', 'js_num_eq(v0_b.f0_value, old(v0_b.f0_value))');
  const got = await run(folder, 'javascript-equality', loose);
  assert.equal(got.outcome, 'success', why(got));
});

fault('a parameter in the place of a new object proves that it is the parameter', FALSE_CASES.allocateSame,
  (text) => replace(text, ':= new(f0_value)', ':= v0_a'), ['postcondition ensures[0]'], []);

// The proof of a method does not show that it returns its permissions: a caller does. The second method
// exists only here; a program of emit.ts never holds a call. Both roots write, so that no frame reads a
// field: a frame whose permission is missing would already make the method itself ill-formed.
const RETURNED: HeapCase = {
  id: 'returned-permissions',
  source: 'interface Cell { value: bigint }\nexport function f(a: Cell, b: Cell): bigint { a.value = 1n; return 0n; }\n',
  effects: ['w a.value', 'w b.value'],
  ensures: ['result === 0n'],
};
test('a permission that is not returned is missing for the caller', LIMIT, async () => {
  const { text } = await emitted(RETURNED);
  const requires = text.match(/^  requires .*\n/gm)!.join('');
  const caller = `method caller(v0_a: Ref, v1_b: Ref)\n${requires}{\n  var r: Int\n  r := m_f(v0_a, v1_b)\n`
    + '  v0_a.f0_value := 0\n  v1_b.f0_value := 0\n}\n';
  const correct = await run(folder, 'returned', `${text}${caller}`);
  assert.equal(correct.outcome, 'success', why(correct));
  for (const [i, line] of ['  ensures acc(v0_a.f0_value)\n', '  ensures (v1_b != v0_a) ==> acc(v1_b.f0_value)\n'].entries()) {
    const got = await run(folder, `not-returned${i}`, `${replace(text, line, '')}${caller}`);
    assert.equal(got.outcome, 'verification_failure', why(got));
    // The method itself is proved: only the caller finds that the permission is gone.
    assert.deepEqual(got.result!.errors.map(({ member, kind, reason }) => `${member} ${kind} ${reason}`),
      ['caller assignment.failed insufficient.permission'], why(got));
  }
});
