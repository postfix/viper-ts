// Loops over arrays in Silicon (M6 design "Loops" and "Indexes"). Every method that is proved has a twin with one
// thing wrong, and `assert false` at the end of each loop body and of the method fails, so that no line of a loop
// contradicts another.
import { test } from 'node:test';
import { judged, one, vacuity, type Case } from './fixtures/cases.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

const UP = 'let n = 0n; for (let i = 0; i < a.length; i++) { n = a[i]!; } return n;';
const DOWN = 'let n = 0n; for (let i = a.length - 1; i >= 0; i -= 2) { n = a[i]!; } return n;';
const KEPT = 'for (let i = 0; i < a.length; i++) { const x = a[i]!; } return a[0]!;';
const OTHER = 'let n = 0n; let c = a; for (let i = 0; i < c.length; i++) { n = c[i]!; c = b; } return n;';
const ASSIGNED = 'let c = a; let i = 0; while (i < 3) { c = b; i++; } return c[0]!;';
const TWO = 'a: bigint[], b: bigint[]';
const read = ['r a.[]'];
const both = ['r a.[]', 'r b.[]'];

const CASES: Record<string, Case> = {
  up: { source: one(UP), effects: read, invariants: [['i >= 0']] },
  upPast: { source: one(UP.replace('i < a.length', 'i <= a.length')), effects: read, invariants: [['i >= 0']], rejected: ['index_bounds'] },
  // A counter that only steps up is never below 0: its own line says so.
  upUnbounded: { source: one(UP), effects: read, invariants: [['true']] },
  upUnboundedPast: {
    source: one(UP.replace('i < a.length', 'i <= a.length')), effects: read, invariants: [['true']], rejected: ['index_bounds'],
  },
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
    invariants: [['i >= 0', 'a[0] === old(a[0])', 'i >= a.length || a[i] === a[i]']],
  },
  invariantWrong: {
    source: one(KEPT), requires: ['a.length >= 1'], effects: read, invariants: [['i >= 0', 'a[0] !== old(a[0])']],
    rejected: ['invariant_entry'],
  },
  invariantPast: {
    source: one(KEPT), requires: ['a.length >= 1'], effects: read, invariants: [['i >= 0', 'a[1.5] === a[1.5]']],
    rejected: ['contract_index'],
  },
  // A variable that the loop assigns and only the code behind it reads, also through a copy and an inner loop.
  assigned: { source: one(ASSIGNED, TWO), requires: ['a.length >= 1 && b.length >= 1'], effects: both, invariants: [['c.length >= 1']] },
  assignedWrong: {
    source: one(ASSIGNED, TWO), requires: ['a.length >= 1'], effects: both, invariants: [['true']], rejected: ['index_bounds'],
  },
  assignedCopy: {
    source: one('let c = a; let s = 0n; let i = 0; while (i < 3) { const d = c; c = b; s = d[0]!; i++; } return c[0]!;', TWO),
    requires: ['a.length >= 1 && b.length >= 1'], effects: both, invariants: [['c.length >= 1']],
  },
  assignedInner: {
    source: one('let c = a; let s = 0n; let i = 0; while (i < 3) { let j = 0; while (j < 2) { c = b; j++; } s = c[0]!; i++; } return s;', TWO),
    requires: ['a.length >= 1 && b.length >= 1'], effects: both, invariants: [['c.length >= 1'], ['c.length >= 1']],
  },
  // The line of a counter is rejected at its own position, at the start and after a round: of a counter that steps
  // down and of one that only steps up.
  counterAtStart: {
    source: one('let s = 0n; let i = a.length + 4294967295; while (s < 1n && i >= 0) { s = a[0]!; i -= 1; } if (i >= 0 && i < a.length) s = a[i]!; return s;'),
    requires: ['a.length >= 1'], effects: read, invariants: [['true']], rejected: ['loop_index_entry'],
  },
  upCounterAtStart: {
    source: one('let s = 0n; let i = a.length + 4294967295; while (s < 1n) { s = a[0]!; i++; } if (i < a.length) s = a[i]!; return s;'),
    requires: ['a.length >= 1'], effects: read, invariants: [['true']], rejected: ['loop_index_entry', 'loop_index_kept'],
  },
  counterAfterRound: {
    source: one('let s = 0n; let i = 0; while (s < 1n) { s = a[0]!; i++; } if (i < a.length) s = a[i]!; return s;'),
    requires: ['a.length >= 1'], effects: read, invariants: [['true']], rejected: ['loop_index_kept'],
  },
  fromNegativeZero: { source: one(UP.replace('let i = 0', 'let i = -0')), effects: read, invariants: [['i >= 0']] },
};

test('a loop over an array: each proved method has a rejected twin', LIMIT, () => judged(folder, 'loops', CASES));

test('what a loop over an array assumes is not contradictory', LIMIT, () => vacuity(folder, 'loops-vacuity', CASES));
