// Writes one Viper program for a target, and its precondition program (design "Lowering and Viper
// output"). The forms of expressions come from semantics/rules.json. The program must never contain
// `assume`, `inhale`, a domain other than the unchanged text of semantics/number.vpr, a method or function
// without a body, or a call to the method that is checked: with any of these, Silicon can report success
// for a false contract.
import { readFileSync } from 'node:fs';
import { MAX_FILE_BYTES } from '../evidence/bundle.ts';
import type { ViperPosition } from '../evidence/receipt.ts';
import type { ModelParameter } from '../evidence/model.ts';
import type { Effect, Expression, FunctionIr, Statement, Type, ValueType, Variable } from '../lower/ir.ts';
import { ruleFor, type Rule } from '../lower/lower.ts';
import { inTemporaries, throws } from '../lower/temporaries.ts';
import { numberBits } from '../values.ts';
import { listObligations, type Listed, type Site } from './obligations.ts';

export interface Program {
  text: string;
  /** Every method and function in the program. */
  members: string[];
}

// The text of a program can be as large as a file of a bundle, which holds it. It is ASCII: one byte a unit.
export const MAX_PROGRAM_LENGTH = MAX_FILE_BYTES;

/** The program of a target would be too long (design "Limits of one target"). */
export class ProgramLimitError extends Error {
  override readonly name = 'ProgramLimitError';

