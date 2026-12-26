// Loops over arrays in Silicon (M6 design "Loops" and "Indexes"). Every method that is proved has a twin with one
// thing wrong, and `assert false` at the end of each loop body and of the method fails, so that no line of a loop
// contradicts another.
import { test } from 'node:test';
import { CASES } from './fixtures/arrays-loops-cases.ts';
import { judged, vacuity } from './fixtures/cases.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

test('a loop over an array: each proved method has a rejected twin', LIMIT, () => judged(folder, 'loops', CASES));

test('what a loop over an array assumes is not contradictory', LIMIT, () => vacuity(folder, 'loops-vacuity', CASES));
