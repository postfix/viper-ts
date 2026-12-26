// The bitwise operators and shifts on bigint against Node, the whole way: parser, typed form, Viper, Silicon
// (doc/viper-ts-operators-design.md).
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import type { RunnerRun } from '../../src/backend/runner.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };
const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));

// The form, and the operands: values on both sides of zero, a mask that cuts, counts of both signs.
const VALUES = [-9n, -1n, 0n, 5n, 2n ** 70n + 3n];
const FORMS: [name: string, expression: string, counts: bigint[]][] = [
  ['not', '~a', [0n]], ['mask', 'a & 255n', [0n]], ['mask_left', '7n & a', [0n]],
  ['left', 'a << 3n', [0n]], ['left_back', 'a << -3n', [0n]], ['right', 'a >> 3n', [0n]], ['right_back', 'a >> -3n', [0n]],
  ['left_by', 'a << b', [0n, 3n, -3n, 8n]], ['right_by', 'a >> b', [0n, 3n, -3n, 8n]],
];
const node = (expression: string, a: bigint, b: bigint) => new Function('a', 'b', `return (${expression});`)(a, b) as bigint;
const literal = (value: bigint) => `${value}n`;

// Silicon unfolds js_bigint_two_to, which a shift by a variable count calls, once for each call that the program names
// (review 32-1 says the same of `**`). So the clause names every power below the count: each `1n << (count - k)`.
const powers = (expression: string, b: bigint) => {
  if (!expression.endsWith(' b')) return '';
  const count = b < 0n ? '-b' : 'b';
  return Array.from({ length: Number(b < 0n ? -b : b) }, (_, k) => `(1n << (${count} - ${k + 1}n)) > 0n && `).join('');
};

const cases = FORMS.flatMap(([name, expression, counts]) => VALUES.flatMap((a, i) => counts.flatMap((b, j) =>
  (['right', 'wrong'] as const).map((kind): { example: Example; source: string } => {
    const symbol = `${kind}_${name}_${i}_${j}`;
    const value = node(expression, a, b) + (kind === 'wrong' ? 1n : 0n);
    return {
      example: { symbol, requires: [`a === ${literal(a)}`, `b === ${literal(b)}`], ensures: [`${powers(expression, b)}result === ${literal(value)}`] },
      source: `export function ${symbol}(a: bigint, b: bigint): bigint { return ${expression}; }`,
    };
  }))));
// The compound forms.
for (const [name, operator, b] of [['and_to', '&=', 15n], ['left_to', '<<=', 4n], ['right_to', '>>=', 2n]] as const) {
  for (const kind of ['right', 'wrong'] as const) {
    const symbol = `${kind}_${name}_0_0`;
    const value = node(`((r) => (r ${operator} b, r))(a)`, -77n, b) + (kind === 'wrong' ? 1n : 0n);
    cases.push({
      example: { symbol, requires: ['a === -77n'], ensures: [`result === ${literal(value)}`] },
      source: `export function ${symbol}(a: bigint): bigint { let r = a; r ${operator} ${literal(b)}; return r; }`,
    });
  }
}

test("Silicon proves what Node computes for each form on bigint, and rejects the next value", LIMIT, async () => {
  const programs = await lower(cases.map(({ source }) => source).join('\n'), cases.map(({ example }) => example));
  const { text, obligations } = together(programs);
  const got = await run(folder, 'bigint_bits', text);
  assert.equal(got.outcome, 'verification_failure', why(got));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], why(got));
  for (const fn of programs) assert.ok(got.result!.checkedMembers.includes(`m_${fn.name}`), fn.name);
  const rejected = judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [obligations[i]!.member] : []));
  assert.deepEqual(rejected.sort(), programs.filter((fn) => fn.name.startsWith('wrong_')).map((fn) => `m_${fn.name}`).sort());
});

