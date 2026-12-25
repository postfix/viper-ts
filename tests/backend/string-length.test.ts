// Silicon on `.length` (doc/viper-ts-strings-design.md, "`.length` and concatenation"): comparisons of lengths
// stay on integers and agree with Node, and some claims that need the conversion to numbers are proved. The
// claims that are not proved in time are listed in doc/support.md.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';

const LIMIT = { timeout: 600_000 };

/** By name: a body, the claim of its result, and whether the claim is true. */
type Case = [body: string, claim: string, holds: boolean, type?: string];

async function judge(cases: Case[]): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'viper-ts-length-'));
  try {
    const source = cases.map(([body, , , type = 'boolean'], i) => `export function f${i}(s: string): ${type} { ${body} }`).join('\n');
    const programs = await lower(source, cases.map(([, claim], i) => ({ symbol: `f${i}`, ensures: [claim] }))) as FunctionIr[];
    const { outcome, result } = await run(folder, 'length', together(programs).text);
    assert.ok(outcome === 'success' || outcome === 'verification_failure', outcome);
    assert.deepEqual([...new Set(result!.errors.map(({ member }) => member!))].sort(),
      cases.flatMap(([, , holds], i) => (holds ? [] : [`m_f${i}`])).sort(), source);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test('comparisons of the length of a literal: the value of Node is proved, the other one rejected', LIMIT, async () => {
  const words = ['', 'a', 'ab', 'a\u00e9\ud800', 'x'.repeat(100)];
  const comparisons: [string, (n: number) => boolean][] = [
    ['=== 0', (n) => n === 0], ['!== 2', (n) => n !== 2], ['< 1', (n) => n < 1], ['<= 2', (n) => n <= 2],
    ['> -1', (n) => n > -1], ['>= 100', (n) => n >= 100], ['=== -0', (n) => n === -0], ['< 9007199254740993', (n) => n < 9007199254740993],
  ];
  await judge(words.flatMap((word) => comparisons.flatMap(([text, node]) => {
    const body = `const a: string = ${JSON.stringify(word)}; return a.length ${text};`;
    const value = node(word.length);
    return [[body, `result === ${value}`, true], [body, `result === ${!value}`, false]] as Case[];
  })));
});

test('claims on the length of any string, compared on integers', LIMIT, async () => {
  await judge([
    ['return s.length > 0 || s === "";', 'result === true', true],
    ['return s.length === 0;', 'result === (s === "")', true],
    ['return s.length >= 0;', 'result === true', true],
    ['return s.length !== -1;', 'result === true', true],
    ['const t: string = s; return t.length === s.length;', 'result === true', true],
    ['return s.length > 0;', 'result === true', false],
    ['return s.length === 1;', 'result === false', false],
  ]);
});

test('claims that need the conversion to numbers and are proved', LIMIT, async () => {
  await judge([
    ['return s.length;', 'result >= 0', true, 'number'],
    ['const n = s.length; return n;', 'result === s.length', true, 'number'],
    ['return s.length + 1;', 'result > 0', true, 'number'],
    ['const a: string = "abc"; return a.length;', 'result === 3', true, 'number'],
    ['const a: string = "abc"; return a.length;', 'result === 2', false, 'number'],
  ]);
});
