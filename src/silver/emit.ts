// Writes one Viper program for a target, and its precondition program (design "Lowering and Viper
// output"). The forms of expressions come from semantics/rules.json. The program must never contain
// `assume`, `inhale`, a domain other than the unchanged text of semantics/number.vpr, a function without a
// body, or a call to the method that is checked: with any of these, Silicon can report success for a false
// contract. A method without a body stands only for a callee in `fn.callees`, which `decide` wants proved in
// the same run (M4 design "Calls").
import { readFileSync } from 'node:fs';
import { MAX_FILE_BYTES } from '../evidence/bundle.ts';
import type { SourcePosition, ViperPosition } from '../evidence/receipt.ts';
import type { ModelParameter } from '../evidence/model.ts';
import type { Effect, Expression, FunctionIr, Statement, Type, ValueType, Variable } from '../lower/ir.ts';
import { loopLines, type Loop, type LoopLine } from '../lower/loops.ts';
import { ruleFor, type Rule } from '../lower/lower.ts';
import { inTemporaries, throws } from '../lower/temporaries.ts';
import { SEMANTICS_FILES, type Mapped, type Origin, type Reason } from './map.ts';
import { numberBits } from '../values.ts';
import { listObligations, type Listed, type Site } from './obligations.ts';

export interface Program extends Mapped {
  // A callee's header also says which callee it is.
  headers: { name: string; line: number; callee?: number }[];
  /** Every method and function in the program. */
  members: string[];
}

// The text of a program can be as large as a file of a bundle, which holds it. It is ASCII: one byte a unit.
export const MAX_PROGRAM_LENGTH = MAX_FILE_BYTES;

// M4 design "Limits of one target".
const MAX_OBLIGATIONS = 100_000;
const MAX_LOOP_RECORDS = 256;

/** The program of a target would be too long (design "Limits of one target"). */
export class ProgramLimitError extends Error {
  override readonly name = 'ProgramLimitError';

