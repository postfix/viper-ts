import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runRunner, type RunnerRun } from '../../src/backend/runner.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitPrecondition, emitProgram } from '../../src/silver/emit.ts';
import { judgeProof, preconditionErrors } from '../../src/silver/obligations.ts';
import { lowerControl, type Controlled } from '../unit/fixtures/controlled.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { FORMS, HEAP_FORMS, method, NUMBER_FIELD_FORMS, NUMBER_FORMS, shapes, type Form, type Shape } from './fixtures/shapes.ts';
import { together } from './fixtures/together.ts';
import { hostTools, temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

const ABS = 'return x < 0n ? -x : x;';
const GUARDED = 'if (b === 0n) { return 0n; }\n  return a / b;';

// name, function body and contract. A function takes the parameters in PARAMETERS.
const CASES: [string, string, string, Omit<Example, 'symbol'>][] = [
  ['abs', 'x: bigint', ABS, { ensures: ['result >= 0n', 'result === x || result === -x'] }],
  ['abs_false', 'x: bigint', ABS, { ensures: ['result >= 0n', '((result > 0n))'] }],
  ['guarded', 'a: bigint, b: bigint', GUARDED, { ensures: ['b === 0n || result === a / b', 'b !== 0n || result === 0n'] }],
  ['guarded_false', 'a: bigint, b: bigint', GUARDED, { ensures: ['b !== 0n || result === 1n'] }],
  ['unguarded', 'a: bigint, b: bigint', 'return a % b;', { ensures: ['result === result'] }],
  ['in_clause', 'a: bigint, b: bigint', 'return a;', { ensures: ['result === a / b'] }],
  ['in_requires', 'a: bigint, b: bigint', 'return a;', { requires: ['a % b === 0n'], ensures: ['result === a'] }],
  // Silicon must name the whole clause, not the part of it that fails.
  ['conjunct', 'x: bigint', 'return x;', { ensures: ['result === x && result > 0n', 'x > 0n ? result > 0n && x > 1n : true'] }],
  ['shadow_false', 'x: bigint', 'let r = x; { let r = 5n; } return r;', { ensures: ['result === 5n'] }],
  ['assigned_false', 'x: bigint', 'x = x + 1n; return x;', { ensures: ['result === x'] }],
  ['assigned', 'x: bigint', 'x = x + 1n; return x;', { ensures: ['result === old(x) + 1n'] }],
  ['early_false', 'x: bigint', 'if (x > 0n) { return 1n; } return 0n;', { ensures: ['result === 0n'] }],
  // A division wherever an expression can stand.
  ['in_condition', 'a: bigint, b: bigint', 'if (a / b > 0n) { return 1n; } return 0n;', { ensures: ['result >= 0n'] }],
  ['in_branch', 'a: bigint, b: bigint', 'return a > 0n ? a / b : 0n;', { ensures: ['result === result'] }],
  ['right_of_and', 'a: bigint, b: bigint', 'const p = a > 0n && a % b === 0n; return p ? 1n : 0n;',
    { ensures: ['result >= 0n'] }],
  ['nested', 'a: bigint, b: bigint', 'return b === 0n ? 0n : a / (a / b);', { ensures: ['result === result'] }],
  ['guarded_everywhere', 'a: bigint, b: bigint',
    'if (b !== 0n && a / b > 0n) { return b === 0n ? a % b : a / b; } return b === 0n || a % b === 0n ? 0n : 1n;',
    { requires: ['b === 0n || a / b === a / b'], ensures: ['b === 0n ? true : result >= 0n'] }],
  // A comparison starts at its left operand without the brackets in front of it.
  ['floor_false', 'a: bigint, b: bigint', 'return a / 2n;', { ensures: ['result * 2n <= a'] }],
  // A branch with nothing in it, behind a negated condition, once crashed Silicon.
  ...Object.entries({
    empty_then: 'if (!(x > 0n)) { } x = 1n;',
    empty_then_else: 'if (!(x > 0n)) { } else { x = 1n; } x = 1n;',
    empty_then_else_if: 'if (!(x > 0n)) { } else if (x > 1n) { x = 1n; } x = 1n;',
    empty_else: 'if (!(x > 0n)) { x = 1n; } else { } x = 1n;',
    empty_both: 'if (!(x > 0n)) { } else { } x = 1n;',
    empty_block: 'if (!(x > 0n)) { { } } else { x = 1n; } x = 1n;',
    only_declaration: 'if (!(x > 0n)) { const y = 1n; } x = 1n;',
    empty_nested: 'if (!(x > 0n)) { if (!(x > 1n)) { } } x = 1n;',
    empty_unequal: 'if (x !== 0n) { } x = 1n;',
  }).flatMap(([name, body]): typeof CASES => [
    [name, 'x: bigint', `${body} return x;`, { ensures: ['result === 1n'] }],
    [`${name}_false`, 'x: bigint', `${body} return x;`, { ensures: ['result === 2n'] }],
  ]),
  // Left operands in brackets, under a comparison: Silicon starts the clause at the operand itself.
  ['left_sum', 'x: bigint', 'return x;', { ensures: ['x + 1n < result'] }],
  ['left_minus', 'x: bigint', 'return x;', { ensures: ['-x < result'] }],
  ['left_product', 'x: bigint', 'return x;', { ensures: ['result * 2n > x'] }],
  ['left_conditional', 'x: bigint', 'return x;', { ensures: ['(x > 0n ? x : -x) > result'] }],
  ['left_deep', 'x: bigint', 'return x;', { ensures: ['(x + 1n) * 2n - 3n > result'] }],
  ['late_false', 'x: bigint', 'if (x > 0n) { return 1n; } return 0n;', { ensures: ['result === 1n'] }],
];

// A division on `bigint` among number forms, with the real meaning of the prelude. No number shape below
// holds one. Each function has its division in one place: the body, `ensures` or `requires`.
const NUMBER_DIVISIONS: typeof CASES = [
  ['number_source', 'x: number, n: bigint, m: bigint', 'return n / m > 5n ? x : -x;', {}],
  ['number_ensures', 'x: number, n: bigint, m: bigint', 'return x;', { ensures: ['(n / m > 5n ? x : -x) < 3'] }],
  ['number_requires', 'x: number, n: bigint, m: bigint', 'return x;', { requires: ['(x < 1 ? n / m : n % m) > 0n'] }],
];

const ALL = [...CASES, ...NUMBER_DIVISIONS];
const lowered = lower(
  ALL.map(([name, parameters, body]) =>
    `export function ${name}(${parameters}): ${parameters.includes('number') ? 'number' : 'bigint'} {\n  ${body}\n}`).join('\n'),
  ALL.map(([symbol, , , contract]) => ({ symbol, ...contract })),
);
const of = async (name: string) => (await lowered).find((fn) => fn.name === name)!;

let files = 0;
async function prove(text: string): Promise<RunnerRun> {
  const programPath = join(folder, `p${files++}.vpr`);
  writeFileSync(programPath, text);
  return runRunner({ ...hostTools(), programPath, workDir: folder, timeoutMs: 600_000 });
}

// The obligations that Silicon rejected, each as its kind and clause.
async function rejected(fn: FunctionIr): Promise<string[]> {
  const { text, members, obligations } = emitProgram(fn);
  const run = await prove(text);
  const why = `${fn.name}: ${run.log}${JSON.stringify(run.result?.errors)}\n${text}`;
  assert.ok(run.outcome === 'success' || run.outcome === 'verification_failure', why);
  assert.deepEqual([...run.result!.checkedMembers].sort(), [...members].sort(), why);
  const judged = judgeProof(obligations, run);
  assert.deepEqual(judged.unmatched, [], why);
  const found = judged.obligations.filter((o) => o.state === 'REJECTED');
  assert.equal(run.outcome === 'success', found.length === 0, why);
  if (run.outcome === 'success') assert.ok(judged.obligations.every((o) => o.state === 'PROVED'), why);
  return found.map((o) => `${o.kind} ${o.clauseId ?? '-'}`);
}

const expect = (name: string, expected: string[]) =>
  test(`${name}: ${expected.join(', ') || 'proved'}`, LIMIT, async () => assert.deepEqual(await rejected(await of(name)), expected));

expect('abs', []);
expect('abs_false', ['postcondition ensures[1]']);
expect('guarded', []);
expect('guarded_false', ['postcondition ensures[0]']);
expect('unguarded', ['source_division -']);
expect('in_clause', ['contract_division ensures[0]']);
expect('in_requires', ['contract_division requires[0]']);
expect('conjunct', ['postcondition ensures[0]', 'postcondition ensures[1]']);
expect('shadow_false', ['postcondition ensures[0]']);
expect('assigned_false', ['postcondition ensures[0]']);
expect('assigned', []);
expect('early_false', ['postcondition ensures[0]']);
expect('late_false', ['postcondition ensures[0]']);
for (const [name] of CASES.filter(([name]) => name.startsWith('empty_') || name.startsWith('only_'))) {
  expect(name, name.endsWith('_false') ? ['postcondition ensures[0]'] : []);
}
for (const name of ['left_sum', 'left_minus', 'left_product', 'left_conditional', 'left_deep']) {
  expect(name, ['postcondition ensures[0]']);
}
expect('floor_false', ['postcondition ensures[0]']);
expect('in_condition', ['source_division -']);
expect('in_branch', ['source_division -']);
expect('right_of_and', ['source_division -']);
expect('nested', ['source_division -']);
expect('guarded_everywhere', []);
expect('number_source', ['source_division -']);
expect('number_ensures', ['contract_division ensures[0]']);
// Both branches divide, and each division is an obligation of its own.
expect('number_requires', ['contract_division requires[0]', 'contract_division requires[0]']);

test('the precondition program is proved only when no input satisfies the preconditions', LIMIT, async () => {
  const [impossible, divides, possible] = await lower(
    ['f', 'g', 'h'].map((name) => `function ${name}(x: bigint): bigint { return x; }`).join(' '),
    [{ symbol: 'f', requires: ['x > 0n', 'x < 0n'] }, { symbol: 'g', requires: ['1n / x === 0n'] },
      { symbol: 'h', requires: ['x > 0n'] }]);
  const none = await prove(emitPrecondition(impossible!).text);
  assert.equal(none.outcome, 'success', none.log.toString());
  assert.deepEqual(none.result!.checkedMembers, ['m_f']);
  const some = await prove(emitPrecondition(divides!).text);
  assert.equal(some.outcome, 'verification_failure', some.log.toString());
  assert.deepEqual(preconditionErrors(some.result!.errors), []);
  // Witnesses come from this: the parameter's name in the program.
  assert.ok(some.result!.errors.some((e) => e.counterexample?.['v0_x'] !== undefined), JSON.stringify(some.result!.errors));
  // Only here does the failure come from the assert: `1n / x` above can fail by itself.
  const plain = await prove(emitPrecondition(possible!).text);
  assert.equal(plain.outcome, 'verification_failure', plain.log.toString());
});

// Where Silicon says that an expression starts depends on its form and on the forms at its left end.
// Every form in every place of every form, and a sample of three deep; all of them take half an hour.
const sampled = (all: Shape[]) =>
  all.map((shape, i) => ({ shape, i })).filter(({ shape, i }) => !/ (left|right) /.test(shape.name) || i % 40 === 0);

// Without the meaning of the two domains and their functions, as only positions count: each place has the
// same length as before. This never proves a claim about numbers.
const blanked = (text: string) => text.replace(/ interpretation (\([^\n]*?"\)|"[^"\n]*")/g, (found) => ' '.repeat(found.length));

// The number forms inside each other and inside and around the others.
const holding = (all: Form[], wanted: Form[]) =>
  shapes(all).filter(({ name }) => wanted.some((form) => name.includes(form.name)));

const SAMPLES = [
  { of: '', sample: sampled(shapes()), numbers: false, edit: (text: string) => text },
  { of: ' with numbers', sample: sampled(holding([...FORMS, ...NUMBER_FORMS], NUMBER_FORMS)), numbers: true, edit: blanked },
  // Field reads, also at entry, and the forms on records, inside each other and around the others.
  { of: ' with records', sample: sampled(holding([...FORMS, ...HEAP_FORMS], HEAP_FORMS)), numbers: false,
    edit: (text: string) => text },
  { of: ' with number fields', sample: sampled(holding([...FORMS, ...NUMBER_FORMS, ...NUMBER_FIELD_FORMS], NUMBER_FIELD_FORMS)),
    numbers: true, edit: blanked },
];

test('blanking takes every interpretation out of the prelude and keeps the length', () => {
  const prelude = readFileSync(new URL('../../semantics/number.vpr', import.meta.url), 'utf8');
  assert.equal(blanked(prelude).length, prelude.length);
  assert.doesNotMatch(blanked(prelude), /interpretation|SMTLIB|"/);
});

for (const { of, sample, numbers, edit } of SAMPLES) {
  // No number shape holds a bigint division, so an unguarded number sample would be the same program. The
  // record shapes have the divisions of the first sample.
  for (const guarded of of === '' ? [true, false] : [true]) {
    const name = guarded ? 'no division fails' : 'any divisor may be zero';
    test(`each error is at exactly one obligation, when ${name}${of}`, LIMIT, async () => {
      const { text, obligations } = together(sample.map(({ shape, i }) => method(`s${i}`, shape, guarded)));
      assert.equal(text.includes('domain JSNumber'), numbers);
      const got = await prove(edit(text));
      assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 3)));
      const lines = text.split('\n');
      const stray = got.result!.errors.filter((error) => obligations.filter((o) =>
        (o.kind === 'postcondition' ? 'postcondition.violated' : 'application.precondition') === error.kind &&
        o.silverSpan.startLine === error.start!.line && o.silverSpan.startColumn === error.start!.column &&
        o.silverSpan.endLine === error.end!.line && o.silverSpan.endColumn === error.end!.column).length !== 1);
      assert.deepEqual(stray.map((e) => `${e.kind} ${e.start!.column}-${e.end!.column} ${lines[e.start!.line - 1]}`), []);
      // Nearly every shape can be false; the others are true for every input.
      assert.ok(got.result!.errors.length > sample.length * 0.8, `${got.result!.errors.length} errors`);
      assert.deepEqual(judgeProof(obligations, got).unmatched, []);
    });
  }
}

// The same positions with the real meaning of the number forms, one method for each clause.
const NUMBER_CLAUSES = [
  'x < y', '-x < y', 'result !== x', '!(x !== y)', '(x !== y) === p', '(x < y) && p', 'p || (x !== y)',
  '((x !== y) && p) || (x > z)', '(x !== y) ? p : (y <= z)', '(p ? x : y) < z',
];

test('a false number clause is rejected at its position', LIMIT, async () => {
  const clauses = NUMBER_CLAUSES.map((clause, i) => ({ symbol: `n${i}`, ensures: [clause] }));
  const programs = await lower(clauses.map(({ symbol }) =>
    `export function ${symbol}(x: number, y: number, z: number, p: boolean): number { return z; }`).join('\n'), clauses);
  const { text, obligations } = together(programs);
  const got = await prove(text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, []);
  assert.deepEqual(judged.obligations.map((o) => o.state), NUMBER_CLAUSES.map(() => 'REJECTED'));
});

// The clauses of a record function with their real meaning, one method for each: whether it is proved.
const HEAP_CLAUSES: [string, boolean][] = [
  ['a.open', false], ['old(a.open)', false], ['a === b', false], ['a !== b', false], ['!a.open', false],
  ['a.value < 0n', false], ['old(a.value) < 0n', false], ['old(a.value) + 1n === a.value', true],
  ['(p ? a : b) === a', false], ['a === b ? a.open : old(b.open)', false], ['a.open === old(a.open)', true],
  ['b.value === old(b.value)', false], ['b.value === old(b.value) || a === b', true],
  ['a === b ? b.value === old(a.value) + 1n : b.value === old(b.value)', true],
];
const RECORDS = 'a: { value: bigint; open: boolean }, b: { value: bigint; open: boolean }, p: boolean';
const record = (symbol: string) =>
  `export function ${symbol}(${RECORDS}): boolean { a.value = a.value + 1n; return p; }`;
const HEAP_EFFECTS = ['w a.value', 'r a.open', 'r b.value', 'r b.open'];

test('a clause on records has its real meaning, and each rejection is at its position', LIMIT, async () => {
  const examples = HEAP_CLAUSES.map(([clause], i) => ({ symbol: `h${i}`, effects: HEAP_EFFECTS, ensures: [clause] }));
  const programs = await lower(examples.map(({ symbol }) => record(symbol)).join('\n'), examples);
  const { text, obligations } = together(programs);
  const got = await prove(text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], text);
  const rejected = new Set(judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [obligations[i]!.member] : [])));
  assert.deepEqual(HEAP_CLAUSES.map(([clause], i) => [clause, !rejected.has(`m_h${i}`)]), HEAP_CLAUSES);
});

