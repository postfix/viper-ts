// `++`, `--` and the compound assignments (doc/viper-ts-updates-design.md): the accepted and the refused forms,
// their lowering to the form with `=`, and Node, the typed form and the trace on random functions.
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { Work } from '../../src/evaluate.ts';
import type { Input } from '../../src/evidence/input.ts';
import type { Value } from '../../src/evidence/receipt.ts';
import { traceFunction } from '../../src/evidence/trace.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { numberText } from '../../src/values.ts';
import { lowerControl, type Controlled } from './fixtures/controlled.ts';
import { randomFunctions, type Argument } from './fixtures/updates.ts';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
const HEAD = 'interface Cell { value: bigint; open: boolean; size: number }\n';
const f = (body: string, result = 'bigint') => `${HEAD}export function f(a: Cell, x: bigint, y: number, q: boolean): ${result} {
${body}
}
`;

const ACCEPTED: [body: string, rules: string[]][] = [
  ['x++; return x;', ['add', 'assign', 'increment', 'literal-bigint', 'return']],
  ['++x; return x;', ['add', 'assign', 'increment', 'literal-bigint', 'return']],
  ['x--; return x;', ['assign', 'decrement', 'literal-bigint', 'return', 'subtract']],
  ['--x; return x;', ['assign', 'decrement', 'literal-bigint', 'return', 'subtract']],
  ['y++; return x;', ['add-number', 'assign-number', 'increment-number', 'literal-number', 'return']],
  ['--y; return x;', ['assign-number', 'decrement-number', 'literal-number', 'return', 'subtract-number']],
  ['a.value++; return x;', ['add', 'increment', 'literal-bigint', 'read-field', 'return', 'write-field']],
  ['--a.size; return x;', ['decrement-number', 'literal-number', 'read-field-number', 'return', 'subtract-number', 'write-field-number']],
  ['x += x; return x;', ['add', 'add-assign', 'assign', 'return']],
  ['x -= x; return x;', ['assign', 'return', 'subtract', 'subtract-assign']],
  ['x *= x; return x;', ['assign', 'multiply', 'multiply-assign', 'return']],
  ['x /= x; return x;', ['assign', 'divide', 'divide-assign', 'return']],
  ['x %= x; return x;', ['assign', 'remainder', 'remainder-assign', 'return']],
  ['y += y; return x;', ['add-assign-number', 'add-number', 'assign-number', 'return']],
  ['y -= y; return x;', ['assign-number', 'return', 'subtract-assign-number', 'subtract-number']],
  ['y *= y; return x;', ['assign-number', 'multiply-assign-number', 'multiply-number', 'return']],
  ['y /= y; return x;', ['assign-number', 'divide-assign-number', 'divide-number', 'return']],
  ['q &&= x > x; return x;', ['and', 'and-assign', 'assign-boolean', 'greater', 'return']],
  ['q ||= q; return x;', ['assign-boolean', 'or', 'or-assign', 'return']],
  ['a.value += x; return x;', ['add', 'add-assign', 'read-field', 'return', 'write-field']],
  ['a.open ||= q; return x;', ['or', 'or-assign', 'read-field-boolean', 'return', 'write-field-boolean']],
  ['for (let i = 0n; i < x; i++) { } return x;', ['add', 'assign', 'declare', 'for', 'increment', 'less', 'literal-bigint', 'return']],
  ['for (let i = 0; i < y; (i += 2)) { } return x;', ['add-assign-number', 'add-number', 'assign-number', 'declare-number', 'for', 'less-number', 'literal-number', 'return']],
];
for (const [body, rules] of ACCEPTED) {
  test(`an accepted update: ${body}`, LIMIT, async (t) => {
    const found = await checked(t, f(body));
    assert.deepEqual(found.rejections, []);
    assert.deepEqual(found.rules, rules);
  });
}

const asValue = (operator: string) =>
  `${operator} is supported only as a statement of its own or as the update of a for, not as a value`;
const STATEMENTS = 'the only supported expression statements are calls, assignments with = to a variable or a field, ' +
  'and ++, --, +=, -=, *=, /=, %=, &&=, ||=, &=, |=, ^=, <<=, >>= and >>>= on them';
const FOR = 'init of a for is one assignment with = to a variable or a field, and its update can also be ++, --, ' +
  '+=, -=, *=, /=, %=, &&=, ||=, &=, |=, ^=, <<=, >>= or >>>=';
