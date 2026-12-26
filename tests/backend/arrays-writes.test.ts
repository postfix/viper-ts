// Writes of elements in Silicon (M6 design "Permissions", "Effects", "Loops").
import { test } from 'node:test';
import { CASES } from './fixtures/arrays-writes-cases.ts';
import { judged, vacuity } from './fixtures/cases.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

test('a write of an element: each proved method has a rejected twin', LIMIT, () => judged(folder, 'writes', CASES));

test('what a method with a write assumes is not contradictory', LIMIT, () => vacuity(folder, 'writes-vacuity', CASES));
