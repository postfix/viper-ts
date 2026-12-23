// Puts the methods of many emitted programs into one Viper program, so that one Silicon run judges
// all of them, and every error still matches the obligation of its case.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runRunner, type RunnerRun } from '../../../src/backend/runner.ts';
import type { Obligation } from '../../../src/evidence/receipt.ts';
import type { FunctionIr } from '../../../src/lower/ir.ts';
import { emitProgram } from '../../../src/silver/emit.ts';
import { hostTools } from '../helpers/tools.ts';

const semantics = readFileSync(new URL('../../../semantics/bigint.vpr', import.meta.url), 'utf8');
const prelude = readFileSync(new URL('../../../semantics/number.vpr', import.meta.url), 'utf8');

export interface Together {
  /** The prelude when a method has a number, the division helpers, then every method. */
  text: string;
  /** The obligations of all methods, at their positions in `text`, with the member and clause text. */
  obligations: (Obligation & { member: string })[];
}

/** `edit` changes the text of each method, for a test with a fault. */
export function together(programs: FunctionIr[], edit = (method: string, _fn: FunctionIr) => method): Together {
  const emitted = programs.map(emitProgram);
  let text = `${emitted.some((program) => program.usesNumber) ? `${prelude}\n` : ''}${semantics}\n`;
  const obligations: Together['obligations'] = [];
  for (const [i, fn] of programs.entries()) {
    const program = emitted[i]!;
    const from = program.text.indexOf('method ');
    const lines = (of: string) => of.split('\n').length;
    const shift = lines(text) - lines(program.text.slice(0, from));
    for (const o of program.obligations) {
      const { startLine, endLine } = o.viperSpan;
      const viperSpan = { ...o.viperSpan, startLine: startLine + shift, endLine: endLine + shift };
      obligations.push({ ...o, viperSpan, member: `m_${fn.name}` });
    }
    text += edit(program.text.slice(from), fn);
  }
  return { text, obligations };
}

/** `usesNumber` gives the run the option of a number program. */
export async function run(folder: string, name: string, text: string, usesNumber = false): Promise<RunnerRun> {
  const programPath = join(folder, `${name}.vpr`);
  writeFileSync(programPath, text);
  return runRunner({ ...hostTools(), programPath, workDir: folder, timeoutMs: 600_000, usesNumber });
}
