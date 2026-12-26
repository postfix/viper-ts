// Writes of elements in Silicon (M6 design "Permissions", "Effects", "Loops").
import { test } from 'node:test';
import { judged, one, vacuity, type Case } from './fixtures/cases.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

const TWO = 'a: bigint[], b: bigint[]';
const ALIAS = 'a[0] = 1n; return b[0]!;';
const FILL = 'for (let i = 0; i < a.length; i++) { a[i] = 0n; } return 0n;';
const write = ['w a.[]'];
const mixed = ['w a.[]', 'r b.[]'];
const long = ['a.length >= 1 && b.length >= 1'];

const CASES: Record<string, Case> = {
  alias: {
    source: one(ALIAS, TWO), requires: long, effects: mixed,
    ensures: ['(a === b && result === 1n) || (a !== b && result === old(b[0]))'],
  },
  aliasWrong: { source: one(ALIAS, TWO), requires: long, effects: mixed, ensures: ['result === old(b[0])'], rejected: ['postcondition'] },
  frame: { source: one('a[0] = 1n; return 0n;'), requires: ['a.length > 1'], effects: write, ensures: ['a[1] === old(a[1])'] },
  frameWrong: {
    source: one('a[0] = 1n; return 0n;'), requires: ['a.length > 1'], effects: write, ensures: ['a[0] === old(a[0])'],
    rejected: ['postcondition'],
  },
  undeclared: { source: one('a[0] = 1n; return 0n;'), requires: ['a.length > 0'], effects: ['r a.[]'], rejected: ['write_effect'] },
  pastEnd: { source: one('a[a.length] = 1n; return 0n;'), effects: write, rejected: ['index_bounds'] },
  update: {
    source: one('a[0]! += 2n; a[0]!++; return a[0]!;'), requires: ['a.length > 0'], effects: write, ensures: ['result === old(a[0]) + 3n'],
  },
  updateWrong: {
    source: one('a[0]! += 2n; return a[0]!;'), requires: ['a.length > 0'], effects: write, ensures: ['result === old(a[0])'],
    rejected: ['postcondition'],
  },
  fillOther: {
    source: one(FILL, TWO), requires: ['a !== b && b.length >= 1'], effects: mixed, ensures: ['b[0] === old(b[0])'],
    invariants: [['i >= 0']],
  },
  fillAlias: {
    source: one(FILL, TWO), requires: ['b.length >= 1'], effects: mixed, ensures: ['b[0] === old(b[0])'], invariants: [['i >= 0']],
    rejected: ['postcondition'],
  },
};

test('a write of an element: each proved method has a rejected twin', LIMIT, () => judged(folder, 'writes', CASES));

test('what a method with a write assumes is not contradictory', LIMIT, () => vacuity(folder, 'writes-vacuity', CASES));
