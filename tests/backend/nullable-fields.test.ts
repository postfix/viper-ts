// Silicon on fields that can be `null` or `undefined` (doc/viper-ts-strings-design.md): what holds in
// JavaScript is proved, what does not is rejected, also with two arguments that are one object, loops and calls.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { lowerControl, type Controlled } from '../unit/fixtures/controlled.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 600_000 };

const SOURCE = `interface C { v: bigint | null; s: "a" | "b" | undefined; k: bigint }
export function set(c: C, x: bigint | null): boolean { c.v = x; return true; }
export function swap(a: C, b: C): boolean { const t = a.v; a.v = b.v; b.v = t; return true; }
export function kept(a: C, b: C): boolean { b.v = null; return true; }
export function other(a: C, b: C): boolean { b.v = null; return true; }
export function called(c: C): boolean { return set(c, null); }
export function looped(c: C, n: bigint): boolean { let i = 0n; c.v = null; while (i < n) { c.v = i; i++; } return true; }
export function made(x: bigint | null): bigint { const c: C = { v: x, s: "a", k: 1n }; return c.v === null ? c.k : c.v; }
export function added(c: C): boolean { if (c.v !== null) { c.v += 1n; } return true; }
export function letters(c: C): boolean { if (c.s === "a") { c.s = undefined; } return true; }`;

// By case: the function, what else its contract says, the claim, and whether it holds for every input.
const CASES: [symbol: string, more: Partial<Controlled>, claim: string, holds: boolean][] = [
  ['set', { effects: ['w c.v'] }, 'c.v === x', true],
  ['swap', { effects: ['w a.v', 'w b.v'] }, 'a.v === old(b.v) && b.v === old(a.v)', true],
  ['kept', { effects: ['r a.v', 'w b.v'] }, 'a === b || a.v === old(a.v)', true],
  ['other', { effects: ['r a.v', 'w b.v'] }, 'b.v === null && a.v === old(a.v)', false],
  ['called', { effects: ['w c.v'] }, 'c.v === null', true],
  ['looped', { effects: ['w c.v'], invariants: [['i >= 0n && (n > 0n || c.v === null)']] }, 'n > 0n || c.v === null', true],
  ['made', {}, 'result === (x === null ? 1n : x)', true],
  ['added', { effects: ['w c.v'] }, 'old(c.v) === null ? c.v === null : c.v !== null', true],
  ['letters', { effects: ['w c.s'] }, 'c.s !== "a"', true],
];

test('what JavaScript does with a nullable field is proved, and nothing else', LIMIT, async () => {
  // `set` is also the callee of `called`, so each function has the contract of its own case.
  const programs = await lowerControl(SOURCE, CASES.map(([symbol, more, claim]) => ({ symbol, ensures: [claim], ...more }))) as FunctionIr[];
  const { text } = together(programs);
  const got = await run(folder, 'fields', text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', got.log.toString() + text);
  assert.deepEqual([...new Set(got.result!.errors.map(({ member }) => member!))].sort(),
    CASES.flatMap(([symbol, , , holds]) => (holds ? [] : [`m_${symbol}`])).sort());
});
