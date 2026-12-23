import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { RunnerError } from '../../src/backend/runner.ts';
import type { Obligation, ViperPosition } from '../../src/evidence/receipt.ts';
import { emitPrecondition, emitProgram, numberLiteral } from '../../src/silver/emit.ts';
import { judgeProof, preconditionErrors } from '../../src/silver/obligations.ts';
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
  v1_r := v0_x
  v2_r := 5
  v2_r := (v2_r + 1)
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
  c0_x := v0_x
  c0_x := (c0_x + 1)
  if ((!v1_p)) {
    r_result := c0_x
    goto l_end
  } else {
    if ((c0_x <= 0)) {
      c0_x := (-c0_x)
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

test('every expression in its own parentheses', LIMIT, async () => {
  const source = `function f(a: boolean, b: boolean, c: boolean): boolean {
    const x = !(a && b), y = (a || b) && c, z = (a === b) === c, w = a || b && c;
    return x;
  }`;
  const [fn] = await lower(source, [{ symbol: 'f' }]);
  const lines = emitProgram(fn!).text.split('\n').filter((line) => line.includes(':='));
  assert.deepEqual(lines.slice(0, 4), [
    '  v3_x := (!(v0_a && v1_b))',
    '  v4_y := ((v0_a || v1_b) && v2_c)',
    '  v5_z := ((v0_a == v1_b) == v2_c)',
    '  v6_w := (v0_a || (v1_b && v2_c))',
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
  assert.match(text, /r_result := \(\(v0__ \+ v1__\) \+ v2__\)/);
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

test('the precondition program: parameters, requires and assert false', LIMIT, async () => {
  const guarded = await example('guarded');
  assert.deepEqual(emitPrecondition(guarded), {
    text: `${helper('js_bigint_div')}
method m_guarded(v0_a: Int, v1_b: Int)
  requires (js_bigint_div(v0_a, 1) == v0_a)
{
  assert false
}
`,
    members: ['js_bigint_div', 'm_guarded'],
    usesNumber: false,
  });
  // Only the helpers that the preconditions use.
  assert.deepEqual(emitPrecondition(await example('remainders')), {
    text: 'method m_remainders(v0_a: Int, v1_b: Int)\n  requires (v1_b > 0)\n{\n  assert false\n}\n',
    members: ['m_remainders'],
    usesNumber: false,
  });
});

test('no program has a construct with which Silicon could report a false success', LIMIT, async () => {
  for (const fn of await examples) {
    for (const [program, method] of [[emitProgram(fn), true], [emitPrecondition(fn), false]] as const) {
      // The one domain text that a program can hold is semantics/number.vpr, unchanged and at its start.
      const { members, usesNumber } = program;
      const text = usesNumber ? program.text.slice(prelude.length + 1) : program.text;
      assert.equal(program.text, usesNumber ? `${prelude}\n${text}` : text, fn.name);
      // Whole words: `v0_inhale` and `m_assume` are names.
      assert.doesNotMatch(text, /\b(assume|inhale|exhale|domain|axiom|predicate|field|acc|while|new)\b/, fn.name);
      assert.equal(text.match(/\bassert\b/g)?.length ?? 0, method ? 0 : 1, fn.name);
      // Every method and function has a body.
      const declared = [...text.matchAll(/^(?:method|function) (\w+)\(.*\n(?: .*\n)*\{\n/gm)].map((found) => found[1]);
      assert.deepEqual(declared, members, fn.name);
      assert.equal(text.match(/\b(method|function) /g)!.length, members.length, fn.name);
      // No call to the method being checked: its name stands only in its declaration.
      assert.equal(text.match(new RegExp(`\\bm_${fn.name}\\b`, 'g'))!.length, 1, fn.name);
    }
  }
});

test('one obligation for each ensures clause and for each division or remainder', LIMIT, async () => {
  const listed = async (name: string) => {
    const { text, obligations } = emitProgram(await example(name));
    return obligations.map((o) => `${o.id} ${o.clauseId ?? '-'} ${o.state} ${at(text, o.viperSpan)}`);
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
  // The outer expression first when two start near each other: `a / b % b`.
  assert.deepEqual(await listed('remainders'), [
    'postcondition:0 ensures[0] NOT_RUN js_bigint_mod(v0_a, v1_b) < v1_b',
    'source_division:0 - NOT_RUN js_bigint_mod(js_bigint_div(v0_a, v1_b), v1_b)',
    'source_division:1 - NOT_RUN js_bigint_div(v0_a, v1_b)',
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
  assert.deepEqual(obligations.map((o) => at(text, o.viperSpan)), ['v0_p', 'true', 'r_result']);
});

// An error of the runner at the position of an obligation, or elsewhere.
function error(kind: string, position: ViperPosition | null): RunnerError {
  return { kind, reason: 'assertion.false', member: null, message: kind,
    start: position && { line: position.startLine, column: position.startColumn },
    end: position && { line: position.endLine, column: position.endColumn } };
}

const states = (obligations: Obligation[]) => obligations.map((o) => o.state);

test('an error matches the obligation at its position, when the kinds fit', LIMIT, async () => {
  const { obligations } = emitProgram(await example('guarded'));
  const judge = (outcome: Parameters<typeof judgeProof>[1]['outcome'], errors: RunnerError[]) =>
    judgeProof(obligations, { outcome, result: { errors } as never });
  const [clause, , division] = obligations.map((o) => o.viperSpan);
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
  assert.equal(at(text, obligations[199]!.viperSpan), 'js_bigint_div(v0_x, 2)');
  assert.ok(at(text, obligations[0]!.viperSpan).length > 3000);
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
    .sort((a, b) => a.viperSpan.startLine - b.viperSpan.startLine);
  assert.deepEqual(found.map((o) => at(text, o.viperSpan)), MEASURED.map(([, position]) => position));
});

test('the number program of the design, with the prelude in front of it', LIMIT, async () => {
  const [fn] = await lower('export function abs(x: number): number { return x < 0 ? -x : x; }',
    [{ symbol: 'abs', ensures: ['x !== x || result >= 0'] }]);
  const { text, members, usesNumber } = emitProgram(fn!);
  assert.equal(text, `${prelude}
method m_abs(v0_x: JSNumber) returns (r_result: JSNumber)
  ensures ((!js_num_eq(v0_x, v0_x)) || js_num_geq(r_result, js_num(js_bits64(0))))
{
  r_result := (js_num_lt(v0_x, js_num(js_bits64(0))) ? js_num_neg(v0_x) : v0_x)
  goto l_end
  label l_end
}
`);
  assert.deepEqual([members, usesNumber], [['m_abs'], true]);
});

test('the prelude is there exactly when the program has a number, for each of the two programs', LIMIT, async () => {
  const uses = async (name: string) => {
    const programs = [emitProgram(await example(name)), emitPrecondition(await example(name))];
    for (const { text, members, usesNumber } of programs) {
      assert.equal(text.startsWith(`${prelude}\n`), usesNumber, name);
      // Domain functions are not members: Silicon does not report them as checked.
      assert.ok(members.every((member) => !member.startsWith('js_num') && member !== 'js_bits64'), name);
    }
    return programs.map((program) => program.usesNumber);
  };
  assert.deepEqual(await uses('abs'), [false, false]);
  assert.deepEqual(await uses('numberAbs'), [true, true]);
  // A number only in the body: the precondition program has none.
  assert.deepEqual(await uses('numberLocal'), [true, false]);
  // A number only in a precondition, between two literals.
  assert.deepEqual(await uses('numberClause'), [true, true]);
  // A number only in the result and in ensures.
  const [fn] = await lower('function f(x: bigint): number { return 1; }', [{ symbol: 'f', ensures: ['result === 1'] }]);
  assert.deepEqual([emitProgram(fn!).usesNumber, emitPrecondition(fn!).usesNumber], [true, false]);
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
  c0_a := v0_a
  v3_r := js_num_add(c0_a, v1_b)
  v4_r := js_num_sub(c0_a, v1_b)
  v4_r := js_num_mul(v4_r, js_num(js_bits64(4611686018427387904)))
  v3_r := js_num_div(v3_r, c0_a)
  if (js_num_leq(c0_a, v1_b)) {
    r_result := v3_r
    goto l_end
  } else {
    if ((js_num_gt(c0_a, v1_b) && js_num_geq(c0_a, js_num(js_bits64(4607182418800017408))))) {
      r_result := js_num(js_bits64(4602678819172646912))
      goto l_end
    }
  }
  if ((js_num_eq(c0_a, v1_b) || (!js_num_eq(c0_a, v1_b)))) {
    c0_a := (v2_p ? js_num_neg(c0_a) : v1_b)
  }
  r_result := c0_a
  goto l_end
  label l_end
}
`);
});

test('Viper compares no numbers with == or !=', LIMIT, async () => {
  for (const fn of await examples) {
    for (const { text, usesNumber } of [emitProgram(fn), emitPrecondition(fn)]) {
      if (!usesNumber) continue;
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
  const found = [...obligations].sort((a, b) => a.viperSpan.startLine - b.viperSpan.startLine);
  assert.deepEqual(found.map((o) => at(text, o.viperSpan)), NUMBER_MEASURED.map(([, position]) => position));
});

test('the argument of js_bits64 is 64 bits', () => {
  assert.equal(numberLiteral(0n), '0');
  assert.equal(numberLiteral(2n ** 64n - 1n), '18446744073709551615');
  assert.throws(() => numberLiteral(-1n), TypeError);
  assert.throws(() => numberLiteral(2n ** 64n), TypeError);
});
