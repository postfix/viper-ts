// Methods that Silicon proves and their twins with one thing wrong, run as two programs: one that names what is
// rejected, and one with `assert false` at the end of each loop body and method of the proved ones, so that no
// line of them contradicts another.
import assert from 'node:assert/strict';
import { judgeProof } from '../../../src/silver/obligations.ts';
import { lowerControl, type Controlled } from '../../unit/fixtures/controlled.ts';
import { run, together } from './together.ts';

export interface Case {
  source: string;
  requires?: string[];
  ensures?: string[];
  effects?: string[];
  /** The clauses of each loop; none for a method without a loop. */
  invariants?: string[][];
  /** The kinds of the obligations that Silicon rejects; none for a method that is proved. */
  rejected?: string[];
}

export const one = (body: string, parameters = 'a: bigint[]') => `(${parameters}): bigint { ${body} }`;

const source = (cases: [string, Case][]) => cases.map(([name, { source }]) => `export function ${name}${source}`).join('\n');
const contracts = (cases: [string, Case][]): Controlled[] => cases.map(([symbol, { requires, ensures, effects, invariants }]) =>
  ({ symbol, ...(invariants && { invariants }), ...(requires && { requires }), ...(ensures && { ensures }), ...(effects && { effects }) }));

export async function judged(folder: string, name: string, all: Record<string, Case>): Promise<void> {
  const cases = Object.entries(all);
  const programs = await lowerControl(source(cases), contracts(cases));
  const { text, obligations } = together(programs);
  const got = await run(folder, name, text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  const found = judgeProof(obligations, got);
  assert.deepEqual(found.unmatched, [], got.log.toString());
  const rejected = found.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [`${obligations[i]!.member} ${o.kind}`] : []));
  assert.deepEqual([...new Set(rejected)], cases.flatMap(([member, c]) => (c.rejected ?? []).map((kind) => `m_${member} ${kind}`)));
}

export async function vacuity(folder: string, name: string, all: Record<string, Case>): Promise<void> {
  const cases = Object.entries(all).filter(([, c]) => !c.rejected);
  const programs = await lowerControl(source(cases), contracts(cases));
  const { text } = together(programs, (method) => method
    // Also the body of a loop inside a loop.
    .replace(/^( *)\}\n(?= *label l_exit)/gm, '$1  assert false\n$1}\n')
    .replace(/^ {2}label l_end$/m, '  label l_end\n  assert false'));
  // And directly behind what a literal assumes of its new array.
  let made = 0;
  const probed = text.replace(/^( +)js_init_array_\w+\(\w+\)\n +assert js_ix_literal\(\d+\)$/gm, (lines, indent: string) => {
    made++;
    // In a branch of its own: behind a failed assert Silicon assumes it, and the later probes would say nothing.
    return `${lines}\n${indent}var js_probe${made}: Bool\n${indent}if (js_probe${made}) {\n${indent}  assert false\n${indent}}`;
  });
  // Each probe is there, so that a missing one does not hide behind another error.
  const loops = cases.reduce((sum, [, c]) => sum + (c.invariants?.length ?? 0), 0);
  assert.equal(probed.match(/assert false$/gm)?.length, cases.length + loops + made, probed);
  const got = await run(folder, name, probed);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  assert.equal(got.result!.errors.length, cases.length + loops + made, got.log.toString());
}
