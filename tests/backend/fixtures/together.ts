// Puts the methods of many emitted programs into one Viper program, so that one Silicon run judges
// all of them, and every error still matches the obligation of its case.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runRunner, type RunnerRun } from '../../../src/backend/runner.ts';
import type { FunctionIr } from '../../../src/lower/ir.ts';
import { emitProgram } from '../../../src/silver/emit.ts';
import type { Listed } from '../../../src/silver/obligations.ts';
import { hostTools } from '../helpers/tools.ts';

const semantics = readFileSync(new URL('../../../semantics/bigint.vpr', import.meta.url), 'utf8');
const prelude = readFileSync(new URL('../../../semantics/number.vpr', import.meta.url), 'utf8');
const strings = readFileSync(new URL('../../../semantics/string.vpr', import.meta.url), 'utf8');
const lengths = readFileSync(new URL('../../../semantics/length.vpr', import.meta.url), 'utf8');
const math = readFileSync(new URL('../../../semantics/math.vpr', import.meta.url), 'utf8');
const bits = readFileSync(new URL('../../../semantics/bits.vpr', import.meta.url), 'utf8');
const power = readFileSync(new URL('../../../semantics/power.vpr', import.meta.url), 'utf8');
const remainder = readFileSync(new URL('../../../semantics/remainder.vpr', import.meta.url), 'utf8');
const axiomAt = remainder.indexOf('// Number::remainder.');
const shifts = readFileSync(new URL('../../../semantics/bigint-shift.vpr', import.meta.url), 'utf8');
const builtins = readFileSync(new URL('../../../semantics/builtins.vpr', import.meta.url), 'utf8');
const arrays = ['array', 'index', 'quantifier'].map((name) => readFileSync(new URL(`../../../semantics/${name}.vpr`, import.meta.url), 'utf8'));
const elements = ['element', 'element-tagged', 'element-record'].map((name) => readFileSync(new URL(`../../../semantics/${name}.vpr`, import.meta.url), 'utf8')).join('\n');
const domainOf = (file: string) => file.slice(0, file.indexOf('\nfunction ') + 1);
const functionsOf = (text: string) => [...text.matchAll(/^function (\w+)\([^]*?^}\n/gm)].map((found) => [found[1]!, found[0]] as const);
// The narrowing functions and helpers, each of which a program includes only if it uses it.
const narrowing = functionsOf(readFileSync(new URL('../../../semantics/tagged.vpr', import.meta.url), 'utf8') + math + bits + shifts + power + remainder.slice(0, axiomAt) + builtins + elements)
  .concat([['js_num_rem', remainder.slice(axiomAt)]]);

export interface Together {
  /** The preludes when a method has a number or a string, the division helpers, the fields, then every method. */
  text: string;
  /** The obligations of all methods, at their positions in `text`, with the member and clause text. */
  obligations: (Listed & { member: string })[];
}

// The field lines of a program, each as its name and its whole line.
const fieldsOf = (text: string) => [...text.matchAll(/^field (\w+): \w+$/gm)].map((found) => [found[1]!, found[0]] as const);

/**
 * `edit` changes the text of each method, for a test with a fault. Programs that give one field name two
 * types cannot be put together. A callee that more than one of them calls is declared once.
 */
export function together(programs: FunctionIr[], edit = (method: string, _fn: FunctionIr) => method): Together {
  const emitted = programs.map((fn) => emitProgram(fn));
  const front = [prelude, strings, lengths, domainOf(math), domainOf(bits), domainOf(remainder), domainOf(builtins), ...arrays]
    .filter((one) => emitted.some((program) => program.text.includes(one)));
  const used = narrowing.filter(([name]) => emitted.some((program) => program.text.includes(`${name}(`)));
  let text = `${front.map((one) => `${one}\n`).join('')}${semantics}\n${used.map(([, body]) => `${body}\n`).join('')}`;
  const fields = new Map<string, string>();
  for (const [name, line] of emitted.flatMap((program) => fieldsOf(program.text))) {
    if (fields.has(name) && fields.get(name) !== line) throw new Error(`two types for the field ${name}`);
    fields.set(name, line);
  }
  text += [...fields.values()].map((line) => `${line}\n`).join('');
  const obligations: Together['obligations'] = [];
  const declared = new Map<string, string>();
  for (const [i, fn] of programs.entries()) {
    const program = emitted[i]!;
    const from = program.text.indexOf('method ');
    // The declaration of a callee and that of an initialiser of arrays have a contract and no body, and more
    // than one program can have it. Its lines keep their count.
    const own = program.text.slice(from).replace(/^method (m\d+_\w+|js_init_array_\w+)\(.*\n(?: {2}.*\n)*/gm, (declaration, name: string) => {
      const first = declared.get(name);
      if (first === undefined) return declared.set(name, declaration), declaration;
      if (first !== declaration) throw new Error(`two contracts for the callee ${name}`);
      return declaration.replace(/.+/g, '');
    });
    const lines = (of: string) => of.split('\n').length;
    const shift = lines(text) - lines(program.text.slice(0, from));
    for (const o of program.obligations) {
      const { startLine, endLine } = o.silverSpan;
      const silverSpan = { ...o.silverSpan, startLine: startLine + shift, endLine: endLine + shift };
      obligations.push({ ...o, silverSpan, member: `m_${fn.name}` });
    }
    text += edit(own, fn);
  }
  return { text, obligations };
}

/** The programs in as few groups as their field types allow. */
export function compatible(programs: FunctionIr[]): FunctionIr[][] {
  const groups: { fields: Map<string, string>; programs: FunctionIr[] }[] = [];
  for (const fn of programs) {
    const fields = fieldsOf(emitProgram(fn).text);
    let group = groups.find((one) => fields.every(([name, line]) => (one.fields.get(name) ?? line) === line));
    if (!group) groups.push(group = { fields: new Map(), programs: [] });
    for (const [name, line] of fields) group.fields.set(name, line);
    group.programs.push(fn);
  }
  return groups.map((group) => group.programs);
}

export async function run(folder: string, name: string, text: string): Promise<RunnerRun> {
  const programPath = join(folder, `${name}.vpr`);
  writeFileSync(programPath, text);
  return runRunner({ ...hostTools(), programPath, workDir: folder, timeoutMs: 600_000 });
}