  constructor(limit: number) {
    super(`the Viper program would be longer than ${limit} bytes`);
  }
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
  const { index, effects } = layout(fn);
  const allowed = new Set(effects.map(({ parameter, field }) => `${parameter} ${field}`));
  return fn.parameters.map((parameter): ModelParameter => {
    const name = viperName(parameter);
    if (parameter.type !== 'record') return { name, type: parameter.type };
    const fields = (parameter.fields ?? []).map((field) => {
      const n = index.get(field)!;
      // A field without an effect has no permission, so the program keeps no value of it.
      const read = allowed.has(`${parameter.index} ${field}`);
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

type Field = Extract<Expression, { kind: 'field' }>;
// Every expression with a rule. An object literal and a call are no operands: they are written by their own
// statements.
type Operation = Exclude<Expression, { kind: 'variable' | 'allocate' | 'call' }>;

function ruleOf(e: Operation): Rule {
  const syntax = e.kind === 'unary' || e.kind === 'binary' ? e.operator : null;
  const types: Type[] = e.kind === 'field' ? ['record']
    : (operandsOf(e, '').filter((operand) => typeof operand !== 'string') as Expression[]).map(({ type }) => type);
  // The signatures of a literal and of a field read differ only in the result.
  const found = ruleFor(syntax, types, e.kind === 'literal' || e.kind === 'field' ? e.type : undefined);
  if (!found) throw new TypeError(`no rule for ${syntax ?? e.kind} on ${types.join(' and ')}`);
  return found.rule;
}

// `field` is the Viper name of the field of a field read.
function operandsOf(e: Operation, field: string): (Expression | string)[] {
  switch (e.kind) {
    case 'literal': return [typeof e.value === 'number' ? numberLiteral(numberBits(e.value)) : String(e.value)];
    case 'unary': return [e.operand];
    case 'binary': return [e.left, e.right];
    case 'conditional': return [e.condition, e.whenTrue, e.whenFalse];
    case 'field': return [{ kind: 'variable', type: 'record', variable: e.object, span: e.span }, field];
  }
}

// What is looked up for every access, found once for each function: fields, effects and accesses can each be
// thousands.
interface Layout {
  records: Variable[];
  /** The number of each field. */
  index: Map<string, number>;
  /** By field, and within one field in the order of the parameters. */
  effects: Effect[];
  byField: Map<string, Effect[]>;
}

const layouts = new WeakMap<FunctionIr, Layout>();

function layout(fn: FunctionIr): Layout {
  let found = layouts.get(fn);
  if (!found) {
    const index = new Map(fn.fields.map(({ name }, i) => [name, i]));
    const effects = [...fn.effects].sort((a, b) => index.get(a.field)! - index.get(b.field)! || a.parameter - b.parameter);
    const byField = new Map<string, Effect[]>(fn.fields.map(({ name }) => [name, []]));
    for (const effect of effects) byField.get(effect.field)!.push(effect);
    found = { records: fn.parameters.filter((parameter) => parameter.type === 'record'), index, effects, byField };
    layouts.set(fn, found);
  }
  return found;
}

const fieldIndex = (fn: FunctionIr, name: string) => layout(fn).index.get(name)!;
const fieldName = (fn: FunctionIr, name: string) => `f${fieldIndex(fn, name)}_${plain(name)}`;

// The object of a parameter and one of its fields, as the program names them.
const cell = (fn: FunctionIr, { parameter, field }: Effect) =>
  `${viperName(fn.parameters[parameter]!)}.${fieldName(fn, field)}`;

// "the root of `effect` is none of `others`", in front of a line that holds only then.
function unlessSame(fn: FunctionIr, effect: Effect, others: Effect[]): string {
  const root = viperName(fn.parameters[effect.parameter]!);
  return others.length === 0 ? ''
    : `(${others.map(({ parameter }) => `${root} != ${viperName(fn.parameters[parameter]!)}`).join(' && ')}) ==> `;
}

// The permission of each effect. Two parameters can be one object, so every root but the first has its
// permission only when it is none of the earlier ones: one full permission for each real location. One at a
// time, so that the writer counts each before the next is built.
function* permissions(fn: FunctionIr): Generator<{ effect: Effect; text: string }> {
  for (const effects of layout(fn).byField.values()) {
    for (const [i, effect] of effects.entries()) {
      yield { effect, text: `${unlessSame(fn, effect, effects.slice(0, i))}acc(${cell(fn, effect)})` };
    }
  }
}

// The one place that makes a new object. Every other value of type Ref is a parameter or a copy of one:
// the check of an access relies on it (design "Permissions and checks").
const newRef = (fields: string[]) => `new(${fields.join(', ')})`;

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
  readonly fn: FunctionIr;
  private readonly fields: string;

  private readonly limit: number;

  constructor(fn: FunctionIr, limit: number) {
    this.limit = limit;
    this.fn = fn;
    this.fields = fn.fields.map(({ name, type }) => `field ${fieldName(fn, name)}: ${this.type(type)}\n`).join('');
  }

  write(text: string): void {
    // Counted before it is joined: accesses times roots can be far more than memory holds.
    if (this.text.length + text.length > this.limit) throw new ProgramLimitError(this.limit);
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
    if (e.kind === 'allocate') throw new TypeError('an object literal is not the whole value of a variable');
    if (e.kind === 'call') throw new TypeError('loops and calls are not built yet');
    if (e.kind === 'field') {
      // In the body a field is read only by its own assignment, behind its check.
      if (clauseId === undefined) throw new TypeError('a field read without a check');
      return this.field(e);
    }
    const rule = ruleOf(e);
    if (rule.helper !== null) this.helpers.add(rule.helper);
    const operands = operandsOf(e, '');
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

  // `a.f`, or `old(a.f)` for the value at entry. Returns where it starts.
  field(e: Field): number {
    this.usesNumber ||= e.type === 'number';
    const start = this.text.length;
    const [object, name] = operandsOf(e, fieldName(this.fn, e.field)) as [Expression, string];
    const read = ruleOf(e).viper!.split(/\{(\d)\}/);
    if (e.state === 'entry') this.write('old(');
    for (const [i, part] of read.entries()) {
      if (i % 2 === 0) this.write(part);
      else if (part === '0') this.expression(object);
      else this.write(name);
    }
    if (e.state === 'entry') this.write(')');
    return start;
  }

  // The check of an access to `object.field`, directly before it: the object is one of the roots that allow
  // the access, or it is none of the record parameters, which means that this method made it.
  check(object: Variable, field: string, access: 'read' | 'write', sourceSpan: Site['sourceSpan'], indent: string): void {
    const name = viperName(object);
    const roots = layout(this.fn).byField.get(field)!
      .filter((effect) => access === 'read' || effect.mode === 'write')
      .map(({ parameter }) => `${name} == ${viperName(this.fn.parameters[parameter]!)}`);
    const parameters = layout(this.fn).records.map((parameter) => `${name} != ${viperName(parameter)}`);
    const made = parameters.length === 0 ? 'true' : parameters.join(' && ');
    const condition = [...roots, parameters.length === 0 ? made : `(${made})`].join(' || ');
    this.write('assert (');
    const start = this.text.length;
    this.write(condition);
    // Silicon leaves out all brackets around the whole condition, which it has when there is no root.
    const inner = roots.length === 0 && parameters.length > 0 ? 1 : 0;
    this.marks.push({ kind: `${access}_effect`, sourceSpan, start: start + inner, end: this.text.length - inner });
    this.write(`)\n${indent}`);
  }

  allocate(target: Variable, { fields }: Extract<Expression, { kind: 'allocate' }>, indent: string): void {
    const name = viperName(target);
    const set = new Set(fields.map((field) => field.name));
    const modeled = this.fn.fields.filter((field) => set.has(field.name));
    this.write(`${name} := ${newRef(modeled.map((field) => fieldName(this.fn, field.name)))}`);
    // The writes that fill a new object have no check.
    for (const field of fields) {
      this.write(`\n${indent}${name}.${fieldName(this.fn, field.name)} := `);
      this.expression(field.value);
    }
  }

  // Marks from where Silicon says that `e` starts to the end of the text written last, without the
  // bracket of `e`'s form. The form tells whether there is one: reading the text back would copy it.
  mark(found: Omit<Site, 'silverSpan'>, start: number, e: Expression): void {
    const form = e.kind === 'variable' || e.kind === 'allocate' || e.kind === 'call' ? '' : ruleOf(e).viper!;
    const inner = form.startsWith('(') && form.endsWith(')') ? 1 : 0;
    this.marks.push({ ...found, start, end: this.text.length - inner });
  }

  statements(list: Statement[], indent: string): void {
    for (const s of list) {
      this.write(indent);
      if (s.kind === 'write') {
        this.check(s.object, s.field, 'write', s.targetSpan, indent);
        this.write(`${viperName(s.object)}.${fieldName(this.fn, s.field)} := `);
        this.expression(s.value);
      } else if (s.kind === 'assign') {
        if (s.value.kind === 'allocate') this.allocate(s.variable, s.value, indent);
        else if (s.value.kind === 'field') {
          this.check(s.value.object, s.value.field, 'read', s.value.span, indent);
          this.write(`${viperName(s.variable)} := `);
          this.field(s.value);
        } else {
          this.write(`${viperName(s.variable)} := `);
          this.expression(s.value);
        }
      } else if (s.kind === 'return') {
        this.write('r_result := ');
        this.expression(s.value);
        this.write(`\n${indent}goto l_end`);
      } else if (s.kind === 'loop' || s.kind === 'evaluate') {
        throw new TypeError('loops and calls are not built yet');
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

  // The entry values, which exist only for a counterexample: Silicon lists no contents of fields.
  entryValues(indent: string): { declarations: string; assignments: string } {
    const effects = layout(this.fn).effects.map((effect) => {
      const field = fieldIndex(this.fn, effect.field);
      return { name: entryName(effect.parameter, field), type: this.fn.fields[field]!.type, cell: cell(this.fn, effect) };
    });
    return {
      declarations: effects.map(({ name, type }) => `${indent}var ${name}: ${this.type(type)}\n`).join(''),
      assignments: effects.map(({ name, cell }) => `${indent}${name} := ${cell}\n`).join(''),
    };
  }

  // The prelude, the helpers and the fields in front of the method, the helpers in the order of their file.
  program(method: string): Program & { offset: number } {
    const used = [...HELPERS].filter(([name]) => this.helpers.has(name));
    const prefix = (this.usesNumber ? `${PRELUDE}\n` : '') + used.map(([, text]) => `${text}\n`).join('') + this.fields;
    const members = [...used.map(([name]) => name), method];
    if (prefix.length + this.text.length > this.limit) throw new ProgramLimitError(this.limit);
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

const header = (out: Writer) =>
  `method m_${plain(out.fn.name)}(${out.fn.parameters.map((p) => out.declaration(p)).join(', ')})`;

// What the method assumes: the records, one permission for each location, then the user's preconditions.
function requires(out: Writer): void {
  for (const parameter of layout(out.fn).records) out.write(`\n  requires ${viperName(parameter)} != null`);
  for (const { text } of permissions(out.fn)) out.write(`\n  requires ${text}`);
  for (const clause of out.fn.requires) {
    out.write('\n  requires ');
    out.expression(clause.expression, clause.id);
  }
}

// An `ensures` line with its obligation. `inner` is the number of brackets that Silicon leaves out.
function ensures(out: Writer, kind: 'frame' | 'permission_return', effect: Effect, text: string, inner = 0): void {
  out.write('\n  ensures ');
  const start = out.text.length;
  out.write(text);
  out.marks.push({ kind, clauseId: effect.id, sourceSpan: effect.span, start: start + inner, end: out.text.length - inner });
}

// The permissions that the caller gets back, and the fields that only readers name, which keep their values.
function returned(out: Writer): void {
  const { fn } = out;
  for (const { effect, text } of permissions(fn)) ensures(out, 'permission_return', effect, text);
  const { effects, byField } = layout(fn);
  for (const effect of effects.filter(({ mode }) => mode === 'read')) {
    const writers = byField.get(effect.field)!.filter(({ mode }) => mode === 'write');
    const unless = unlessSame(fn, effect, writers);
    // Viper's `==` also for numbers: JavaScript's would miss a change from 0 to -0 and refuse a kept NaN.
    const same = `(${cell(fn, effect)} == old(${cell(fn, effect)}))`;
    ensures(out, 'frame', effect, unless + same, unless === '' ? 1 : 0);
  }
}

/**
 * Throws ProgramLimitError when the text would be longer than `maxBytes`. The limit stands in an object, so that
 * `functions.map(emitProgram)` cannot hand an index to it.
 */
export function emitProgram(
  fn: FunctionIr, { maxBytes = MAX_PROGRAM_LENGTH }: { maxBytes?: number } = {},
): Program & { obligations: Listed[] } {
  const out = new Writer(fn, maxBytes);
  out.write(`${header(out)} returns (r_result: ${out.type(fn.returnType)})`);
  requires(out);
  returned(out);
  for (const clause of fn.ensures) {
    out.write('\n  ensures ');
    const start = out.expression(clause.expression, clause.id);
    out.mark({ kind: 'postcondition', clauseId: clause.id, sourceSpan: clause.span }, start, clause.expression);
  }
  out.write('\n{\n');
  const { temporaries, body } = inTemporaries(fn.body);
  const entry = out.entryValues('  ');
  out.write(entry.declarations);
  for (const local of [...fn.locals, ...temporaries]) out.write(`  var ${out.declaration(local)}\n`);
  out.write(entry.assignments);
  out.statements(body, '  ');
  out.write('  label l_end\n}\n');

  const { text, members, offset } = out.program(`m_${plain(fn.name)}`);
  const position = positions(text);
  const sites = out.marks.map(({ start, end, ...site }) => ({ ...site, silverSpan: position(offset + start, offset + end) }));
  return { text, members, obligations: listObligations(sites) };
}

/** Silicon proves it exactly when no input satisfies the preconditions. */
export function emitPrecondition(fn: FunctionIr): Program {
  const out = new Writer(fn, MAX_PROGRAM_LENGTH);
  out.write(header(out));
  requires(out);
  const entry = out.entryValues('  ');
  out.write(`\n{\n${entry.declarations}${entry.assignments}  assert false\n}\n`);
  const { text, members } = out.program(`m_${plain(fn.name)}`);
  return { text, members };
}