test('each bigint bit and shift rule rejects a wrong emitted translation', LIMIT, async () => {
  const operations = [
    { name: 'not', parameters: 'a: bigint', body: 'return ~a;', args: [5n], before: '(-v0_a - 1)', after: '(-v0_a)' },
    { name: 'mask', parameters: 'a: bigint', body: 'return a & 255n;', args: [130n], before: '(v0_a % 256)', after: '(v0_a % 128)' },
    { name: 'leftLiteral', parameters: 'a: bigint', body: 'return a << 3n;', args: [5n], before: '(v0_a * 8)', after: '(v0_a * 4)' },
    { name: 'rightLiteral', parameters: 'a: bigint', body: 'return a >> 2n;', args: [9n], before: '(v0_a \\ 4)', after: '(v0_a \\ 2)' },
    { name: 'leftVariable', parameters: 'a: bigint, b: bigint', body: 'return a << b;', args: [5n, 3n],
      before: 'js_bigint_shl(v0_a, v1_b)', after: 'js_bigint_shl(v0_a, -v1_b)' },
    { name: 'rightVariable', parameters: 'a: bigint, b: bigint', body: 'return a >> b;', args: [9n, 2n],
      before: 'js_bigint_shl(v0_a, -v1_b)', after: 'js_bigint_shl(v0_a, v1_b)' },
    { name: 'maskAssign', parameters: 'a: bigint', body: 'let r = a; r &= 255n; return r;', args: [130n],
      before: '(v1_r % 256)', after: '(v1_r % 128)' },
    { name: 'leftAssign', parameters: 'a: bigint', body: 'let r = a; r <<= 3n; return r;', args: [5n],
      before: '(v1_r * 8)', after: '(v1_r * 4)' },
    { name: 'rightAssign', parameters: 'a: bigint', body: 'let r = a; r >>= 2n; return r;', args: [9n],
      before: '(v1_r \\ 4)', after: '(v1_r \\ 2)' },
  ] as const;
  const source = operations.flatMap(({ name, parameters, body }) => ['right', 'wrong'].map((kind) =>
    `export function ${kind}_${name}(${parameters}): bigint { ${body} }`)).join('\n');
  const inNode = (symbol: string, args: readonly bigint[]): bigint => {
    const javascript = stripTypeScriptTypes(source.replaceAll('export function', 'function'));
    const fn = new Function(`${javascript}\nreturn ${symbol};`) as () => (...values: bigint[]) => bigint;
    return fn()(...args);
  };
  const examples: Example[] = [];
  const mutations = new Map<string, (method: string) => string>();
  for (const { name, args, before, after } of operations) {
    const expected = inNode(`right_${name}`, args);
    const unfold = name === 'leftVariable' ? powers('a << b', args[1]!)
      : name === 'rightVariable' ? powers('a >> b', args[1]!) : '';
    assert.equal(inNode(`wrong_${name}`, args), expected, name);
    for (const kind of ['right', 'wrong'] as const) {
      examples.push({ symbol: `${kind}_${name}`, requires: args.map((value, i) => `${i === 0 ? 'a' : 'b'} === ${literal(value)}`),
        ensures: [`${unfold}result === ${literal(expected)}`] });
    }
    mutations.set(`wrong_${name}`, (method) => {
      assert.ok(method.includes(before), `${name}: ${before}`);
      return method.replace(before, after);
    });
  }
  const programs = await lower(source, examples);
  const missing: string[] = [];
  const edit = (method: string, fn: FunctionIr) => {
    const mutate = mutations.get(fn.name);
    if (!mutate) return method;
    try {
      return mutate(method);
    } catch (error) {
      missing.push(`${fn.name}: ${String(error)}\n${method}`);
      return method;
    }
  };
  const { text, obligations } = together(programs, edit);
  assert.deepEqual(missing, []);
  const got = await run(folder, 'bigint_rule_mutations', text);
  assert.equal(got.outcome, 'verification_failure', why(got));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], why(got));
  for (const fn of programs) assert.ok(got.result!.checkedMembers.includes(`m_${fn.name}`), fn.name);
  const rejected = judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [`${obligations[i]!.member} ${o.kind}`] : []));
  assert.deepEqual(rejected.sort(), [...mutations.keys()].map((name) => `m_${name} postcondition`).sort());
});

// A clause that starts with a shift or a mask of a bracketed left operand: each error must be at its obligation.
test('a false clause with a bigint shift or mask in front is rejected at its own position', LIMIT, async () => {
  const clauses = ['((result + 1n) << 2n) < 0n', '((result + 1n) >> 2n) < 0n', '((result + 1n) & 3n) < 0n', '((-1n) & 3n) < 0n'];
  const programs = await lower(clauses.map((_, i) => `export function at${i}(a: bigint): bigint { return a; }`).join('\n'),
    clauses.map((clause, i) => ({ symbol: `at${i}`, requires: ['a === 100n'], ensures: [clause] })));
  const { text, obligations } = together(programs);
  const got = await run(folder, 'shift_positions', text);
  assert.equal(got.outcome, 'verification_failure', why(got));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], why(got));
  assert.deepEqual(judged.obligations.map((o) => o.state), clauses.map(() => 'REJECTED'));
});

// A fault in each shift helper: exactly the claims of `a << b` whose value the fault changes must then fail. A set
// that is only "some claim failed" would pass also when a claim cannot be proved without the fault (review 33-1).
const down = (a: bigint, n: bigint) => a >> n;
const FAULTS: [fault: string, from: string, to: string, faulty: (a: bigint, b: bigint) => bigint][] = [
  ['a power starts at 2', 'n == 0 ? 1 :', 'n == 0 ? 2 :', (a, b) => (b >= 0n ? a * (2n << b) : down(a, 1n - b))],
  ['a negative count multiplies', 'x \\ js_bigint_two_to(-n)', 'x * js_bigint_two_to(-n)', (a, b) => a << (b < 0n ? -b : b)],
];
for (const [i, [fault, from, to, faulty]] of FAULTS.entries()) {
  test(`Silicon rejects a claim when ${fault}`, LIMIT, async () => {
    const programs = (await lower(cases.map(({ source }) => source).join('\n'), cases.map(({ example }) => example)))
      .filter((fn) => fn.name.startsWith('right_left_by_'));
    // The name ends in the places of the operands in VALUES and in the counts of `left_by`.
    const counts = FORMS.find(([name]) => name === 'left_by')![2];
    const changed = programs.filter((fn) => {
      const [a, b] = fn.name.split('_').slice(-2).map(Number) as [number, number];
      return faulty(VALUES[a]!, counts[b]!) !== VALUES[a]! << counts[b]!;
    });
    assert.ok(changed.length > 0 && changed.length < programs.length, `${changed.length}`);
    const { text, obligations } = together(programs);
    assert.equal(text.split(from).length, 2, from);
    const got = await run(folder, `shift_fault${i}`, text.replace(from, to));
    assert.equal(got.outcome, 'verification_failure', why(got));
    const judged = judgeProof(obligations, got);
    assert.deepEqual(judged.unmatched, [], why(got));
    const rejected = judged.obligations.flatMap((o, j) => (o.state === 'REJECTED' ? [obligations[j]!.member] : []));
    assert.deepEqual(rejected.sort(), changed.map((fn) => `m_${fn.name}`).sort());
  });
}