const unsupported = (operator: string) => `the operator ${operator} is not supported`;

// The expected text is that of the first rejection. The refusals of a type and of a const, which TypeScript
// reports too, are in subset.test.ts, whose check keeps the type errors.
const REFUSED: [body: string, span: string, message: string][] = [
  ['return x++;', 'x++', asValue('++')],
  ['return --x;', '--x', asValue('--')],
  ['return (x += 1n);', 'x += 1n', asValue('+=')],
  ['let z = 0n; z = x++; return z;', 'x++', asValue('++')],
  ['let z = 0n; z += x++; return z;', 'x++', asValue('++')],
  ['while (x-- > 0n) { } return x;', 'x--', asValue('--')],
  ['for (; q; x = x++) { } return x;', 'x++', asValue('++')],
  // A compound assignment that is not supported: the message names it, wherever it stands.
  // TypeScript itself refuses `>>>=` on a bigint: subset.test.ts has it on a number.
  ...['**=', '<<=', '>>=', '&=', '|=', '^='].map((token): [string, string, string] =>
    [`x ${token} 1n; return x;`, `x ${token} 1n;`, unsupported(token)]),
  ['q ??= q; return x;', 'q ??= q;', unsupported('??=')],
  ['for (; q; x **= 2n) { } return x;', 'x **= 2n', unsupported('**=')],
  // The init of a for takes only `=`, as for every compound form that is supported.
  ['for (x <<= 1n; q; ) { } return x;', 'x <<= 1n', FOR],
  ['return (x &= 1n);', 'x &= 1n', '&= is supported only as a statement of its own or as the update of a for, not as a value'],
  ['(x++); return x;', '(x++);', STATEMENTS],
  ['(x) += 1n; return x;', '(x) += 1n;', STATEMENTS],
  ['(a.value)++; return x;', '(a.value)++;', STATEMENTS],
  ['for (x++; q; ) { } return x;', 'x++', FOR],
  ['for (; q; x++, x++) { } return x;', 'x++, x++', FOR],
];
for (const [body, span, message] of REFUSED) {
  test(`a refused update: ${body}`, LIMIT, async (t) => {
    const source = f(body);
    const found = await checked(t, source);
    const [first] = found.rejections;
    assert.ok(first, 'accepted');
    assert.deepEqual([found.reasonCode, first.message, source.slice(first.range!.start, first.range!.end)],
      ['UNSUPPORTED_SYNTAX', message, span]);
  });
}

// Design "Updates": the value, its literal one and so the division's obligation stand at the operation, without
// the semicolon or the parentheses that the statement or the `for` has around it.
test('the operation of an update has the span of the operation, and the assignment that of the statement', LIMIT, async () => {
  const body = 'x /= y; a.value %= y; x++; a.value--; for (; x > 0n; (x /= 2n)) { } return x;';
  const source = `${HEAD}export function f(a: Cell, x: bigint, y: bigint): bigint { ${body} }\n`;
  const [fn] = await lowerControl(source, [{ symbol: 'f', effects: ['w a.value'], invariants: [['true']] }]);
  const text = ({ startUtf16, endUtf16 }: { startUtf16: number; endUtf16: number }) => source.slice(startUtf16, endUtf16);
  const divisions = emitProgram(fn!).obligations.filter(({ kind }) => kind === 'source_division');
  assert.deepEqual(divisions.map(({ sourceSpan }) => text(sourceSpan)), ['x /= y', 'a.value %= y', 'x /= 2n']);
  const updates = fn!.body.flatMap((s) => ((s.kind === 'assign' || s.kind === 'write') && s.value.kind === 'binary' ? [s] : []));
  assert.deepEqual(updates.map((s) => [text(s.span), text(s.value.span),
    s.value.kind === 'binary' && text(s.value.right.span)]), [
    ['x /= y;', 'x /= y', 'y'],
    ['a.value %= y;', 'a.value %= y', 'y'],
    ['x++;', 'x++', 'x++'],
    ['a.value--;', 'a.value--', 'a.value--'],
  ]);
});

// Lowers `f` of two sources that differ only in how they write their updates.
async function both(sources: string[], contracts: Controlled[]): Promise<{ text: string; obligations: unknown[] }[]> {
  return Promise.all(sources.map(async (source) => {
    const fn = (await lowerControl(source, contracts)).at(-1)!;
    const { text, obligations } = emitProgram(fn);
    return { text, obligations: obligations.map(({ kind, silverSpan }) => [kind, silverSpan]) };
  }));
}