// A frame and a returned permission can only be rejected by a fault: a statement put in front of the end of
// the body, without a check, changes a field or gives the permission away. Silicon must name the line of the
// obligation, with and without its condition. The roots of a returned permission write, so that no frame reads
// the field whose permission is gone.
const END = '  r_result := true\n';
const FAULTS: [string, string, string[], string][] = [
  ['frame', 'v0_a.f0_value := v0_a.f0_value + 1', ['r a.value'], 'effects[0]'],
  ['frame', 'if (v1_b != v0_a) { v1_b.f0_value := v1_b.f0_value + 1 }', ['w a.value', 'r b.value'], 'effects[1]'],
  ['permission_return', 'exhale acc(v0_a.f0_value)', ['w a.value', 'w b.value'], 'effects[0]'],
  ['permission_return', 'if (v1_b != v0_a) { exhale acc(v1_b.f0_value) }', ['w a.value', 'w b.value'], 'effects[1]'],
];

test('a frame and a returned permission are rejected at their positions, with and without a condition', LIMIT, async () => {
  const symbols = FAULTS.map((_, i) => `g${i}`);
  const programs = await lower(symbols.map((symbol) =>
    `export function ${symbol}(a: { value: bigint }, b: { value: bigint }): boolean { return true; }`).join('\n'),
  FAULTS.map(([, , effects], i) => ({ symbol: symbols[i]!, effects })));
  const { text, obligations } = together(programs, (methodText, fn) => {
    assert.ok(methodText.includes(END), methodText);
    return methodText.replace(END, `  ${FAULTS[symbols.indexOf(fn.name)]![1]}\n${END}`);
  });
  const got = await prove(text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], text);
  assert.deepEqual(judged.obligations.flatMap((o, i) => (o.state === 'REJECTED'
    ? [`${obligations[i]!.member} ${o.kind} ${o.clauseId}`] : [])),
  FAULTS.map(([kind, , , clause], i) => `m_g${i} ${kind} ${clause}`), text);
});

