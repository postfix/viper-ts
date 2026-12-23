import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runRunner, type RunnerRun } from '../../src/backend/runner.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitPrecondition, emitProgram } from '../../src/silver/emit.ts';
import { judgeProof, preconditionErrors } from '../../src/silver/obligations.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { FORMS, method, NUMBER_FORMS, shapes, type Shape } from './fixtures/shapes.ts';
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
async function prove(text: string, usesNumber = false): Promise<RunnerRun> {
  const programPath = join(folder, `p${files++}.vpr`);
  writeFileSync(programPath, text);
  return runRunner({ ...hostTools(), programPath, workDir: folder, timeoutMs: 600_000, usesNumber });
}

// The obligations that Silicon rejected, each as its kind and clause.
async function rejected(fn: FunctionIr): Promise<string[]> {
  const { text, members, obligations, usesNumber } = emitProgram(fn);
  const run = await prove(text, usesNumber);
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
const numberNames = new Set(NUMBER_FORMS.map((form) => form.name));
const withNumbers = shapes([...FORMS, ...NUMBER_FORMS])
  .filter(({ name }) => [...numberNames].some((number) => name.includes(number)));

const SAMPLES = [
  { of: '', sample: sampled(shapes()), usesNumber: false, edit: (text: string) => text },
  { of: ' with numbers', sample: sampled(withNumbers), usesNumber: true, edit: blanked },
];

test('blanking takes every interpretation out of the prelude and keeps the length', () => {
  const prelude = readFileSync(new URL('../../semantics/number.vpr', import.meta.url), 'utf8');
  assert.equal(blanked(prelude).length, prelude.length);
  assert.doesNotMatch(blanked(prelude), /interpretation|SMTLIB|"/);
});

for (const { of, sample, usesNumber, edit } of SAMPLES) {
  // No number shape holds a bigint division, so an unguarded number sample would be the same program.
  for (const guarded of usesNumber ? [true] : [true, false]) {
    const name = guarded ? 'no division fails' : 'any divisor may be zero';
    test(`each error is at exactly one obligation, when ${name}${of}`, LIMIT, async () => {
      const { text, obligations } = together(sample.map(({ shape, i }) => method(`s${i}`, shape, guarded)));
      assert.equal(text.includes('domain JSNumber'), usesNumber);
      const got = await prove(edit(text), usesNumber);
      assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 3)));
      const lines = text.split('\n');
      const stray = got.result!.errors.filter((error) => obligations.filter((o) =>
        (o.kind === 'postcondition' ? 'postcondition.violated' : 'application.precondition') === error.kind &&
        o.viperSpan.startLine === error.start!.line && o.viperSpan.startColumn === error.start!.column &&
        o.viperSpan.endLine === error.end!.line && o.viperSpan.endColumn === error.end!.column).length !== 1);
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
  const got = await prove(text, true);
  assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, []);
  assert.deepEqual(judged.obligations.map((o) => o.state), NUMBER_CLAUSES.map(() => 'REJECTED'));
});