const BUMP = 'export function bump(p: Cell): bigint { p.value = p.value + 1n; return p.value; }\n';
const EQUIVALENT: Record<string, [short: string, long: string]> = {
  'a parameter that is only incremented gets its copy': ['x++; return x;', 'x = x + 1n; return x;'],
  'the field is read before the call on the right': ['a.value += bump(a); return a.value;', 'a.value = a.value + bump(a); return a.value;'],
  'a number field': ['a.size--; return x;', 'a.size = a.size - 1; return x;'],
  'a division keeps its obligation': ['x /= x; x %= x + 1n; return x;', 'x = x / x; x = x % (x + 1n); return x;'],
  'a right side that is skipped': ['a.open &&= 1n / x > 0n; return x;', 'a.open = a.open && 1n / x > 0n; return x;'],
  'the update of a for': ['let s = 0n; for (let i = 0n; i < x; ++i) { s += i; } return s;',
    'let s = 0n; for (let i = 0n; i < x; i = i + 1n) { s = s + i; } return s;'],
};
for (const [name, [short, long]] of Object.entries(EQUIVALENT)) {
  test(`an update gives the program of the long form: ${name}`, LIMIT, async () => {
    const contracts: Controlled[] = [{ symbol: 'bump', effects: ['w p.value'] }, {
      symbol: 'f', effects: ['w a.value', 'w a.open', 'w a.size'], ensures: ['result === result'],
      ...(short.includes('for (') && { invariants: [['true']] }),
    }];
    const [found, expected] = await both([short, long].map((body) => HEAD + BUMP + f(body).slice(HEAD.length)), contracts);
    assert.deepEqual(found, expected);
  });
}

const encode = (value: bigint | number | boolean): Value =>
  typeof value === 'number' ? { type: 'number', value: numberText(value) }
    : typeof value === 'bigint' ? { type: 'bigint', value: String(value) } : { type: 'boolean', value };

// The arguments as an input; two arguments that are one object are one object of it.
function inputOf(args: Argument[]): Input {
  const refs = new Map<object, string>();
  const values = args.map((value): Input['arguments'][number] => {
    if (typeof value !== 'object') return encode(value);
    if (!refs.has(value)) refs.set(value, `o${refs.size}`);
    return { type: 'record', ref: refs.get(value)! };
  });
  const objects = [...refs].map(([object, id]) =>
    ({ id, fields: Object.fromEntries(Object.entries(object).map(([name, value]) => [name, encode(value)])) }));
  return { arguments: values, objects };
}

function inNode(source: string, name: string): (...args: Argument[]) => bigint | number {
  const code = stripTypeScriptTypes(source.replaceAll('export function', 'function'));
  return new Function(`${code}\nreturn ${name};`)() as (...args: Argument[]) => bigint | number;
}

function compare(fn: FunctionIr, source: string, args: Argument[], name: string): void {
  const input = inputOf(args);
  // The same aliases on a copy that Node writes to.
  const copies = new Map<object, object>();
  const own = args.map((value) => {
    if (typeof value !== 'object') return value;
    if (!copies.has(value)) copies.set(value, { ...value });
    return copies.get(value) as typeof value;
  });
  const trace = traceFunction(fn, input, new Work(1_000_000));
  let result: bigint | number;
  try {
    result = inNode(source, fn.name)(...own);
  } catch (error) {
    assert.equal((error as Error).message, 'Division by zero', name);
    assert.equal(trace.end, 'division-by-zero', name);
    return;
  }
  assert.equal(trace.end, 'returned', name);
  if (trace.end !== 'returned') return;
  assert.deepEqual(trace.value, encode(result), name);
  assert.deepEqual(trace.heap, inputOf(own).objects, name);
}

for (const type of ['bigint', 'number'] as const) {
  test(`Node, the trace and the long form agree on random functions with updates on ${type}`, LIMIT, async () => {
    const { short, long, contracts, functions } = randomFunctions(type, 40, 20261225);
    const lowered = await lowerControl(short, contracts);
    const expected = await lowerControl(long, contracts);
    for (const { name, inputs } of functions) {
      const at = lowered.findIndex((fn) => fn.name === name);
      assert.equal(emitProgram(lowered[at]!).text, emitProgram(expected[at]!).text, name);
      for (const [i, args] of inputs.entries()) compare(lowered[at]!, short, args, `${name} input ${i}`);
    }
  });
}