// Every form of a clause as the invariant of a loop. An error of an invariant is at the same place at the
// start and after a round; the text of each entry error is that of its clause.
function inLoop(fn: FunctionIr): FunctionIr {
  const { span } = fn;
  return {
    ...fn, ensures: [], body: [{
      kind: 'loop', form: 'while', index: 0, test: [], condition: { kind: 'literal', type: 'boolean', value: false, span },
      body: [], update: [], invariants: fn.ensures, scope: [], span,
    }, ...fn.body],
  };
}

for (const { of, sample, numbers, edit } of SAMPLES) {
  test(`each clause form in an invariant is rejected at its position${of}`, LIMIT, async () => {
    let errors = 0;
    // In groups: the time of one program grows much faster than the number of its loops.
    for (let at = 0; at < sample.length; at += 60) {
      const part = sample.slice(at, at + 60);
      const { text, obligations } = together(part.map(({ shape, i }) => inLoop(method(`s${i}`, shape, true))));
      if (at === 0) assert.equal(text.includes('domain JSNumber'), numbers);
      const got = await prove(edit(text));
      assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 3)));
      const lines = text.split('\n');
      const stray = got.result!.errors.filter((error) => obligations.filter((o) => o.kind === 'invariant_entry' &&
        error.kind === 'invariant.not.established' &&
        o.silverSpan.startLine === error.start!.line && o.silverSpan.startColumn === error.start!.column &&
        o.silverSpan.endLine === error.end!.line && o.silverSpan.endColumn === error.end!.column).length !== 1);
      assert.deepEqual(stray.map((e) => `${e.kind} ${e.start!.column}-${e.end!.column} ${lines[e.start!.line - 1]}`), []);
      assert.deepEqual(judgeProof(obligations, got).unmatched, []);
      errors += got.result!.errors.length;
    }
    assert.ok(errors > sample.length * 0.8, `${errors} errors`);
  });
}

