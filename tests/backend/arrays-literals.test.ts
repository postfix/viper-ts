// Array literals in Silicon (M6 design "Literals").
import { test } from 'node:test';
import { CASES } from './fixtures/arrays-literals-cases.ts';
import { judged, vacuity } from './fixtures/cases.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

test('a literal: each proved method has a rejected twin', LIMIT, () => judged(folder, 'literals', CASES));

test('what a method with a literal assumes is not contradictory', LIMIT, () => vacuity(folder, 'literals-vacuity', CASES));
