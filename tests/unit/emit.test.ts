import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { RunnerError } from '../../src/backend/runner.ts';
import type { Listed } from '../../src/silver/obligations.ts';
import type { ViperPosition } from '../../src/evidence/receipt.ts';
import { emitPrecondition, emitProgram, numberLiteral } from '../../src/silver/emit.ts';
import { judgeProof, preconditionErrors } from '../../src/silver/obligations.ts';
import { ProgramLimitError } from '../../src/silver/emit.ts';
import { lowerControl, type Controlled } from './fixtures/controlled.ts';
import { EXAMPLES, SOURCE } from './fixtures/examples.ts';
import { clauseSpan, lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };
const examples = lower(SOURCE, EXAMPLES);
const example = async (name: string) => (await examples).find((fn) => fn.name === name)!;

const semantics = readFileSync(new URL('../../semantics/bigint.vpr', import.meta.url), 'utf8');
const prelude = readFileSync(new URL('../../semantics/number.vpr', import.meta.url), 'utf8');
const helper = (name: string) => new RegExp(`^function ${name}\\([^]*?^}\\n`, 'm').exec(semantics)![0];

// The text of the program at a position.
function at(text: string, { startLine, startColumn, endLine, endColumn }: ViperPosition): string {
  assert.equal(startLine, endLine);
  return text.split('\n')[startLine - 1]!.slice(startColumn - 1, endColumn - 1);
}

test('the same input gives the same bytes', LIMIT, async () => {
  const again = await lower(SOURCE, EXAMPLES);
  for (const [i, fn] of (await examples).entries()) {
    assert.deepEqual(emitProgram(fn), emitProgram(again[i]!));
    assert.deepEqual(emitProgram(fn), emitProgram(fn));
    assert.deepEqual(emitPrecondition(fn), emitPrecondition(again[i]!));
  }
});

test('shadowed names, locals, else if, early return and an assigned parameter', LIMIT, async () => {
  assert.equal(emitProgram(await example('shadow')).text, `method m_shadow(v0_x: Int) returns (r_result: Int)
  ensures (r_result == v0_x)
{
  var v1_r: Int
  var v2_r: Int
  var t0: Int
  v1_r := v0_x
  v2_r := 5
  t0 := (v2_r + 1)
  v2_r := t0
  r_result := v1_r
  goto l_end
  label l_end
}
`);
  assert.equal(emitProgram(await example('assigned')).text,
    `method m_assigned(v0_x: Int, v1_p: Bool) returns (r_result: Int)
  ensures (r_result == (v0_x + 1))
{
  var c0_x: Int
  var t0: Int
  var t1: Bool
  c0_x := v0_x
  t0 := (c0_x + 1)
  c0_x := t0
  t1 := (!v1_p)
  if (t1) {
    r_result := c0_x
    goto l_end
  } else {
    t1 := (c0_x <= 0)
    if (t1) {
      t0 := (-c0_x)
      c0_x := t0
    }
  }
  r_result := c0_x
  goto l_end
  label l_end
}
`);
});

test('a then-branch with no statement gets one that changes nothing', LIMIT, async () => {
  const [fn] = await lower('export function f(x: bigint): bigint { if (!(x > 0n)) { { } } else { } return x; }',
    [{ symbol: 'f' }]);
  assert.match(emitProgram(fn!).text, /\{\n {4}r_result := r_result\n {2}\}/);
});

test('every operation in its own parentheses', LIMIT, async () => {
  const source = `function f(a: boolean, b: boolean, c: boolean): boolean {
    const x = !(a && b), y = (a || b) && c, z = (a === b) === c, w = a || b && c;
    return x;
  }`;
  const [fn] = await lower(source, [{ symbol: 'f' }]);
  const lines = emitProgram(fn!).text.split('\n').filter((line) => line.includes(':='));
  assert.deepEqual(lines.slice(0, -1), [
    '  t0 := (v0_a && v1_b)',
    '  t1 := (!t0)',
    '  v3_x := t1',
    '  t0 := (v0_a || v1_b)',
    '  t1 := (t0 && v2_c)',
    '  v4_y := t1',
    '  t0 := (v0_a == v1_b)',
    '  t1 := (t0 == v2_c)',
    '  v5_z := t1',
    '  t0 := (v1_b && v2_c)',
    '  t1 := (v0_a || t0)',
    '  v6_w := t1',
  ]);
});

test('reserved words, and names with other characters', LIMIT, async () => {
  const assumed = emitProgram(await example('assume')).text;
  assert.match(assumed, /^method m_assume\(v0_inhale: Int, v1_domain: Bool, v2_method: Int\) returns \(r_result: Int\)$/m);
  assert.match(assumed, /^  var v3_assert: Int\n  var v4_forall: Bool\n  var v5_label: Int$/m);
  const source = `function $é_1(ñ: bigint, $: bigint, 𝑥: bigint): bigint { return ñ + $ + 𝑥; }`;
  const [fn] = await lower(source, [{ symbol: '$é_1', ensures: ['result === ñ + $ + 𝑥'] }]);
  const { text, members } = emitProgram(fn!);
  assert.match(text, /^method m____1\(v0__: Int, v1__: Int, v2__: Int\)/);
  assert.match(text, /t0 := \(v0__ \+ v1__\)\n {2}t1 := \(t0 \+ v2__\)\n {2}r_result := t1\n/);
  assert.deepEqual(members, ['m____1']);
});

test('no parameters, no contract and no result', LIMIT, async () => {
  assert.equal(emitProgram(await example('constant')).text,
    'method m_constant() returns (r_result: Int)\n{\n  r_result := 12\n  goto l_end\n  label l_end\n}\n');
});

test('division helpers come before the method, each only when the program uses it', LIMIT, async () => {
  const guarded = emitProgram(await example('guarded'));
  assert.ok(guarded.text.startsWith(`${helper('js_bigint_div')}\nmethod m_guarded(`));
  assert.ok(!guarded.text.includes('js_bigint_mod'));
  assert.deepEqual(guarded.members, ['js_bigint_div', 'm_guarded']);
  const both = emitProgram(await example('remainders'));
  assert.ok(both.text.startsWith(`${helper('js_bigint_div')}\n${helper('js_bigint_mod')}\nmethod m_remainders(`));
  assert.deepEqual(both.members, ['js_bigint_div', 'js_bigint_mod', 'm_remainders']);
  const [fn] = await lower('function f(a: bigint): bigint { return a % 3n; }', [{ symbol: 'f' }]);
  assert.deepEqual(emitProgram(fn!).members, ['js_bigint_mod', 'm_f']);
});

// Without the origins of the lines, which map.test.ts checks.
const shown = ({ text, members }: { text: string; members: string[] }) => ({ text, members });

