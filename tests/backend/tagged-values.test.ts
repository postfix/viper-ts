// Silicon on tagged values, literal unions and narrowing (doc/viper-ts-strings-design.md, "Tests"): each error
// that it reports belongs to one obligation of the list, and the right one is rejected.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lowerControl } from '../unit/fixtures/controlled.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';

const LIMIT = { timeout: 600_000 };

/** The obligations that are not proved, as kind and clause, and the errors that belong to none. */
async function judged(source: string, example: Example): Promise<{ rejected: string[]; unmatched: string[] }> {
  const folder = mkdtempSync(join(tmpdir(), 'viper-ts-tagged-'));
  try {
    const [fn] = await lower(source, [example]) as FunctionIr[];
    const program = emitProgram(fn!);
    const found = await run(folder, example.symbol, program.text);
    assert.ok(found.outcome === 'success' || found.outcome === 'verification_failure', `${found.outcome}\n${program.text}`);
    const { obligations, unmatched } = judgeProof(program.obligations, found);
    return {
      rejected: obligations.filter(({ state }) => state === 'REJECTED').map(({ kind, clauseId }) => `${kind} ${clauseId ?? ''}`.trim()),
      unmatched: unmatched.map((error) => `${error.kind} ${JSON.stringify(error.start)}`),
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const CASES: [string, string, Partial<Example>, string[]][] = [
  ['equality of two tagged numbers is that of JavaScript',
    'export function f(a: number | null | undefined, b: number | null | undefined): boolean { return a === b; }',
    { ensures: ['result === (a === b)', 'a !== null || b !== undefined || result === false', 'a !== null || b !== null || result === true'] }, []],
  ['the identity on number | null is not equal to its argument, which can be NaN',
    'export function f(x: number | null): number | null { return x; }', { ensures: ['result === x'] }, ['postcondition ensures[0]']],
  ['assignments and choices keep the tag',
    'export function f(a: bigint | undefined, p: boolean): bigint | undefined { let y = a; if (p) y = 1n; return p ? y : a; }',
    { ensures: ['p !== true || result === 1n', 'p === true || result === a'] }, []],
  ['a literal union with null is one of its values',
    'export function f(s: "on" | "off" | null): boolean { return s === null || s === "on" || s === "off"; }',
    { ensures: ['result === true'] }, []],
  ['a narrowed value in the body and in clauses',
    'export function f(x: bigint | null): bigint { return x !== null && x > 0n ? x : 1n; }', { ensures: ['result > 0n'] }, []],
  ['a clause that reads a value that can be undefined',
    'export function f(x: bigint | undefined): bigint | undefined { return x; }', { ensures: ['result > 0n'] }, ['narrowing ensures[0]']],
  ['a precondition that reads a value that can be null',
    'export function f(x: boolean | null): boolean { return true; }', { requires: ['x && true'], ensures: ['result === true'] }, ['narrowing requires[0]']],
];

for (const [name, source, example, expected] of CASES) {
  test(name, LIMIT, async () => {
    assert.deepEqual(await judged(source, { symbol: 'f', ...example }), { rejected: expected, unmatched: [] });
  });
}

/** The methods that Silicon rejects, of the targets of one source. */
async function rejectedMembers(source: string, contracts: { symbol: string; ensures: string[] }[]): Promise<string[]> {
  const folder = mkdtempSync(join(tmpdir(), 'viper-ts-tagged-'));
  try {
    const { text } = together(await lowerControl(source, contracts));
    const { outcome, result } = await run(folder, 'members', text);
    assert.ok(outcome === 'success' || outcome === 'verification_failure', outcome);
    return [...new Set(result!.errors.map(({ member }) => member!))].sort();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

type Value = bigint | null | undefined;
const VALUES: Value[] = [null, undefined, 0n, 1n];
const written = (value: Value) => (typeof value === 'bigint' ? `${value}n` : `${value}`);

test('a tagged value that a call passes and returns is the one of Node, and no other', LIMIT, async () => {
  const second = (_: Value, y: Value) => y;
  const pairs = VALUES.flatMap((a) => VALUES.filter((b) => b !== a).map((b) => [a, b] as const));
  const source = [
    'export function second(x: bigint | null | undefined, y: bigint | null | undefined): bigint | null | undefined { return y; }',
    ...pairs.map(([a, b], i) => `export function c${i}(): bigint | null | undefined {
  const r: bigint | null | undefined = second(${written(a)}, ${written(b)}); return r; }`),
  ].join('\n');
  const claims = (value: (a: Value, b: Value) => Value) => [
    { symbol: 'second', ensures: ['result === y'] },
    ...pairs.map(([a, b], i) => ({ symbol: `c${i}`, ensures: [`result === ${written(value(a, b))}`] })),
  ];
  assert.deepEqual(await rejectedMembers(source, claims(second)), []);
  assert.deepEqual(await rejectedMembers(source, claims((a) => a)), pairs.map((_, i) => `m_c${i}`).sort());
});

test('undefined as a value is the one of Node, and not null or a number', LIMIT, async () => {
  const source = `export function returned(): bigint | null | undefined { return undefined; }
export function chosen(p: boolean, x: bigint | null): bigint | null | undefined { return p ? undefined : x; }
export function compared(x: bigint | undefined): boolean { return x === undefined; }`;
  const claims = (value: Value, comparison: string) => [
    { symbol: 'returned', ensures: [`result === ${written(value)}`] },
    { symbol: 'chosen', ensures: [`p !== true || result === ${written(value)}`] },
    { symbol: 'compared', ensures: [comparison] },
  ];
  assert.deepEqual(await rejectedMembers(source, claims(undefined, 'result === (x === undefined)')), []);
  for (const other of [null, 0n]) {
    assert.deepEqual(await rejectedMembers(source, claims(other, 'result === false')), ['m_chosen', 'm_compared', 'm_returned']);
  }
});
