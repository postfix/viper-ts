// Writes one Viper program for a target, and its precondition program (design "Lowering and Viper
// output"). The forms of expressions come from semantics/rules.json. The program must never contain
// `assume`, `inhale`, a domain other than the unchanged texts of the prelude files of semantics/, a function
// without a body, or a call to the method that is checked: with any of these, Silicon can report success for a
// false contract. A method without a body stands only for a callee in `fn.callees`, which `decide` wants proved
// in the same run (M4 design "Calls"). The one other exception are the fact functions of the unchanged text of
// semantics/index.vpr, with the domain and the axiom of array.vpr (M6 design "What the emitter may write").
import { readFileSync } from 'node:fs';
import { MAX_FILE_BYTES } from '../evidence/bundle.ts';
import type { SourcePosition, ViperPosition } from '../evidence/receipt.ts';
import type { ModelParameter } from '../evidence/model.ts';
import type { Clause, Effect, ElementEffect, Expression, FunctionIr, Statement, Type, ValueType, Variable } from '../lower/ir.ts';
import { comparesLengths, integralConstant, isLength, lengthConstants } from '../lower/lengths.ts';
import { indexTermsOf, quantifiersOf } from '../lower/quantifiers.ts';
import { allocatedTypes, elementTypesOf, isElementLine, loopLines, madeInMethod, type ElementLine, type Loop, type LoopLine } from '../lower/loops.ts';
import { ruleFor, type Rule } from '../lower/lower.ts';
import { countersOf, type Compared, type CounterValue, type Counters } from '../lower/counters.ts';
import { inTemporaries, throws } from '../lower/temporaries.ts';
import { SEMANTICS_FILES, type Mapped, type Origin, type Reason } from './map.ts';
import { baseOf, isArray, elementTypeOf, type ArrayKind, type ElementType, isTagged, numberBits, stringOf, type Nullish, type ScalarType } from '../values.ts';
const staticType = (type: string, nullable?: readonly Nullish[]) => (nullable ? `${type}?` : type) as ScalarType;
import { listObligations, type Listed, type QuantifiedPermissionSite, type Site } from './obligations.ts';

