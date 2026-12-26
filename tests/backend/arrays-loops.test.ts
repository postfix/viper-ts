// Loops over arrays in Silicon (M6 design "Loops" and "Indexes"). Every method that is proved has a twin with one
// thing wrong, and `assert false` at the end of each loop body and of the method fails, so that no line of a loop
// contradicts another.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lowerControl, type Controlled } from '../unit/fixtures/controlled.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

interface Case {
  source: string;
  requires?: string[];
  ensures?: string[];
  effects?: string[];
  invariants: string[][];
  /** The kinds of the obligations that Silicon rejects; none for a method that is proved. */
  rejected?: string[];
}

const UP = 'let n = 0n; for (let i = 0; i < a.length; i++) { n = a[i]!; } return n;';
const DOWN = 'let n = 0n; for (let i = a.length - 1; i >= 0; i -= 2) { n = a[i]!; } return n;';
const KEPT = 'for (let i = 0; i < a.length; i++) { const x = a[i]!; } return a[0]!;';
const OTHER = 'let n = 0n; let c = a; for (let i = 0; i < c.length; i++) { n = c[i]!; c = b; } return n;';
const one = (body: string, parameters = 'a: bigint[]') => `(${parameters}): bigint { ${body} }`;
const read = ['r a.[]'];
const both = ['r a.[]', 'r b.[]'];

const CASES: Record<string, Case> = {
  up: { source: one(UP), effects: read, invariants: [['i >= 0']] },
  upPast: { source: one(UP.replace('i < a.length', 'i <= a.length')), effects: read, invariants: [['i >= 0']], rejected: ['index_bounds'] },
  // Without the clause, the counter can be below 0: its own line says no more.
  upUnbounded: { source: one(UP), effects: read, invariants: [['true']], rejected: ['index_bounds'] },
  down: { source: one(DOWN), effects: read, invariants: [['i < a.length']] },
  downPast: { source: one(DOWN.replace('i >= 0', 'i >= -1')), effects: read, invariants: [['i < a.length']], rejected: ['index_bounds'] },
  kept: { source: one(KEPT), requires: ['a.length >= 1'], effects: read, ensures: ['result === old(a[0])'], invariants: [['i >= 0']] },
  keptWrong: {
    source: one(KEPT), requires: ['a.length >= 1'], effects: read, ensures: ['result !== old(a[0])'], invariants: [['i >= 0']],
    rejected: ['postcondition'],
  },
  other: { source: one(OTHER, 'a: bigint[], b: bigint[]'), effects: both, invariants: [['i >= 0']] },
  otherPast: {
    source: one(OTHER.replace('n = c[i]!; c = b;', 'c = b; n = c[i]!;'), 'a: bigint[], b: bigint[]'), effects: both,
    invariants: [['i >= 0']], rejected: ['index_bounds'],
  },
  // Invariants that read elements, at a constant and at the counter.
  invariantRead: {
    source: one(KEPT), requires: ['a.length >= 1'], effects: read,
    invariants: [['i >= 0', 'a[0] === old(a[0])', 'i >= a.length || a[i] === old(a[i])']],
  },
  invariantWrong: {
    source: one(KEPT), requires: ['a.length >= 1'], effects: read, invariants: [['i >= 0', 'a[0] !== old(a[0])']],
    rejected: ['invariant_entry'],
  },
  invariantPast: {
    source: one(KEPT), requires: ['a.length >= 1'], effects: read, invariants: [['i >= 0', 'a[1.5] === a[1.5]']],
    rejected: ['contract_index'],
  },
};

const source = (cases: [string, Case][]) => cases.map(([name, { source }]) => `export function ${name}${source}`).join('\n');
const contracts = (cases: [string, Case][]): Controlled[] => cases.map(([symbol, { requires, ensures, effects, invariants }]) =>
  ({ symbol, invariants, ...(requires && { requires }), ...(ensures && { ensures }), ...(effects && { effects }) }));

test('a loop over an array: each proved method has a rejected twin', LIMIT, async () => {
  const cases = Object.entries(CASES);
  const programs = await lowerControl(source(cases), contracts(cases));
  const { text, obligations } = together(programs);
  const got = await run(folder, 'loops', text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], got.log.toString());
  const rejected = judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [`${obligations[i]!.member} ${o.kind}`] : []));
  assert.deepEqual([...new Set(rejected)], cases.flatMap(([name, c]) => (c.rejected ?? []).map((kind) => `m_${name} ${kind}`)));
});

test('what a loop over an array assumes is not contradictory', LIMIT, async () => {
  const cases = Object.entries(CASES).filter(([, c]) => !c.rejected);
  const programs = await lowerControl(source(cases), contracts(cases));
  const { text } = together(programs, (method) => method
    .replace(/^ {2}\}\n {2}label l_exit/gm, '    assert false\n  }\n  label l_exit')
    .replace(/^ {2}label l_end$/m, '  label l_end\n  assert false'));
  const got = await run(folder, 'loops-vacuity', text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  const loops = cases.reduce((sum, [, c]) => sum + c.invariants.length, 0);
  assert.equal(got.result!.errors.length, cases.length + loops, got.log.toString());
});