test('the precondition program: parameters, requires and assert false', LIMIT, async () => {
  const guarded = await example('guarded');
  assert.deepEqual(shown(emitPrecondition(guarded)), {
    text: `${helper('js_bigint_div')}
method m_guarded(v0_a: Int, v1_b: Int)
  requires (js_bigint_div(v0_a, 1) == v0_a)
{
  assert false
}
`,
    members: ['js_bigint_div', 'm_guarded'],
  });
  // Only the helpers that the preconditions use.
  assert.deepEqual(shown(emitPrecondition(await example('remainders'))), {
    text: 'method m_remainders(v0_a: Int, v1_b: Int)\n  requires (v1_b > 0)\n{\n  assert false\n}\n',
    members: ['m_remainders'],
  });
});

const hasPrelude = ({ text }: { text: string }) => text.startsWith(`${prelude}\n`);

test('no program has a construct with which Silicon could report a false success', LIMIT, async () => {
  for (const fn of await examples) {
    for (const [program, method] of [[emitProgram(fn), true], [emitPrecondition(fn), false]] as const) {
      // The one domain text that a program can hold is semantics/number.vpr, unchanged and at its start.
      const { members } = program;
      const text = hasPrelude(program) ? program.text.slice(prelude.length + 1) : program.text;
      // Whole words: `v0_inhale` and `m_assume` are names.
      assert.doesNotMatch(text, /\b(assume|inhale|exhale|domain|axiom|predicate|while)\b/, fn.name);
      // Only a record brings fields, permissions and new objects.
      if (fn.fields.length === 0) assert.doesNotMatch(text, /\b(field|acc|new)\b/, fn.name);
      // One check for each access to a field, and the one `assert false`.
      const accesses = method ? emitProgram(fn).obligations.filter((o) => o.kind.endsWith('_effect')).length : 1;
      assert.equal(text.match(/\bassert\b/g)?.length ?? 0, accesses, fn.name);
      // Every method and function has a body.
      const declared = [...text.matchAll(/^(?:method|function) (\w+)\(.*\n(?: .*\n)*\{\n/gm)].map((found) => found[1]);
      assert.deepEqual(declared, members, fn.name);
      assert.equal(text.match(/\b(method|function) /g)!.length, members.length, fn.name);
      // No call to the method being checked: its name stands only in its declaration.
      assert.equal(text.match(new RegExp(`\\bm_${fn.name}\\b`, 'g'))!.length, 1, fn.name);
    }
  }
});

// The one exception of the header of emit.ts (design, "`%`"): js_num_rem has postconditions and no body.
test('a program with % has one function without a body, js_num_rem, and no other', LIMIT, async () => {
  const [fn] = await lower('export function f(a: number, b: number): number { return (a % b) & 3; }',
    [{ symbol: 'f', ensures: ['result === (a % b & 3)'] }]);
  for (const program of [emitProgram(fn!), emitPrecondition(fn!)]) {
    const declared = [...program.text.matchAll(/^(?:method|function) (\w+)\(/gm)].map((found) => found[1]);
    const withBody = [...program.text.matchAll(/^(?:method|function) (\w+)\(.*\n(?: .*\n)*\{\n/gm)].map((found) => found[1]);
    assert.deepEqual(declared.filter((name) => !withBody.includes(name)),
      program.text.includes('js_num_rem(') ? ['js_num_rem'] : []);
    assert.ok(!program.members.includes('js_num_rem'));
    assert.doesNotMatch(program.text, /\b(assume|inhale|exhale|axiom|predicate|while)\b/);
  }
  assert.match(emitProgram(fn!).text, /^function js_num_rem\(/m);
});

test('one obligation for each ensures clause and for each division or remainder', LIMIT, async () => {
  const listed = async (name: string) => {
    const { text, obligations } = emitProgram(await example(name));
    return obligations.map((o) => `${o.id} ${o.clauseId ?? '-'} ${o.state} ${at(text, o.silverSpan)}`);
  };
  assert.deepEqual(await listed('abs'), [
    'postcondition:0 ensures[0] NOT_RUN r_result >= 0',
    'postcondition:1 ensures[1] NOT_RUN (r_result == v0_x) || (r_result == (-v0_x))',
  ]);
  assert.deepEqual(await listed('guarded'), [
    'postcondition:0 ensures[0] NOT_RUN (v1_b == 0) || (r_result == js_bigint_div(v0_a, v1_b))',
    'postcondition:1 ensures[1] NOT_RUN (v1_b != 0) || (r_result == 0)',
    'source_division:0 - NOT_RUN js_bigint_div(v0_a, v1_b)',
    'contract_division:0 requires[0] NOT_RUN js_bigint_div(v0_a, 1)',
    'contract_division:1 ensures[0] NOT_RUN js_bigint_div(v0_a, v1_b)',
  ]);
  // `a / b % b`: two assignments in the body, so the inner division comes first.
  assert.deepEqual(await listed('remainders'), [
    'postcondition:0 ensures[0] NOT_RUN js_bigint_mod(v0_a, v1_b) < v1_b',
    'source_division:0 - NOT_RUN js_bigint_div(v0_a, v1_b)',
    'source_division:1 - NOT_RUN js_bigint_mod(t2, v1_b)',
    'source_division:2 - NOT_RUN js_bigint_mod(v0_a, v1_b)',
    'contract_division:0 ensures[0] NOT_RUN js_bigint_mod(v0_a, v1_b)',
  ]);
  assert.deepEqual(await listed('constant'), []);
});

test('obligation source positions: the clause string, or the division in the source', LIMIT, async () => {
  const { obligations } = emitProgram(await example('guarded'));
  assert.deepEqual(obligations[0]!.sourceSpan, clauseSpan('guarded', 'ensures[0]'));
  const { startUtf16, endUtf16, file } = obligations[2]!.sourceSpan;
  assert.deepEqual([file, SOURCE.slice(startUtf16, endUtf16)], ['a.ts', 'a / b']);
  assert.deepEqual(obligations[3]!.sourceSpan, clauseSpan('guarded', 'requires[0]'));
});

test('a clause that is one name or one literal has its whole text as position', LIMIT, async () => {
  const [fn] = await lower('function f(p: boolean): boolean { return p; }', [{ symbol: 'f', ensures: ['p', 'true', 'result'] }]);
  const { text, obligations } = emitProgram(fn!);
  assert.deepEqual(obligations.map((o) => at(text, o.silverSpan)), ['v0_p', 'true', 'r_result']);
});

// An error of the runner at the position of an obligation, or elsewhere.
function error(kind: string, position: ViperPosition | null): RunnerError {
  return { kind, reason: 'assertion.false', member: null, message: kind,
    start: position && { line: position.startLine, column: position.startColumn },
    end: position && { line: position.endLine, column: position.endColumn } };
}

const states = (obligations: Listed[]) => obligations.map((o) => o.state);

test('an error matches the obligation at its position, when the kinds fit', LIMIT, async () => {
  const { obligations } = emitProgram(await example('guarded'));
  const judge = (outcome: Parameters<typeof judgeProof>[1]['outcome'], errors: RunnerError[]) =>
    judgeProof(obligations, { outcome, result: { errors } as never });
  const [clause, , division] = obligations.map((o) => o.silverSpan);
  assert.deepEqual(states(judge('success', []).obligations), Array(5).fill('PROVED'));
  const failed = judge('verification_failure', [error('postcondition.violated', clause!),
    error('application.precondition', division!), error('application.precondition', division!)]);
  assert.deepEqual(states(failed.obligations), ['REJECTED', 'UNKNOWN', 'REJECTED', 'UNKNOWN', 'UNKNOWN']);
  assert.deepEqual(failed.unmatched, []);
  // A wrong kind, a shifted end or start, no position and another kind of error match nothing.
  const strays = [
    error('application.precondition', clause!), error('postcondition.violated', division!),
    error('postcondition.violated', { ...clause!, endColumn: clause!.endColumn + 1 }),
    error('postcondition.violated', { ...clause!, startColumn: clause!.startColumn + 1 }),
    error('postcondition.violated', { ...clause!, startLine: 1, endLine: 1 }),
    error('postcondition.violated', null), error('assert.failed', clause!), error('not.wellformed', clause!),
  ];
  const stray = judge('verification_failure', strays);
  assert.deepEqual(stray.unmatched, strays);
  assert.deepEqual(states(stray.obligations), Array(5).fill('UNKNOWN'));
  // No end position.
  assert.equal(judge('verification_failure', [{ ...error('postcondition.violated', clause!), end: null }]).unmatched.length, 1);
  for (const outcome of ['timeout', 'out_of_memory', 'internal_error', 'input_error'] as const) {
    const unknown = judge(outcome, [error('postcondition.violated', clause!)]);
    assert.deepEqual([states(unknown.obligations), unknown.unmatched], [Array(5).fill('UNKNOWN'), []]);
  }
  assert.deepEqual(states(judgeProof(obligations, { outcome: 'timeout', result: null }).obligations), Array(5).fill('UNKNOWN'));
  // The list that was judged is not changed.
  assert.deepEqual(states(obligations), Array(5).fill('NOT_RUN'));
});

test('a failure without a result leaves nothing proved', LIMIT, async () => {
  const { obligations } = emitProgram(await example('abs'));
  assert.deepEqual(states(judgeProof(obligations, { outcome: 'success', result: null }).obligations), ['UNKNOWN', 'UNKNOWN']);
});

test('in the precondition program only a failed assert or division is expected', () => {
  const expected = [error('assert.failed', null), error('application.precondition', null)];
  const others = [error('postcondition.violated', null), error('internal', null), error('not.wellformed', null)];
  assert.deepEqual(preconditionErrors([...expected, ...others]), others);
});

test('200 nested levels', LIMIT, async () => {
  const chain = `function f(x: bigint): bigint { ${'if (x > 0n) return 1n; else '.repeat(199)}return x / 2n; }`;
  const sum = `function g(x: bigint): bigint { return x${' / 2n'.repeat(200)}; }`;
  const [f, g] = await lower(chain + sum, [{ symbol: 'f' }, { symbol: 'g' }]);
  assert.equal(emitProgram(f!).obligations.length, 1);
  const { text, obligations } = emitProgram(g!);
  assert.equal(obligations.length, 200);
  // Each division is an assignment of its own, the innermost first.
  assert.equal(at(text, obligations[0]!.silverSpan), 'js_bigint_div(v0_x, 2)');
  assert.equal(at(text, obligations[199]!.silverSpan), 'js_bigint_div(t198, 2)');
  // In a clause one division holds all the others: the outer expression comes first.
  const [h] = await lower('function h(x: bigint): bigint { return x; }',
    [{ symbol: 'h', ensures: [`result === x${' / 2n'.repeat(199)}`] }]);
  const clause = emitProgram(h!);
  const divisions = clause.obligations.filter((o) => o.kind === 'contract_division');
  assert.equal(at(clause.text, divisions[198]!.silverSpan), 'js_bigint_div(v0_x, 2)');
  assert.ok(at(clause.text, divisions[0]!.silverSpan).length > 3000);
});

// Measured with Silicon (tests/backend/proof.test.ts checks every form inside every other): a clause,
// and the text that Silicon names when it is violated. <, <=, >, >=, +, - and * start where their left
// operand starts, without the bracket in front of it; every other form starts with that bracket. All
// forms end after the bracket behind their last operand.
const MEASURED: [string, string][] = [
  ['(result * 2n) <= a', 'r_result * 2) <= v0_a'],
  ['(a + b) < c', 'v0_a + v1_b) < v2_c'],
  ['(a - b) > c', 'v0_a - v1_b) > v2_c'],
  ['(-a) >= b', '-v0_a) >= v1_b'],
  ['((-a + b) * c) <= a', '-v0_a) + v1_b) * v2_c) <= v0_a'],
  ['(p ? a : b) < c', 'v3_p ? v0_a : v1_b) < v2_c'],
  ['((a < b) ? a : b) < c', '(v0_a < v1_b) ? v0_a : v1_b) < v2_c'],
  ['(((a + 1n) === b) ? a : b) > c', '((v0_a + 1) == v1_b) ? v0_a : v1_b) > v2_c'],
  ['-(a + b) < c', '-(v0_a + v1_b)) < v2_c'],
  ['a < (b + c)', 'v0_a < (v1_b + v2_c)'],
  ['(a + b) < (b + c)', 'v0_a + v1_b) < (v1_b + v2_c)'],
  ['(a / b) < c', 'js_bigint_div(v0_a, v1_b) < v2_c'],
  ['((a / b) + 1n) < c', 'js_bigint_div(v0_a, v1_b) + 1) < v2_c'],
  ['(a + b) === c', '(v0_a + v1_b) == v2_c'],
  ['(a * b) !== c', '(v0_a * v1_b) != v2_c'],
  ['(a < b) === p', '(v0_a < v1_b) == v3_p'],
  ['(a < b) && p', '(v0_a < v1_b) && v3_p'],
  ['p && (a < b)', 'v3_p && (v0_a < v1_b)'],
  ['((a * b) < c) || p', '((v0_a * v1_b) < v2_c) || v3_p'],
  ['((a < b) && p) && p', '((v0_a < v1_b) && v3_p) && v3_p'],
  ['(a < b) ? p : (b < c)', '(v0_a < v1_b) ? v3_p : (v1_b < v2_c)'],
  ['!((a + b) < c)', '!((v0_a + v1_b) < v2_c)'],
];

test('the position of a clause is the one that Silicon gives, without the brackets at its left end', LIMIT, async () => {
  const source = 'function f(a: bigint, b: bigint, c: bigint, p: boolean): bigint { return a; }';
  const [fn] = await lower(source, [{ symbol: 'f', ensures: MEASURED.map(([clause]) => clause) }]);
  const { text, obligations } = emitProgram(fn!);
  const found = obligations.filter((o) => o.kind === 'postcondition')
    .sort((a, b) => a.silverSpan.startLine - b.silverSpan.startLine);
  assert.deepEqual(found.map((o) => at(text, o.silverSpan)), MEASURED.map(([, position]) => position));
});

// Silver's parser reads `*`, `\\` and `%` by one rule: a shift or a mask starts where its left operand starts, as a
// product does (code review 30-1).
test('a bigint shift or mask with brackets on its left is marked where a product is', LIMIT, async () => {
  const clauses = ['((result + y) * 4n) < y', '((result + y) << 2n) < y', '((result + y) >> 2n) < y',
    '((result + y) & 3n) < y', '((-1n) & 3n) < y'];
  const [fn] = await lower('function f(y: bigint): bigint { return y; }', [{ symbol: 'f', ensures: clauses }]);
  const { text, obligations } = emitProgram(fn!);
  const found = obligations.filter((o) => o.kind === 'postcondition')
    .sort((a, b) => a.silverSpan.startLine - b.silverSpan.startLine).map((o) => at(text, o.silverSpan).split(' ')[0]);
  assert.deepEqual(found, ['r_result', 'r_result', 'r_result', 'r_result', '-1)']);
});

test('the number program of the design, with the prelude in front of it', LIMIT, async () => {
  const [fn] = await lower('export function abs(x: number): number { return x < 0 ? -x : x; }',
    [{ symbol: 'abs', ensures: ['x !== x || result >= 0'] }]);
  const { text, members } = emitProgram(fn!);
  assert.equal(text, `${prelude}
method m_abs(v0_x: JSNumber) returns (r_result: JSNumber)
  ensures ((!js_num_eq(v0_x, v0_x)) || js_num_geq(r_result, js_num(js_bits64(0))))
{
  var t0: Bool
  var t1: JSNumber
  var t2: JSNumber
  t0 := js_num_lt(v0_x, js_num(js_bits64(0)))
  t1 := js_num_neg(v0_x)
  t2 := (t0 ? t1 : v0_x)
  r_result := t2
  goto l_end
  label l_end
}
`);
  assert.deepEqual(members, ['m_abs']);
});

test('the prelude is there exactly when the program has a number, for each of the two programs', LIMIT, async () => {
  const uses = async (name: string) => {
    const programs = [emitProgram(await example(name)), emitPrecondition(await example(name))];
    for (const { members } of programs) {
      // Domain functions are not members: Silicon does not report them as checked.
      assert.ok(members.every((member) => !member.startsWith('js_num') && member !== 'js_bits64'), name);
    }
    return programs.map(hasPrelude);
  };
  assert.deepEqual(await uses('abs'), [false, false]);
  assert.deepEqual(await uses('numberAbs'), [true, true]);
  // A number only in the body: the precondition program has none.
  assert.deepEqual(await uses('numberLocal'), [true, false]);
  // A number only in a precondition, between two literals.
  assert.deepEqual(await uses('numberClause'), [true, true]);
  // A number only in the result and in ensures.
  const [fn] = await lower('function f(x: bigint): number { return 1; }', [{ symbol: 'f', ensures: ['result === 1'] }]);
  assert.deepEqual([emitProgram(fn!), emitPrecondition(fn!)].map(hasPrelude), [true, false]);
  // The prelude, then the division helpers, then the method.
  assert.ok(emitProgram(await example('numberMixed')).text.startsWith(`${prelude}\n${helper('js_bigint_div')}\nmethod `));
});

test('the statements of a number function', LIMIT, async () => {
  assert.equal(emitProgram(await example('numberStatements')).text.slice(prelude.length + 1),
    `method m_numberStatements(v0_a: JSNumber, v1_b: JSNumber, v2_p: Bool) returns (r_result: JSNumber)
  requires (js_num_eq(v0_a, v0_a) && js_num_lt(v1_b, js_num(js_bits64(9218868437227405312))))
  ensures (js_num_eq(r_result, r_result) || (!js_num_eq(r_result, r_result)))
{
  var c0_a: JSNumber
  var v3_r: JSNumber
  var v4_r: JSNumber
  var t0: JSNumber
  var t1: Bool
  var t2: Bool
  var t3: Bool
  var t4: JSNumber
  c0_a := v0_a
  t0 := js_num_add(c0_a, v1_b)
  v3_r := t0
  t0 := js_num_sub(c0_a, v1_b)
  v4_r := t0
  t0 := js_num_mul(v4_r, js_num(js_bits64(4611686018427387904)))
  v4_r := t0
  t0 := js_num_div(v3_r, c0_a)
  v3_r := t0
  t1 := js_num_leq(c0_a, v1_b)
  if (t1) {
    r_result := v3_r
    goto l_end
  } else {
    t1 := js_num_gt(c0_a, v1_b)
    t2 := js_num_geq(c0_a, js_num(js_bits64(4607182418800017408)))
    t3 := (t1 && t2)
    if (t3) {
      r_result := js_num(js_bits64(4602678819172646912))
      goto l_end
    }
  }
  t1 := js_num_eq(c0_a, v1_b)
  t2 := (!js_num_eq(c0_a, v1_b))
  t3 := (t1 || t2)
  if (t3) {
    t0 := js_num_neg(c0_a)
    t4 := (v2_p ? t0 : v1_b)
    c0_a := t4
  }
  r_result := c0_a
  goto l_end
  label l_end
}
`);
});

test('Viper compares no numbers with == or !=', LIMIT, async () => {
  for (const fn of await examples) {
    for (const program of [emitProgram(fn), emitPrecondition(fn)]) {
      if (!hasPrelude(program)) continue;
      // A frame compares a field with its value at entry with Viper's `==`, also a number field (design D6).
      const frames = 'obligations' in program ? (program as ReturnType<typeof emitProgram>).obligations
        .filter((o) => o.kind === 'frame').map((o) => at(program.text, o.silverSpan)) : [];
      const text = frames.reduce((all, frame) => all.replace(frame, 'B'), program.text);
      // Each number expression becomes N and each comparison of two numbers B, from the inside out.
      const names = new Set([...text.matchAll(/(\w+): JSNumber/g)].map((found) => found[1]!));
      let left = text.slice(prelude.length)
        .replace(/\b\w+\b/g, (word) => (names.has(word) ? 'N' : word))
        .replace(/js_num\(js_bits64\(\d+\)\)/g, 'N');
      for (let before = ''; before !== left;) {
        before = left;
        left = left.replace(/js_num_(neg|add|sub|mul|div)\(N(, N)?\)/g, 'N').replace(/js_num_(eq|lt|leq|gt|geq)\(N, N\)/g, 'B');
      }
      // Both operands of == and != have one type, so the left one is enough. A conditional ends `N)`.
      assert.doesNotMatch(left, /\bN\)* [!=]=/, fn.name);
    }
  }
});

test('dividing numbers gives no obligation', LIMIT, async () => {
  const listed = emitProgram(await example('numberMixed')).obligations.map((o) => `${o.id} ${o.clauseId ?? '-'}`);
  assert.deepEqual(listed, ['postcondition:0 ensures[0]', 'source_division:0 -']);
  const [fn] = await lower('function f(x: number): number { return 1 / x; }',
    [{ symbol: 'f', requires: ['1 / x > 0'], ensures: ['result === 1 / x'] }]);
  assert.deepEqual(emitProgram(fn!).obligations.map((o) => o.kind), ['postcondition']);
});

// The positions of number forms: every one starts where its own text starts.
const NUMBER_MEASURED: [string, string][] = [
  ['x < y', 'js_num_lt(v0_x, v1_y)'],
  ['-x < y', 'js_num_lt(js_num_neg(v0_x), v1_y)'],
  ['result !== x', '!js_num_eq(r_result, v0_x)'],
  ['!(x !== y)', '!(!js_num_eq(v0_x, v1_y))'],
  ['(x !== y) === p', '(!js_num_eq(v0_x, v1_y)) == v5_p'],
  ['(x < y) && p', 'js_num_lt(v0_x, v1_y) && v5_p'],
  ['p || (x !== y)', 'v5_p || (!js_num_eq(v0_x, v1_y))'],
  ['((x !== y) && p) || (x > z)', '((!js_num_eq(v0_x, v1_y)) && v5_p) || js_num_gt(v0_x, v2_z)'],
  ['(x !== y) ? p : (y <= z)', '(!js_num_eq(v0_x, v1_y)) ? v5_p : js_num_leq(v1_y, v2_z)'],
  ['(p ? x : y) < z', 'js_num_lt((v5_p ? v0_x : v1_y), v2_z)'],
];

test('the position of a number clause', LIMIT, async () => {
  const source = 'function f(x: number, y: number, z: number, a: number, b: number, p: boolean): number { return x; }';
  const [fn] = await lower(source, [{ symbol: 'f', ensures: NUMBER_MEASURED.map(([clause]) => clause) }]);
  const { text, obligations } = emitProgram(fn!);
  const found = [...obligations].sort((a, b) => a.silverSpan.startLine - b.silverSpan.startLine);
  assert.deepEqual(found.map((o) => at(text, o.silverSpan)), NUMBER_MEASURED.map(([, position]) => position));
});

test('the argument of js_bits64 is 64 bits', () => {
  assert.equal(numberLiteral(0n), '0');
  assert.equal(numberLiteral(2n ** 64n - 1n), '18446744073709551615');
  assert.throws(() => numberLiteral(-1n), TypeError);
  assert.throws(() => numberLiteral(2n ** 64n), TypeError);
});

// R-SEM-04: each operation of the body is one assignment to a temporary, operands left to right.
const body = async (source: string, ensures: string[] = []) => {
  const [fn] = await lower(source, [{ symbol: 'f', ensures }]);
  const { text } = emitProgram(fn!);
  return text.slice(text.indexOf('\n{\n') + 3);
};

test('each operation of the body is assigned to a typed temporary, left operand first', LIMIT, async () => {
  assert.equal(await body('function f(a: bigint, b: bigint): boolean { const x = -a + b * 2n; return x < a; }'), `  var v2_x: Int
  var t0: Int
  var t1: Int
  var t2: Int
  var t3: Bool
  t0 := (-v0_a)
  t1 := (v1_b * 2)
  t2 := (t0 + t1)
  v2_x := t2
  t3 := (v2_x < v0_a)
  r_result := t3
  goto l_end
  label l_end
}
`);
});

test('a condition is a temporary, and clauses stay expressions', LIMIT, async () => {
  const source = 'function f(a: bigint): bigint { if (a + 1n > 0n) { return a; } return -a; }';
  const [fn] = await lower(source, [{ symbol: 'f', ensures: ['result >= a + 0n'] }]);
  const { text } = emitProgram(fn!);
  assert.match(text, /ensures \(r_result >= \(v0_a \+ 0\)\)\n/);
  assert.match(text, /\n {2}t0 := \(v0_a \+ 1\)\n {2}t1 := \(t0 > 0\)\n {2}if \(t1\) \{\n/);
});

test('?:, && and || become if statements where an operand that may not be read has a check', LIMIT, async () => {
  const source = `function f(a: bigint, b: bigint, p: boolean): bigint {
    const x = p ? a / b : 0n;
    const y = p && a / b > 0n;
    const z = p || a % b > 0n;
    return x;
  }`;
  const text = await body(source);
  assert.ok(text.includes(`  if (v2_p) {
    t1 := js_bigint_div(v0_a, v1_b)
    t0 := t1
  } else {
    t0 := 0
  }
  v3_x := t0
  if (v2_p) {
    t0 := js_bigint_div(v0_a, v1_b)
    t3 := (t0 > 0)
    t2 := t3
  } else {
    t2 := false
  }
  v4_y := t2
  if (v2_p) {
    t2 := true
  } else {
    t0 := js_bigint_mod(v0_a, v1_b)
    t3 := (t0 > 0)
    t2 := t3
  }
  v5_z := t2
`), text);
});

test('without a check there, ?:, && and || stay one operation', LIMIT, async () => {
  const text = await body(`function f(a: bigint, b: bigint, p: boolean): bigint {
    const x = a / b > 0n && p;
    return x || p ? a + 1n : b;
  }`);
  assert.doesNotMatch(text, /if \(/);
  assert.match(text, /t0 := js_bigint_div\(v0_a, v1_b\)\n {2}t1 := \(t0 > 0\)\n {2}t2 := \(t1 && v2_p\)\n/);
  assert.match(text, /t1 := \(v3_x \|\| v2_p\)\n {2}t0 := \(v0_a \+ 1\)\n {2}t3 := \(t1 \? t0 : v1_b\)\n {2}r_result := t3\n/);
});

// With a new variable for every operation, the proof of 1,024 `if` statements took about twice as long.
test('a statement takes the temporaries of the statements before it again, by type', LIMIT, async () => {
  assert.equal(await body('function f(a: bigint): bigint { if (a + 1n > 0n) { return a + 2n + 3n; } return a + 4n; }'), `  var t0: Int
  var t1: Bool
  var t2: Int
  t0 := (v0_a + 1)
  t1 := (t0 > 0)
  if (t1) {
    t0 := (v0_a + 2)
    t2 := (t0 + 3)
    r_result := t2
    goto l_end
  }
  t0 := (v0_a + 4)
  r_result := t0
  goto l_end
  label l_end
}
`);
});

const UPDATE = `field f0_value: Int
method m_update(v0_a: Ref, v1_b: Ref) returns (r_result: Int)
  requires v0_a != null
  requires v1_b != null
  requires acc(v0_a.f0_value)
  requires (v1_b != v0_a) ==> acc(v1_b.f0_value)
  ensures acc(v0_a.f0_value)
  ensures (v1_b != v0_a) ==> acc(v1_b.f0_value)
  ensures (v1_b != v0_a) ==> (v1_b.f0_value == old(v1_b.f0_value))
  ensures ((v0_a == v1_b) ? (r_result == (old(v1_b.f0_value) + 1)) : (r_result == old(v1_b.f0_value)))
{
  var s0_0: Int
  var s1_0: Int
  var t0: Int
  var t1: Int
  s0_0 := v0_a.f0_value
  s1_0 := v1_b.f0_value
  assert (v0_a == v0_a || v0_a == v1_b || (v0_a != v0_a && v0_a != v1_b))
  t0 := v0_a.f0_value
  t1 := (t0 + 1)
  assert (v0_a == v0_a || (v0_a != v0_a && v0_a != v1_b))
  v0_a.f0_value := t1
  assert (v1_b == v0_a || v1_b == v1_b || (v1_b != v0_a && v1_b != v1_b))
  t0 := v1_b.f0_value
  r_result := t0
  goto l_end
  label l_end
}
`;

test('the program of the design for two records, byte for byte', LIMIT, async () => {
  const program = emitProgram(await example('update'));
  assert.equal(program.text, UPDATE);
  assert.deepEqual(program.members, ['m_update']);
  assert.deepEqual(program.obligations.map((o) => `${o.id} ${o.clauseId ?? '-'} ${at(program.text, o.silverSpan)}`), [
    'postcondition:0 ensures[0] (v0_a == v1_b) ? (r_result == (old(v1_b.f0_value) + 1)) : (r_result == old(v1_b.f0_value))',
    'frame:0 effects[1] (v1_b != v0_a) ==> (v1_b.f0_value == old(v1_b.f0_value))',
    'permission_return:0 effects[0] acc(v0_a.f0_value)',
    'permission_return:1 effects[1] (v1_b != v0_a) ==> acc(v1_b.f0_value)',
    'read_effect:0 - v0_a == v0_a || v0_a == v1_b || (v0_a != v0_a && v0_a != v1_b)',
    'read_effect:1 - v1_b == v0_a || v1_b == v1_b || (v1_b != v0_a && v1_b != v1_b)',
    'write_effect:0 - v0_a == v0_a || (v0_a != v0_a && v0_a != v1_b)',
  ]);
  // The entry values are assigned before the `assert false`, so that a counterexample has them.
  assert.deepEqual(shown(emitPrecondition(await example('update'))), {
    text: `${UPDATE.slice(0, UPDATE.indexOf(' returns'))}
  requires v0_a != null
  requires v1_b != null
  requires acc(v0_a.f0_value)
  requires (v1_b != v0_a) ==> acc(v1_b.f0_value)
{
  var s0_0: Int
  var s1_0: Int
  s0_0 := v0_a.f0_value
  s1_0 := v1_b.f0_value
  assert false
}
`,
    members: ['m_update'],
  });
});

test('the source positions of the obligations of fields', LIMIT, async () => {
  const fn = await example('update');
  const { obligations } = emitProgram(fn);
  const of = (kind: string) => obligations.filter((o) => o.kind === kind).map((o) => o.sourceSpan);
  assert.deepEqual(of('frame'), [clauseSpan('update', 'effects[1].field')]);
  assert.deepEqual(of('permission_return'),
    [clauseSpan('update', 'effects[0].field'), clauseSpan('update', 'effects[1].field')]);
  const source = (span: { startUtf16: number; endUtf16: number }) => SOURCE.slice(span.startUtf16, span.endUtf16);
  assert.deepEqual(of('read_effect').map(source), ['a.value', 'b.value']);
  assert.deepEqual(of('write_effect').map(source), ['a.value']);
});

test('each permission is conditional on every earlier root, and a parameter without an effect has none', LIMIT, async () => {
  const { text } = emitProgram(await example('heapRoots'));
  const permissions = [
    'acc(v0_a.f0_value)',
    '(v1_b != v0_a) ==> acc(v1_b.f0_value)',
    '(v2_c != v0_a && v2_c != v1_b) ==> acc(v2_c.f0_value)',
  ];
  assert.ok(text.startsWith(`field f0_value: Int
method m_heapRoots(v0_a: Ref, v1_b: Ref, v2_c: Ref, v3_d: Ref) returns (r_result: Int)
  requires v0_a != null
  requires v1_b != null
  requires v2_c != null
  requires v3_d != null
${permissions.map((line) => `  requires ${line}\n`).join('')}  requires (v0_a.f0_value > 0)
${permissions.map((line) => `  ensures ${line}\n`).join('')}  ensures (v1_b != v0_a) ==> (v1_b.f0_value == old(v1_b.f0_value))
  ensures (v2_c != v0_a) ==> (v2_c.f0_value == old(v2_c.f0_value))
  ensures (r_result == old(v2_c.f0_value))
`), text);
  // The write of d is allowed only for the one writer or a new object, and d itself is no new object.
  assert.match(text, /assert \(v3_d == v0_a \|\| \(v3_d != v0_a && v3_d != v1_b && v3_d != v2_c && v3_d != v3_d\)\)\n {2}v3_d\.f0_value := 2\n/);
});

test('a target without a record parameter: a new object, and checks that are plainly true', LIMIT, async () => {
  const { text, obligations } = emitProgram(await example('heapFresh'));
  assert.equal(text, `field f0_value: Int
method m_heapFresh(v0_n: Int) returns (r_result: Int)
  ensures (r_result == ((v0_n + 1) + v0_n))
{
  var v1_value: Int
  var v2_c: Ref
  var t0: Int
  var t1: Ref
  var t2: Int
  t0 := (v0_n + 1)
  v1_value := t0
  t1 := new(f0_value)
  t1.f0_value := v1_value
  v2_c := t1
  assert (true)
  t0 := v2_c.f0_value
  t2 := (t0 + v0_n)
  assert (true)
  v2_c.f0_value := t2
  assert (true)
  t0 := v2_c.f0_value
  r_result := t0
  goto l_end
  label l_end
}
`);
  assert.deepEqual(obligations.filter((o) => o.kind.endsWith('_effect')).map((o) => at(text, o.silverSpan)),
    ['true', 'true', 'true']);
});

test('fields whose names become equal have different numbers', LIMIT, async () => {
  const { text } = emitProgram(await example('heapNames'));
  assert.ok(text.startsWith('field f0_x_: Int\nfield f1_x_: Bool\nmethod m_heapNames(v0_a: Ref)'), text);
  assert.match(text, /s0_0 := v0_a\.f0_x_\n {2}s0_1 := v0_a\.f1_x_\n/);
  assert.match(text, /ensures \(v0_a\.f0_x_ == old\(v0_a\.f0_x_\)\)\n {2}ensures \(v0_a\.f1_x_ == old\(v0_a\.f1_x_\)\)\n/);
});

// Every value of type Ref is a parameter, a copy of one, or a new object of this method. "The access is to
// none of the record parameters" means "to an object made here" only while that holds (design, M4).
test('a Ref is assigned only from a Ref variable, a choice of two, or new', LIMIT, async () => {
  let assignments = 0;
  for (const fn of await examples) {
    const { text } = emitProgram(fn);
    const references = new Set([...text.matchAll(/(\w+): Ref\b/g)].map((found) => found[1]!));
    const reference = (value: string) => references.has(value);
    for (const [, target, value] of text.matchAll(/^ *(\w+) := (.*)$/gm)) {
      if (!reference(target!)) continue;
      assignments++;
      const choice = /^\((.+) \? (\w+) : (\w+)\)$/.exec(value!);
      assert.ok(reference(value!) || /^new\([\w, ]+\)$/.test(value!) || (choice && reference(choice[2]!) && reference(choice[3]!)),
        `${fn.name}: ${target} := ${value}`);
    }
    // No field holds a reference.
    for (const [, type] of text.matchAll(/^field \w+: (\w+)$/gm)) assert.notEqual(type, 'Ref', fn.name);
  }
  assert.ok(assignments > 5, `${assignments} assignments`);
});

test('a returned permission is a whole ensures line, with and without a condition', LIMIT, async () => {
  const lines = new Set<string>();
  for (const fn of await examples) {
    const { text, obligations } = emitProgram(fn);
    const returned = obligations.filter((o) => o.kind === 'permission_return');
    assert.equal(returned.length, fn.effects.length, fn.name);
    for (const o of returned) {
      const found = at(text, o.silverSpan);
      assert.match(found, /^(\(.*\) ==> )?acc\(\w+\.\w+\)$/, fn.name);
      assert.equal(text.split('\n')[o.silverSpan.startLine - 1], `  ensures ${found}`, fn.name);
      lines.add(found.startsWith('(') ? 'conditional' : 'plain');
    }
    assert.equal(obligations.filter((o) => o.kind === 'frame').length,
      fn.effects.filter((effect) => effect.mode === 'read').length, fn.name);
  }
  assert.deepEqual([...lines].sort(), ['conditional', 'plain']);
});

test('the check of an access names the roots of its own field only, and for a write its writers', LIMIT, async () => {
  const [fn] = await lower(
    'export function f(a: { v: bigint; w: bigint }, b: { v: bigint; w: bigint }): bigint { a.w = a.v; a.v = b.w; return 0n; }',
    [{ symbol: 'f', effects: ['r a.v', 'w a.w', 'w b.v'] }]);
  assert.deepEqual(emitProgram(fn!).text.split('\n').filter((line) => line.startsWith('  assert ')), [
    // Read of a.v, which a reads and b writes.
    '  assert (v0_a == v0_a || v0_a == v1_b || (v0_a != v0_a && v0_a != v1_b))',
    // Write of a.w, which only a names.
    '  assert (v0_a == v0_a || (v0_a != v0_a && v0_a != v1_b))',
    // Read of b.w, which only a names.
    '  assert (v1_b == v0_a || (v1_b != v0_a && v1_b != v1_b))',
    // Write of a.v: a only reads it, so only b counts.
    '  assert (v0_a == v1_b || (v0_a != v0_a && v0_a != v1_b))',
  ]);
});

const ADD_AND_BOTH = `interface Cell { value: bigint }
export function add(a: Cell, n: bigint): bigint {
  let i = 0n;
  while (i < n) { a.value = a.value + 1n; i = i + 1n; }
  return a.value;
}
export function both(a: Cell, b: Cell): bigint {
  add(a, 2n);
  return add(b, 3n);
}`;
const ADD_CONTRACTS: Controlled[] = [
  { symbol: 'add', requires: ['n >= 0n'], effects: ['w a.value'],
    ensures: ['a.value === old(a.value) + n', 'result === a.value'], invariants: [['i <= n', 'a.value === old(a.value) + i']] },
  { symbol: 'both', effects: ['w a.value', 'w b.value'],
    ensures: ['a === b ? result === old(b.value) + 5n : result === old(b.value) + 3n'] },
];

const HEADER = `method m0_add(v0_a: Ref, v1_n: Int) returns (r_result: Int)
  requires v0_a != null
  requires acc(v0_a.f0_value)
  requires (v1_n >= 0)
  ensures acc(v0_a.f0_value)
  ensures (v0_a.f0_value == (old(v0_a.f0_value) + v1_n))
  ensures (r_result == v0_a.f0_value)
`;

test('the programs of the example of loops and calls, byte for byte', LIMIT, async () => {
  const [add, both] = await lowerControl(ADD_AND_BOTH, ADD_CONTRACTS);
  assert.equal(emitProgram(add!).text, `field f0_value: Int
${HEADER.replace('m0_add', 'm_add')}{
  var s0_0: Int
  var v2_i: Int
  var t0: Bool
  var t1: Int
  var t2: Int
  s0_0 := v0_a.f0_value
  v2_i := 0
  label l_loop0
  while (true)
    invariant acc(v0_a.f0_value)
    invariant (v2_i <= v1_n)
    invariant (v0_a.f0_value == (old(v0_a.f0_value) + v2_i))
  {
    t0 := (v2_i < v1_n)
    if (!t0) {
      goto l_exit0
    }
    assert (v0_a == v0_a || (v0_a != v0_a))
    t1 := v0_a.f0_value
    t2 := (t1 + 1)
    assert (v0_a == v0_a || (v0_a != v0_a))
    v0_a.f0_value := t2
    t1 := (v2_i + 1)
    v2_i := t1
  }
  label l_exit0
  assert (v0_a == v0_a || (v0_a != v0_a))
  t1 := v0_a.f0_value
  r_result := t1
  goto l_end
  label l_end
}
`);
  const program = emitProgram(both!);
  assert.equal(program.text, `field f0_value: Int
${HEADER}method m_both(v0_a: Ref, v1_b: Ref) returns (r_result: Int)
  requires v0_a != null
  requires v1_b != null
  requires acc(v0_a.f0_value)
  requires (v1_b != v0_a) ==> acc(v1_b.f0_value)
  ensures acc(v0_a.f0_value)
  ensures (v1_b != v0_a) ==> acc(v1_b.f0_value)
  ensures ((v0_a == v1_b) ? (r_result == (old(v1_b.f0_value) + 5)) : (r_result == (old(v1_b.f0_value) + 3)))
{
  var s0_0: Int
  var s1_0: Int
  var t0: Int
  s0_0 := v0_a.f0_value
  s1_0 := v1_b.f0_value
  assert (v0_a == v0_a || v0_a == v1_b || (v0_a != v0_a && v0_a != v1_b))
  assert (2 >= 0)
  t0 := m0_add(v0_a, 2)
  assert (v1_b == v0_a || v1_b == v1_b || (v1_b != v0_a && v1_b != v1_b))
  assert (3 >= 0)
  t0 := m0_add(v1_b, 3)
  r_result := t0
  goto l_end
  label l_end
}
`);
  // A method without a body is no member that Silicon checks.
  assert.deepEqual(program.members, ['m_both']);
});

test('the obligations of loops and calls: kind, callee, source and position', LIMIT, async () => {
  const [add, both] = await lowerControl(ADD_AND_BOTH, ADD_CONTRACTS);
  const listed = (fn: typeof add) => {
    const { text, obligations } = emitProgram(fn!);
    return obligations.filter((o) => /^(invariant|loop|call)_/.test(o.kind))
      .map((o) => [o.id, o.clauseId ?? null, o.callee ?? null, at(text, o.silverSpan), o.sourceSpan]);
  };
  const [loop] = add!.body.filter((s) => s.kind === 'loop');
  assert.ok(loop!.kind === 'loop');
  const [first, second] = loop.invariants;
  const automatic = ['loop_permission_entry:0', 'loop_permission_kept:0']
    .map((id) => [id, null, null, 'acc(v0_a.f0_value)', loop.span]);
  const clauses = (kind: string) => [
    [`${kind}:0`, first!.id, null, 'v2_i <= v1_n', first!.span],
    [`${kind}:1`, second!.id, null, 'v0_a.f0_value == (old(v0_a.f0_value) + v2_i)', second!.span],
  ];
  assert.deepEqual(listed(add), [...clauses('invariant_entry'), ...clauses('invariant_kept'), ...automatic]);

  const [evaluate, returned] = both!.body;
  assert.ok(evaluate!.kind === 'evaluate' && returned!.kind === 'return' && returned.value.kind === 'call');
  const calls = [evaluate.value, returned.value];
  const argument = (i: number) => (calls[i] as Extract<typeof calls[number], { kind: 'call' }>).arguments[0]!.span;
  assert.deepEqual(listed(both), [
    ['call_effect:0', null, { index: 0, id: 'effects[0]' }, 'v0_a == v0_a || v0_a == v1_b || (v0_a != v0_a && v0_a != v1_b)', argument(0)],
    ['call_effect:1', null, { index: 0, id: 'effects[0]' }, 'v1_b == v0_a || v1_b == v1_b || (v1_b != v0_a && v1_b != v1_b)', argument(1)],
    ['call_requires:0', null, { index: 0, id: 'requires[0]' }, '2 >= 0', calls[0]!.span],
    ['call_requires:1', null, { index: 0, id: 'requires[0]' }, '3 >= 0', calls[1]!.span],
    ['call_transfer:0', null, { index: 0 }, 't0 := m0_add(v0_a, 2)', calls[0]!.span],
    ['call_transfer:1', null, { index: 0 }, 't0 := m0_add(v1_b, 3)', calls[1]!.span],
  ]);
});

// Callees with every kind of line in a header: a division, a number, a frame with a condition, fields in an order
// of their own. `f` has a field in front of them.
const HEADERS = `interface Cell { first: bigint; value: bigint; size: number }
export function divide(p: Cell, q: Cell, d: bigint): bigint { p.value = q.value / d; return p.value; }
export function half(x: number): number { return x / 2; }
export function f(a: Cell, b: Cell, d: bigint): bigint {
  a.first = 1n;
  const h = half(1);
  return divide(a, b, d);
}`;

test('the header of each callee is that of its own program, but for its name and the numbers of the fields', LIMIT, async () => {
  const fns = await lowerControl(HEADERS, [
    { symbol: 'divide', effects: ['w p.value', 'r q.value', 'r q.size'], requires: ['d !== 0n', 'q.size < 1'],
      ensures: ['result === q.value / d || p === q'] },
    { symbol: 'half', requires: ['x === x'], ensures: ['result === x / 2'] },
    { symbol: 'f', effects: ['w a.first', 'w a.value', 'r b.value', 'r b.size'] },
  ]);
  const caller = emitProgram(fns[2]!).text;
  const header = (text: string, name: string) => new RegExp(`^method ${name}\\([^]*?(?=^method |^\\{)`, 'm').exec(text)![0];
  const fields = (text: string) => text.replace(/f\d+_(first|value|size)/g, 'f_$1');
  for (const [index, fn] of [[0, fns[1]!], [1, fns[0]!]] as const) {
    const own = header(emitProgram(fn).text, `m_${fn.name}`);
    const given = header(caller, `m${index}_${fn.name}`);
    assert.equal(fields(given.replace(`m${index}_`, 'm_')), fields(own), fn.name);
  }
  assert.match(header(emitProgram(fns[0]!).text, 'm_divide'), /f1_value/);
  assert.match(header(caller, 'm1_divide'), /f2_value/);
  // What only a header needs is in the program too.
  assert.ok(caller.startsWith('domain '), 'the prelude');
  assert.match(caller, /^function js_bigint_div\(/m);
  const { members, obligations } = emitProgram(fns[2]!);
  assert.deepEqual(members, ['js_bigint_div', 'm_f']);
  // The headers have no obligation, and the clause asserted at a call has no division of its own.
  assert.deepEqual(obligations.filter((o) => o.kind.endsWith('_division') || o.kind === 'postcondition'), []);
});

test('no program of a caller has assume or inhale, and no call is assigned to a reference', LIMIT, async () => {
  const fns = await lowerControl(ADD_AND_BOTH, ADD_CONTRACTS);
  for (const fn of fns) {
    const { text } = emitProgram(fn);
    assert.doesNotMatch(text, /\b(assume|inhale)\b/);
    const references = new Set([...text.matchAll(/(\w+): Ref/g)].map(([, name]) => name));
    for (const [, target] of text.matchAll(/^ *(\w+) := m\d+_/gm)) assert.ok(!references.has(target), target);
  }
});

test('a condition that is a literal stands itself behind the exit', LIMIT, async () => {
  const fns = await lowerControl(`export function endless(): bigint { while (true) { } return 0n; }
    export function never(): bigint { while (((false))) { } return 0n; }`,
  [{ symbol: 'endless', invariants: [['true']] }, { symbol: 'never', invariants: [['true']] }]);
  assert.match(emitProgram(fns[0]!).text, /    if \(!true\) \{\n      goto l_exit0\n    \}\n/);
  assert.match(emitProgram(fns[1]!).text, /    if \(!false\) \{\n      goto l_exit0\n    \}\n/);
});

test('a loop with more than 256 record variables in scope ends the program', LIMIT, async () => {
  const names = Array.from({ length: 257 }, (_, i) => `const c${i} = a;`).join(' ');
  const source = (n: string) => `interface Cell { value: bigint }
    export function f(a: Cell): bigint { ${n} while (false) { } return 0n; }`;
  const contract = [{ symbol: 'f', invariants: [['true']] }];
  const [most] = await lowerControl(source(names.replace('const c256 = a;', '')), contract);
  assert.ok(emitProgram(most!));
  // The front end has the same limit, so the emitter is given what the front end refused.
  const [fn] = await lowerControl(source(names), [{ ...contract[0]!, refused: true }]);
  assert.throws(() => emitProgram(fn!), new ProgramLimitError(256, 'a loop has more than 256 record variables in scope'));
});

test('a target has at most 100,000 obligations', LIMIT, async () => {
  const fns = await lowerControl(`export function g(x: bigint): bigint { return x; }
    export function f(x: bigint): bigint { g(x); return x; }`, [{ symbol: 'g', requires: ['x > 0n'] }, { symbol: 'f' }]);
  const fn = fns[1]!;
  const [call, returned] = fn.body;
  // Each call has two obligations.
  const calls = (n: number) => ({ ...fn, body: [...Array<typeof call>(n).fill(call), returned!] as typeof fn.body });
  assert.equal(emitProgram(calls(50_000)).obligations.length, 100_000);
  assert.throws(() => emitProgram(calls(50_001)), /more than 100000 obligations/);
});