// Each line and check of a loop or a call. `rejected` requires each error to be at exactly one obligation.
const CELLS = `interface Cell { value: bigint }
export function half(x: bigint): bigint { return x; }
export function zero(a: Cell): bigint { a.value = 0n; return 0n; }
`;
const HALF: Controlled = { symbol: 'half', requires: ['x >= 0n'] };
const ZERO: Controlled = { symbol: 'zero', effects: ['w a.value'], ensures: ['a.value === 0n'] };

// name, parameters, body and contract of a caller, and what Silicon rejects.
const INSIDE: [string, string, string, Omit<Controlled, 'symbol'>, string[]][] = [
  ['entry', 'n: bigint', 'let i = n; while (i > 0n) { i = i - 1n; }',
    { invariants: [['i >= 0n']] }, ['invariant_entry invariants[0].clauses[0]']],
  ['kept', 'n: bigint', 'let i = 0n; while (i < n) { i = i - 1n; }', { invariants: [['((i >= 0n))']] },
    ['invariant_kept invariants[0].clauses[0]']],
  ['kept_field', 'a: Cell, n: bigint', 'for (let i = 0n; i < n; i = i + 1n) { a.value = a.value + 1n; }',
    { effects: ['w a.value'], invariants: [['old(a.value) === a.value']] }, ['invariant_kept invariants[0].clauses[0]']],
  ['nested', 'n: bigint', 'let i = 0n; while (i < n) { let j = 0n; while (j < n) { j = j + 1n; i = i - 1n; } i = i + 1n; }',
    { invariants: [['i >= 0n'], ['i >= 0n']] }, ['invariant_kept invariants[1].clauses[0]']],
  ['call_effect', 'a: Cell, b: Cell, n: bigint', 'let i = 0n; while (i < n) { zero(b); i = i + 1n; }',
    { effects: ['w a.value', 'r b.value'], invariants: [['true']] }, ['frame effects[1]', 'call_effect -']],
  ['call_requires', 'n: bigint', 'let i = 0n; while (i < n) { i = i + half(i - 1n); }', { invariants: [['true']] },
    ['call_requires -']],
  // The check of a read of a local: \`c\` is the object of \`b\`, whose field the function may not read.
  ['read_line', 'a: Cell, b: Cell', 'const c = b; while (false) { }', { effects: ['r a.value'], invariants: [['c.value === c.value']] },
    ['loop_frame_entry -']],
];