export interface Program extends Mapped {
  // A callee's header also says which callee it is.
  headers: { name: string; line: number; callee?: number }[];
  /** Every method and function with a body, which the runner reports as checked. */
  members: string[];
  /** Quantified requires clauses, for classifying their precondition-probe errors. */
  preconditionClauses?: { member: string; silverSpan: ViperPosition }[];
  /** Quantified invariant and call-requires sites, for narrowly classifying permission failures. */
  quantifiedPermissionSites?: QuantifiedPermissionSite[];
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
// The shifts of bigint by a count that is not a literal. A file of their own: the rules of `/` and `%` pin bigint.vpr.
const BIGINT_SHIFT = readFileSync(new URL('../../semantics/bigint-shift.vpr', import.meta.url), 'utf8');
// The domains of number. A program holds this whole text or nothing of it.
const PRELUDE = readFileSync(new URL('../../semantics/number.vpr', import.meta.url), 'utf8');
// Those of string, in the same way.
const STRING_PRELUDE = readFileSync(new URL('../../semantics/string.vpr', import.meta.url), 'utf8');
const LENGTH_PRELUDE = readFileSync(new URL('../../semantics/length.vpr', import.meta.url), 'utf8');
// ECMA-262, "The String Type": no string is longer.
const MAX_STRING_LENGTH = 2n ** 53n - 1n;
const NARROWING = readFileSync(new URL('../../semantics/tagged.vpr', import.meta.url), 'utf8');
// The domain of Math, in the same way as that of number, and behind it the functions, which are helpers.
const MATH = readFileSync(new URL('../../semantics/math.vpr', import.meta.url), 'utf8');
const MATH_PRELUDE = MATH.slice(0, MATH.indexOf('\nfunction ') + 1);
// The domains and functions of the bitwise operators on numbers, in the same way as those of Math.
const BITS = readFileSync(new URL('../../semantics/bits.vpr', import.meta.url), 'utf8');
const BITS_PRELUDE = BITS.slice(0, BITS.indexOf('\nfunction ') + 1);
// The domains of `%` on numbers and its functions. The last one, js_num_rem, has no body: it is the one function
// whose postconditions a program takes as given (design "`%`"), so its text is read by itself, apart from the
// functions that have a body.
const REMAINDER = readFileSync(new URL('../../semantics/remainder.vpr', import.meta.url), 'utf8');
const REMAINDER_PRELUDE = REMAINDER.slice(0, REMAINDER.indexOf('\nfunction ') + 1);
const AXIOM_AT = REMAINDER.indexOf('// Number::remainder.');
const POWER = readFileSync(new URL('../../semantics/power.vpr', import.meta.url), 'utf8');
// The literal exponents that have a product of their own in power.vpr.
const MAX_LITERAL_EXPONENT = 64n;
// The exact built-ins of number, in the same way.
const BUILTINS = readFileSync(new URL('../../semantics/builtins.vpr', import.meta.url), 'utf8');
const BUILTINS_PRELUDE = BUILTINS.slice(0, BUILTINS.indexOf('\nfunction ') + 1);
// Locations, lengths and the facts about array keys (M6 design "Prelude"). A program with an array holds both.
const ARRAY_PRELUDE = readFileSync(new URL('../../semantics/array.vpr', import.meta.url), 'utf8');
const INDEX_PRELUDE = readFileSync(new URL('../../semantics/index.vpr', import.meta.url), 'utf8');
const QUANTIFIER_PRELUDE = readFileSync(new URL('../../semantics/quantifier.vpr', import.meta.url), 'utf8');
// ECMA-262, "Array instances": no length is greater.
const MAX_ARRAY_LENGTH = 4294967295n;
// The reads of an element in a clause, which need the index to be inside the array.
const ELEMENT = readFileSync(new URL('../../semantics/element.vpr', import.meta.url), 'utf8');
const RECORD_ELEMENT = readFileSync(new URL('../../semantics/element-record.vpr', import.meta.url), 'utf8');
const TAGGED_ELEMENT = readFileSync(new URL('../../semantics/element-tagged.vpr', import.meta.url), 'utf8');
type SemanticsFile = (typeof SEMANTICS_FILES)[number];
interface HelperDefinition { file: SemanticsFile; text: string; startUtf16: number; startByte: number }

// One file on a line, so that a new one is one new line.
const HELPER_SOURCES: readonly [file: SemanticsFile, full: string, search?: string][] = [
  ['semantics/bigint.vpr', semantics],
  ['semantics/bigint-shift.vpr', BIGINT_SHIFT],
  ['semantics/power.vpr', POWER],
  ['semantics/tagged.vpr', NARROWING],
  ['semantics/math.vpr', MATH],
  ['semantics/bits.vpr', BITS],
  ['semantics/remainder.vpr', REMAINDER, REMAINDER.slice(0, AXIOM_AT)],
  ['semantics/builtins.vpr', BUILTINS],
  ['semantics/element.vpr', ELEMENT],
  ['semantics/element-tagged.vpr', TAGGED_ELEMENT],
  ['semantics/element-record.vpr', RECORD_ELEMENT],
  ['semantics/quantifier.vpr', QUANTIFIER_PRELUDE],
];
const HELPERS = new Map<string, HelperDefinition>();
for (const [file, full, search = full] of HELPER_SOURCES) {
  for (const found of search.matchAll(/^function (\w+)\([^]*?^}\n/gm)) {
    const startUtf16 = found.index!;
    HELPERS.set(found[1]!, { file, text: found[0], startUtf16, startByte: Buffer.byteLength(full.slice(0, startUtf16)) });
  }
}
HELPERS.set('js_num_rem', {
  file: 'semantics/remainder.vpr',
  text: REMAINDER.slice(AXIOM_AT),
  startUtf16: AXIOM_AT,
  startByte: Buffer.byteLength(REMAINDER.slice(0, AXIOM_AT)),
});

// The prefixes v, c, m_, r_ and l_ keep every name away from Viper's reserved words.
const plain = (name: string) => name.replace(/[^A-Za-z0-9_]/gu, '_');
/** The name in the program, under which Silicon also lists the value in a counterexample. */
export const viperName = ({ kind, index, name }: Variable) =>
  kind === 'result' ? 'r_result' : kind === 'temporary' ? `t${index}` : `${kind === 'copy' ? 'c' : 'v'}${index}_${plain(name)}`;
// `null` and `undefined` alone have no payload; a variable for one is an Int that nothing reads.
const TYPE_NAMES: Record<ValueType | 'nullish' | 'record', string> = {
  bigint: 'Int', boolean: 'Bool', number: 'JSNumber', string: 'JSString', nullish: 'Int', record: 'Ref',
};
// The type of the payload of a tagged type, or the type itself. An array is a reference, as a record is.
const payload = (type: Type) => (type === 'record' || isArray(type) ? 'record' : baseOf(type));
// The second Viper variable of a tagged variable: 0 for a value, else as below.
const tagName = (variable: Variable) => `${viperName(variable)}_t`;
const TAGS: Record<Nullish, number> = { null: 1, undefined: 2 };
const tagOf = (value: unknown) => String(TAGS[value === null ? 'null' : 'undefined']);

/** The name of the value at entry of a modeled field of a parameter, both by their numbers. */
export const entryName = (parameter: number, field: number) => `s${parameter}_${field}`;

// Model variables are a bounded projection. Longer arrays can still be proved, searched and replayed.
function recordSlots(fn: FunctionIr, parameter: Variable) {
  const { index } = layout(fn);
  const fields = parameter.fields ?? [];
  const count = Math.min(parameter.length ?? 8, 8, Math.floor(256 / (fields.length + 1)));
  return Array.from({ length: count }, (_, k) => {
    const reference = `e_ref${parameter.index}_${k}`;
    return {
      index: k, reference,
      fields: fields.map((name) => {
        const n = index.get(name)!;
        const { type, nullable } = fn.fields[n]!;
        return { name, type: staticType(type, nullable), entry: `${reference}_${n}` };
      }),
    };
  });
}

/** The names under which a counterexample has the arguments, and their entry values. */
export function modelParameters(fn: FunctionIr): ModelParameter[] {
  const { index, effects } = layout(fn);
  const allowed = new Set(effects.map(({ parameter, field }) => `${parameter} ${field}`));
  return fn.parameters.map((parameter): ModelParameter => {
    const name = viperName(parameter);
    if (isArray(parameter.type)) {
      const array = { name, length: lengthName(parameter.index),
        ...(parameter.length !== undefined && { tupleLength: parameter.length }) };
      if (parameter.type === 'record[]') return { ...array, type: parameter.type, slots: recordSlots(fn, parameter) };
      return { ...array, type: parameter.type };
    }
    if (parameter.type !== 'record') return { name, type: parameter.type as ScalarType };
    const fields = (parameter.fields ?? []).map((field) => {
      const n = index.get(field)!;
      // A field without an effect has no permission, so the program keeps no value of it.
      const read = allowed.has(`${parameter.index} ${field}`);
      const { type, nullable } = fn.fields[n]!;
      return { name: field, type: staticType(type, nullable), entry: read ? entryName(parameter.index, n) : null };
    });
    return { name, type: 'record', fields };
  });
}

/** The argument of js_bits64. `int2bv` would silently drop the higher bits of a greater integer. */
export function numberLiteral(bits: bigint): string {
  if (bits < 0n || bits >= 1n << 64n) throw new TypeError(`${bits} is not 64 bits`);
  return String(bits);
}

// Halved, so that the term of a literal of n units is about log n deep.
export function stringLiteral(value: string): string {
  if (value === '') return 'js_str_empty()';
  const units = (from: number, to: number): string => {
    if (to - from === 1) return `js_str_one(js_unit(${value.charCodeAt(from)}))`;
    const middle = (from + to) >> 1;
    return `js_str_cat(${units(from, middle)}, ${units(middle, to)})`;
  };
  return units(0, value.length);
}

type Field = Extract<Expression, { kind: 'field' }>;
// Every expression with a rule. An object literal and a call are no operands: they are written by their own
// statements.
type Operation = Exclude<Expression, { kind: 'variable' | 'allocate' | 'array-literal' | 'call' | 'wrap' | 'narrow' }>;

type Equality = Extract<Expression, { kind: 'binary' }>;
// `===` or `!==` on tagged values, which no rule writes: it compares the tags, and the payloads of two values.
const isTaggedEquality = (e: Expression): boolean =>
  e.kind === 'binary' && (e.operator === '===' || e.operator === '!==' || e.operator === 'Object.is') && isTagged(e.left.type);

function ruleOf(e: Operation): Rule {
  const syntax = e.kind === 'unary' || e.kind === 'binary' ? e.operator : null;
  const types: Type[] = e.kind === 'field' ? ['record']
    : (operandsOf(e, '').filter((operand) => typeof operand !== 'string') as Expression[]).map(({ type }) => type);
  // The signatures of a literal and of a field read differ only in the result.
  const found = ruleFor(syntax, types, e.kind === 'literal' || e.kind === 'field' ? e.type : undefined);
  if (!found) throw new TypeError(`no rule for ${syntax ?? e.kind} on ${types.join(' and ')}`);
  return found.rule;
}

// The integer of a literal, also with a minus before it.
function integer(e: Expression): bigint | undefined {
  if (e.kind === 'literal') return typeof e.value === 'bigint' ? e.value : undefined;
  if (e.kind !== 'unary' || e.operator !== '-') return undefined;
  const value = integer(e.operand);
  return value === undefined ? undefined : -value;
}

// A literal count up to this is written out as its power of two.
const MAX_LITERAL_COUNT = 1024n;

// What `e` is written as: the form of its rule, the function that it calls and its operands. On bigint, `&` with a
// mask and a shift by a literal count are integer arithmetic, so their forms follow the value of the literal.
function formOf(e: Operation, field = ''): { viper: string; helper: string | null; operands: (Expression | string)[] } {
  const rule = ruleOf(e);
  const written = { viper: rule.viper!, helper: rule.helper, operands: operandsOf(e, field) };
  if (e.kind !== 'binary' || e.type !== 'bigint') return written;
  if (e.operator === '**') {
    const k = integer(e.right);
    if (k === undefined || k < 0n || k > MAX_LITERAL_EXPONENT) return written;
    return { viper: `js_bigint_power_${k}({0})`, helper: `js_bigint_power_${k}`, operands: [e.left] };
  }
  if (e.operator === '&') {
    const mask = integer(e.right);
    // The front end takes `&` only with a literal mask on one side.
    const [value, of] = mask !== undefined && mask >= 0n && (mask & (mask + 1n)) === 0n ? [e.left, mask] : [e.right, integer(e.left)!];
    return { ...written, operands: [value, String(of + 1n)] };
  }
  if (e.operator !== '<<' && e.operator !== '>>') return written;
  const count = integer(e.right);
  if (count === undefined || count > MAX_LITERAL_COUNT || count < -MAX_LITERAL_COUNT) return written;
  const by = e.operator === '<<' ? count : -count;
  return { viper: by >= 0n ? '({0} * {1})' : '({0} \\ {1})', helper: null, operands: [e.left, String(1n << (by >= 0n ? by : -by))] };
}

// `field` is the Viper name of the field of a field read.
function operandsOf(e: Operation, field: string): (Expression | string)[] {
  switch (e.kind) {
    // Step 3 of the quantifier design lowers it; its gate is closed.
    case 'quantifier': throw new TypeError('a quantifier is not lowered to Viper');
    case 'literal': return [e.value === null || e.value === undefined ? tagOf(e.value)
      : typeof e.value === 'number' ? numberLiteral(numberBits(e.value))
      : typeof e.value === 'string' ? stringLiteral(e.value) : String(e.value)];
    case 'unary':
    case 'length':
    case 'array-length': return [e.operand];
    case 'element': return [e.array, e.index];
    case 'element-field': return [e.object, field];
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

const recordSetForm = new WeakMap<FunctionIr, boolean>();

export function usesRecordSets(fn: FunctionIr): boolean {
  let set = recordSetForm.get(fn);
  if (set === undefined) {
    set = [...fn.parameters, ...fn.locals].some(({ type }) => type === 'record[]') ||
      fn.callees.some(({ fn: callee }) => usesRecordSets(callee));
    recordSetForm.set(fn, set);
  }
  return set;
}

const recordObjects = (field: string) => `js_objs_${field}`;
const grownRecords = (field: string) => `js_grown_${field}`;
const readableRecords = (field: string) => `js_readable_${field}`;
const allocationRecords = 'js_new_records';
const entryRecords = 'js_recs';
const recordElement = (array: string, index: string) => `js_slot(${array}, ${index}).js_el_record`;
const recordArrayDomain = (array: string, condition: (object: string) => string) =>
  `forall k: Int :: {js_slot(${array}, k)} 0 <= k && k < js_length(${array}) ==> ${condition(recordElement(array, 'k'))}`;
const recordArrayMembership = (array: string, set: string) =>
  recordArrayDomain(array, (object) => `${object} in ${set}`);
const nonNullElements = (array: string) =>
  recordArrayDomain(array, (object) => `${object} != null`);

const fieldIndex = (fn: FunctionIr, name: string) => layout(fn).index.get(name)!;

// "the root of `effect` is none of `others`", in front of a line that holds only then.
function unlessSame(fn: FunctionIr, effect: Effect, others: Effect[]): string {
  const root = viperName(fn.parameters[effect.parameter]!);
  return others.length === 0 ? ''
    : `(${others.map(({ parameter }) => `${root} != ${viperName(fn.parameters[parameter]!)}`).join(' && ')}) ==> `;
}

// The elements of all arrays of one type of value are in one field, and one set holds their locations (M6 design
// "Permissions", D2).
// The length of an array parameter, which exists only for a counterexample: Silicon lists no domain functions.
const lengthName = (parameter: number) => `e_len${parameter}`;

type Element = Extract<Expression, { kind: 'element' }>;
type ElementField = Extract<Expression, { kind: 'element-field' }>;

// The index of an element as the source gives it: undefined for one that is not a constant, null for a constant
// that is no index of an array.
function constantIndex(index: Expression): bigint | null | undefined {
  const found = index.type === 'number' ? integralConstant(index) : undefined;
  if (found === undefined) return index.kind === 'literal' ? null : undefined;
  return found >= 0n && found <= MAX_ARRAY_LENGTH ? found : null;
}

// The elements that an expression reads, those inside an index before those that hold them.
function elementsOf(e: unknown): Element[] {
  if (typeof e !== 'object' || e === null) return [];
  const inner = Object.values(e).flatMap(elementsOf);
  return (e as { kind?: unknown }).kind === 'element' ? [...inner, e as Element] : inner;
}

// Whether an expression has a value in every state.
function total(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return true;
  const { kind } = e as { kind?: unknown };
  if (kind === 'element' || kind === 'narrow' || (kind === 'binary' && throws(e as Expression))) return false;
  return Object.values(e).every(total);
}

const elementKey = (type: ElementType) => type.replace('?', '_tagged');
const elementField = (type: ElementType) => `js_el_${elementKey(type)}`;
const elementTag = (type: ElementType) => type !== 'record' && isTagged(type) ? `js_el_tag_${baseOf(type)}` : undefined;
const elementFields = (type: ElementType): string[] => {
  const tag = elementTag(type);
  return tag ? [elementField(type), tag] : [elementField(type)];
};
const locations = (type: ElementType) => `js_locs_${elementKey(type)}`;
// The same set in a method that allocates arrays of the type, which grows; and the set as it was before a loop.
const grownSet = (type: ElementType) => `js_set_${elementKey(type)}`;
const setBefore = (loop: number, type: ElementType) => `js_old${loop}_${elementKey(type)}`;

// That the location `l` is no element of the array. A test of `js_slot_a(l)` alone would say nothing about a
// location of the entry whose array Silicon cannot tell from a new one; that it is no element of the new one
// follows from the permissions.
const noElementOf = (array: string) =>
  ` && !(l == js_slot(${array}, js_slot_k(l)) && 0 <= js_slot_k(l) && js_slot_k(l) < js_length(${array}))`;

/** What a method keeps of the locations that it was given: all but the elements of the arrays that it writes. */
function keptSinceEntry(fn: FunctionIr, type: ElementType, field: string): string {
  const written = (fn.elementEffects ?? []).filter(({ parameter, mode }) =>
    mode === 'write' && arraysOf(fn, type).includes(fn.parameters[parameter]!));
  const unless = written.map(({ parameter }) => noElementOf(viperName(fn.parameters[parameter]!))).join('');
  return `forall l: Ref :: {l.${field}} l in ${locations(type)}${unless} ==> l.${field} == old(l.${field})`;
}

/** The method without a body that gives a new array its length and one permission for each element. */
export const initialiser = (type: ElementType, length: number) => `method js_init_array_${elementKey(type)}_${length}(c: Ref)\n`
  + `  ensures js_length(c) == ${length}\n`
  + Array.from({ length }, (_, k) => elementFields(type).map((field) => `  ensures acc(js_slot(c, ${k}).${field})\n`).join('')).join('');
const typeOfElements = (array: Type) => elementTypeOf(array as ArrayKind);
const everyLocation = (type: ElementType, set = locations(type)) => elementFields(type).map((field) =>
  `forall l: Ref :: {l.${field}} l in ${set} ==> acc(l.${field})`);

// The array parameters with elements of the type.
const arraysOf = (fn: FunctionIr, type: ElementType) =>
  fn.parameters.filter((parameter) => isArray(parameter.type) && typeOfElements(parameter.type) === type);

// The name of the field that holds the tag of the field `name`, of a field that can be `null` or `undefined`.
const tagField = (name: string) => name.replace('_', 't_');

// The permissions of each effect, of a nullable field one for its tag and then one for its payload. Two parameters can be one object, so every root but the first has its
// permission only when it is none of the earlier ones: one full permission for each real location. One at a
// time, so that the writer counts each before the next is built.
function* permissions(out: Writer): Generator<{ effect: Effect; text: string; tag: boolean }> {
  for (const effects of layout(out.fn).byField.values()) {
    for (const [i, effect] of effects.entries()) {
      const unless = unlessSame(out.fn, effect, effects.slice(0, i));
      const tag = out.tagCell(effect);
      if (tag !== undefined) yield { effect, text: `${unless}acc(${tag})`, tag: true };
      yield { effect, text: `${unless}acc(${out.cell(effect)})`, tag: false };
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
    case 'variable': return e.variable.kind === 'bound' ? e : argument(e.variable);
    case 'quantifier': return {
      ...e,
      ranges: e.ranges.map(({ variable, start, end }) => ({ variable, start: put(start), end: put(end) })),
      body: put(e.body),
    };
    case 'unary':
    case 'wrap':
    case 'length':
    case 'array-length':
    case 'narrow': return { ...e, operand: put(e.operand) };
    case 'element': return { ...e, array: put(e.array), index: put(e.index) };
    case 'element-field': return { ...e, object: { ...e.object, array: put(e.object.array), index: put(e.object.index) } };
    case 'binary': return { ...e, left: put(e.left), right: put(e.right) };
    case 'conditional':
      return { ...e, condition: put(e.condition), whenTrue: put(e.whenTrue), whenFalse: put(e.whenFalse) };
    case 'field': {
      const object = argument(e.object);
      if (object.kind !== 'variable') throw new TypeError('a record argument that is not a variable');
      return { ...e, object: object.variable };
    }
    case 'allocate':
    case 'array-literal':
    case 'call': throw new TypeError(`${e.kind} in a clause`);
  }
}

// The direct tagged/record elements and element-fields of operands (never hoisting out of conditionals).
function directSlotOperands(operands: readonly Expression[]): { elements: Element[]; fields: ElementField[] } {
  const elements = [...new Set(operands.flatMap((e) =>
    e.kind === 'element-field' ? [e.object]
      : e.kind === 'element' && (isTagged(e.type) || e.type === 'record') ? [e] : []))];
  const fields = [...new Set(operands.filter((e): e is ElementField => e.kind === 'element-field'))];
  return { elements, fields };
}

function hasConditionalSlot(e: Expression): boolean {
  if (e.kind !== 'conditional') return false;
  const check = (arm: Expression): boolean =>
    arm.kind === 'conditional' ? check(arm.whenTrue) || check(arm.whenFalse)
      : directSlotOperands([arm]).elements.length > 0;
  return check(e.whenTrue) || check(e.whenFalse);
}

// The one place that makes a new object. Every other value of type Ref is a parameter or a copy of one:
// the check of an access relies on it (design "Permissions and checks").
const newRef = (fields: string[]) => `new(${fields.join(', ')})`;

// Silver's parser starts these where their left operand starts, without the brackets in front of it.
// Every other form starts where its own text starts, brackets of its first operand included.
const STARTS_AT_LEFT_OPERAND = new Set(['<', '<=', '>', '>=', '+', '-', '*', '\\', '%']);

// A part of the text that an obligation points at, in UTF-16 units from the start of the method.
type Mark = Omit<Site, 'silverSpan'> & { start: number; end: number };

class Writer {
  text = '';
  marks: Mark[] = [];
  helpers = new Set<string>();
  // Set while writing, never found by reading the text: a name can hold any of the prelude's words.
  usesNumber = false;
  usesString = false;
  usesLength = false;
  usesMath = false;
  usesBits = false;
  usesRemainder = false;
  usesBuiltins = false;
  usesArrays = false;
  /** Of a function with arrays, whose counters can be indexes. */
  counters: Counters | undefined;
  /** The function whose text is written: the target, or the callee whose header is written. */
  fn: FunctionIr;
  private readonly fields: string;
  private readonly boundNames = new Map<Variable, string>();
  private readonly boundSlots = new Map<Element, string>();
  private readonly boundRecords = new Map<ElementField, string>();
  private inBodyContract = false;
  private nextCheckedSlot = 0;
  private nextRecordCallCheck = 0;
  private quantifierDepth = 0;
  // The fields of the program are those of the target, also in the header of a callee.
  private readonly target: FunctionIr;
  get recordSets(): boolean { return usesRecordSets(this.target); }
  // While true, what is written has no obligation: a callee's header, and the text of its clause at a call.
  private silent = false;

  // The element types of which the method that is proved makes arrays, and the initialisers that it calls.
  grown: ReadonlySet<ElementType> = new Set();
  private readonly initialisers = new Set<string>();

  private readonly limit: number;
  // From which offset of the method's text each origin holds, in the order of the offsets.
  private readonly origins: { at: number; origin: Origin }[] = [];
  // The callees, with the offset of each one's header.
  private readonly headers: { name: string; at: number; callee: number }[] = [];
  // Where each clause of the contract is written, and the first call of each callee.
  readonly clauses: Mark[] = [];
  readonly quantifiedPermissionMarks: { kind: QuantifiedPermissionSite['kind']; start: number; end: number }[] = [];
  readonly firstCalls = new Map<number, SourcePosition>();

  constructor(fn: FunctionIr, limit: number) {
    this.limit = limit;
    this.fn = fn;
    this.target = fn;
    this.fields = fn.fields.map(({ name, type, nullable }) => (nullable ? `field ${tagField(this.fieldName(name))}: Int\n` : '')
      + `field ${this.fieldName(name)}: ${this.type(type)}\n`).join('')
      + elementTypesOf(fn).map((type) => {
        const tag = elementTag(type);
        return (tag ? `field ${tag}: Int\n` : '') + `field ${elementField(type)}: ${this.type(type)}\n`;
      }).join('');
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

  // The tag of the field of an effect, when that field can be `null` or `undefined`.
  tagCell({ parameter, field }: Effect): string | undefined {
    if (!this.nullableField(field)) return undefined;
    return `${viperName(this.fn.parameters[parameter]!)}.${tagField(this.fieldName(field))}`;
  }

  // The names of the fields that hold the field `name`: of a nullable one, the tag and then the payload.
  parts(name: string): string[] {
    const payload = this.fieldName(name);
    return this.nullableField(name) ? [tagField(payload), payload] : [payload];
  }

  private nullableField(name: string): boolean {
    return this.target.fields.some((field) => field.name === name && field.nullable);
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

  // The Viper type of a variable, of a tagged one that of its payload.
  type(type: Type): string {
    const base = payload(type);
    this.usesNumber ||= base === 'number';
    this.usesString ||= base === 'string';
    this.usesArrays ||= isArray(type);
    return TYPE_NAMES[base];
  }

  // That a value is one of a declared domain: a string of a literal union, or for a tagged value, `tag`, also
  // one of its `nullable`. A disjunction, so that it is one obligation.
  domain(value: string, literals?: readonly string[], nullable?: readonly Nullish[], tag?: string): string {
    this.usesString ||= literals !== undefined;
    const isOne = (literals ?? []).map((literal) => `${value} == ${stringLiteral(stringOf(literal))}`);
    if (tag === undefined) return `(${isOne.join(' || ')})`;
    const isValue = literals ? isOne.map((one) => `(${tag} == 0 && ${one})`) : [`${tag} == 0`];
    return `(${[...isValue, ...(nullable ?? []).map((nullish) => `${tag} == ${TAGS[nullish]}`)].join(' || ')})`;
  }

  // The domain of a variable.
  domainOf(variable: Variable): string {
    const tag = isTagged(variable.type) ? tagName(variable) : undefined;
    return this.domain(viperName(variable), variable.literals, variable.nullable, tag);
  }

  // The literal domain holds of every index inside the array.
  elementDomainOf(variable: Variable, array = viperName(variable)): string {
    const slot = `js_slot(${array}, k)`;
    const type = typeOfElements(variable.type);
    const cell = `${slot}.${elementField(type)}`;
    const tag = elementTag(type);
    const condition = this.domain(cell, variable.literals, variable.nullable, tag && `${slot}.${tag}`);
    return `(forall k: Int :: {${slot}} 0 <= k && k < js_length(${array}) ==> ${condition})`;
  }

  // The names of the Viper variables of a variable: of a tagged one, the tag and then the payload.
  names(variable: Variable): string[] {
    return isTagged(variable.type) ? [tagName(variable), viperName(variable)] : [viperName(variable)];
  }

  declarations(variable: Variable): string[] {
    const own = `${viperName(variable)}: ${this.type(variable.type)}`;
    return isTagged(variable.type) ? [`${tagName(variable)}: Int`, own] : [own];
  }

  // Any payload of this type, where a tagged value needs one and has none.
  private anyValue(type: Type): string {
    switch (this.type(type)) {
      case 'Bool': return 'false';
      case 'JSNumber': return ruleFor(null, [], 'number')!.rule.viper!.replace('{0}', numberLiteral(0n));
      case 'JSString': return stringLiteral('');
      default: return '0';
    }
  }

  // Writes the tag or the payload of a tagged value of the type `type`.
  part(e: Expression, tag: boolean, type: Type, clauseId?: string): void {
    if (e.kind === 'variable') this.write(tag ? tagName(e.variable) : viperName(e.variable));
    else if (e.kind === 'literal') this.write(tag ? tagOf(e.value) : this.anyValue(type));
    else if (e.kind === 'wrap') {
      if (tag) this.write('0');
      else this.expression(e.operand, clauseId);
    } else if (e.kind === 'conditional') {
      this.write('(');
      this.expression(e.condition, clauseId);
      this.write(' ? ');
      this.part(e.whenTrue, tag, type, clauseId);
      this.write(' : ');
      this.part(e.whenFalse, tag, type, clauseId);
      this.write(')');
    } else if (e.kind === 'field') {
      // In the body a field is read only by its own assignment, behind its check.
      if (clauseId === undefined) throw new TypeError('a field read without a check');
      this.field(e, tag);
    } else if (e.kind === 'element-field') {
      this.clauseElementField(e, clauseId, tag);
    } else if (e.kind === 'element') {
      const slot = this.boundSlots.get(e);
      if (slot === undefined) throw new TypeError('a tagged element has no checked slot');
      if (e.state === 'entry') this.write('old(');
      this.write(`${slot}.${tag ? elementTag(e.type) : elementField(e.type)}`);
      if (e.state === 'entry') this.write(')');
    } else throw new TypeError(`${e.kind} is no tagged value`);
  }

  // A comparison of lengths on the integers, without the conversion to numbers.
  private lengthComparison({ operator, left, right }: Equality, clauseId?: string): number {
    this.write('(');
    const start = this.text.length;
    for (const [i, side] of [left, right].entries()) {
      if (i === 1) this.write(` ${operator === '===' ? '==' : operator === '!==' ? '!=' : operator} `);
      if (isLength(side)) {
        this.write(side.kind === 'length' ? 'js_str_len(' : 'js_length(');
        this.expression(side.operand, clauseId);
        this.write(')');
      } else {
        const found = integralConstant(side)!;
        this.write(found < 0n ? `(${found})` : String(found));
      }
    }
    this.write(')');
    // A negative constant on the left has brackets of its own, which such an operator leaves out.
    const negative = (integralConstant(left) ?? 0n) < 0n;
    return negative && STARTS_AT_LEFT_OPERAND.has(operator) ? start + 1 : start;
  }

  // Bind a direct tagged element once so that both of its fields use the same checked location.
  private withElementSlots(operands: readonly Expression[], clauseId: string | undefined, write: () => number): number {
    const found = directSlotOperands(operands);
    const elements = found.elements.filter((e) => !this.boundSlots.has(e));
    const fields = found.fields.filter((f) => !this.boundRecords.has(f));
    if (elements.length === 0 && fields.length === 0) return write();
    if (clauseId === undefined) throw new TypeError('a tagged element of a clause has no clause');
    this.usesArrays = true;
    const start = this.text.length;
    this.write('(');
    for (const e of elements) {
      if (e.array.kind !== 'variable') throw new TypeError('an array is read through a variable');
      const name = `js_checked_slot_${this.nextCheckedSlot++}`;
      const bound = e.index.kind === 'variable' ? this.boundNames.get(e.index.variable) : undefined;
      const array = viperName(e.array.variable);
      this.write(`let ${name} == (`);
      const read = this.text.length;
      if (bound !== undefined) this.write(`js_slot(${array}, ${bound})`);
      else {
        this.helpers.add('js_ix_slot_checked');
        this.write(`js_ix_slot_checked(${array}, `);
        this.clauseKey(e.index, clauseId);
        this.write(')');
        this.record({ kind: 'contract_index', clauseId, sourceSpan: e.span, start: read, end: this.text.length });
      }
      this.write(') in ');
      this.boundSlots.set(e, name);
    }
    for (const field of fields) {
      const name = `js_checked_record_${this.nextCheckedSlot++}`;
      this.write(`let ${name} == (`);
      this.checkedRecord(field, clauseId);
      this.write(') in ');
      this.boundRecords.set(field, name);
    }
    write();
    for (const field of fields) this.boundRecords.delete(field);
    for (const e of elements) this.boundSlots.delete(e);
    this.write(')');
    return start + 1;
  }

  // A tagged value used as its base type, with an obligation as a division has one.
  private narrow(e: Extract<Expression, { kind: 'narrow' }>, clauseId?: string): number {
    if (e.operand.kind === 'conditional' && hasConditionalSlot(e.operand)) {
      const cond = e.operand;
      const start = this.text.length;
      this.write('(');
      this.expression(cond.condition, clauseId);
      this.write(' ? ');
      this.narrow({ ...e, operand: cond.whenTrue }, clauseId);
      this.write(' : ');
      this.narrow({ ...e, operand: cond.whenFalse }, clauseId);
      this.write(')');
      return start + 1;
    }
    return this.withElementSlots([e.operand], clauseId, () => {
      const helper = `js_narrow_${{ Int: 'int', Bool: 'bool', JSNumber: 'number', JSString: 'string' }[this.type(e.type) as 'Int']}`;
      this.helpers.add(helper);
      const start = this.text.length;
      this.write(`${helper}(`);
      this.part(e.operand, true, e.type, clauseId);
      this.write(', ');
      this.part(e.operand, false, e.type, clauseId);
      this.write(')');
      this.mark({ kind: 'narrowing', ...(clauseId !== undefined && { clauseId }), sourceSpan: e.span }, start, e);
      return start;
    });
  }

  // Equal tags, and of two values also equal payloads. Written as `? :`: Silicon reports a part of a
  // conjunction, which is no obligation. A clause has no bigint division in it, see subset.ts.
  private equality({ operator, left, right }: Equality, clauseId?: string): number {
    const equal = operator !== '!==';
    const type = left.type;
    this.write('(');
    const start = this.text.length;
    this.part(left, true, type, clauseId);
    if (type === 'nullish') {
      this.write(equal ? ' == ' : ' != ');
      this.part(right, true, type, clauseId);
    } else {
      this.write(' == ');
      this.part(right, true, type, clauseId);
      this.write(' ? (');
      this.part(left, true, type, clauseId);
      this.write(` != 0 ? ${equal} : `);
      const base = payload(type) as ValueType;
      const { rule } = ruleFor(operator, [base, base])!;
      if (rule.helper !== null) this.helpers.add(rule.helper);
      this.usesBuiltins ||= rule.capability === 'scalar.builtins' && rule.helper !== null;
      for (const [i, piece] of rule.viper!.split(/\{(\d)\}/).entries()) {
        if (i % 2 === 0) this.write(piece);
        else this.part(piece === '0' ? left : right, false, type, clauseId);
      }
      this.write(`) : ${!equal}`);
    }
    this.write(')');
    return start;
  }

  // The text of a variable or a literal of a base type.
  private atom(e: Expression): string {
    if (e.kind === 'variable') return viperName(e.variable);
    if (e.kind !== 'literal') throw new TypeError(`${e.kind} is no atom`);
    return ruleOf(e).viper!.replace('{0}', String(operandsOf(e, '')[0]));
  }

  // The tag and the payload of a variable, a literal or a wrapped atom of a tagged type.
  private pair(e: Expression, type: Type): [string, string] {
    if (e.kind === 'variable') return [tagName(e.variable), viperName(e.variable)];
    if (e.kind === 'literal') return [tagOf(e.value), this.anyValue(type)];
    if (e.kind === 'wrap') return ['0', this.atom(e.operand)];
    throw new TypeError(`${e.kind} is no tagged atom`);
  }

  /**
   * Writes `e` and returns where Silicon says that it starts. Its end, as Silicon gives it, is the end
   * of the text without the form's own brackets. `clauseId` is undefined in the body.
   */
  expression(e: Expression, clauseId?: string): number {
    // Every number rule has a number operand or is a number literal, so the types alone show the need.
    this.usesNumber ||= e.type === 'number';
    this.usesString ||= e.type === 'string';
    if (e.kind === 'variable') {
      const start = this.text.length;
      this.write(this.boundNames.get(e.variable) ?? viperName(e.variable));
      return start;
    }
    if (e.kind === 'allocate' || e.kind === 'array-literal') throw new TypeError('a literal is not the whole value of a variable');
    if (e.kind === 'call') throw new TypeError('a call is not the whole value of a temporary');
    if (e.kind === 'wrap') throw new TypeError('a tagged value stands only in an equality or a statement');
    if (e.kind === 'narrow') return this.narrow(e, clauseId);
    if (e.kind === 'element') return this.clauseElement(e, clauseId);
    if (e.kind === 'element-field') return this.clauseElementField(e, clauseId);
    if (e.kind === 'quantifier') return this.quantifier(e, clauseId);
    if (e.kind === 'binary' && ['===', '!==', '<', '<=', '>', '>='].includes(e.operator)
      && (e.left.kind === 'variable' && e.left.variable.kind === 'bound'
        || e.right.kind === 'variable' && e.right.variable.kind === 'bound')) {
      const start = this.text.length;
      const operator = e.operator === '===' ? '==' : e.operator === '!==' ? '!=' : e.operator;
      this.write('(');
      this.indexTerm(e.left, clauseId);
      this.write(` ${operator} `);
      this.indexTerm(e.right, clauseId);
      this.write(')');
      return start;
    }
    if (comparesLengths(e)) return this.lengthComparison(e as Equality, clauseId);
    this.usesLength ||= e.kind === 'length';
    this.usesArrays ||= e.kind === 'array-length';
    if (isTaggedEquality(e)) {
      return this.taggedEquality(e as Equality, clauseId);
    }
    if (e.kind === 'unary' && e.operator.startsWith('Number.') && isTagged(e.operand.type)) return this.taggedPredicate(e, clauseId);
    if (e.kind === 'field') {
      // In the body a field is read only by its own assignment, behind its check.
      if (clauseId === undefined) throw new TypeError('a field read without a check');
      return this.field(e);
    }
    const rule = ruleOf(e);
    const { viper, helper, operands } = formOf(e);
    if (helper !== null) this.helpers.add(helper);
    this.usesMath ||= rule.capability === 'scalar.math' && rule.viper !== null && e.kind !== 'literal';
    this.usesBits ||= helper !== null && BITS.includes(`function ${helper}(`);
    this.usesRemainder ||= helper !== null && REMAINDER.includes(`function ${helper}(`);
    this.usesBuiltins ||= rule.capability === 'scalar.builtins' && rule.helper !== null;
    // Behind the form's own bracket, which Silicon leaves out.
    const start = this.text.length + (viper.startsWith('(') ? 1 : 0);
    let leftmost = start;
    // The odd parts of the split form are the numbers of the operands.
    for (const [i, part] of viper.split(/\{(\d)\}/).entries()) {
      if (i % 2 === 0) this.write(part);
      else {
        const operand = operands[Number(part)]!;
        if (typeof operand === 'string') this.write(operand);
        else {
          const at = this.expression(operand, clauseId);
          // Only an infix form, whose text starts with its left operand: a number form is a call. The operator that
          // counts is that of the Viper form, which for a shift or a mask is another than the one of the source.
          const infix = /^\(\{0\} (\S+) /.exec(viper)?.[1];
          if (Number(part) === 0 && infix !== undefined && STARTS_AT_LEFT_OPERAND.has(infix)) leftmost = at;
        }
      }
    }
    if (throws(e)) {
      const clause = clauseId === undefined ? {} : { clauseId };
      const power = e.kind === 'binary' && e.operator === '**';
      const kind = clauseId === undefined ? (power ? 'source_exponent' : 'source_division') : power ? 'contract_exponent' : 'contract_division';
      this.mark({ kind, ...clause, sourceSpan: e.span }, leftmost, e);
    }
    return leftmost;
  }

  // Distributes tagged equality over conditional operands that contain tagged/record slots so each
  // js_ix_slot_checked / checkedRecord stays strictly inside its guarding branch.
  private taggedEquality(equality: Equality, clauseId?: string): number {
    if (equality.left.kind === 'conditional' && hasConditionalSlot(equality.left)) {
      const cond = equality.left;
      return this.withElementSlots([equality.right], clauseId, () => {
        const start = this.text.length;
        this.write('(');
        this.expression(cond.condition, clauseId);
        this.write(' ? ');
        this.taggedEquality({ ...equality, left: cond.whenTrue }, clauseId);
        this.write(' : ');
        this.taggedEquality({ ...equality, left: cond.whenFalse }, clauseId);
        this.write(')');
        return start + 1;
      });
    }
    if (equality.right.kind === 'conditional' && hasConditionalSlot(equality.right)) {
      const cond = equality.right;
      return this.withElementSlots([equality.left], clauseId, () => {
        const start = this.text.length;
        this.write('(');
        this.expression(cond.condition, clauseId);
        this.write(' ? ');
        this.taggedEquality({ ...equality, right: cond.whenTrue }, clauseId);
        this.write(' : ');
        this.taggedEquality({ ...equality, right: cond.whenFalse }, clauseId);
        this.write(')');
        return start + 1;
      });
    }
    return this.withElementSlots([equality.left, equality.right], clauseId, () => this.equality(equality, clauseId));
  }

  // A predicate of Number on a tagged value: the tag is that of the number, and the payload passes.
  private taggedPredicate(e: Extract<Expression, { kind: 'unary' }>, clauseId?: string): number {
    if (e.operand.kind === 'conditional' && hasConditionalSlot(e.operand)) {
      const cond = e.operand;
      const start = this.text.length;
      this.write('(');
      this.expression(cond.condition, clauseId);
      this.write(' ? ');
      this.taggedPredicate({ ...e, operand: cond.whenTrue }, clauseId);
      this.write(' : ');
      this.taggedPredicate({ ...e, operand: cond.whenFalse }, clauseId);
      this.write(')');
      return start + 1;
    }
    const { helper } = ruleOf(e);
    this.usesNumber = true;
    this.usesBuiltins = true;
    this.helpers.add(helper!);
    this.helpers.add(`${helper}_tagged`);
    return this.withElementSlots([e.operand], clauseId, () => {
      const start = this.text.length;
      this.write(`${helper}_tagged(`);
      this.part(e.operand, true, e.operand.type, clauseId);
      this.write(', ');
      this.part(e.operand, false, e.operand.type, clauseId);
      this.write(')');
      return start;
    });
  }

  private indexTerm(e: Expression, clauseId?: string): void {
    const constant = integralConstant(e);
    if (constant !== undefined) {
      this.write(constant < 0n ? `(${constant})` : String(constant));
    } else if (e.kind === 'array-length' && e.operand.kind === 'variable') {
      this.usesArrays = true;
      this.write(`js_length(${viperName(e.operand.variable)})`);
    } else if (e.kind === 'variable' && e.variable.kind === 'bound') {
      const name = this.boundNames.get(e.variable);
      if (name === undefined) throw new TypeError('a bound name is outside its quantifier');
      this.write(name);
    } else if (e.kind === 'variable' && e.type === 'number') {
      const start = this.text.length;
      this.write(`js_ix_bound(${viperName(e.variable)})`);
      this.usesNumber = true;
      this.helpers.add('js_ix_bound');
      if (clauseId !== undefined) this.record({ kind: 'contract_range', clauseId, sourceSpan: e.span, start, end: this.text.length });
    } else if (e.kind === 'literal' && e.type === 'number') {
      const start = this.text.length;
      this.write(`js_ix_bound(${this.atom(e)})`);
      this.usesNumber = true;
      this.helpers.add('js_ix_bound');
      if (clauseId !== undefined) this.record({ kind: 'contract_range', clauseId, sourceSpan: e.span, start, end: this.text.length });
    } else if (e.kind === 'binary' && (e.operator === '+' || e.operator === '-')) {
      const by = integralConstant(e.right);
      if (by === undefined) throw new TypeError('a range offset is not an integer literal');
      this.write('(');
      this.indexTerm(e.left, clauseId);
      this.write(` ${e.operator} ${by < 0n ? `(${by})` : by})`);
    } else {
      throw new TypeError(`${e.kind} is not an index term`);
    }
  }

  private quantifier(e: Extract<Expression, { kind: 'quantifier' }>, clauseId?: string): number {
    const depth = this.quantifierDepth++;
    const used = new Set<string>();
    const names = e.ranges.map(({ variable }) => {
      const base = `q${depth}_${plain(variable.name)}`;
      let name = base;
      for (let suffix = 1; used.has(name); suffix++) name = `${base}_${suffix}`;
      used.add(name);
      return [variable, name] as const;
    });
    for (const [variable, name] of names) this.boundNames.set(variable, name);
    const arrays = names.map(([variable]) => [...new Set(elementsOf(e.body)
      .filter(({ index }) => index.kind === 'variable' && index.variable === variable)
      .map(({ array }) => array.kind === 'variable' ? viperName(array.variable) : undefined)
      .filter((name): name is string => name !== undefined))]);
    if (arrays.some((one) => one.length === 0)) throw new TypeError('a quantifier name reads no array');
    const products = (sets: string[][]): string[][] => sets.length === 0 ? [[]]
      : sets[0]!.flatMap((item) => products(sets.slice(1)).map((rest) => [item, ...rest]));
    const start = this.text.length;
    this.usesArrays = true;
    this.write(`(${e.quantifier} ${names.map(([, name]) => `${name}: Int`).join(', ')} :: `);
    for (const combination of products(arrays)) {
      this.write(`{${names.map(([, name], index) => `js_slot(${combination[index]}, ${name})`).join(', ')}} `);
    }
    for (const [index, { variable, start: lower, end }] of e.ranges.entries()) {
      if (index > 0) this.write(' && ');
      const name = this.boundNames.get(variable)!;
      this.indexTerm(lower, clauseId);
      this.write(` <= ${name} && ${name} < `);
      this.indexTerm(end, clauseId);
    }
    this.write(` ${e.quantifier === 'forall' ? '==>' : '&&'} (`);
    this.expression(e.body, clauseId);
    this.write('))');
    for (const [variable] of names) this.boundNames.delete(variable);
    this.quantifierDepth--;
    return start + 1;
  }

  // `a[e]`, or `old(a[e])`, of a clause: a function that needs the index to be inside the array, so that the
  // clause is well-defined only then. In the body an element is read by its own assignment, behind its check.
  private clauseElement(e: Element, clauseId?: string): number {
    if (clauseId === undefined) throw new TypeError('an element read without a check');
    if (e.array.kind !== 'variable') throw new TypeError('an array is read through a variable');
    if (e.index.kind === 'variable' && e.index.variable.kind === 'bound') {
      const name = this.boundNames.get(e.index.variable);
      if (name === undefined) throw new TypeError('a bound array index is outside its quantifier');
      this.usesArrays = true;
      this.usesNumber ||= e.type === 'number';
      this.usesString ||= e.type === 'string';
      const start = this.text.length;
      if (e.state === 'entry') this.write('old(');
      this.write(`js_slot(${viperName(e.array.variable)}, ${name}).${elementField(e.type)}`);
      if (e.state === 'entry') this.write(')');
      return start;
    }
    if (e.type === 'record') {
      const read = () => {
        const start = this.text.length;
        if (e.state === 'entry') this.write('old(');
        this.write(`${this.boundSlots.get(e)!}.${elementField(e.type)}`);
        if (e.state === 'entry') this.write(')');
        return start;
      };
      return this.boundSlots.has(e) ? read() : this.withElementSlots([e], clauseId, read);
    }
    const helper = `js_ix_get_${e.type}`;
    this.helpers.add(helper);
    this.usesArrays = true;
    this.usesNumber ||= e.type === 'number';
    this.usesString ||= e.type === 'string';
    const start = this.text.length;
    if (e.state === 'entry') this.write('old(');
    const read = this.text.length;
    this.write(`${helper}(${viperName(e.array.variable)}, `);
    this.clauseKey(e.index, clauseId);
    this.write(')');
    this.record({ kind: 'contract_index', clauseId, sourceSpan: e.span, start: read, end: this.text.length });
    if (e.state === 'entry') this.write(')');
    return start;
  }

  private checkedRecord(e: ElementField, clauseId: string, entry = e.state === 'entry'): void {
    this.helpers.add('js_record_readable');
    const field = this.fieldName(e.field);
    const readable = readableRecords(field);
    const allowed = this.inBodyContract
      ? `${readable} union (${allocationRecords} setminus ${recordObjects(field)})`
      : readable;
    if (entry) this.write('old(');
    const start = this.text.length;
    this.write('js_record_readable(');
    const slot = this.boundSlots.get(e.object);
    if (slot) this.write(`${slot}.${elementField(e.object.type)}`);
    else this.clauseElement(e.state === 'entry' ? { ...e.object, state: 'current' } : e.object, clauseId);
    this.write(`, ${allowed})`);
    this.record({ kind: 'contract_read_effect', clauseId, sourceSpan: e.span, start, end: this.text.length });
    if (entry) this.write(')');
  }

  private clauseElementField(e: ElementField, clauseId?: string, tag = false): number {
    if (clauseId === undefined) throw new TypeError('a field read without a check');
    const start = this.text.length;
    const field = this.fieldName(e.field);
    if (e.state === 'entry') this.write('old(');
    const record = this.boundRecords.get(e);
    if (record) this.write(record);
    else this.checkedRecord(e, clauseId, false);
    this.write(`.${tag ? tagField(field) : field}`);
    if (e.state === 'entry') this.write(')');
    return start;
  }

  private clauseKey(index: Expression, clauseId: string): void {
    const constant = constantIndex(index);
    if (constant === undefined) {
      this.helpers.add('js_ix_key');
      this.write('js_ix_key(');
      this.expression(index, clauseId);
      this.write(')');
    } else {
      // A constant says where the element is. -1 is in no array.
      this.write(String(constant ?? -1));
    }
  }

  // `a.f`, or `old(a.f)` for the value at entry. Returns where it starts.
  field(e: Field, tag = false): number {
    this.usesNumber ||= e.type === 'number';
    this.usesString ||= e.type === 'string';
    const start = this.text.length;
    const payload = this.fieldName(e.field);
    const [object, name] = operandsOf(e, tag ? tagField(payload) : payload) as [Expression, string];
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
    if (usesRecordSets(this.target)) {
      const readable = `${name} in ${readableRecords(this.fieldName(field))}`;
      const roots = access === 'read' ? [readable] : this.recordWriters(field, name);
      return { roots, made: `${name} in ${allocationRecords} && !(${name} in ${recordObjects(this.fieldName(field))})` };
    }
    const roots = layout(this.fn).byField.get(field)!
      .filter((effect) => access === 'read' || effect.mode === 'write')
      .map(({ parameter }) => `${name} == ${viperName(this.fn.parameters[parameter]!)}`);
    const parameters = layout(this.fn).records.map((parameter) => `${name} != ${viperName(parameter)}`);
    return { roots, made: parameters.length === 0 ? 'true' : parameters.join(' && ') };
  }

  recordWriters(field: string, object: string): string[] {
    const roots = layout(this.fn).byField.get(field)!.filter(({ mode }) => mode === 'write')
      .map(({ parameter }) => `${object} == ${viperName(this.fn.parameters[parameter]!)}`);
    for (const effect of this.fn.elementFieldEffects ?? []) {
      if (effect.field !== field || effect.mode !== 'write') continue;
      const array = viperName(this.fn.parameters[effect.parameter]!);
      roots.push(`(exists k: Int :: {js_slot(${array}, k)} 0 <= k && k < js_length(${array}) && old(${recordElement(array, 'k')}) == ${object})`);
    }
    return roots;
  }

  // The check of an access, directly before it, and of an effect of a callee before its call.
  check(
    object: Variable, field: string, access: 'read' | 'write', obligation: Omit<Site, 'silverSpan'>, indent: string,
  ): void {
    const { roots, made } = this.accessCondition(object, field, access);
    this.accessCheck(roots, made, obligation, indent);
  }

  // `roots` are the parameters with the effect; `made` holds of an object that is none of the parameters.
  private accessCheck(roots: string[], made: string, obligation: Omit<Site, 'silverSpan'>, indent: string): void {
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

  element(target: Variable, { array, index, span }: Extract<Expression, { kind: 'element' }>, indent: string): void {
    const location = this.location(array, index, 'read', span, indent);
    this.from(span, 'assignment', 'source');
    const type = typeOfElements(array.type);
    const tag = elementTag(type);
    if (tag) this.write(`${tagName(target)} := ${location}.${tag}\n${indent}`);
    this.write(`${viperName(target)} := ${location}.${elementField(type)}`);
  }

  /** `a[e] = v`, with the checks of a read and the effect in the mode `write`. */
  writeElement(
    { array, index, value, span, targetSpan }: Extract<Statement, { kind: 'write-element' }>, indent: string,
  ): void {
    const location = this.location(array, index, 'write', targetSpan, indent);
    this.from(span, 'assignment', 'source');
    const type = typeOfElements(array.type);
    if (type === 'record') {
      if (array.kind !== 'variable' || value.kind !== 'variable') throw new TypeError('a record array write needs named operands');
      const root = viperName(array.variable);
      const belongs = `${viperName(value.variable)} in ${entryRecords}`;
      const incoming = this.fn.parameters.filter(({ type }) => type === 'record[]');
      if (incoming.length > 0) {
        const fresh = incoming.map((parameter) => `${root} != ${viperName(parameter)}`).join(' && ');
        this.accessCheck([belongs], fresh, { kind: 'record_escape', sourceSpan: targetSpan }, indent);
      }
    }
    const tag = elementTag(type);
    const cell = `${location}.${elementField(type)}`;
    if (tag) this.tagged(cell, `${location}.${tag}`, value, type, indent);
    else {
      this.write(`${cell} := `);
      this.expression(value);
    }
  }

  // The field of the element `array[index]`, behind the check of the effect, the facts about the key and the
  // obligation that the index is inside the array.
  private location(array: Expression, index: Expression, mode: 'read' | 'write', span: SourcePosition, indent: string): string {
    if (array.kind !== 'variable') throw new TypeError('an array is reached through a variable');
    this.usesArrays = true;
    const name = viperName(array.variable);
    const type = typeOfElements(array.type);
    const { roots, made } = this.elementAccess(array.variable, mode);
    this.accessCheck(roots, made, { kind: `${mode}_effect`, sourceSpan: span }, indent);
    const length = `js_length(${name})`;
    const bounds = (condition: string) => {
      this.write('assert ');
      const start = this.text.length;
      this.write(condition);
      this.record({ kind: 'index_bounds', sourceSpan: span, start, end: this.text.length });
      this.write(`\n${indent}`);
    };
    let key: string;
    const constant = constantIndex(index);
    if (constant !== undefined) {
      // A constant says where the element is. One that is no array index is in no array.
      key = String(constant ?? 0);
      bounds(constant !== null ? `${key} < ${length}` : 'false');
    } else {
      if (index.kind !== 'variable') throw new TypeError('an index is a temporary, a variable or a constant');
      const at = viperName(index.variable);
      key = `js_to_index(${at})`;
      this.fact(span, () => this.write(`js_ix_whole(${at}) && js_ix_compare(${at}, ${length})`));
      this.write(`\n${indent}`);
      // One obligation: Silicon would give the error of a conjunction at the part that fails.
      bounds(`!(!js_num_eq(${at}, js_of_index(${key})) || 0 > ${key} || ${key} >= ${length})`);
    }
    return `js_slot(${name}, ${key})`;
  }

  /**
   * A call: the effects and then the `requires` clauses of the callee are checked for the arguments, and then
   * the method without a body is called (M4 design "The Viper form").
   */
  call(target: Variable, { callee: index, arguments: args, span }: Extract<Expression, { kind: 'call' }>, indent: string): void {
    const { fn: callee } = this.fn.callees[index]!;
    if (!this.firstCalls.has(index)) this.firstCalls.set(index, span);
    // The callee assumes the domains of its parameters and of their fields.
    const inDomain = (condition: string, id: string) => {
      this.from(span, 'call-check');
      this.write('assert ');
      const start = this.text.length;
      this.write(condition);
      this.record({ kind: 'call_requires', callee: { index, id }, sourceSpan: span, start: start + 1, end: this.text.length - 1 });
      this.write(`\n${indent}`);
    };
    for (const effect of callee.effects) {
      this.from(span, 'call-check');
      const argument = args[effect.parameter]!;
      if (argument.kind !== 'variable') throw new TypeError('a record argument that is not a variable');
      this.check(argument.variable, effect.field, effect.mode,
        { kind: 'call_effect', callee: { index, id: effect.id }, sourceSpan: argument.span }, indent);
    }
    for (const effect of callee.elementEffects ?? []) {
      this.from(span, 'call-check');
      const argument = args[effect.parameter]!;
      if (argument.kind !== 'variable') throw new TypeError('an array argument that is not a variable');
      const { roots, made } = this.elementAccess(argument.variable, effect.mode);
      this.accessCheck(roots, made, { kind: 'call_effect', callee: { index, id: effect.id }, sourceSpan: argument.span }, indent);
    }
    for (const effect of callee.elementFieldEffects ?? []) {
      const argument = args[effect.parameter]!;
      const array = this.atom(argument);
      const field = this.fieldName(effect.field);
      const obligation = { kind: 'call_effect' as const, callee: { index, id: effect.id }, sourceSpan: argument.span };
      this.from(span, 'call-check');
      if (effect.mode === 'read') {
        const readable = `${readableRecords(field)} union (${allocationRecords} setminus ${recordObjects(field)})`;
        this.accessCheck([], recordArrayMembership(array, `(${readable})`), obligation, indent);
        continue;
      }
      const check = this.nextRecordCallCheck++;
      const stop = `js_stop${check}`;
      const key = `js_j${check}`;
      const object = recordElement(array, key);
      const inner = `${indent}  `;
      this.write(`var ${stop}: Bool\n${indent}var ${key}: Int\n${indent}`);
      this.write(`if (${stop} && 0 <= ${key} && ${key} < js_length(${array})) {\n${inner}`);
      const roots = this.recordWriters(effect.field, object);
      const made = `${object} in ${allocationRecords} && !(${object} in ${recordObjects(field)})`;
      this.accessCheck(roots, made, obligation, inner);
      this.write(`while (true)\n${inner}  invariant true\n${inner}{}\n${indent}}\n${indent}`);
    }
    const writesCallerArrays = this.recordSets && (callee.elementEffects ?? []).some(({ parameter, mode }) => {
      if (mode !== 'write' || callee.parameters[parameter]?.type !== 'record[]') return false;
      const argument = args[parameter]!;
      return argument.kind !== 'variable' || !madeInMethod(this.fn).has(argument.variable);
    });
    if (writesCallerArrays) {
      for (const [i, parameter] of callee.parameters.entries()) {
        if (parameter.type !== 'record' && parameter.type !== 'record[]') continue;
        const argument = args[i]!;
        const object = this.atom(argument);
        const belongs = parameter.type === 'record[]' ? recordArrayMembership(object, entryRecords) : `${object} in ${entryRecords}`;
        this.from(span, 'call-check');
        this.accessCheck([], belongs, { kind: 'record_escape', sourceSpan: argument.span }, indent);
      }
    }
    for (const [i, parameter] of callee.parameters.entries()) {
      const { type, literals, nullable } = parameter;
      if (!literals && !nullable) continue;
      if (isArray(type)) {
        inDomain(this.elementDomainOf(parameter, this.atom(args[i]!)), `domain[${i}]`);
        continue;
      }
      const [tag, value] = isTagged(type) ? this.pair(args[i]!, type) : [undefined, this.atom(args[i]!)];
      inDomain(this.domain(value, literals, nullable, tag), `domain[${i}]`);
    }
    for (const effect of callee.effects) {
      const { literals, nullable } = callee.fields.find(({ name }) => name === effect.field)!;
      if (literals || nullable) {
        const object = this.atom(args[effect.parameter]!);
        const cells = this.parts(effect.field).map((field) => `${object}.${field}`);
        inDomain(this.domain(cells.at(-1)!, literals, nullable, nullable && cells[0]), `domain[${effect.parameter}].${effect.field}`);
      }
    }
    for (const clause of callee.requires) {
      const put = withArguments(clause.expression, args);
      this.from(span, 'call-check');
      this.write('assert ');
      // A division in it has no obligation: the callee is proved, so its clauses are defined where they hold.
      // As in the callee, the facts about the indexes that it reads stand in front.
      const at = this.text.length;
      let facts: number | undefined;
      const start = this.quietly(() => {
        this.inBodyContract = true;
        this.clauseFacts(put, clause.id);
        if (this.text.length > at) facts = at;
        const atExpression = this.expression(put, clause.id);
        this.inBodyContract = false;
        return atExpression;
      });
      this.mark({ kind: 'call_requires', callee: { index, id: clause.id }, sourceSpan: span }, start, put, facts);
      if (quantifiersOf(put).length > 0) {
        const mark = this.marks.at(-1)!;
        this.quantifiedPermissionMarks.push({ kind: 'call_requires', start: mark.start, end: mark.end });
      }
      this.write(`\n${indent}`);
    }
    this.from(span, 'assignment', 'source');
    const start = this.text.length;
    this.write(`${this.names(target).join(', ')} := m${index}_${plain(callee.name)}(`);
    for (const [i, argument] of args.entries()) {
      if (i > 0) this.write(', ');
      const { type } = callee.parameters[i]!;
      if (isTagged(type)) {
        const [tag, value] = this.pair(argument, type);
        this.write(`${tag}, ${value}`);
      } else this.expression(argument);
    }
    // The sets of locations. A callee with no array of the type reaches none of the arrays of this method.
    for (const [i, type] of elementTypesOf(callee).entries()) {
      this.usesArrays = true;
      if (i > 0 || args.length > 0) this.write(', ');
      this.write(arraysOf(callee, type).length > 0 ? this.set(type) : 'Set[Ref]()');
    }
    if (this.recordSets) {
      const extras = callee.fields.flatMap(({ name }) => {
        const field = this.fieldName(name);
        return [grownRecords(field), `${readableRecords(field)} union (${allocationRecords} setminus ${recordObjects(field)})`];
      });
      extras.push(writesCallerArrays ? entryRecords : `${entryRecords} union ${allocationRecords}`);
      if (args.length > 0 || elementTypesOf(callee).length > 0) this.write(', ');
      this.write(extras.join(', '));
    }
    this.write(')');
    this.record({ kind: 'call_transfer', callee: { index }, sourceSpan: span, start, end: this.text.length });
  }

  // `assert` of a fact that cannot fail in a correct program. It has an obligation, so that a proof in which
  // Silicon does not find it ends as not proved.
  private fact(sourceSpan: Site['sourceSpan'], condition: () => void): void {
    this.write('assert ');
    const start = this.text.length;
    condition();
    this.record({ kind: 'translation_check', sourceSpan, start, end: this.text.length });
  }

  // `invariant` with its line, which has one obligation for the start of the loop and one for each round.
  private line(
    kind: 'loop_permission' | 'loop_frame' | 'loop_index' | 'declared_type', sourceSpan: Site['sourceSpan'], text: string, inner: number, indent: string,
  ): void {
    this.from(sourceSpan, 'loop-line');
    this.write(`\n${indent}  invariant `);
    const start = this.text.length + inner;
    this.write(text);
    const end = this.text.length - inner;
    this.record({ kind: `${kind}_entry`, sourceSpan, start, end });
    this.record({ kind: `${kind}_kept`, sourceSpan, start, end });
  }

  // The facts that give what a counter is assigned its key, in front of the assignment.
  private counted(variable: Variable, value: CounterValue): string {
    if (value.kind === 'literal') return `js_ix_literal(${value.value})`;
    const step = value.operator === '-' ? 'js_ix_sub' : 'js_ix_add';
    if (value.kind === 'step') return `js_ix_literal(${value.by}) && ${step}(${viperName(variable)}, ${value.by})`;
    const length = `js_length(${viperName(value.array)})`;
    return value.by === undefined ? `js_ix_length(${length})`
      : `js_ix_length(${length}) && js_ix_literal(${value.by}) && ${step}(js_of_index(${length}), ${value.by})`;
  }

  // The fact of a comparison of a counter with a literal or a length.
  private comparison(one: Compared): string {
    const counter = viperName(one.counter);
    if ('array' in one) return `js_ix_compare(${counter}, js_length(${viperName(one.array)}))`;
    return `js_ix_literal(${one.value}) && js_ix_compare(${counter}, ${one.value})`;
  }

  // What allows an access to an element of `array`: it is a root with an effect on elements of the type, one in
  // the mode `write` for a write, or it is none of the arrays that the method was given.
  private elementAccess(array: Variable, mode: 'read' | 'write'): { roots: string[]; made: string } {
    const name = viperName(array);
    const type = typeOfElements(array.type);
    const allowed = mode === 'read'
      ? [...(this.fn.elementEffects ?? []), ...(this.fn.elementFieldEffects ?? [])]
      : (this.fn.elementEffects ?? []).filter((effect) => effect.mode === 'write');
    const roots = allowed.map(({ parameter }) => this.fn.parameters[parameter]!)
      .filter((root) => typeOfElements(root.type) === type).map((root) => `${name} == ${viperName(root)}`);
    const others = arraysOf(this.fn, type).map((parameter) => `${name} != ${viperName(parameter)}`);
    return { roots, made: others.length === 0 ? 'true' : others.join(' && ') };
  }

  /** The set of locations of the type in the body of the method. */
  private set(type: ElementType): string {
    return this.grown.has(type) ? grownSet(type) : locations(type);
  }

  // The lines of the elements and arrays of a loop. A quantified line has no brackets to leave out.
  private arrayLine(line: ElementLine, { index, span }: Loop, indent: string): void {
    this.usesArrays = true;
    if ('type' in line) {
      if (line.kind === 'element-subset') {
        this.line('loop_frame', span, `${setBefore(index, line.type)} subset ${this.set(line.type)}`, 0, indent);
        return;
      }
      if (line.kind === 'element-permission') {
        for (const permission of everyLocation(line.type, this.set(line.type))) {
          this.line('loop_permission', span, permission, 0, indent);
        }
        return;
      }
      for (const field of elementFields(line.type)) {
        if (line.kind === 'element-kept') {
          this.line('loop_frame', span, keptSinceEntry(this.target, line.type, field), 0, indent);
        } else {
          const unwritten = line.written.map((variable) => noElementOf(viperName(variable))).join('');
          this.line('loop_frame', span,
            `forall l: Ref :: {l.${field}} l in ${line.since ? setBefore(index, line.type) : this.set(line.type)}${unwritten} ==> l.${field} == old[l_loop${index}](l.${field})`, 0, indent);
        }
      }
      return;
    }
    const name = viperName(line.variable);
    const length = `js_length(${name})`;
    if (line.kind === 'element-apart') {
      const type = typeOfElements(line.variable.type);
      const parameters = arraysOf(this.fn, type).map((parameter) => `${name} == ${viperName(parameter)} || `).join('');
      this.line('loop_frame', span, `(${parameters}(forall k: Int :: {js_slot(${name}, k)} 0 <= k && k < ${length} ==> !(js_slot(${name}, k) in ${locations(type)})))`, 1, indent);
      return;
    }
    if (line.kind === 'array-reference') this.line('loop_frame', span, `(${name} != null)`, 1, indent);
    // Negated, so that Silicon does not report a part of a conjunction.
    else if (line.kind === 'array-bound') this.line('loop_frame', span, `!(0 > ${length} || ${length} > ${MAX_ARRAY_LENGTH})`, 0, indent);
    else if (line.kind === 'array-length') this.line('loop_frame', span, `js_ix_length(${length})`, 0, indent);
    else if (line.kind === 'array-within') {
      this.line('loop_frame', span,
        `forall k: Int :: {js_slot(${name}, k)} 0 <= k && k < ${length} ==> js_slot(${name}, k) in ${this.set(typeOfElements(line.variable.type))}`,
        0, indent);
    } else if (line.kind === 'array-domain') {
      this.line('declared_type', span, this.elementDomainOf(line.variable), 1, indent);
    } else {
      const { roots, made } = this.elementAccess(line.variable, 'write' in line && line.write ? 'write' : 'read');
      const condition = roots.length === 0 ? made : [...roots, `(${made})`].join(' || ');
      this.line('loop_frame', span, `(${condition})`, 1, indent);
    }
  }

  private automatic(line: Exclude<LoopLine, { kind: 'record-set' | 'record-member' | 'record-element-read' }>, loop: Loop, indent: string): void {
    if (isElementLine(line)) {
      this.arrayLine(line, loop, indent);
      return;
    }
    const { index, span } = loop;
    const name = viperName(line.variable);
    if (line.kind === 'domain') {
      let condition: string;
      if (line.field === undefined) condition = this.domainOf(line.variable);
      else {
        const cells = this.parts(line.field).map((field) => `${name}.${field}`);
        condition = this.domain(cells.at(-1)!, line.literals, line.nullable, line.nullable && cells[0]);
      }
      this.line('declared_type', span, condition, 1, indent);
      return;
    }
    if (line.kind === 'distinct') {
      // Not a conjunction: Silicon would give an error at one of its parts, which is no obligation.
      const same = line.others.map((other) => `${name} == ${viperName(other)}`).join(' || ');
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
    const unless = line.unless.length === 0 ? ''
      : `(${line.unless.map((other) => `${name} != ${viperName(other)}`).join(' && ')}) ==> `;
    for (const field of this.parts(line.field)) {
      const cell = `${name}.${field}`;
      if (line.kind === 'permission') this.line('loop_permission', span, `${unless}acc(${cell})`, 0, indent);
      // Viper's `==` also for numbers, as for a frame of the whole method.
      else this.line('loop_frame', span, `${unless}(${cell} == old[l_loop${index}](${cell}))`, unless === '' ? 1 : 0, indent);
    }
  }

  // `while (true)`, which the condition leaves with a `goto` (M4 design "Loops").
  loop(loop: Loop, indent: string): void {
    if (loop.scope.length > MAX_LOOP_RECORDS) {
      throw new ProgramLimitError(MAX_LOOP_RECORDS, `a loop has more than ${MAX_LOOP_RECORDS} record variables in scope`);
    }
    const inner = `${indent}  `;
    this.from(loop.span, 'loop-structure');
    for (const type of allocatedTypes([loop.test, loop.body, loop.update])) {
      this.write(`${setBefore(loop.index, type)} := ${this.set(type)}\n${indent}`);
    }
    this.write(`label l_loop${loop.index}\n${indent}while (true)`);
    if (this.recordSets) this.line('loop_frame', loop.span,
      `old[l_loop${loop.index}](${allocationRecords}) subset ${allocationRecords}`, 0, indent);
    for (const line of loopLines(this.fn, loop, this.recordSets)) {
      if (line.kind === 'record-set') {
        const field = this.fieldName(line.field);
        const objects = recordObjects(field);
        const grown = grownRecords(field);
        this.line('loop_frame', loop.span, `${objects} subset ${grown}`, 0, indent);
        if (!line.written) this.line('loop_frame', loop.span, `old[l_loop${loop.index}](${grown}) subset ${grown}`, 0, indent);
        const writers = line.written ? this.recordWriters(line.field, 'o') : [];
        const unchanged = writers.length > 0 ? ` && !(${writers.join(' || ')})` : '';
        const frame = line.written ? objects : `old[l_loop${loop.index}](${grown})`;
        for (const cell of this.parts(line.field)) {
          this.line('loop_permission', loop.span,
            `forall o: Ref :: {o.${cell}} o in ${grown} ==> acc(o.${cell})`, 0, indent);
          this.line('loop_frame', loop.span,
            `forall o: Ref :: {o.${cell}} o in ${frame}${unchanged} ==> o.${cell} == old[l_loop${loop.index}](o.${cell})`, 0, indent);
        }
        const domain = recordFieldDomain(this, line.field, grown);
        if (domain) this.line('declared_type', loop.span, domain, 0, indent);
      } else if (line.kind === 'record-element-read') {
        const { roots, made } = this.elementAccess(line.array, 'read');
        const condition = roots.length === 0 ? made : [...roots, `(${made})`].join(' || ');
        this.line('loop_frame', loop.span, `(${condition})`, 1, indent);
      } else if (line.kind === 'record-member') {
        const name = viperName(line.variable);
        this.line('loop_frame', loop.span, `${name} != null`, 0, indent);
        this.line('loop_frame', loop.span, `${name} in (${entryRecords} union ${allocationRecords})`, 0, indent);
        for (const field of line.variable.fields ?? []) {
          this.line('loop_frame', loop.span, `${name} in ${grownRecords(this.fieldName(field))}`, 0, indent);
        }
      } else {
        this.automatic(line, loop, indent);
        if (this.recordSets && line.kind === 'array-within' && line.variable.type === 'record[]' && line.variable.kind !== 'parameter') {
          const name = viperName(line.variable);
          this.line('loop_frame', loop.span, recordArrayMembership(name, `(${entryRecords} union ${allocationRecords})`), 0, indent);
          this.line('loop_frame', loop.span, nonNullElements(name), 0, indent);
          for (const field of line.variable.fields ?? []) {
            this.line('loop_frame', loop.span, recordArrayMembership(name, grownRecords(this.fieldName(field))), 0, indent);
          }
        }
        if (this.recordSets && line.kind === 'element-permission' && line.type === 'record') {
          for (const root of this.fn.parameters.filter(({ type }) => type === 'record[]')) {
            const name = viperName(root);
            this.line('loop_frame', loop.span, recordArrayMembership(name, entryRecords), 0, indent);
            this.line('loop_frame', loop.span, nonNullElements(name), 0, indent);
            for (const field of root.fields ?? []) {
              this.line('loop_frame', loop.span, recordArrayMembership(name, recordObjects(this.fieldName(field))), 0, indent);
            }
          }
        }
      }
    }
    // A counter has its key, or it is below 0, where no access is allowed (M6 design "Indexes").
    for (const variable of this.counters?.changedBy(loop) ?? []) {
      this.usesNumber = true;
      const name = viperName(variable);
      const below = `js_num_lt(${name}, ${ruleFor(null, [], 'number')!.rule.viper!.replace('{0}', numberLiteral(0n))})`;
      this.line('loop_index', loop.span, this.counters!.neverNegative(variable) ? `js_ix_rep(${name})` : `(js_ix_rep(${name}) || ${below})`,
        this.counters!.neverNegative(variable) ? 0 : 1, indent);
    }
    this.inBodyContract = true;
    for (const clause of loop.invariants) {
      this.from(clause.span, 'invariant', 'contract', clause.id);
      this.write(`\n${inner}invariant `);
      const at = this.text.length;
      this.clauseFacts(clause.expression, clause.id);
      const facts = this.text.length > at ? at : undefined;
      const start = this.expression(clause.expression, clause.id);
      const found = { clauseId: clause.id, sourceSpan: clause.span };
      this.mark({ kind: 'invariant_entry', ...found }, start, clause.expression, facts);
      if (quantifiersOf(clause.expression).length > 0) {
        const mark = this.marks.at(-1)!;
        this.quantifiedPermissionMarks.push({ kind: 'invariant_entry', start: mark.start, end: mark.end });
      }
      this.mark({ kind: 'invariant_kept', ...found }, start, clause.expression, facts);
      if (quantifiersOf(clause.expression).length > 0) {
        const mark = this.marks.at(-1)!;
        this.quantifiedPermissionMarks.push({ kind: 'invariant_kept', start: mark.start, end: mark.end });
      }
      this.clause(clause, at);
    }
    this.inBodyContract = false;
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
    this.write(`${name} := ${newRef(modeled.flatMap((field) => this.parts(field.name)))}`);
    if (this.recordSets) {
      this.write(`\n${indent}${allocationRecords} := ${allocationRecords} union Set(${name})`);
      for (const { name: field } of modeled) {
        const grown = grownRecords(this.fieldName(field));
        this.write(`\n${indent}${grown} := ${grown} union Set(${name})`);
      }
    }
    // The writes that fill a new object have no check.
    for (const field of fields) {
      this.write(`\n${indent}`);
      this.store(name, field.name, field.value, indent);
    }
  }

  // A new array, its length and permissions, its values, and its locations (M6 design "Literals").
  allocateArray(target: Variable, { elements, type, span }: Extract<Expression, { kind: 'array-literal' }>, indent: string): void {
    this.usesArrays = true;
    const name = viperName(target);
    const element = elementTypeOf(type);
    this.usesNumber ||= element === 'number';
    this.usesString ||= element === 'string';
    const count = elements.length;
    this.initialisers.add(initialiser(element, count));
    this.write(`${name} := ${newRef([])}\n${indent}js_init_array_${elementKey(element)}_${count}(${name})\n${indent}`);
    this.fact(span, () => this.write(`js_ix_literal(${count})`));
    const slots = elements.map((_, k) => `js_slot(${name}, ${k})`);
    // True of a new object. Silicon shows it from the permissions at this place, not at a later frame line.
    if (arraysOf(this.fn, element).length > 0) {
      for (const slot of slots) {
        // State the new permission explicitly for the disjointness proof.
        this.write(`\n${indent}`);
        this.fact(span, () => this.write(`acc(${slot}.${elementField(element)})`));
        this.write(`\n${indent}`);
        this.fact(span, () => this.write(`!(${slot} in ${locations(element)})`));
      }
    }
    for (const [k, value] of elements.entries()) {
      const cell = `${slots[k]}.${elementField(element)}`;
      const tag = elementTag(element);
      this.write(`\n${indent}`);
      if (tag) this.tagged(cell, `${slots[k]}.${tag}`, value, element, indent);
      else {
        this.write(`${cell} := `);
        this.expression(value);
      }
      if (target.literals || target.nullable) {
        this.write(`\n${indent}assert `);
        const start = this.text.length;
        this.write(this.domain(cell, target.literals, target.nullable, tag && `${slots[k]}.${tag}`));
        this.record({ kind: 'declared_type', sourceSpan: value.span, start: start + 1, end: this.text.length - 1 });
      }
    }
    if (count > 0) this.write(`\n${indent}${grownSet(element)} := ${grownSet(element)} union Set(${slots.join(', ')})`);
  }

  // `object.field := e`, of a nullable field its tag and then its payload.
  private store(object: string, field: string, e: Expression, indent: string): void {
    const [first, payload] = this.parts(field) as [string, string?];
    if (payload !== undefined) this.tagged(`${object}.${payload}`, `${object}.${first}`, e, e.type as Type, indent);
    else {
      this.write(`${object}.${first} := `);
      this.expression(e);
    }
  }

  // Marks from where Silicon says that `e` starts to the end of the text written last, without the
  // bracket of `e`'s form. The form tells whether there is one: reading the text back would copy it.
  // With facts in front of `e`, from `facts` on, Silicon gives the whole assertion, its brackets included.
  mark(found: Omit<Site, 'silverSpan'>, start: number, e: Expression, facts?: number): void {
    if (facts !== undefined) {
      this.record({ ...found, start: facts, end: this.text.length });
      return;
    }
    const wrappedBySlots = found.kind !== 'narrowing'
      && (e.kind === 'narrow' || (e.kind === 'unary' && e.operator.startsWith('Number.') && isTagged(e.operand.type)))
      && (directSlotOperands([e.operand]).elements.length > 0 || hasConditionalSlot(e.operand));
    const form = wrappedBySlots || e.kind === 'quantifier' || isTaggedEquality(e) || comparesLengths(e) ? '()'
      : e.kind === 'element' || e.kind === 'element-field' || e.kind === 'variable' || e.kind === 'allocate' || e.kind === 'array-literal' || e.kind === 'call' || e.kind === 'wrap' || e.kind === 'narrow' ? ''
      : formOf(e).viper;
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

  // The assignment of a tagged value: its tag, then its payload.
  private tagged(value: string, tag: string, e: Expression, type: Type, indent: string): void {
    this.write(`${tag} := `);
    this.part(e, true, type);
    this.write(`\n${indent}${value} := `);
    this.part(e, false, type);
  }

  // What stands before `e` in its clause (M6 design "Clauses" and "Indexes"): the key of each constant that it
  // compares with the length of an array, and the facts of each index of an element that it reads. An index that
  // itself reads an element, or can fail, has none: the facts stand outside whatever guards it in the clause.
  clauseFacts(e: Expression, clauseId: string): void {
    for (const n of lengthConstants(e)) this.write(`js_ix_literal(${n}) && `);
    for (const one of this.counters?.comparedIn(e) ?? []) {
      this.usesArrays = true;
      this.write(`${this.comparison(one)} && `);
    }
    const terms = new Set<Expression>();
    const visitTerms = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return;
      const found = node as Expression;
      if (found.kind === 'quantifier' || found.kind === 'binary') {
        for (const term of indexTermsOf(found)) terms.add(term);
      }
      Object.values(node).forEach(visitTerms);
    };
    visitTerms(e);
    const variables = new Set<Variable>();
    for (const term of terms) {
      const candidate = term.kind === 'binary' ? term.left : term;
      if (candidate.kind === 'variable' && candidate.variable.kind !== 'bound' && candidate.type === 'number') {
        variables.add(candidate.variable);
      }
    }
    const arrays = [...new Set(elementsOf(e).flatMap(({ array, index }) =>
      index.kind === 'variable' && index.variable.kind === 'bound' && array.kind === 'variable'
        ? [viperName(array.variable)] : []))];
    for (const variable of variables) {
      this.usesNumber = true;
      this.usesArrays = true;
      const name = viperName(variable);
      this.write(`js_ix_whole(${name}) && `);
      for (const array of arrays) this.write(`js_ix_compare(${name}, js_length(${array})) && `);
    }
    const written = new Set<string>();
    for (const { array, index } of elementsOf(e)) {
      if (index.kind === 'variable' && index.variable.kind === 'bound') continue;
      if (array.kind !== 'variable' || constantIndex(index) !== undefined || !total(index)) continue;
      const start = this.text.length;
      this.quietly(() => this.expression(index, clauseId));
      const at = this.text.slice(start);
      this.text = this.text.slice(0, start);
      const facts = `js_ix_whole(${at}) && js_ix_compare(${at}, js_length(${viperName(array.variable)})) && `;
      if (!written.has(facts)) this.write(facts);
      written.add(facts);
    }
  }

  statements(list: Statement[], indent: string): void {
    for (const s of list) {
      // In a body the keys stand before the statement that compares. A loop states its own lines.
      const written = s.kind === 'if' ? s.condition : s.kind === 'loop' ? undefined : s.value;
      for (const n of written === undefined ? [] : lengthConstants(written)) {
        this.from(s.span, 'access-check');
        this.write(indent);
        this.fact(s.span, () => this.write(`js_ix_literal(${n})`));
        this.write('\n');
      }
      // Behind a comparison, the line of a counter knows that one more step still gives a key.
      for (const one of this.counters?.compared.get(s) ?? []) {
        this.usesArrays = true;
        this.from(s.span, 'access-check');
        this.write(indent);
        this.fact(s.span, () => this.write(this.comparison(one)));
        this.write('\n');
      }
      const indexStep = s.kind === 'assign' ? this.counters?.indexSteps.get(s) : undefined;
      if (indexStep) {
        this.usesArrays = true;
        this.from(s.span, 'access-check');
        const step = indexStep.operator === '-' ? 'js_ix_sub' : 'js_ix_add';
        this.write(indent);
        this.fact(s.span, () => this.write(`js_ix_literal(${indexStep.by}) && ${step}(${viperName(indexStep.from)}, ${indexStep.by})`));
        this.write('\n');
      }
      const counter = s.kind === 'assign' ? this.counters?.values.get(s) : undefined;
      if (counter && s.kind === 'assign') {
        this.usesArrays = true;
        this.from(s.span, 'access-check');
        this.write(indent);
        this.fact(s.span, () => {
          this.write(this.counted(s.variable, counter));
          if (counter.kind === 'literal' && counter.negativeZero) {
            this.write(' && js_ix_whole(');
            this.expression(s.value);
            this.write(')');
          }
        });
        this.write('\n');
      }
      // Behind a check, the assignment or write has its own origin.
      const access = s.kind === 'write' || s.kind === 'write-element' || (s.kind === 'assign' && (s.value.kind === 'field' || s.value.kind === 'element'));
      if (access) this.from(s.span, 'access-check');
      else if (s.kind === 'assign') this.assigned(s.variable, s.value, s.span);
      else if (s.kind === 'return') this.from(s.span, 'return', 'source');
      else if (s.kind === 'if') this.from(s.span, 'branch', 'source');
      this.write(indent);
      if (s.kind === 'write') {
        this.check(s.object, s.field, 'write', { kind: 'write_effect', sourceSpan: s.targetSpan }, indent);
        this.from(s.span, 'assignment', 'source');
        this.store(viperName(s.object), s.field, s.value, indent);
      } else if (s.kind === 'write-element') {
        this.writeElement(s, indent);
      } else if (s.kind === 'assign') {
        if (s.value.kind === 'allocate') this.allocate(s.variable, s.value, indent);
        else if (s.value.kind === 'array-literal') this.allocateArray(s.variable, s.value, indent);
        else if (s.value.kind === 'call') this.call(s.variable, s.value, indent);
        else if (s.value.kind === 'element') this.element(s.variable, s.value, indent);
        else if (s.value.kind === 'field') {
          this.check(s.value.object, s.value.field, 'read', { kind: 'read_effect', sourceSpan: s.value.span }, indent);
          this.assigned(s.variable, s.value, s.span);
          if (isTagged(s.variable.type)) {
            this.write(`${tagName(s.variable)} := `);
            this.field(s.value, true);
            this.write(`\n${indent}`);
          }
          this.write(`${viperName(s.variable)} := `);
          this.field(s.value);
        } else if (isTagged(s.variable.type)) {
          this.tagged(viperName(s.variable), tagName(s.variable), s.value, s.variable.type, indent);
        } else {
          this.write(`${viperName(s.variable)} := `);
          this.expression(s.value);
        }
      } else if (s.kind === 'return') {
        const type = this.fn.returnType;
        if (isTagged(type)) this.tagged('r_result', 'r_result_t', s.value, type, indent);
        else {
          this.write('r_result := ');
          this.expression(s.value);
        }
        this.write(`\n${indent}goto l_end`);
      } else if (s.kind === 'loop') {
        this.loop(s, indent);
      } else if (s.kind === 'evaluate' || s.kind === 'write-element-field') {
        throw new TypeError(`${s.kind} must be lowered to temporaries before emission`);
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
    return layout(this.fn).effects.flatMap((effect) => {
      const field = fieldIndex(this.fn, effect.field);
      const name = entryName(effect.parameter, field);
      const { span } = effect;
      const own = { name, type: this.fn.fields[field]!.type as Type, cell: this.cell(effect), span };
      // Of a nullable field, the tag too: the value alone says nothing of `null` and `undefined`.
      const tag = this.tagCell(effect);
      return tag === undefined ? [own] : [{ name: `${name}_t`, type: 'nullish' as Type, cell: tag, span }, own];
    });
  }

  // The sets that the literals of the method add to, each a local that starts as the parameter, and those of
  // the loops that hold what stood before them.
  growingSets(body: Statement[], indent: string): void {
    const types = allocatedTypes(body);
    this.grown = new Set(types);
    for (const type of types) {
      this.from(this.fn.span, 'declaration');
      this.write(`${indent}var ${grownSet(type)}: Set[Ref]\n`);
      this.from(this.fn.span, 'entry-value');
      this.write(`${indent}${grownSet(type)} := ${locations(type)}\n`);
    }
    const loops = (list: Statement[]): void => {
      for (const s of list) {
        if (s.kind === 'if') [s.thenBody, s.elseBody].forEach(loops);
        if (s.kind !== 'loop') continue;
        for (const type of allocatedTypes([s.test, s.body, s.update])) {
          this.from(s.span, 'declaration');
          this.write(`${indent}var ${setBefore(s.index, type)}: Set[Ref]\n`);
        }
        loops(s.body);
      }
    };
    loops(body);
  }

  declareEntries(indent: string): void {
    for (const { name, type, span } of this.entryValues()) {
      this.from(span, 'declaration');
      this.write(`${indent}var ${name}: ${this.type(type)}\n`);
    }
    for (const parameter of this.fn.parameters.filter(({ type }) => isArray(type))) {
      this.from(this.fn.span, 'declaration');
      this.write(`${indent}var ${lengthName(parameter.index)}: Int\n`);
      if (parameter.type !== 'record[]') continue;
      for (const { reference, fields } of recordSlots(this.fn, parameter)) {
        this.write(`${indent}var ${reference}: Ref\n`);
        for (const { name, entry, type } of fields) {
          if (this.parts(name).length > 1) this.write(`${indent}var ${entry}_t: Int\n`);
          this.write(`${indent}var ${entry}: ${this.type(type)}\n`);
        }
      }
    }
  }

  assignEntries(indent: string): void {
    for (const { name, cell, span } of this.entryValues()) {
      this.from(span, 'entry-value');
      this.write(`${indent}${name} := ${cell}\n`);
    }
    for (const parameter of this.fn.parameters.filter(({ type }) => isArray(type))) {
      this.from(this.fn.span, 'entry-value');
      const array = viperName(parameter);
      this.write(`${indent}${lengthName(parameter.index)} := js_length(${array})\n`);
      if (parameter.type !== 'record[]') continue;
      for (const { index, reference, fields } of recordSlots(this.fn, parameter)) {
        this.write(`${indent}if (${index} < js_length(${array})) {\n`);
        this.write(`${indent}  ${reference} := ${recordElement(array, String(index))}\n`);
        for (const { name, entry } of fields) {
          const parts = this.parts(name);
          if (parts.length > 1) this.write(`${indent}  ${entry}_t := ${reference}.${parts[0]}\n`);
          this.write(`${indent}  ${entry} := ${reference}.${parts.at(-1)}\n`);
        }
        this.write(`${indent}}\n`);
      }
    }
  }

  // The prelude, the helpers and the fields in front of the method, the helpers in the order of their file.
  program(...methods: string[]): Program & { offset: number } {
    // A helper brings the helpers that it calls: the iteration also visits the names that it adds.
    for (const name of this.helpers) {
      for (const other of HELPERS.keys()) if (HELPERS.get(name)!.text.includes(`${other}(`)) this.helpers.add(other);
    }
    // The facts of semantics/index.vpr are about numbers, and speak of the length through js_num_u and of whole
    // numbers through js_math_trunc.
    if (this.usesArrays) this.helpers.add('js_math_trunc');
    const used = [...HELPERS].filter(([name]) => this.helpers.has(name));
    // The conversion takes a string's length as a number, so it needs both.
    // `.length` of a string takes a length as a number, so it needs both; an array needs that conversion too.
    const number = this.usesNumber || this.usesLength || this.usesArrays;
    const string = this.usesString || this.usesLength;
    const unsigned = this.usesLength || this.usesArrays;
    const math = this.usesMath || this.usesArrays;
    const prefix = (number ? `${PRELUDE}\n` : '')
      + (string ? `${STRING_PRELUDE}\n` : '')
      + (unsigned ? `${LENGTH_PRELUDE}\n` : '')
      + (math ? `${MATH_PRELUDE}\n` : '')
      + (this.usesBits ? `${BITS_PRELUDE}\n` : '')
      + (this.usesRemainder ? `${REMAINDER_PRELUDE}\n` : '')
      + (this.usesBuiltins ? `${BUILTINS_PRELUDE}\n` : '')
      + (this.usesArrays ? `${ARRAY_PRELUDE}\n${INDEX_PRELUDE}\n` : '')
      + used.map(([, { text }]) => `${text}\n`).join('') + this.fields
      + [...this.initialisers].sort().join('');
    const members = [...used.map(([name]) => name).filter((name) => name !== 'js_num_rem'), ...methods];
    if (prefix.length + this.text.length > this.limit) throw new ProgramLimitError(this.limit);

    const lines: (Origin | undefined)[] = [];
    const headers: { name: string; line: number; callee?: number }[] = [];
    // A block of semantics/ keeps its text: its node stands on the empty line behind it.
    const block = (text: string, file: SemanticsFile, startUtf16 = 0, startByte = 0) => {
      const count = text.split('\n').length - 1;
      for (let i = 0; i < count; i++) lines.push(undefined);
      const span = { file, startByte, endByte: startByte + Buffer.byteLength(text), startUtf16, endUtf16: startUtf16 + text.length };
      lines.push({ span, origin: 'generated', reason: 'prelude' });
    };
    // The blocks in the order of the prefix.
    if (number) block(PRELUDE, 'semantics/number.vpr');
    if (string) block(STRING_PRELUDE, 'semantics/string.vpr');
    if (unsigned) block(LENGTH_PRELUDE, 'semantics/length.vpr');
    if (math) block(MATH_PRELUDE, 'semantics/math.vpr');
    if (this.usesBits) block(BITS_PRELUDE, 'semantics/bits.vpr');
    if (this.usesRemainder) block(REMAINDER_PRELUDE, 'semantics/remainder.vpr');
    if (this.usesBuiltins) block(BUILTINS_PRELUDE, 'semantics/builtins.vpr');
    if (this.usesArrays) {
      block(ARRAY_PRELUDE, 'semantics/array.vpr');
      block(INDEX_PRELUDE, 'semantics/index.vpr');
    }
    for (const [name, helper] of used) {
      headers.push({ name, line: lines.length + 1 });
      block(helper.text, helper.file, helper.startUtf16, helper.startByte);
    }
    const declared = [...this.target.fields.flatMap(({ name }) => this.parts(name)), ...elementTypesOf(this.target).flatMap(elementFields)];
    for (const _ of declared) lines.push({ span: this.target.span, origin: 'generated', reason: 'field-declaration' });
    for (const text of [...this.initialisers].sort()) {
      for (let i = text.split('\n').length - 1; i > 0; i--) lines.push({ span: this.target.span, origin: 'generated', reason: 'field-declaration' });
    }

    // The origin of a line is the one that holds where its text begins.
    const before = lines.length;
    // One entry for each line: with one too few or too many, every node behind it has the origin of another line.
    // The lines of the method are counted from its text, so only those in front of it can go wrong.
    if (before !== prefix.split('\n').length - 1) throw new TypeError('the lines in front of the method and their origins differ in number');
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
    for (const method of methods) headers.push({ name: method, line: lineAt(this.text.indexOf(`method ${method}(`)) });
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

function recordSetParameters(out: Writer): string[] {
  if (!out.recordSets) return [];
  return [
    ...out.fn.fields.flatMap(({ name }) => {
      const field = out.fieldName(name);
      return [`${recordObjects(field)}: Set[Ref]`, `${readableRecords(field)}: Set[Ref]`];
    }),
    `${entryRecords}: Set[Ref]`,
  ];
}

function recordFieldDomain(out: Writer, name: string, objects: string): string | undefined {
  const { literals, nullable } = out.fn.fields[fieldIndex(out.fn, name)]!;
  if (!literals && !nullable) return undefined;
  const [first, payload] = out.parts(name);
  const cell = `o.${payload ?? first}`;
  const tag = payload === undefined ? undefined : `o.${first}`;
  return `forall o: Ref :: {${cell}} o in ${objects} ==> ${out.domain(cell, literals, nullable, tag)}`;
}

function requireRecordSets(out: Writer): void {
  if (!out.recordSets) return;
  const { fn } = out;
  for (const parameter of fn.parameters) {
    const root = viperName(parameter);
    if (parameter.type === 'record') out.write(`\n  requires ${root} in ${entryRecords}`);
    if (parameter.type === 'record[]') {
      out.write(`\n  requires ${recordArrayMembership(root, entryRecords)}`);
      out.write(`\n  requires ${nonNullElements(root)}`);
    }
  }
  for (const { name } of fn.fields) {
    const field = out.fieldName(name);
    const objects = recordObjects(field);
    const readable = readableRecords(field);
    for (const cell of out.parts(name)) {
      out.write(`\n  requires forall o: Ref :: {o.${cell}} o in ${objects} ==> acc(o.${cell})`);
    }
    const domain = recordFieldDomain(out, name, objects);
    if (domain) out.write(`\n  requires ${domain}`);
    for (const parameter of fn.parameters.filter(({ fields }) => fields?.includes(name))) {
      const root = viperName(parameter);
      if (parameter.type === 'record') out.write(`\n  requires ${root} in ${objects}`);
      else if (parameter.type === 'record[]') out.write(`\n  requires ${recordArrayMembership(root, objects)}`);
    }
    for (const { parameter } of layout(fn).byField.get(name)!) {
      out.write(`\n  requires ${viperName(fn.parameters[parameter]!)} in ${readable}`);
    }
    for (const effect of fn.elementFieldEffects ?? []) {
      if (effect.field !== name) continue;
      const root = viperName(fn.parameters[effect.parameter]!);
      out.write(`\n  requires ${recordArrayMembership(root, readable)}`);
    }
  }
}

function returnRecordSets(out: Writer): void {
  for (const root of out.fn.parameters.filter(({ type }) => type === 'record[]')) {
    const name = viperName(root);
    out.write(`\n  ensures ${recordArrayMembership(name, entryRecords)}`);
    out.write(`\n  ensures ${nonNullElements(name)}`);
    for (const field of root.fields ?? []) {
      out.write(`\n  ensures ${recordArrayMembership(name, recordObjects(out.fieldName(field)))}`);
    }
  }
  for (const { name } of out.fn.fields) {
    const objects = recordObjects(out.fieldName(name));
    const writers = out.recordWriters(name, 'o');
    const unchanged = writers.length > 0 ? ` && !(${writers.join(' || ')})` : '';
    for (const cell of out.parts(name)) {
      elementLine(out, 'record_return', 'permission-return',
        `forall o: Ref :: {o.${cell}} o in ${objects} ==> acc(o.${cell})`);
      elementLine(out, 'record_frame', 'frame',
        `forall o: Ref :: {o.${cell}} o in ${objects}${unchanged} ==> o.${cell} == old(o.${cell})`);
    }
    const domain = recordFieldDomain(out, name, objects);
    if (domain) {
      out.from(out.fn.span, 'ensures', 'source');
      out.write('\n  ensures ');
      const start = out.text.length;
      out.write(domain);
      out.record({ kind: 'declared_type', sourceSpan: out.fn.span, start, end: out.text.length });
    }
  }
}

const header = (out: Writer, name: string) =>
  `method ${name}(${[...out.fn.parameters.flatMap((p) => out.declarations(p)),
    // A ghost parameter: the locations of the elements, which the caller has the permissions of.
    ...elementTypesOf(out.fn).map((type) => `${locations(type)}: Set[Ref]`), ...recordSetParameters(out)].join(', ')})`;

// What the method assumes: the records, one permission for each location, then the user's preconditions.
// `bounded` says that the method is proved: it then states how long each string input can be. A header that
// stands for a callee does not, so that no caller has to prove what the language already says.
function requires(out: Writer, bounded: boolean): void {
  for (const parameter of layout(out.fn).records) {
    out.from(out.fn.span, 'non-null');
    out.write(`\n  requires ${viperName(parameter)} != null`);
  }
  for (const { effect, text } of out.recordSets ? [] : permissions(out)) {
    out.from(effect.span, 'permission', 'contract', effect.id);
    out.write(`\n  requires ${text}`);
  }
  for (const parameter of out.fn.parameters) {
    if (!isArray(parameter.type)) continue;
    const array = viperName(parameter);
    const length = `js_length(${array})`;
    out.from(out.fn.span, 'non-null');
    out.write(`\n  requires ${array} != null`);
    out.from(out.fn.span, 'requires');
    out.write(`\n  requires js_ix_length(${length}) && 0 <= ${length} && ${length} <= ${MAX_ARRAY_LENGTH}`);
    // A tuple's length is a constant of the source, so it has its key.
    if (parameter.length !== undefined) out.write(`\n  requires ${length} == ${parameter.length} && js_ix_literal(${parameter.length})`);
  }
  for (const type of elementTypesOf(out.fn)) {
    out.from(out.fn.span, 'permission');
    for (const permission of everyLocation(type)) out.write(`\n  requires ${permission}`);
    for (const parameter of arraysOf(out.fn, type)) {
      const array = viperName(parameter);
      out.write(`\n  requires forall k: Int :: {js_slot(${array}, k)} 0 <= k && k < js_length(${array}) ==> js_slot(${array}, k) in ${locations(type)}`);
    }
  }
  requireRecordSets(out);
  for (const parameter of out.fn.parameters) {
    if (!parameter.literals && !parameter.nullable) continue;
    out.from(out.fn.span, 'requires');
    out.write(`\n  requires ${isArray(parameter.type) ? out.elementDomainOf(parameter) : out.domainOf(parameter)}`);
  }
  for (const effect of layout(out.fn).effects) {
    const { literals, nullable } = out.fn.fields[fieldIndex(out.fn, effect.field)]!;
    if (!literals && !nullable) continue;
    out.from(effect.span, 'requires');
    out.write(`\n  requires ${out.domain(out.cell(effect), literals, nullable, out.tagCell(effect))}`);
  }
  if (bounded && measures(out.fn)) lengthBounds(out);
  for (const clause of out.fn.requires) {
    out.from(clause.span, 'requires', 'contract', clause.id);
    out.write('\n  requires ');
    const at = out.text.length;
    out.clauseFacts(clause.expression, clause.id);
    out.expression(clause.expression, clause.id);
    out.clause(clause, at);
  }
}

// Whether the function reads `.length` anywhere.
function measures({ requires, ensures, body }: FunctionIr): boolean {
  const found = (node: unknown): boolean => typeof node === 'object' && node !== null
    && ((node as { kind?: unknown }).kind === 'length' || Object.values(node).some(found));
  return [requires, ensures, body].some(found);
}

// The payload of a tagged string without a value is arbitrary and never read, so its bound needs no tag.
function lengthBounds(out: Writer): void {
  const strings = [
    ...out.fn.parameters.filter(({ type }) => type !== 'record' && type !== 'nullish' && baseOf(type as ScalarType) === 'string')
      .map(viperName),
    ...layout(out.fn).effects.filter((effect) => out.fn.fields[fieldIndex(out.fn, effect.field)]!.type === 'string')
      .map((effect) => out.cell(effect)),
  ];
  for (const value of strings) {
    out.usesString = true;
    out.from(out.fn.span, 'requires');
    out.write(`\n  requires js_str_len(${value}) <= ${MAX_STRING_LENGTH}`);
  }
}

// An `ensures` line with its obligation. `inner` is the number of brackets that Silicon leaves out.
function ensures(out: Writer, kind: 'frame' | 'permission_return', effect: Effect | ElementEffect, text: string, inner = 0): void {
  out.from(effect.span, kind === 'frame' ? 'frame' : 'permission-return', 'contract', effect.id);
  out.write('\n  ensures ');
  const start = out.text.length;
  out.write(text);
  out.record({ kind, clauseId: effect.id, sourceSpan: effect.span, start: start + inner, end: out.text.length - inner });
}

// An `ensures` line that no effect and no clause has.
function elementLine(out: Writer, kind: 'element_frame' | 'element_return' | 'record_frame' | 'record_return', reason: 'frame' | 'permission-return', text: string): void {
  out.from(out.fn.span, reason);
  out.write('\n  ensures ');
  const start = out.text.length;
  out.write(text);
  out.record({ kind, sourceSpan: out.fn.span, start, end: out.text.length });
}

// The permissions that the caller gets back, and the fields that only readers name, which keep their values.
function returned(out: Writer): void {
  const { fn } = out;
  if (out.recordSets) {
    returnedElements(out);
    returnRecordSets(out);
    return;
  }
  // One obligation for each effect, at the line of the payload. Silicon cannot lose the tag alone: every
  // method takes and gives both. An error at its line has no obligation, so it ends the check without a proof.
  for (const { effect, text, tag } of permissions(out)) {
    if (tag) {
      out.from(effect.span, 'permission-return', 'contract', effect.id);
      out.write(`\n  ensures ${text}`);
    }
    else ensures(out, 'permission_return', effect, text);
  }
  returnedElements(out);
  const { effects, byField } = layout(fn);
  for (const effect of effects.filter(({ mode }) => mode === 'read')) {
    const writers = byField.get(effect.field)!.filter(({ mode }) => mode === 'write');
    const unless = unlessSame(fn, effect, writers);
    // Viper's `==` also for numbers: JavaScript's would miss a change from 0 to -0 and refuse a kept NaN.
    // Of a nullable field both parts in one line: negated, so that Silicon does not split it.
    const tag = out.tagCell(effect);
    const cell = out.cell(effect);
    const same = tag === undefined ? `(${cell} == old(${cell}))` : `!(${tag} != old(${tag}) || ${cell} != old(${cell}))`;
    ensures(out, 'frame', effect, unless + same, unless === '' ? 1 : 0);
  }
}

// The permissions of the elements, one line for each element type, and the elements that only readers name, which
// keep their values.
function returnedElements(out: Writer): void {
  const { fn } = out;
  const fieldReads = (fn.elementFieldEffects ?? []).map(({ id, parameter, span }) => ({ id, parameter, mode: 'read' as const, span }));
  const effects = [...(fn.elementEffects ?? []), ...fieldReads];
  if (fieldReads.length) effects.sort((a, b) => Number(a.id.slice(8, -1)) - Number(b.id.slice(8, -1)));
  const rootOf = ({ parameter }: ElementEffect) => fn.parameters[parameter]!;
  for (const type of elementTypesOf(fn)) {
    // The one obligation of the line is that of the first effect on elements of this type.
    const first = effects.find((effect) => typeOfElements(rootOf(effect).type) === type);
    const [payload, tag] = everyLocation(type);
    if (first) ensures(out, 'permission_return', first, payload!);
    else elementLine(out, 'element_return', 'permission-return', payload!);
    if (tag) out.write(`\n  ensures ${tag}`);
  }
  // A caller passes the set with the locations of all its arrays, so the method says that each of them stays but
  // those of the arrays that it writes.
  for (const type of elementTypesOf(fn)) {
    if (arraysOf(fn, type).length === 0) continue;
    const [payload, tag] = elementFields(type);
    elementLine(out, 'element_frame', 'frame', keptSinceEntry(fn, type, payload!));
    if (tag) out.write(`\n  ensures ${keptSinceEntry(fn, type, tag)}`);
  }
  for (const effect of effects.filter(({ mode }) => mode === 'read')) {
    const array = viperName(rootOf(effect));
    const type = typeOfElements(rootOf(effect).type);
    const cell = `js_slot(${array}, k).${elementField(type)}`;
    // The array keeps its elements when it is none of the written roots, which can be the same object.
    const others = effects.filter((other) => other.mode === 'write' && typeOfElements(rootOf(other).type) === type)
      .map((other) => `${array} != ${viperName(rootOf(other))}`);
    ensures(out, 'frame', effect, `${others.length === 0 ? '' : `(${others.join(' && ')}) ==> `}` +
      `forall k: Int :: {js_slot(${array}, k)} 0 <= k && k < js_length(${array}) ==> ${cell} == old(${cell})`);
  }
}

// The header of a method and its contract: of the target, and of each callee in the program of its caller.
function signature(out: Writer, name: string, bounded = false): void {
  const { returnType, returnLiterals, returnNullable } = out.fn;
  const result: Variable = { kind: 'result', index: -1, name: 'result', type: returnType };
  out.from(out.fn.span, 'method-header', 'source');
  out.write(`${header(out, name)} returns (${out.declarations(result).join(', ')})`);
  requires(out, bounded);
  returned(out);
  // The domains that the caller relies on: of the result, and of each field that can be written.
  // The type in the source states them, so the obligation is of the source.
  const declared = (condition: string) => {
    out.from(out.fn.span, 'ensures', 'source');
    out.write('\n  ensures ');
    const start = out.text.length;
    out.write(condition);
    out.record({ kind: 'declared_type', sourceSpan: out.fn.span, start: start + 1, end: out.text.length - 1 });
  };
  if (returnLiterals || returnNullable) {
    declared(out.domain('r_result', returnLiterals, returnNullable, isTagged(returnType) ? 'r_result_t' : undefined));
  }
  for (const effect of layout(out.fn).effects) {
    const { literals, nullable } = out.fn.fields[fieldIndex(out.fn, effect.field)]!;
    if ((literals || nullable) && effect.mode === 'write') declared(out.domain(out.cell(effect), literals, nullable, out.tagCell(effect)));
  }
  for (const { parameter, mode } of out.fn.elementEffects ?? []) {
    const root = out.fn.parameters[parameter]!;
    if (mode === 'write' && (root.literals || root.nullable)) declared(out.elementDomainOf(root));
  }
  for (const clause of out.fn.ensures) {
    out.from(clause.span, 'ensures', 'contract', clause.id);
    out.write('\n  ensures ');
    const at = out.text.length;
    out.clauseFacts(clause.expression, clause.id);
    const facts = out.text.length > at ? at : undefined;
    const start = out.expression(clause.expression, clause.id);
    out.clause(clause, at);
    out.mark({ kind: 'postcondition', clauseId: clause.id, sourceSpan: clause.span }, start, clause.expression, facts);
  }
}

// The method that is proved: its contract and the body of `out.fn`.
function writeMethod(out: Writer, name: string): void {
  const { fn } = out;
  signature(out, name, true);
  out.from(fn.span, 'block');
  out.write('\n{\n');
  const { temporaries, body } = inTemporaries(fn.body);
  out.declareEntries('  ');
  for (const local of [...fn.locals, ...temporaries]) {
    out.from(fn.span, local.kind === 'temporary' ? 'temporary' : 'declaration');
    for (const declaration of out.declarations(local)) out.write(`  var ${declaration}\n`);
  }
  if (out.recordSets) {
    out.write(`  var ${allocationRecords}: Set[Ref]\n`);
    for (const { name } of fn.fields) out.write(`  var ${grownRecords(out.fieldName(name))}: Set[Ref]\n`);
  }
  out.assignEntries('  ');
  if (out.recordSets) {
    out.write(`  ${allocationRecords} := Set[Ref]()\n`);
    for (const { name } of fn.fields) {
      const field = out.fieldName(name);
      out.write(`  ${grownRecords(field)} := ${recordObjects(field)}\n`);
    }
  }
  out.growingSets(body, '  ');
  out.counters = fn.parameters.some(({ type }) => isArray(type)) ? countersOf(fn, body) : undefined;
  out.statements(body, '  ');
  out.from(fn.span, 'block');
  out.write('  label l_end\n}\n');
}

export const NEVER_PROBE = 'p_never';
export const clauseProbe = (id: string) => `p_${plain(id).replace(/_$/, '')}`;

/**
 * One method for each probe, which Silicon is to refuse at its postcondition. The probe of one of the
 * `clauses` of ensures proves that clause after a call of a function that is known by its effects alone, so for any
 * result and any allowed change. `never` proves `false` of the body.
 */
export function emitProbes(
  fn: FunctionIr, { clauses, never }: { clauses: readonly string[]; never: boolean }, maxBytes: number,
): { text: string; members: string[] } {
  const { span } = fn;
  // Without clauses: a caller of it learns only what its effects and types say.
  const unknown = { file: '', symbol: fn.name, target: -1, fn: { ...fn, requires: [], ensures: [], callees: [], body: [] } };
  const all: FunctionIr = clauses.length > 0 ? { ...fn, callees: [...fn.callees, unknown] } : fn;
  const out = new Writer(all, maxBytes);
  out.callees();
  const members: string[] = [];
  const probe = (name: string, of: FunctionIr) => {
    out.fn = of;
    writeMethod(out, name);
    out.write('\n');
    members.push(name);
  };
  if (never) {
    const no: Expression = { kind: 'literal', type: 'boolean', value: false, span };
    probe(NEVER_PROBE, { ...all, ensures: [{ id: 'ensures[0]', span, expression: no }] });
  }
  const call: Expression = {
    kind: 'call', callee: fn.callees.length, type: fn.returnType, span,
    arguments: fn.parameters.map((variable): Expression => ({ kind: 'variable', variable, type: variable.type, span })),
  };
  for (const clause of fn.ensures.filter(({ id }) => clauses.includes(id))) {
    probe(clauseProbe(clause.id), { ...all, locals: [], ensures: [clause], body: [{ kind: 'return', value: call, span }] });
  }
  const program = out.program(...members);
  return { text: program.text, members: program.members };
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
  writeMethod(out, `m_${plain(fn.name)}`);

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
  const obligations = listObligations(sites);
  const quantifiedPermissionSites = out.quantifiedPermissionMarks.map(({ kind, start, end }) => {
    const silverSpan = position(offset + start, offset + end);
    const obligation = obligations.find((one) => one.kind === kind && one.silverSpan.startLine === silverSpan.startLine &&
      one.silverSpan.startColumn === silverSpan.startColumn && one.silverSpan.endLine === silverSpan.endLine &&
      one.silverSpan.endColumn === silverSpan.endColumn);
    if (!obligation) throw new Error(`the quantified ${kind} site has no obligation`);
    return { id: obligation.id, kind, silverSpan: obligation.silverSpan };
  });
  return { ...program, obligations, added: listObligations(added), quantifiedPermissionSites };
}

/** Silicon proves it exactly when no input satisfies the preconditions. */
export function emitPrecondition(fn: FunctionIr): Program {
  const out = new Writer(fn, MAX_PROGRAM_LENGTH);
  out.from(fn.span, 'method-header', 'source');
  out.write(header(out, `m_${plain(fn.name)}`));
  requires(out, true);
  out.from(fn.span, 'block');
  out.write('\n{\n');
  out.declareEntries('  ');
  out.assignEntries('  ');
  out.from(fn.span, 'vacuity-probe');
  out.write('  assert false\n');
  out.from(fn.span, 'block');
  out.write('}\n');
  const { offset, ...program } = out.program(`m_${plain(fn.name)}`);
  const position = positions(program.text);
  const quantified = new Set(fn.requires.filter(({ expression }) => quantifiersOf(expression).length > 0).map(({ id }) => id));
  const preconditionClauses = out.clauses.filter(({ clauseId }) => quantified.has(clauseId!)).map(({ start, end }) => ({
    member: program.members.at(-1)!, silverSpan: position(offset + start, offset + end),
  }));
  return { ...program, preconditionClauses };
}
