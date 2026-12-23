// Writes one Viper program for a target, and its precondition program (design "Lowering and Viper
// output"). The forms of expressions come from semantics/rules.json. The program must never contain
// `assume`, `inhale`, a domain other than the unchanged text of semantics/number.vpr, a method or function
// without a body, or a call to the method that is checked: with any of these, Silicon can report success
// for a false contract.
import { readFileSync } from 'node:fs';
import type { Obligation, ViperPosition } from '../evidence/receipt.ts';
import type { Expression, FunctionIr, Statement, ValueType, Variable } from '../lower/ir.ts';
import { ruleFor, type Rule } from '../lower/lower.ts';
import { numberBits } from '../values.ts';
import { listObligations, type Site } from './obligations.ts';

export interface Program {
  text: string;
  /** Every method and function in the program. */
  members: string[];
  /** The program contains the type number. */
  usesNumber: boolean;
}

const semantics = readFileSync(new URL('../../semantics/bigint.vpr', import.meta.url), 'utf8');
// The domains of number. A program holds this whole text or nothing of it.
const PRELUDE = readFileSync(new URL('../../semantics/number.vpr', import.meta.url), 'utf8');
const HELPERS = new Map([...semantics.matchAll(/^function (\w+)\([^]*?^}\n/gm)].map((found) => [found[1]!, found[0]]));

// The prefixes v, c, m_, r_ and l_ keep every name away from Viper's reserved words.
const plain = (name: string) => name.replace(/[^A-Za-z0-9_]/gu, '_');
/** The name in the program, under which Silicon also lists the value in a counterexample. */
export const viperName = ({ kind, index, name }: Variable) =>
  kind === 'result' ? 'r_result' : `${kind === 'copy' ? 'c' : 'v'}${index}_${plain(name)}`;
const TYPE_NAMES: Record<ValueType, string> = { bigint: 'Int', boolean: 'Bool', number: 'JSNumber' };

/** The argument of js_bits64. `int2bv` would silently drop the higher bits of a greater integer. */
export function numberLiteral(bits: bigint): string {
  if (bits < 0n || bits >= 1n << 64n) throw new TypeError(`${bits} is not 64 bits`);
  return String(bits);
}

function ruleOf(e: Exclude<Expression, { kind: 'variable' }>): Rule {
  const syntax = e.kind === 'literal' || e.kind === 'conditional' ? null : e.operator;
  const types = (operandsOf(e).filter((operand) => typeof operand !== 'string') as Expression[]).map(({ type }) => type);
  const found = ruleFor(syntax, types, e.kind === 'literal' ? e.type : undefined);
  if (!found) throw new TypeError(`no rule for ${syntax ?? e.kind} on ${types.join(' and ')}`);
  return found.rule;
}

function operandsOf(e: Expression): (Expression | string)[] {
  switch (e.kind) {
    case 'literal': return [typeof e.value === 'number' ? numberLiteral(numberBits(e.value)) : String(e.value)];
    case 'variable': return [];
    case 'unary': return [e.operand];
    case 'binary': return [e.left, e.right];
    case 'conditional': return [e.condition, e.whenTrue, e.whenFalse];
  }
}

// Silver's parser starts these where their left operand starts, without the brackets in front of it.
// Every other form starts where its own text starts, brackets of its first operand included.
const STARTS_AT_LEFT_OPERAND = new Set(['<', '<=', '>', '>=', '+', '-', '*']);

// A part of the text that an obligation points at, in UTF-16 units from the start of the method.
type Mark = Omit<Site, 'viperSpan'> & { start: number; end: number };

class Writer {
  text = '';
  marks: Mark[] = [];
  helpers = new Set<string>();
  // Set while writing, never found by reading the text: a name can hold any of the prelude's words.
  usesNumber = false;

  write(text: string): void {
    this.text += text;
  }

  type(type: ValueType): string {
    this.usesNumber ||= type === 'number';
    return TYPE_NAMES[type];
  }

  declaration(variable: Variable): string {
    return `${viperName(variable)}: ${this.type(variable.type)}`;
  }

  /**
   * Writes `e` and returns where Silicon says that it starts. Its end, as Silicon gives it, is the end
   * of the text without the form's own brackets. `clauseId` is undefined in the body.
   */
  expression(e: Expression, clauseId?: string): number {
    // Every number rule has a number operand or is a number literal, so the types alone show the need.
    this.usesNumber ||= e.type === 'number';
    if (e.kind === 'variable') {
      const start = this.text.length;
      this.write(viperName(e.variable));
      return start;
    }
    const rule = ruleOf(e);
    if (rule.helper !== null) this.helpers.add(rule.helper);
    const operands = operandsOf(e);
    // Behind the form's own bracket, which Silicon leaves out.
    const start = this.text.length + (rule.viper!.startsWith('(') ? 1 : 0);
    let leftmost = start;
    // The odd parts of the split form are the numbers of the operands.
    for (const [i, part] of rule.viper!.split(/\{(\d)\}/).entries()) {
      if (i % 2 === 0) this.write(part);
      else {
        const operand = operands[Number(part)]!;
        if (typeof operand === 'string') this.write(operand);
        else {
          const at = this.expression(operand, clauseId);
          // Only an infix form, whose text starts with its left operand: a number form is a call.
          if (Number(part) === 0 && e.kind === 'binary' && STARTS_AT_LEFT_OPERAND.has(e.operator) &&
            rule.viper!.startsWith('({0} ')) leftmost = at;
        }
      }
    }
    // Dividing numbers never throws.
    if (e.kind === 'binary' && (e.operator === '/' || e.operator === '%') && e.type === 'bigint') {
      const clause = clauseId === undefined ? {} : { clauseId };
      const kind = clauseId === undefined ? 'source_division' : 'contract_division';
      this.mark({ kind, ...clause, sourceSpan: e.span }, leftmost, e);
    }
    return leftmost;
  }