test('each invariant and check inside a loop is rejected by its obligation', LIMIT, async () => {
  const source = CELLS + INSIDE.map(([name, parameters, body]) =>
    `export function ${name}(${parameters}): bigint { ${body} return 0n; }`).join('\n');
  const programs = (await lowerControl(source,
    [HALF, ZERO, ...INSIDE.map(([symbol, , , contract]) => ({ symbol, ...contract }))])).slice(2);
  const found: [string, string[]][] = [];
  for (const [i, fn] of programs.entries()) found.push([INSIDE[i]![0], await rejected(fn)]);
  assert.deepEqual(found, INSIDE.map(([name, , , , expected]) => [name, expected]));
});

// A line that no source program can make false: a statement without a check, put into the body. A permission
// line is tested where both roots are written: a frame line reads its field, and without the permission Silicon
// would call the frame line not well-formed.
const WRITES = 'a.value = 1n; b.value = 1n;';
const READS = 'const x = a.value;';
const LINE_FAULTS: [string, 'start' | 'round', string, string[], string][] = [
  ['loop_permission_entry', 'start', 'exhale acc(v0_a.f0_value)', ['w a.value', 'w b.value'], WRITES],
  ['loop_permission_entry', 'start', 'if (v1_b != v0_a) { exhale acc(v1_b.f0_value) }', ['w a.value', 'w b.value'], WRITES],
  ['loop_permission_kept', 'round', 'exhale acc(v0_a.f0_value)', ['w a.value', 'w b.value'], WRITES],
  ['loop_permission_kept', 'round', 'if (v1_b != v0_a) { exhale acc(v1_b.f0_value) }', ['w a.value', 'w b.value'], WRITES],
  ['loop_frame_kept', 'round', 'v0_a.f0_value := v0_a.f0_value + 1', ['r a.value', 'w b.value'], READS],
  ['loop_frame_kept', 'round', 'if (v1_b != v0_a) { v1_b.f0_value := v1_b.f0_value + 1 }', ['w a.value', 'r b.value'], READS],
];

