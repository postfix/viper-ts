// `**` on bigint (doc/viper-ts-operators-design.md, "`**`").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clauseEnvironment, evaluate } from '../../src/evaluate.ts';
import type { Expression } from '../../src/lower/ir.ts';
import { rules } from '../../src/lower/lower.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { traceFunction } from '../../src/evidence/trace.ts';
import { Work } from '../../src/evaluate.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';

const span = { file: 'contracts.json', startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const literal = (value: bigint): Expression => ({ kind: 'literal', type: 'bigint', value, span });
const power = (a: bigint, b: bigint): Expression => ({ kind: 'binary', operator: '**', left: literal(a), right: literal(b), type: 'bigint', span });
const LIMIT = { timeout: 600_000 };

test('a clause computes ** on bigints as Node does, and says why it has no value', () => {
  const why: string[] = [];
  const environment = { ...clauseEnvironment([]), noValue: (found: string): never => { why.push(found); throw new Error(found); } };
  const value = (a: bigint, b: bigint) => evaluate(power(a, b), environment);
  for (const a of [0n, 1n, -1n, 2n, -2n, 3n, 10n, -(2n ** 70n)]) {
    for (const b of [0n, 1n, 2n, 3n, 10n, 65n]) assert.equal(value(a, b), a ** b, `${a} ** ${b}`);
  }
  // A huge exponent with a small result is answered, and a huge result is not computed.
  const huge = 10n ** 30n;
  assert.deepEqual([value(0n, huge), value(1n, huge), value(-1n, huge), value(-1n, huge + 1n)], [0n, 1n, 1n, -1n]);
  assert.throws(() => value(2n, huge), /too-large/);
  assert.throws(() => value(2n ** 1000n, 2000n), /too-large/);
  for (const [a, b] of [[2n, -1n], [0n, -1n], [1n, -huge]] as const) assert.throws(() => value(a, b), /negative-exponent/);
});

const body = (statement: string, type = 'bigint') => `export function f(x: ${type}, y: ${type}): ${type} { ${statement} }`;

test('** and **= on bigint are accepted under their own rules, and ** on numbers is refused', LIMIT, async (t) => {
  const plain = await checked(t, body('return x ** y;'), {}, {});
  assert.deepEqual(plain.rejections, []);
  assert.ok(plain.rules.includes('power'), plain.rules.join());
  const update = await checked(t, body('let r = x; r **= y; return r;'), {}, {});
  assert.deepEqual(update.rejections, []);
  assert.ok(update.rules.includes('power') && update.rules.includes('power-assign'), update.rules.join());
  for (const statement of ['return x ** y;', 'let r = x; r **= y; return r;', 'return x ** 2;']) {
    const found = await checked(t, body(statement, 'number'), {}, {});
    assert.match(found.rejections[0]?.message ?? '', /^the operator \*\* on numbers is not supported: ECMAScript lets the engine approximate it/, statement);
  }
});

const text = () => readFileSync(new URL('../../semantics/power.vpr', import.meta.url), 'utf8');

test('power.vpr has the recursion and, for each exponent from 0 to 64, a product of that many factors', () => {
  const functions = [...text().matchAll(/^function (\w+)\((.*)\): Int\n(?:  requires .*\n)?\{\n  (.*)\n\}\n/gm)];
  assert.equal(functions.length, 66);
  assert.equal(text().match(/^function /gm)!.length, 66);
  assert.equal(functions[0]![0], 'function js_bigint_pow(x: Int, e: Int): Int\n  requires 0 <= e\n{\n  e == 0 ? 1 : x * js_bigint_pow(x, e - 1)\n}\n');
  for (const [k, [, name, parameters, product]] of functions.slice(1).entries()) {
    assert.deepEqual([name, parameters, product], [`js_bigint_power_${k}`, 'x: Int', k === 0 ? '1' : Array<string>(k).fill('x').join(' * ')]);
  }
});

test('a literal exponent up to 64 calls its product, any other the recursion; a program holds only those in use', LIMIT, async () => {
  const [fn] = await lower(`
export function f(x: bigint, y: bigint): bigint { let r = x ** 2n; r **= y; return r ** 0n + x ** 64n + x ** 65n; }
`, [{ symbol: 'f', ensures: ['result === result ** 1n'] }]);
  const program = emitProgram(fn!);
  assert.deepEqual(program.members.slice(0, -1).sort(),
    ['js_bigint_pow', 'js_bigint_power_0', 'js_bigint_power_1', 'js_bigint_power_2', 'js_bigint_power_64']);
  assert.match(program.text, /js_bigint_power_2\(v0_x\)/);
  assert.match(program.text, /js_bigint_pow\(v2_r, v1_y\)/);
  assert.match(program.text, /js_bigint_pow\(v0_x, 65\)/);
  assert.equal(rules.find((rule) => rule.id === 'power')!.helper, 'js_bigint_pow');
  const kinds = program.obligations.filter(({ kind }) => kind.endsWith('_exponent')).map(({ kind, clauseId }) => [kind, clauseId]);
  // One for each `**`, also for those with a product, where no error of Silicon can reject it.
  assert.deepEqual(kinds.sort(), [['contract_exponent', 'ensures[0]'], ...Array(5).fill(['source_exponent', undefined])].sort());
});

test('a ** that JavaScript leaves unread is not computed before its condition', LIMIT, async () => {
  const [fn] = await lower('export function f(x: bigint, e: bigint): boolean { return e >= 0n && x ** e > 0n; }', [{ symbol: 'f' }]);
  assert.match(emitProgram(fn!).text, /if \(.*\) \{\n(?: .*\n)*? +t\d+ := js_bigint_pow\(/);
});

test('a negative exponent ends the trace', LIMIT, async () => {
  const [fn] = await lower('export function f(x: bigint, e: bigint): bigint { return x ** e; }', [{ symbol: 'f' }]);
  const run = (e: string) => traceFunction(fn!, { arguments: [{ type: 'bigint', value: '2' }, { type: 'bigint', value: e }], objects: [] }, new Work(10_000));
  assert.equal(run('-1').end, 'negative-exponent');
  assert.equal(run('3').end, 'returned');
});

test('x ** 1n is charged for writing x', LIMIT, async () => {
  const work = new Work(Infinity);
  const one = { kind: 'literal', type: 'bigint', value: 1n, span } as const;
  evaluate({ kind: 'binary', operator: '**', left: literal(3n ** 600_000n), right: one, type: 'bigint', span }, clauseEnvironment([]), work);
  assert.ok(work.used > 1000, `${work.used}`);
});
