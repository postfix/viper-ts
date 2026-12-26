// Array literals in Silicon (M6 design "Literals").
import { test } from 'node:test';
import { judged, one, vacuity, type Case } from './fixtures/cases.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

const TWO = 'const c = [1n, 2n]; c[0] = a[0]!; return c[1]!;';
const FRESH = 'const c = [0n]; c[0] = 1n; return a[0]!;';
const LOOP = 'for (let i = 0; i < 3; i++) { const d = [0n]; d[0] = 1n; } return a[0]!;';
const AGAIN = (at: number) => `let c = [1n]; let i = 0; while (i < 3) { c = [2n, 3n]; i++; } return c[${at}]!;`;
const KEPT = (at: number) => `const d = [0n]; for (let i = 0; i < 2; i++) { d[0] = a[0]!; } return d[${at}]!;`;
const long = ['a.length >= 1'];
const read = ['r a.[]'];
const write = ['w a.[]'];
const same = ['result === old(a[0])'];

const CASES: Record<string, Case> = {
  two: { source: one(TWO), requires: long, effects: read, ensures: ['result === 2n'] },
  twoWrong: { source: one(TWO), requires: long, effects: read, ensures: ['result === 1n'], rejected: ['postcondition'] },
  // A new array is none of those that the method was given.
  fresh: { source: one(FRESH), requires: long, effects: read, ensures: same },
  freshWrong: {
    source: one('const c = a; c[0] = 1n; return a[0]!;'), requires: long, effects: write, ensures: same, rejected: ['postcondition'],
  },
  inLoop: { source: one(LOOP), requires: long, effects: read, ensures: same, invariants: [['i >= 0']] },
  inLoopWrong: {
    source: one('for (let i = 0; i < 3; i++) { const d = [0n]; d[0] = 1n; a[0] = d[0]!; } return a[0]!;'),
    requires: long, effects: write, ensures: same, invariants: [['i >= 0']], rejected: ['postcondition'],
  },
  again: { source: one(AGAIN(0)), invariants: [['c.length >= 1']] },
  againWrong: { source: one(AGAIN(1)), invariants: [['c.length >= 1']], rejected: ['index_bounds'] },
  madeBefore: { source: one(KEPT(0)), requires: long, effects: read, invariants: [['i >= 0']] },
  madeBeforeWrong: {
    source: one(KEPT(1)), requires: long, effects: read, invariants: [['i >= 0']], rejected: ['index_bounds'],
  },
  // Written through a copy, which no frame line of the loop can name; the array that was given keeps its value.
  throughCopy: {
    source: one('const d = [0n]; for (let i = 0; i < 2; i++) { const c = d; c[0] = 1n; } return a[0]!;'),
    requires: long, effects: read, ensures: same, invariants: [['i >= 0']],
  },
  // The same when the copy can be the given array: that one can then change.
  throughEither: {
    source: one('const d = [0n]; for (let i = 0; i < 2; i++) { const c = i === 0 ? d : a; c[0] = 1n; } return a[0]!;'),
    requires: long, effects: write, ensures: same, invariants: [['i >= 0']], rejected: ['postcondition'],
  },
  afterEmpty: { source: one('let c: bigint[] = []; c = [x]; return c[0]!;', 'x: bigint'), ensures: ['result === x'] },
  emptyHasNone: { source: one('const c: bigint[] = []; return c[0]!;', 'x: bigint'), rejected: ['index_bounds'] },
};

test('a literal: each proved method has a rejected twin', LIMIT, () => judged(folder, 'literals', CASES));

test('what a method with a literal assumes is not contradictory', LIMIT, () => vacuity(folder, 'literals-vacuity', CASES));
