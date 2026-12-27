// Every statement rule against Node (design "Verification Plan"): for each value of x, a contract
// fixes the input and claims Node's result. Then the same with one fault in the program's text. The
// number versions have their own values and exact claims. The statement rules on records use objects that
// the function makes itself; heap-values.test.ts has records as parameters.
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

const literal = (value: number) => `js_num(js_bits64(${numberBits(value)}))`;
const initially = (field: string, value: string) => (method: string) =>
  method.replace(new RegExp(`(\\.${field} := ).+`), (_, set: string) => `${set}${value}`);

// The last assignment to y left out, so that y keeps the value that it had.
const unchanged = (method: string) => method.replace(/\n  v1_y := (?!v0_x\n).*(?![^]*\n  v1_y := )/, '');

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
    replace(/c0_x := t\d+\n/, 'c0_x := c0_x\n')],
  ['dead_code', 'let y = x; { if (y >= 0n) { return y; y = 5n; } } y = -y; return y;', replace('(-v1_y)', 'v1_y')],
  // The write left out.
  ['write_field', 'const c = { u: 0n }; c.u = x; return c.u;', replace('  v1_c.f0_u := v0_x\n', '')],
  // The result of the update not written.
  ['increment', 'let y = x; y++; return y;', unchanged],
  ['decrement', 'let y = x; y--; return y;', unchanged],
  ['add_assign', 'let y = x; y += 3n; return y;', unchanged],
  ['subtract_assign', 'let y = x; y -= 3n; return y;', unchanged],
  ['multiply_assign', 'let y = x; y *= 3n; return y;', unchanged],
  ['divide_assign', 'let y = x; y /= 3n; return y;', unchanged],
  ['remainder_assign', 'let y = x; y %= 3n; return y;', unchanged],
  // The initial value of a field replaced.
  ['initial_field', 'const c = { u: x }; return c.u;', initially('f0_u', '0')],
  // The values of the fields of a literal exchanged.
  ['allocate_record', 'const c = { u: x, w: x + 1n }; return c.u - c.w;',
    replace(/(\.f0_u := )(\w+)\n(.*\.f1_w := )(\w+)\n/, '$1$4\n$3$2\n')],
  // One object for two literals.
  ['allocate_record_shared', 'const c = { u: x }; const d = { u: x + 1n }; return c.u;', replace(/(v1_c := t0\n[^]*?t0 := )new\(f0_u\)/, '$1v1_c')],
];
const VALUES = [-7n, -3n, -1n, 0n, 1n, 2n, 3n, 7n];

const NUMBER_CASES: typeof CASES = [
  ['declare_number', 'let y = x; return y;', replace('v1_y := v0_x', `v1_y := ${literal(0)}`)],
  ['assign_number', 'let y = 0; y = x; return y;', replace('  v1_y := v0_x\n', '')],
  ['block', 'let y = x; { let y = 5; } return y;',
    (method) => method.replace('  var v2_y: JSNumber\n', '').replaceAll('v2_y', 'v1_y')],
  ['if', 'if (x > 0) { return 1; } else { return 2; }', (method) => method.replace(`:= ${literal(1)}\n`, ':= ONE\n')
    .replace(`:= ${literal(2)}\n`, `:= ${literal(1)}\n`).replace(':= ONE\n', `:= ${literal(2)}\n`)],
  ['return_number', 'if (x > 0) { return 1; } return 2;', replace(/ *goto l_end\n/, '')],
  ['assigned_parameter', 'x = x + 1; return x;', replace('  c0_x := v0_x\n', '')],
  ['write_field_number', 'const c = { n: 0 }; c.n = x; return c.n;', replace('  v1_c.f0_n := v0_x\n', '')],
  ['initial_field_number', 'const c = { n: x }; return c.n;', initially('f0_n', literal(0))],
  ['increment_number', 'let y = x; y++; return y;', unchanged],
  ['decrement_number', 'let y = x; y--; return y;', unchanged],
  ['add_assign_number', 'let y = x; y += 3; return y;', unchanged],
  ['subtract_assign_number', 'let y = x; y -= 3; return y;', unchanged],
  ['multiply_assign_number', 'let y = x; y *= 3; return y;', unchanged],
  ['divide_assign_number', 'let y = x; y /= 3; return y;', unchanged],
  ['allocate_record', 'const c = { n: x, o: 7 }; return c.o;',
    replace(/(\.f0_n := )(\w+)\n(.*\.f1_o := )(.+)\n/, '$1$4\n$3$2\n')],
];
const NUMBER_VALUES = [0.1, -0, NaN, Infinity, -5e-324];