  constructor(limit: number, message = `the Viper program would be longer than ${limit} bytes`) {
    super(message);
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

// "the root of `effect` is none of `others`", in front of a line that holds only then.
function unlessSame(fn: FunctionIr, effect: Effect, others: Effect[]): string {
  const root = viperName(fn.parameters[effect.parameter]!);
  return others.length === 0 ? ''
    : `(${others.map(({ parameter }) => `${root} != ${viperName(fn.parameters[parameter]!)}`).join(' && ')}) ==> `;
}

// The permission of each effect. Two parameters can be one object, so every root but the first has its
// permission only when it is none of the earlier ones: one full permission for each real location. One at a
// time, so that the writer counts each before the next is built.
function* permissions(out: Writer): Generator<{ effect: Effect; text: string }> {
  for (const effects of layout(out.fn).byField.values()) {
    for (const [i, effect] of effects.entries()) {
      yield { effect, text: `${unlessSame(out.fn, effect, effects.slice(0, i))}acc(${out.cell(effect)})` };
    }
  }
}

// A `requires` clause of a callee at a call: each parameter is its argument, which is a variable or a literal.
function withArguments(e: Expression, args: Expression[]): Expression {
  const put = (operand: Expression) => withArguments(operand, args);
  const argument = (variable: Variable) => {
    const found = variable.kind === 'parameter' ? args[variable.index] : undefined;
    if (!found) throw new TypeError(`${variable.name} is not a parameter of the callee`);
    return found;
  };
  switch (e.kind) {
    case 'literal': return e;
    case 'variable': return argument(e.variable);
    case 'unary': return { ...e, operand: put(e.operand) };
    case 'binary': return { ...e, left: put(e.left), right: put(e.right) };
    case 'conditional':
      return { ...e, condition: put(e.condition), whenTrue: put(e.whenTrue), whenFalse: put(e.whenFalse) };
    case 'field': {
      const object = argument(e.object);
      if (object.kind !== 'variable') throw new TypeError('a record argument that is not a variable');
      return { ...e, object: object.variable };
    }
    case 'allocate':
    case 'call': throw new TypeError(`${e.kind} in a clause`);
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
  /** The function whose text is written: the target, or the callee whose header is written. */
  fn: FunctionIr;
  private readonly fields: string;
  // The fields of the program are those of the target, also in the header of a callee.
  private readonly target: FunctionIr;
  // While true, what is written has no obligation: a callee's header, and the text of its clause at a call.
  private silent = false;

  private readonly limit: number;
  // From which offset of the method's text each origin holds, in the order of the offsets.
  private readonly origins: { at: number; origin: Origin }[] = [];
  // The callees, with the offset of each one's header.
  private readonly headers: { name: string; at: number; callee: number }[] = [];
  // Where each clause of the contract is written, and the first call of each callee.
  readonly clauses: Mark[] = [];
  readonly firstCalls = new Map<number, SourcePosition>();

  constructor(fn: FunctionIr, limit: number) {
    this.limit = limit;
    this.fn = fn;
    this.target = fn;
    this.fields = fn.fields.map(({ name, type }) => `field ${this.fieldName(name)}: ${this.type(type)}\n`).join('');
  }

  // What is written from here on is there for this reason.
  from(span: Origin['span'], reason: Reason, origin: Origin['origin'] = 'generated', clauseId?: string): void {
    this.origins.push({ at: this.text.length, origin: { span, reason, origin, ...(clauseId !== undefined && { clauseId }) } });
  }

  // A clause of the contract, written from `start` on: it has to be well-defined by itself.
  clause({ id, span }: { id: string; span: SourcePosition }, start: number): void {
    if (!this.silent) this.clauses.push({ kind: 'well_formed', clauseId: id, sourceSpan: span, start, end: this.text.length });
  }

  fieldName(name: string): string {
    const index = layout(this.target).index.get(name);
    if (index === undefined) throw new TypeError(`the program has no field ${name}`);
    return `f${index}_${plain(name)}`;
  }

  // The object of a parameter and one of its fields, as the program names them.
  cell({ parameter, field }: Effect): string {
    return `${viperName(this.fn.parameters[parameter]!)}.${this.fieldName(field)}`;
  }

  record(mark: Mark): void {
    if (this.silent) return;
    if (this.marks.length >= MAX_OBLIGATIONS) {
      throw new ProgramLimitError(MAX_OBLIGATIONS, `the target would have more than ${MAX_OBLIGATIONS} obligations`);
    }
    this.marks.push(mark);
  }

  private quietly<T>(write: () => T): T {
    const before = this.silent;
    this.silent = true;
    const result = write();
    this.silent = before;
    return result;
  }

  // Writes the header of a callee: its own lines, with the names of the fields of this program.
  private borrow(callee: FunctionIr, write: () => void): void {
    this.fn = callee;
    this.quietly(write);
    this.fn = this.target;
  }

  callees(): void {
    for (const [index, { fn }] of this.target.callees.entries()) {
      this.borrow(fn, () => {
        this.headers.push({ name: `m${index}_${plain(fn.name)}`, at: this.text.length, callee: index });
        signature(this, `m${index}_${plain(fn.name)}`);
        this.write('\n');
      });
    }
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
    if (e.kind === 'call') throw new TypeError('a call is not the whole value of a temporary');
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
    const [object, name] = operandsOf(e, this.fieldName(e.field)) as [Expression, string];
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

  // What allows an access to `object.field`: the object is one of the roots that allow it, or it is none of the
  // record parameters, which means that this method made it.
  accessCondition(object: Variable, field: string, access: 'read' | 'write'): { roots: string[]; made: string } {
    const name = viperName(object);
    const roots = layout(this.fn).byField.get(field)!
      .filter((effect) => access === 'read' || effect.mode === 'write')
      .map(({ parameter }) => `${name} == ${viperName(this.fn.parameters[parameter]!)}`);
    const parameters = layout(this.fn).records.map((parameter) => `${name} != ${viperName(parameter)}`);
    return { roots, made: parameters.length === 0 ? 'true' : parameters.join(' && ') };
  }

  // The check of an access, directly before it, and of an effect of a callee before its call.
  check(
    object: Variable, field: string, access: 'read' | 'write', obligation: Omit<Site, 'silverSpan'>, indent: string,
  ): void {
    const { roots, made } = this.accessCondition(object, field, access);
    const none = made === 'true' ? made : `(${made})`;
    const condition = [...roots, none].join(' || ');
    this.write('assert (');
    const start = this.text.length;
    this.write(condition);
    // Silicon leaves out all brackets around the whole condition, which it has when there is no root.
    const inner = roots.length === 0 && made !== 'true' ? 1 : 0;
    this.record({ ...obligation, start: start + inner, end: this.text.length - inner });
    this.write(`)\n${indent}`);
  }

  /**
   * A call: the effects and then the `requires` clauses of the callee are checked for the arguments, and then
   * the method without a body is called (M4 design "The Viper form").
   */
  call(target: Variable, { callee: index, arguments: args, span }: Extract<Expression, { kind: 'call' }>, indent: string): void {
    const { fn: callee } = this.fn.callees[index]!;
    if (!this.firstCalls.has(index)) this.firstCalls.set(index, span);
    for (const effect of callee.effects) {
      this.from(span, 'call-check');
      const argument = args[effect.parameter]!;
      if (argument.kind !== 'variable') throw new TypeError('a record argument that is not a variable');
      this.check(argument.variable, effect.field, effect.mode,
        { kind: 'call_effect', callee: { index, id: effect.id }, sourceSpan: argument.span }, indent);
    }
    for (const clause of callee.requires) {
      const put = withArguments(clause.expression, args);
      this.from(span, 'call-check');
      this.write('assert ');
      // A division in it has no obligation: the callee is proved, so its clauses are defined where they hold.
      const start = this.quietly(() => this.expression(put, clause.id));
      this.mark({ kind: 'call_requires', callee: { index, id: clause.id }, sourceSpan: span }, start, put);
      this.write(`\n${indent}`);
    }
    this.from(span, 'assignment', 'source');
    const start = this.text.length;
    this.write(`${viperName(target)} := m${index}_${plain(callee.name)}(`);
    for (const [i, argument] of args.entries()) {
      if (i > 0) this.write(', ');
      this.expression(argument);
    }
    this.write(')');
    this.record({ kind: 'call_transfer', callee: { index }, sourceSpan: span, start, end: this.text.length });
  }

  // `invariant` with its line, which has one obligation for the start of the loop and one for each round.
  private line(
    kind: 'loop_permission' | 'loop_frame', sourceSpan: Site['sourceSpan'], text: string, inner: number, indent: string,
  ): void {
    this.from(sourceSpan, 'loop-line');
    this.write(`\n${indent}  invariant `);
    const start = this.text.length + inner;
    this.write(text);
    const end = this.text.length - inner;
    this.record({ kind: `${kind}_entry`, sourceSpan, start, end });
    this.record({ kind: `${kind}_kept`, sourceSpan, start, end });
  }

  private automatic(line: LoopLine, { index, span }: Loop, indent: string): void {
    const name = viperName(line.variable);
    if (line.kind === 'fresh') {
      // Not a conjunction: Silicon would give an error at one of its parts, which is no obligation.
      const same = line.parameters.map((parameter) => `${name} == ${viperName(parameter)}`).join(' || ');
      this.line('loop_frame', span, `!(${same})`, 0, indent);
      return;
    }
    if (line.kind === 'reference') {
      this.line('loop_frame', span, `(${name} != null)`, 1, indent);
      return;
    }
    if (line.kind === 'read') {
      const { roots, made } = this.accessCondition(line.variable, line.field, 'read');
      const condition = roots.length === 0 ? made : [...roots, `(${made})`].join(' || ');
      this.line('loop_frame', span, `(${condition})`, 1, indent);
      return;
    }
    const cell = `${name}.${this.fieldName(line.field)}`;
    const unless = line.unless.length === 0 ? ''
      : `(${line.unless.map((other) => `${name} != ${viperName(other)}`).join(' && ')}) ==> `;
    if (line.kind === 'permission') this.line('loop_permission', span, `${unless}acc(${cell})`, 0, indent);
    // Viper's `==` also for numbers, as for a frame of the whole method.
    else this.line('loop_frame', span, `${unless}(${cell} == old[l_loop${index}](${cell}))`, unless === '' ? 1 : 0, indent);
  }

  // `while (true)`, which the condition leaves with a `goto` (M4 design "Loops").
  loop(loop: Loop, indent: string): void {
    if (loop.scope.length > MAX_LOOP_RECORDS) {
      throw new ProgramLimitError(MAX_LOOP_RECORDS, `a loop has more than ${MAX_LOOP_RECORDS} record variables in scope`);
    }
    const inner = `${indent}  `;
    this.from(loop.span, 'loop-structure');
    this.write(`label l_loop${loop.index}\n${indent}while (true)`);
    for (const line of loopLines(this.fn, loop)) this.automatic(line, loop, indent);
    for (const clause of loop.invariants) {
      this.from(clause.span, 'invariant', 'contract', clause.id);
      this.write(`\n${inner}invariant `);
      const at = this.text.length;
      const start = this.expression(clause.expression, clause.id);
      const found = { clauseId: clause.id, sourceSpan: clause.span };
      this.mark({ kind: 'invariant_entry', ...found }, start, clause.expression);
      this.mark({ kind: 'invariant_kept', ...found }, start, clause.expression);
      this.clause(clause, at);
    }
    this.from(loop.span, 'loop-structure');
    this.write(`\n${indent}{\n`);
    this.statements(loop.test, inner);
    this.from(loop.condition.span, 'loop-structure', 'source');
    this.write(`${inner}if (!`);
    this.expression(loop.condition);
    this.write(`) {\n${inner}  goto l_exit${loop.index}\n${inner}}\n`);
    this.statements(loop.body, inner);
    this.statements(loop.update, inner);
    this.from(loop.span, 'loop-structure');
    this.write(`${indent}}\n${indent}label l_exit${loop.index}`);
  }

  allocate(target: Variable, { fields }: Extract<Expression, { kind: 'allocate' }>, indent: string): void {
    const name = viperName(target);
    const set = new Set(fields.map((field) => field.name));
    const modeled = this.fn.fields.filter((field) => set.has(field.name));
    this.write(`${name} := ${newRef(modeled.map((field) => this.fieldName(field.name)))}`);
    // The writes that fill a new object have no check.
    for (const field of fields) {
      this.write(`\n${indent}${name}.${this.fieldName(field.name)} := `);
      this.expression(field.value);
    }
  }

  // Marks from where Silicon says that `e` starts to the end of the text written last, without the
  // bracket of `e`'s form. The form tells whether there is one: reading the text back would copy it.
  mark(found: Omit<Site, 'silverSpan'>, start: number, e: Expression): void {
    const form = e.kind === 'variable' || e.kind === 'allocate' || e.kind === 'call' ? '' : ruleOf(e).viper!;
    const inner = form.startsWith('(') && form.endsWith(')') ? 1 : 0;
    this.record({ ...found, start, end: this.text.length - inner });
  }

  // The reason of the last line of an assignment.
  private assigned(variable: Variable, value: Expression, span: Origin['span']): void {
    if (variable.kind === 'temporary') this.from(span, 'temporary');
    else if (variable.kind === 'copy' && value.kind === 'variable' && value.variable.kind === 'parameter') {
      this.from(span, 'parameter-copy');
    } else this.from(span, 'assignment', 'source');
  }

  statements(list: Statement[], indent: string): void {
    for (const s of list) {
      // Behind a check, the assignment or write has its own origin.
      const access = s.kind === 'write' || (s.kind === 'assign' && s.value.kind === 'field');
      if (access) this.from(s.span, 'access-check');
      else if (s.kind === 'assign') this.assigned(s.variable, s.value, s.span);
      else if (s.kind === 'return') this.from(s.span, 'return', 'source');
      else if (s.kind === 'if') this.from(s.span, 'branch', 'source');
      this.write(indent);
      if (s.kind === 'write') {
        this.check(s.object, s.field, 'write', { kind: 'write_effect', sourceSpan: s.targetSpan }, indent);
        this.from(s.span, 'assignment', 'source');
        this.write(`${viperName(s.object)}.${this.fieldName(s.field)} := `);
        this.expression(s.value);
      } else if (s.kind === 'assign') {
        if (s.value.kind === 'allocate') this.allocate(s.variable, s.value, indent);
        else if (s.value.kind === 'call') this.call(s.variable, s.value, indent);
        else if (s.value.kind === 'field') {
          this.check(s.value.object, s.value.field, 'read', { kind: 'read_effect', sourceSpan: s.value.span }, indent);
          this.assigned(s.variable, s.value, s.span);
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
      } else if (s.kind === 'loop') {
        this.loop(s, indent);
      } else if (s.kind === 'evaluate') {
        throw new TypeError('a dropped call is in no temporary');
      } else {
        this.write('if (');
        this.expression(s.condition);
        this.write(') {\n');
        // Silicon with --moreJoins=2 ends in an AssertionError on an empty then-branch behind a
        // negated condition, so such a branch gets a statement that changes nothing.
        if (s.thenBody.length === 0) {
          this.from(s.span, 'block');
          this.write(`${indent}  r_result := r_result\n`);
        }
        this.statements(s.thenBody, `${indent}  `);
        if (s.elseBody.length > 0) {
          this.from(s.span, 'block');
          this.write(`${indent}} else {\n`);
          this.statements(s.elseBody, `${indent}  `);
        }
        this.from(s.span, 'block');
        this.write(`${indent}}`);
      }
      this.write('\n');
    }
  }

  // The entry values, which exist only for a counterexample: Silicon lists no contents of fields.
  private entryValues() {
    return layout(this.fn).effects.map((effect) => {
      const field = fieldIndex(this.fn, effect.field);
      return { name: entryName(effect.parameter, field), type: this.fn.fields[field]!.type, cell: this.cell(effect), span: effect.span };
    });
  }

  declareEntries(indent: string): void {
    for (const { name, type, span } of this.entryValues()) {
      this.from(span, 'declaration');
      this.write(`${indent}var ${name}: ${this.type(type)}\n`);
    }
  }

  assignEntries(indent: string): void {
    for (const { name, cell, span } of this.entryValues()) {
      this.from(span, 'entry-value');
      this.write(`${indent}${name} := ${cell}\n`);
    }
  }

  // The prelude, the helpers and the fields in front of the method, the helpers in the order of their file.
  program(method: string): Program & { offset: number } {
    const used = [...HELPERS].filter(([name]) => this.helpers.has(name));
    const prefix = (this.usesNumber ? `${PRELUDE}\n` : '') + used.map(([, text]) => `${text}\n`).join('') + this.fields;
    const members = [...used.map(([name]) => name), method];
    if (prefix.length + this.text.length > this.limit) throw new ProgramLimitError(this.limit);

    const lines: (Origin | undefined)[] = [];
    const headers: { name: string; line: number; callee?: number }[] = [];
    // A block of semantics/ keeps its text: its node stands on the empty line behind it.
    const block = (text: string, file: string) => {
      const count = text.split('\n').length - 1;
      for (let i = 0; i < count; i++) lines.push(undefined);
      const span = { file, startByte: 0, endByte: Buffer.byteLength(text), startUtf16: 0, endUtf16: text.length };
      lines.push({ span, origin: 'generated', reason: 'prelude' });
    };
    if (this.usesNumber) block(PRELUDE, SEMANTICS_FILES[1]);
    for (const [name, text] of used) {
      headers.push({ name, line: lines.length + 1 });
      block(text, SEMANTICS_FILES[0]);
    }
    for (const _ of this.target.fields) lines.push({ span: this.target.span, origin: 'generated', reason: 'field-declaration' });

    // The origin of a line is the one that holds where its text begins.
    const before = lines.length;
    const starts: number[] = [];
    let segment = -1;
    for (let at = 0; at < this.text.length;) {
      const end = this.text.indexOf('\n', at);
      const next = end < 0 ? this.text.length : end + 1;
      let first = at;
      while (this.text[first] === ' ') first++;
      while (segment + 1 < this.origins.length && this.origins[segment + 1]!.at <= first) segment++;
      starts.push(at);
      lines.push(first < next - 1 || end < 0 ? this.origins[segment]?.origin : undefined);
      at = next;
    }
    // The line of an offset of the method's text. A header begins at the start of a line or behind its end.
    const lineAt = (offset: number) => {
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (starts[middle]! <= offset) low = middle;
        else high = middle - 1;
      }
      return before + low + 1;
    };
    for (const { name, at, callee } of this.headers) headers.push({ name, line: lineAt(at), callee });
    headers.push({ name: method, line: lineAt(this.text.indexOf(`method ${method}(`)) });
    // Domain functions are not members: Silicon does not report them as checked.
    return { text: prefix + this.text, members, lines, headers, offset: prefix.length };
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

const header = (out: Writer, name: string) =>
  `method ${name}(${out.fn.parameters.map((p) => out.declaration(p)).join(', ')})`;

// What the method assumes: the records, one permission for each location, then the user's preconditions.
function requires(out: Writer): void {
  for (const parameter of layout(out.fn).records) {
    out.from(out.fn.span, 'non-null');
    out.write(`\n  requires ${viperName(parameter)} != null`);
  }
  for (const { effect, text } of permissions(out)) {
    out.from(effect.span, 'permission', 'contract', effect.id);
    out.write(`\n  requires ${text}`);
  }
  for (const clause of out.fn.requires) {
    out.from(clause.span, 'requires', 'contract', clause.id);
    out.write('\n  requires ');
    const at = out.text.length;
    out.expression(clause.expression, clause.id);
    out.clause(clause, at);
  }
}

// An `ensures` line with its obligation. `inner` is the number of brackets that Silicon leaves out.
function ensures(out: Writer, kind: 'frame' | 'permission_return', effect: Effect, text: string, inner = 0): void {
  out.from(effect.span, kind === 'frame' ? 'frame' : 'permission-return', 'contract', effect.id);
  out.write('\n  ensures ');
  const start = out.text.length;
  out.write(text);
  out.record({ kind, clauseId: effect.id, sourceSpan: effect.span, start: start + inner, end: out.text.length - inner });
}

// The permissions that the caller gets back, and the fields that only readers name, which keep their values.
function returned(out: Writer): void {
  const { fn } = out;
  for (const { effect, text } of permissions(out)) ensures(out, 'permission_return', effect, text);
  const { effects, byField } = layout(fn);
  for (const effect of effects.filter(({ mode }) => mode === 'read')) {
    const writers = byField.get(effect.field)!.filter(({ mode }) => mode === 'write');
    const unless = unlessSame(fn, effect, writers);
    // Viper's `==` also for numbers: JavaScript's would miss a change from 0 to -0 and refuse a kept NaN.
    const same = `(${out.cell(effect)} == old(${out.cell(effect)}))`;
    ensures(out, 'frame', effect, unless + same, unless === '' ? 1 : 0);
  }
}

// The header of a method and its contract: of the target, and of each callee in the program of its caller.
function signature(out: Writer, name: string): void {
  out.from(out.fn.span, 'method-header', 'source');
  out.write(`${header(out, name)} returns (r_result: ${out.type(out.fn.returnType)})`);
  requires(out);
  returned(out);
  for (const clause of out.fn.ensures) {
    out.from(clause.span, 'ensures', 'contract', clause.id);
    out.write('\n  ensures ');
    const at = out.text.length;
    const start = out.expression(clause.expression, clause.id);
    out.clause(clause, at);
    out.mark({ kind: 'postcondition', clauseId: clause.id, sourceSpan: clause.span }, start, clause.expression);
  }
}

/**
 * Throws ProgramLimitError when the text would be longer than `maxBytes`. The limit stands in an object, so that
 * `functions.map(emitProgram)` cannot hand an index to it.
 */
export function emitProgram(
  fn: FunctionIr, { maxBytes = MAX_PROGRAM_LENGTH }: { maxBytes?: number } = {},
): Program & { obligations: Listed[]; added: Listed[] } {
  const out = new Writer(fn, maxBytes);
  out.callees();
  signature(out, `m_${plain(fn.name)}`);
  out.from(fn.span, 'block');
  out.write('\n{\n');
  const { temporaries, body } = inTemporaries(fn.body);
  out.declareEntries('  ');
  for (const local of [...fn.locals, ...temporaries]) {
    out.from(fn.span, local.kind === 'temporary' ? 'temporary' : 'declaration');
    out.write(`  var ${out.declaration(local)}\n`);
  }
  out.assignEntries('  ');
  out.statements(body, '  ');
  out.from(fn.span, 'block');
  out.write('  label l_end\n}\n');

  const { offset, ...program } = out.program(`m_${plain(fn.name)}`);
  const { text } = program;
  const position = positions(text);
  const sites = out.marks.map(({ start, end, ...site }) => ({ ...site, silverSpan: position(offset + start, offset + end) }));
  // What version 3 adds, listed apart: the obligations of version 2 keep their numbers.
  const lines = text.split('\n');
  const lineOf = (line: number) => {
    const content = lines[line - 1]!;
    const first = content.length - content.trimStart().length;
    return { startLine: line, startColumn: first + 1, endLine: line, endColumn: content.length + 1 };
  };
  const header = (name: string) => lineOf(program.headers.find((one) => one.name === name)!.line);
  const method = program.members.at(-1)!;
  const added: Parameters<typeof listObligations>[0] = [
    ...out.clauses.map(({ start, end, ...site }) => ({ ...site, silverSpan: position(offset + start, offset + end) })),
    { kind: 'precondition_admission', sourceSpan: fn.requires[0]?.span ?? fn.span, silverSpan: header(method) },
    ...program.members.map((name) => ({ kind: 'closure_member' as const, sourceSpan: fn.span, silverSpan: header(name) })),
    ...program.headers.flatMap(({ line, callee }) => (callee === undefined ? [] : [{
      kind: 'closure_callee' as const, callee: { index: callee }, sourceSpan: out.firstCalls.get(callee)!, silverSpan: lineOf(line),
    }])),
  ];
  return { ...program, obligations: listObligations(sites), added: listObligations(added) };
}

/** Silicon proves it exactly when no input satisfies the preconditions. */
export function emitPrecondition(fn: FunctionIr): Program {
  const out = new Writer(fn, MAX_PROGRAM_LENGTH);
  out.from(fn.span, 'method-header', 'source');
  out.write(header(out, `m_${plain(fn.name)}`));
  requires(out);
  out.from(fn.span, 'block');
  out.write('\n{\n');
  out.declareEntries('  ');
  out.assignEntries('  ');
  out.from(fn.span, 'vacuity-probe');
  out.write('  assert false\n');
  out.from(fn.span, 'block');
  out.write('}\n');
  const { offset: _, ...program } = out.program(`m_${plain(fn.name)}`);
  return program;
}
