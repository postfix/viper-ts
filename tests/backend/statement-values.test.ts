// Every statement rule against Node (design "Verification Plan"): for each value of x, a contract
// fixes the input and claims Node's result. Then the same with one fault in the program's text. The
// number versions have their own values and exact claims.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { numberBits } from '../../src/values.ts';
import { exact } from './fixtures/numbers.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

const replace = (from: string | RegExp, to: string) => (method: string) => method.replace(from, to);

// Rule, function body (also valid JavaScript), and the fault.
const CASES: [string, string, (method: string) => string][] = [
  ['declare', 'let y = x; return y;', replace('v1_y := v0_x', 'v1_y := 0')],
  ['assign', 'let y = 0n; y = x; return y;', replace('  v1_y := v0_x\n', '')],
  ['block', 'let y = x; { let y = 5n; } return y;', (method) => method.replace('  var v2_y: Int\n', '').replaceAll('v2_y', 'v1_y')],
  ['if', 'if (x > 0n) { return 1n; } else { return 2n; }',
    (method) => method.replace(':= 1\n', ':= ONE\n').replace(':= 2\n', ':= 1\n').replace(':= ONE\n', ':= 2\n')],
  ['return', 'if (x > 0n) { return 1n; } return 2n;', replace(/ *goto l_end\n/, '')],
  // More paths through the same rules: a parameter that the body changes, and code that no path reaches.
  ['assigned_parameter', 'x = x + 1n; return x;', replace('  c0_x := v0_x\n', '')],
  ['else_if', 'if (x > 1n) return 1n; else if (x < -1n) { x = -x; } else { let y = x * 3n; x = y; } return x;',
    replace('c0_x := (-c0_x)', 'c0_x := c0_x')],
  ['dead_code', 'let y = x; { if (y >= 0n) { return y; y = 5n; } } y = -y; return y;', replace('v1_y := (-v1_y)', 'v1_y := v1_y')],
];
const VALUES = [-7n, -3n, -1n, 0n, 1n, 2n, 3n, 7n];

const literal = (value: number) => `js_num(js_bits64(${numberBits(value)}))`;
const NUMBER_CASES: typeof CASES = [
  ['declare', 'let y = x; return y;', replace('v1_y := v0_x', `v1_y := ${literal(0)}`)],
  ['assign', 'let y = 0; y = x; return y;', replace('  v1_y := v0_x\n', '')],
  ['block', 'let y = x; { let y = 5; } return y;',
    (method) => method.replace('  var v2_y: JSNumber\n', '').replaceAll('v2_y', 'v1_y')],
  ['if', 'if (x > 0) { return 1; } else { return 2; }', (method) => method.replace(`:= ${literal(1)}\n`, ':= ONE\n')
    .replace(`:= ${literal(2)}\n`, `:= ${literal(1)}\n`).replace(':= ONE\n', `:= ${literal(2)}\n`)],
  ['return', 'if (x > 0) { return 1; } return 2;', replace(/ *goto l_end\n/, '')],
  ['assigned_parameter', 'x = x + 1; return x;', replace('  c0_x := v0_x\n', '')],
];
const NUMBER_VALUES = [0.1, -0, NaN, Infinity, -5e-324];

const functions = CASES.flatMap(([rule, body]) => VALUES.map((x, i) => ({
  rule,
  symbol: `${rule}_${i}`,
  source: `export function ${rule}_${i}(x: bigint): bigint { ${body} }`,
  requires: [`x === ${x}n`],
  ensures: [`result === ${new Function('x', body)(x) as bigint}n`],
})));
const numberFunctions = NUMBER_CASES.flatMap(([rule, body]) => NUMBER_VALUES.map((x, i) => ({
  rule,
  symbol: `${rule}_${i}`,
  source: `export function ${rule}_${i}(x: number): number { ${body} }`,
  requires: [exact('x', x)],
  ensures: [exact('result', new Function('x', body)(x) as number)],
})));
const lowered = lower(functions.map((f) => f.source).join('\n'), functions);
const loweredNumbers = lower(numberFunctions.map((f) => f.source).join('\n'), numberFunctions);
const ruleOf = (member: string) => member.slice('m_'.length, member.lastIndexOf('_'));

// The two types have the same names of functions, so each has its own programs.
const TYPES = [
  { type: 'bigint', cases: CASES, functions, lowered, usesNumber: false, suffix: '' },
  { type: 'number', cases: NUMBER_CASES, functions: numberFunctions, lowered: loweredNumbers, usesNumber: true, suffix: '_number' },
];

test('the cases cover every statement rule', () => {
  const { rules } = JSON.parse(readFileSync(new URL('../../semantics/rules.json', import.meta.url), 'utf8'));
  const statements = rules.filter((r: { signatures: unknown[] }) => r.signatures.length === 0).map((r: { id: string }) => r.id);
  for (const { type, cases } of TYPES) {
    assert.deepEqual(statements.filter((id: string) => !cases.some(([rule]) => rule === id)), [], type);
  }
});

for (const { type, cases, functions, lowered, usesNumber, suffix } of TYPES) {
  test(`Silicon proves what Node computes, for every statement rule on ${type}`, LIMIT, async () => {
    const { text, obligations } = together(await lowered);
    const got = await run(folder, `right${suffix}`, text, usesNumber);
    const failed = judgeProof(obligations, got).obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [obligations[i]!.member] : []));
    assert.deepEqual(failed, []);
    assert.equal(got.outcome, 'success', got.log.toString() + JSON.stringify(got.result?.errors));
    for (const { symbol } of functions) assert.ok(got.result!.checkedMembers.includes(`m_${symbol}`), symbol);
  });

  test(`with one fault in each ${type} program, Silicon rejects a result of every rule`, LIMIT, async () => {
    const faults = new Set<string>();
    const { text, obligations } = together(await lowered, (method, fn) => {
      const [rule, , fault] = cases.find(([rule]) => rule === ruleOf(`m_${fn.name}`))!;
      const faulty = fault(method);
      assert.notEqual(faulty, method, `the fault of ${rule} changes ${fn.name}`);
      faults.add(rule);
      return faulty;
    });
    assert.equal(faults.size, cases.length);
    const got = await run(folder, `faulty${suffix}`, text, usesNumber);
    // A malformed program would give input_error, which does not count.
    assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
    const judged = judgeProof(obligations, got);
    assert.deepEqual(judged.unmatched, []);
    const caught = new Set(judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [ruleOf(obligations[i]!.member)] : [])));
    assert.deepEqual(cases.map(([rule]) => rule).filter((rule) => !caught.has(rule)), []);
  });
}
