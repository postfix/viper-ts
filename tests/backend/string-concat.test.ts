// Silicon on the concatenation of strings (doc/viper-ts-strings-design.md, "`.length` and concatenation"):
// what holds in JavaScript is proved, what does not is rejected, also for lone surrogates and lengths.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';

const LIMIT = { timeout: 600_000 };
// By case: a body, and whether it returns true for every input.
const CASES: [body: string, holds: boolean][] = [
  ['return (a + b) + c === a + (b + c);', true],
  ['return a + "" === a && "" + a === a;', true],
  ['return ("a" + a === "a") === (a === "");', true],
  ['return a + c !== b + c || a === b;', true],
  ['return (a + b).length >= a.length;', true],
  ['return (a + "a").length > a.length;', true],
  ['return "\\ud800" + "\\udc00" === "\\ud800\\udc00";', true],
  ['const pair: string = "\\ud800" + "\\udc00"; return pair.length === 2;', true],
  ['let t = a; t += b; return t === a + b;', true],
  ['return a + b === b + a;', false],
  ['return (a + b).length > a.length;', false],
  ['let t = a; t += b; return t === b + a;', false],
];

test('what JavaScript gives for a concatenation is proved, and nothing else', LIMIT, async () => {
  const folder = mkdtempSync(join(tmpdir(), 'viper-ts-concat-'));
  try {
    const source = CASES.map(([body], i) => `export function f${i}(a: string, b: string, c: string): boolean { ${body} }`).join('\n');
    const programs = await lower(source, CASES.map((_, i) => ({ symbol: `f${i}`, ensures: ['result === true'] }))) as FunctionIr[];
    const { outcome, result } = await run(folder, 'concat', together(programs).text);
    assert.ok(outcome === 'success' || outcome === 'verification_failure', outcome);
    assert.deepEqual([...new Set(result!.errors.map(({ member }) => member!))].sort(),
      CASES.flatMap(([, holds], i) => (holds ? [] : [`m_f${i}`])).sort());
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

// R-SEM-03: a side that can be undefined by its type is proved where a precondition or a guard shows that it is a
// string, and rejected where nothing does.
test('a side that can be undefined is proved to be a string, or its obligation is rejected', LIMIT, async () => {
  const folder = mkdtempSync(join(tmpdir(), 'viper-ts-concat-'));
  try {
    const source = `export function f0(x: string | undefined): string { return x + "b"; }
export function f1(x: string | undefined): string { return x === undefined ? "b" : x + "b"; }
export function f2(x: string | undefined): string { return x + "b"; }`;
    const programs = await lower(source, [
      { symbol: 'f0', requires: ['x !== undefined'] }, { symbol: 'f1' }, { symbol: 'f2' },
    ]) as FunctionIr[];
    const { result } = await run(folder, 'concat-undefined', together(programs).text);
    assert.deepEqual(result!.errors.map(({ member, kind }) => [member, kind]), [['m_f2', 'application.precondition']]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