const BOOLEAN_CASES: typeof CASES = [
  ['declare_boolean', 'let y = x; return y;', replace('v1_y := v0_x', 'v1_y := false')],
  ['assign_boolean', 'let y = false; y = x; return y;', replace('  v1_y := v0_x\n', '')],
  ['return_boolean', 'if (x) { return true; } return false;', replace(/ *goto l_end\n/, '')],
  ['write_field_boolean', 'const c = { u: false }; c.u = x; return c.u;', replace('  v1_c.f0_u := v0_x\n', '')],
  ['initial_field_boolean', 'const c = { u: x }; return c.u;', initially('f0_u', 'false')],
  ['and_assign', 'let y = x; y &&= false; return y;', unchanged],
  ['or_assign', 'let y = x; y ||= true; return y;', unchanged],
];
// A variable of a record: the other object in the place of the one that the program names.
const RECORD_CASES: typeof CASES = [
  ['declare_record', 'const c = { u: x }; const d = { u: x + 1n }; const e = c; return e.u;', replace('v3_e := v1_c', 'v3_e := v2_d')],
  ['assign_record', 'const c = { u: x }; const d = { u: x + 1n }; let e = d; e = c; return e.u;', replace('v3_e := v1_c', 'v3_e := v2_d')],
];

// A rule can have several cases: `allocate_record_shared` is one of allocate-record.
const covers = (name: string, id: string) => name === id.replaceAll('-', '_') ||
  (name.startsWith(`${id.replaceAll('-', '_')}_`) && !/_(boolean|number|record)$/.test(name));

const functions = [...CASES, ...RECORD_CASES].flatMap(([rule, body]) => VALUES.map((x, i) => ({
  rule,
  symbol: `${rule}_${i}`,
  source: `export function ${rule}_${i}(x: bigint): bigint { ${body} }`,
  requires: [`x === ${x}n`],
  ensures: [`result === ${new Function('x', body)(x) as bigint}n`],
})));
const booleanFunctions = BOOLEAN_CASES.flatMap(([rule, body]) => [true, false].map((x, i) => ({
  rule,
  symbol: `${rule}_${i}`,
  source: `export function ${rule}_${i}(x: boolean): boolean { ${body} }`,
  requires: [`x === ${x}`],
  ensures: [`result === ${new Function('x', body)(x) as boolean}`],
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
const loweredBooleans = lower(booleanFunctions.map((f) => f.source).join('\n'), booleanFunctions);
const ruleOf = (member: string) => member.slice('m_'.length, member.lastIndexOf('_'));

// The types have some of the same names of functions, so each has its own programs.
const TYPES = [
  { type: 'bigint', cases: [...CASES, ...RECORD_CASES], functions, lowered, suffix: '' },
  { type: 'boolean', cases: BOOLEAN_CASES, functions: booleanFunctions, lowered: loweredBooleans, suffix: '_boolean' },
  { type: 'number', cases: NUMBER_CASES, functions: numberFunctions, lowered: loweredNumbers, suffix: '_number' },
];

test('the cases cover every statement rule', () => {
  const rules = ['rules', 'rules-closed'].flatMap((file) => (JSON.parse(readFileSync(new URL(`../../semantics/${file}.json`, import.meta.url), 'utf8')) as { rules: { id: string; signatures: unknown[]; capability: string; representation: string | null }[] }).rules);
  // The rules of loops and calls have their cases in control-values.test.ts.
  const statements: { id: string; representation: string | null }[] = rules.filter(
    (r: { signatures: unknown[]; capability: string; representation: string | null }) =>
      r.signatures.length === 0 && r.capability !== 'control.loop' && r.capability !== 'call.closed' &&
      !['function.value', 'scalar.number-bits', 'scalar.number-shift', 'scalar.bigint-bits', 'scalar.number-remainder', 'scalar.bigint-power', 'scalar.builtins', 'contract.quantifier'].includes(r.capability) &&
      // Array rules have their own backend and corpus cases.
      !['heap.array', 'heap.array.tagged', 'heap.array.record'].includes(r.capability) &&
      // Those of strings and tagged values are proved in string-values.test.ts and tagged-values.test.ts.
      r.representation !== 'string' && r.representation !== 'tagged' &&
      // Those of Math, of result types that are not written and of module constants have their own tests.
      !['scalar.math', 'function.inferred-result', 'module.constant'].includes(r.capability));
  // A rule of boolean or number has its cases in the programs of that type; every other in those of bigint.
  const listed = (id: string, cases: typeof CASES) => cases.some(([rule]) => covers(rule, id));
  const needed = (of: string | null) => TYPES.find(({ type }) => type === (of === 'boolean' || of === 'number' ? of : 'bigint'))!;
  assert.deepEqual(statements.filter(({ id, representation }) => !listed(id, needed(representation).cases)).map(({ id }) => id), []);
  // The statements that read no value of their own also stand in the programs on number.
  const plain = statements.filter(({ representation }) => representation === null);
  assert.deepEqual(plain.filter(({ id }) => !listed(id, NUMBER_CASES)).map(({ id }) => id), []);
});

for (const { type, cases, functions, lowered, suffix } of TYPES) {
  test(`Silicon proves what Node computes, for every statement rule on ${type}`, LIMIT, async () => {
    const { text, obligations } = together(await lowered);
    const got = await run(folder, `right${suffix}`, text);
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
    const got = await run(folder, `faulty${suffix}`, text);
    // A malformed program would give input_error, which does not count.
    assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
    const judged = judgeProof(obligations, got);
    assert.deepEqual(judged.unmatched, []);
    const caught = new Set(judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [ruleOf(obligations[i]!.member)] : [])));
    assert.deepEqual(cases.map(([rule]) => rule).filter((rule) => !caught.has(rule)), []);
  });
}
