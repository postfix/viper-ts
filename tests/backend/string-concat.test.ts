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
