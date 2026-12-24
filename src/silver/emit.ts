// Writes one Viper program for a target, and its precondition program (design "Lowering and Viper
// output"). The forms of expressions come from semantics/rules.json. The program must never contain
// `assume`, `inhale`, a domain other than the unchanged text of semantics/number.vpr, a method or function
// without a body, or a call to the method that is checked: with any of these, Silicon can report success
// for a false contract.
import { readFileSync } from 'node:fs';
import type { ViperPosition } from '../evidence/receipt.ts';
import type { ModelParameter } from '../evidence/model.ts';
import type { Expression, FunctionIr, Statement, Type, ValueType, Variable } from '../lower/ir.ts';
import { ruleFor, type Rule } from '../lower/lower.ts';
import { inTemporaries, throws } from '../lower/temporaries.ts';
import { numberBits } from '../values.ts';
import { listObligations, type Listed, type Site } from './obligations.ts';

export interface Program {
  text: string;
  /** Every method and function in the program. */
  members: string[];
}

const semantics = readFileSync(new URL('../../semantics/bigint.vpr', import.meta.url), 'utf8');
// The domains of number. A program holds this whole text or nothing of it.
const PRELUDE = readFileSync(new URL('../../semantics/number.vpr', import.meta.url), 'utf8');
const HELPERS = new Map([...semantics.matchAll(/^function (\w+)\([^]*?^}\n/gm)].map((found) => [found[1]!, found[0]]));

// The prefixes v, c, m_, r_ and l_ keep every name away from Viper's reserved words.
const plain = (name: string) => name.replace(/[^A-Za-z0-9_]/gu, '_');
/** The name in the program, under which Silicon also lists the value in a counterexample. */
export const viperName = ({ kind, index, name }: Variable) =>
  kind === 'result' ? 'r_result' : kind === 'temporary' ? `t${index}` : `${kind === 'copy' ? 'c' : 'v'}${index}_${plain(name)}`;
const TYPE_NAMES: Record<Type, string> = { bigint: 'Int', boolean: 'Bool', number: 'JSNumber', record: 'Ref' };

/** The name of the value at entry of a modeled field of a parameter, both by their numbers. */
export const entryName = (parameter: number, field: number) => `s${parameter}_${field}`;

/** The names under which a counterexample has the arguments, and their entry values. */
export function modelParameters(fn: FunctionIr): ModelParameter[] {
  return fn.parameters.map((parameter): ModelParameter => {
    const name = viperName(parameter);
    if (parameter.type !== 'record') return { name, type: parameter.type };
    const fields = (parameter.fields ?? []).map((field) => {
      const n = fn.fields.findIndex((modeled) => modeled.name === field);
      // A field without an effect has no permission, so the program keeps no value of it.
      const read = fn.effects.some((effect) => effect.parameter === parameter.index && effect.field === field);
      return { name: field, type: fn.fields[n]!.type, entry: read ? entryName(parameter.index, n) : null };
    });
    return { name, type: 'record', fields };
  });
}

/** The argument of js_bits64. `int2bv` would silently drop the higher bits of a greater integer. */
export function numberLiteral(bits: bigint): string {
  if (bits < 0n || bits >= 1n << 64n) throw new TypeError(`${bits} is not 64 bits`);
  return String(bits);
}

function ruleOf(e: Exclude<Expression, { kind: 'variable' }>): Rule {
  if (e.kind === 'field' || e.kind === 'allocate') throw new TypeError('records are not built yet');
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
    case 'field':
    case 'allocate': throw new TypeError('records are not built yet');
  }
}

// Silver's parser starts these where their left operand starts, without the brackets in front of it.
// Every other form starts where its own text starts, brackets of its first operand included.
const STARTS_AT_LEFT_OPERAND = new Set(['<', '<=', '>', '>=', '+', '-', '*']);

// A part of the text that an obligation points at, in UTF-16 units from the start of the method.
type Mark = Omit<Site, 'silverSpan'> & { start: number; end: number };

class Writer {
  text = '';
  marks: Mark[] = [];
  helpers = new Set<string>();
  // Set while writing, never found by reading the text: a name can hold any of the prelude's words.
  usesNumber = false;

  write(text: string): void {
    this.text += text;
  }

  type(type: Type): string {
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
    if (throws(e)) {
      const clause = clauseId === undefined ? {} : { clauseId };
      const kind = clauseId === undefined ? 'source_division' : 'contract_division';
      this.mark({ kind, ...clause, sourceSpan: e.span }, leftmost, e);
    }
    return leftmost;
  }

  // Marks from where Silicon says that `e` starts to the end of the text written last, without the
  // bracket of `e`'s form. The form tells whether there is one: reading the text back would copy it.
  mark(found: Omit<Site, 'silverSpan'>, start: number, e: Expression): void {
    const inner = e.kind !== 'variable' && ruleOf(e).viper!.endsWith(')') && ruleOf(e).viper!.startsWith('(') ? 1 : 0;
    this.marks.push({ ...found, start, end: this.text.length - inner });
  }

  statements(list: Statement[], indent: string): void {
    for (const s of list) {
      this.write(indent);
      if (s.kind === 'write') throw new TypeError('records are not built yet');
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
    return { text: prefix + this.text, members, offset: prefix.length };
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

export function emitProgram(fn: FunctionIr): Program & { obligations: Listed[] } {
  const out = new Writer();
  out.write(`${header(out, fn)} returns (r_result: ${out.type(fn.returnType)})`);
  requires(out, fn);
  for (const clause of fn.ensures) {
    out.write('\n  ensures ');
    const start = out.expression(clause.expression, clause.id);
    out.mark({ kind: 'postcondition', clauseId: clause.id, sourceSpan: clause.span }, start, clause.expression);
  }
  out.write('\n{\n');
  const { temporaries, body } = inTemporaries(fn.body);
  for (const local of [...fn.locals, ...temporaries]) out.write(`  var ${out.declaration(local)}\n`);
  out.statements(body, '  ');
  out.write('  label l_end\n}\n');

  const { text, members, offset } = out.program(`m_${plain(fn.name)}`);
  const position = positions(text);
  const sites = out.marks.map(({ start, end, ...site }) => ({ ...site, silverSpan: position(offset + start, offset + end) }));
  return { text, members, obligations: listObligations(sites) };
}

/** Silicon proves it exactly when no input satisfies the preconditions. */
export function emitPrecondition(fn: FunctionIr): Program {
  const out = new Writer();
  out.write(header(out, fn));
  requires(out, fn);
  out.write('\n{\n  assert false\n}\n');
  const { text, members } = out.program(`m_${plain(fn.name)}`);
  return { text, members };
}
