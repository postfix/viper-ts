// Checks a src/main.ts with loops and calls: each loop first gets a contract entry at its own bytes.
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { InvariantEntry } from '../../../src/frontend/contracts.ts';
import type { Extensions, FunctionCheck } from '../../../src/frontend/subset.ts';
import { check, folder, MODULE, NONE, opened, type Entries } from './project.ts';

export const clause = (text: string, id = 'clause') =>
  ({ id, text, span: { file: 'contracts.json', startByte: 0, endByte: 0, startUtf16: 0, endUtf16: 0 } });

/** An entry at the bytes of `loop`, which is the source of one loop of `source`. */
export function at(source: string, loop: string, clauses: string[] = ['true'], n = 0): InvariantEntry {
  const start = source.indexOf(loop);
  assert.notEqual(start, -1, loop);
  const startByte = Buffer.byteLength(source.slice(0, start));
  return {
    id: `invariants[${n}]`, loop: { startByte, endByte: startByte + Buffer.byteLength(loop) },
    clauses: clauses.map((text, i) => clause(text, `invariants[${n}].clauses[${i}]`)),
  };
}

export async function project(t: TestContext, source: string, files: Record<string, string> = {}) {
  return opened(t, folder(t, { ...MODULE, 'src/main.ts': source, ...files }));
}

/**
 * The check of `f` of the source. `contracts` has the entries of `f` and of its callees. When `f` has none,
 * each of its loops gets the invariant `true`.
 */
export async function checked(
  t: TestContext, source: string, contracts: Record<string, Entries> = {}, files: Record<string, string> = {}, open?: Extensions,
): Promise<FunctionCheck> {
  const opened = await project(t, source, files);
  if (contracts['f']) return check(opened, contracts, 'f', 'src/main.ts', new Set(), open);
  const first = await check(opened, contracts, 'f', 'src/main.ts', new Set(), open);
  if (first.reasonCode !== 'MISSING_INVARIANT') return first;
  const invariants = first.loops.map(({ span }, n) =>
    ({ id: `invariants[${n}]`, loop: { startByte: span.startByte, endByte: span.endByte }, clauses: [clause('true')] }));
  return check(opened, { ...contracts, f: { ...NONE, invariants } }, 'f', 'src/main.ts', new Set(), open);
}
