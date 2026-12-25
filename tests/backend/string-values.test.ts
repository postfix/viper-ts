// Silicon on strings against Node (doc/viper-ts-strings-design.md, "Tests"): what Node computes is proved, and
// the other value is rejected. Lone surrogates and two spellings of one glyph stay apart.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';

const LIMIT = { timeout: 600_000 };
const SAMPLES = ['', 'a', 'b', 'ab', '\0', '\ud800', '\udc00', '\ud800\udc00', '\u00e9', 'e\u0301'];
// A literal of any units, as ASCII source.
const literal = (value: string) =>
  `"${[...Array(value.length).keys()].map((i) => `\\u${value.charCodeAt(i).toString(16).padStart(4, '0')}`).join('')}"`;

// A body that compares two strings. Declared as strings, so that the compiler does not refuse two literals.
const compare = (name: string, a: string, operator: string, b: string) =>
  `export function ${name}(): boolean { const a: string = ${literal(a)}; const b: string = ${literal(b)}; return a ${operator} b; }`;

/** The members of the methods that Silicon rejects, of the targets of one source. */
async function rejected(source: string, examples: Example[]): Promise<Set<string>> {
  const folder = mkdtempSync(join(tmpdir(), 'viper-ts-strings-'));
  try {
    const { text } = together(await lower(source, examples));
    const { outcome, result } = await run(folder, 'strings', text);
    assert.ok(outcome === 'success' || outcome === 'verification_failure', outcome);
    return new Set(result!.errors.map(({ member }) => member!));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test('=== and !== of literals: the value of Node is proved, the other one rejected', LIMIT, async () => {
  const pairs = SAMPLES.flatMap((a, i) => SAMPLES.slice(i).map((b) => [a, b] as const));
  const source = pairs.map(([a, b], i) => `${compare(`t${i}`, a, '===', b)}\n${compare(`f${i}`, a, '!==', b)}`).join('\n');
  const found = await rejected(source, pairs.flatMap(([a, b], i) => [
    { symbol: `t${i}`, ensures: [`result === ${a === b}`] },
    // The other value than Node's.
    { symbol: `f${i}`, ensures: [`result === ${a === b}`] },
  ]));
  assert.deepEqual([...found].sort(), pairs.map((_, i) => `m_f${i}`).sort());
});

test('parameters, fields, choices, assignments and old, and a false claim of each', LIMIT, async () => {
  const source = `interface C { s: string; t: string }
export function same(x: string): string { return x; }
export function pick(b: boolean, x: string): string { let y: string = "no"; if (b) { y = x; } return b ? y : "no"; }
export function move(c: C, x: string): string { const before = c.s; c.s = x; return before; }
export function joined(x: string, y: string, z: string): boolean { return x === y && y === z; }
export function other(x: string): boolean { return x !== "a"; }`;
  const effects = ['w c.s', 'r c.t'];
  const examples = (claims: Record<string, string[]>): Example[] => [
    { symbol: 'same', ensures: claims['same']! },
    { symbol: 'pick', ensures: claims['pick']! },
    { symbol: 'move', effects, ensures: claims['move']! },
    { symbol: 'joined', requires: ['x === z'], ensures: claims['joined']! },
    { symbol: 'other', requires: ['x === "b"'], ensures: claims['other']! },
  ];
  assert.deepEqual([...await rejected(source, examples({
    same: ['result === x'],
    pick: ['b !== true || result === x', 'b === true || result === "no"'],
    move: ['result === old(c.s)', 'c.s === x', 'c.t === old(c.t)'],
    joined: ['result !== true || x === z'],
    other: ['result === true'],
  }))], []);
  assert.deepEqual([...await rejected(source, examples({
    same: ['result === "a"'],
    pick: ['result === x'],
    move: ['result === x'],
    joined: ['result === true'],
    other: ['result === false'],
  }))].sort(), ['m_joined', 'm_move', 'm_other', 'm_pick', 'm_same']);
});

test('a string of 1,000 code units is judged exactly', LIMIT, async () => {
  const long = 'a'.repeat(999);
  const source = `${compare('t', `${long}b`, '===', `${long}b`)}\n${compare('f', `${long}b`, '===', `${long}c`)}`;
  assert.deepEqual([...await rejected(source, [{ symbol: 't', ensures: ['result === true'] }, { symbol: 'f', ensures: ['result === true'] }])], ['m_f']);
});