  // Marks from where Silicon says that `e` starts to the end of the text written last, without the
  // bracket of `e`'s form. The form tells whether there is one: reading the text back would copy it.
  mark(found: Omit<Site, 'viperSpan'>, start: number, e: Expression): void {
    const inner = e.kind !== 'variable' && ruleOf(e).viper!.endsWith(')') && ruleOf(e).viper!.startsWith('(') ? 1 : 0;
    this.marks.push({ ...found, start, end: this.text.length - inner });
  }

  statements(list: Statement[], indent: string): void {
    for (const s of list) {
      this.write(indent);
      if (s.kind === 'assign') {
        this.write(`${viperName(s.variable)} := `);
        this.expression(s.value);
      } else if (s.kind === 'return') {
        this.write('r_result := ');
        this.expression(s.value);
        this.write(`\n${indent}goto l_end`);
      } else {
        this.write('if (');
        this.expression(s.condition);
        this.write(') {\n');
        // Silicon with --moreJoins=2 ends in an AssertionError on an empty then-branch behind a
        // negated condition, so such a branch gets a statement that changes nothing.
        if (s.thenBody.length === 0) this.write(`${indent}  r_result := r_result\n`);
        this.statements(s.thenBody, `${indent}  `);
        if (s.elseBody.length > 0) {
          this.write(`${indent}} else {\n`);
          this.statements(s.elseBody, `${indent}  `);
        }
        this.write(`${indent}}`);
      }
      this.write('\n');
    }
  }

  // The prelude and the helpers in front of the method, the helpers in the order of their file.
  program(method: string): Program & { offset: number } {
    const used = [...HELPERS].filter(([name]) => this.helpers.has(name));
    const prefix = (this.usesNumber ? `${PRELUDE}\n` : '') + used.map(([, text]) => `${text}\n`).join('');
    const members = [...used.map(([name]) => name), method];
    // Domain functions are not members: Silicon does not report them as checked.
    return { text: prefix + this.text, members, usesNumber: this.usesNumber, offset: prefix.length };
  }
}

function positions(text: string): (start: number, end: number) => ViperPosition {
  const lines = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines.push(i + 1);
  const at = (offset: number) => {
    let low = 0;
    let high = lines.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lines[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: offset - lines[low]! + 1 };
  };
  return (start, end) => {
    const from = at(start);
    const to = at(end);
    return { startLine: from.line, startColumn: from.column, endLine: to.line, endColumn: to.column };
  };
}

const header = (out: Writer, fn: FunctionIr) =>
  `method m_${plain(fn.name)}(${fn.parameters.map((p) => out.declaration(p)).join(', ')})`;

function requires(out: Writer, fn: FunctionIr): void {
  for (const clause of fn.requires) {
    out.write('\n  requires ');
    out.expression(clause.expression, clause.id);
  }
}

export function emitProgram(fn: FunctionIr): Program & { obligations: Obligation[] } {
  const out = new Writer();
  out.write(`${header(out, fn)} returns (r_result: ${out.type(fn.returnType)})`);
  requires(out, fn);
  for (const clause of fn.ensures) {
    out.write('\n  ensures ');
    const start = out.expression(clause.expression, clause.id);
    out.mark({ kind: 'postcondition', clauseId: clause.id, sourceSpan: clause.span }, start, clause.expression);
  }
  out.write('\n{\n');
  for (const local of fn.locals) out.write(`  var ${out.declaration(local)}\n`);
  out.statements(fn.body, '  ');
  out.write('  label l_end\n}\n');

  const { text, members, usesNumber, offset } = out.program(`m_${plain(fn.name)}`);
  const position = positions(text);
  const sites = out.marks.map(({ start, end, ...site }) => ({ ...site, viperSpan: position(offset + start, offset + end) }));
  return { text, members, usesNumber, obligations: listObligations(sites) };
}

/** Silicon proves it exactly when no input satisfies the preconditions. */
export function emitPrecondition(fn: FunctionIr): Program {
  const out = new Writer();
  out.write(header(out, fn));
  requires(out, fn);
  out.write('\n{\n  assert false\n}\n');
  const { text, members, usesNumber } = out.program(`m_${plain(fn.name)}`);
  return { text, members, usesNumber };
}