test('each permission line and frame line of a loop is rejected at its position', LIMIT, async () => {
  for (const [i, [kind, when, statement, effects, body]] of LINE_FAULTS.entries()) {
    const fns = await lowerControl(`interface Cell { value: bigint }
      export function f(a: Cell, b: Cell, p: boolean): bigint { while (p) { ${body} } return 0n; }`,
    [{ symbol: 'f', effects, invariants: [['true']] }]);
    const { text, obligations } = emitProgram(fns[0]!);
    const before = when === 'start' ? '  label l_loop0\n' : '  }\n  label l_exit0\n';
    assert.ok(text.includes(before), text);
    const faulty = text.replace(before, `  ${statement}\n${before}`);
    const line = text.slice(0, text.indexOf(before)).split('\n').length;
    const shifted = obligations.map((o) => (o.silverSpan.startLine < line ? o : {
      ...o, silverSpan: { ...o.silverSpan, startLine: o.silverSpan.startLine + 1, endLine: o.silverSpan.endLine + 1 },
    }));
    const run = await prove(faulty);
    assert.equal(run.outcome, 'verification_failure', `${i}: ${run.log}\n${faulty}`);
    const judged = judgeProof(shifted, run);
    assert.deepEqual(judged.unmatched, [], faulty);
    assert.deepEqual([...new Set(judged.obligations.filter((o) => o.state === 'REJECTED').map((o) => o.kind))], [kind],
      `${i}: ${faulty}`);
  }
});

// The line of a variable that only holds new objects: false once the variable is given a parameter.
test('the line that a variable is no record parameter is rejected at its position, at the start and in the round', LIMIT, async () => {
  const fns = await lowerControl(`interface Cell { value: bigint }
    export function f(a: Cell, b: Cell, p: boolean): bigint { let c: Cell = { value: 1n }; while (p) { c = { value: 2n }; } return 0n; }`,
  [{ symbol: 'f', effects: ['w a.value', 'w b.value'], invariants: [['true']] }]);
  const { text, obligations } = emitProgram(fns[0]!);
  for (const [kind, before] of [['loop_frame_entry', '  label l_loop0\n'], ['loop_frame_kept', '  }\n  label l_exit0\n']] as const) {
    for (const parameter of ['v0_a', 'v1_b']) {
      assert.ok(text.includes(before), text);
      const faulty = text.replace(before, `  v3_c := ${parameter}\n${before}`);
      const line = text.slice(0, text.indexOf(before)).split('\n').length;
      const shifted = obligations.map((o) => (o.silverSpan.startLine < line ? o : {
        ...o, silverSpan: { ...o.silverSpan, startLine: o.silverSpan.startLine + 1, endLine: o.silverSpan.endLine + 1 },
      }));
      const run = await prove(faulty);
      assert.equal(run.outcome, 'verification_failure', `${run.log}\n${faulty}`);
      const judged = judgeProof(shifted, run);
      assert.deepEqual(judged.unmatched, [], faulty);
      assert.deepEqual(judged.obligations.filter((o) => o.state === 'REJECTED').map((o) => o.kind), [kind], faulty);
    }
  }
});

test('a call whose checks were taken away is rejected at its call', LIMIT, async () => {
  const fns = await lowerControl(`${CELLS}export function f(a: Cell, b: Cell): bigint { return zero(b); }`,
    [HALF, ZERO, { symbol: 'f', effects: ['w a.value'] }]);
  const { text, obligations } = emitProgram(fns.at(-1)!);
  // The check is left in its place and says nothing, so that no position moves.
  const faulty = text.replace(/^  assert .*v1_b.*\n(?=  t\d+ := )/m, '  assert true\n');
  assert.notEqual(faulty, text);
  const run = await prove(faulty);
  assert.equal(run.outcome, 'verification_failure', run.log.toString() + faulty);
  const judged = judgeProof(obligations, run);
  assert.deepEqual(judged.unmatched, [], faulty);
  assert.deepEqual(judged.obligations.filter((o) => o.state === 'REJECTED').map((o) => o.kind), ['call_transfer'], faulty);
});
