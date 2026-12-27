// `%` on number (doc/viper-ts-operators-design.md, "`%`").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clauseEnvironment, evaluate } from '../../src/evaluate.ts';
import type { Expression } from '../../src/lower/ir.ts';
import { rules } from '../../src/lower/lower.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';
import { ensuresOf } from './helpers/vpr.ts';

const span = { file: 'contracts.json', startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const literal = (value: number): Expression => ({ kind: 'literal', type: 'number', value, span });
const NONE = clauseEnvironment([]);
const LIMIT = { timeout: 600_000 };
const VALUES = [0, -0, 1, -1, 3, -3, 5.5, -6, 2 ** 53, 2 ** 64 + 4096, 5000, 5e-324, 1e308, 0.1, NaN, Infinity, -Infinity];

test('only the unchanged bodyless number remainder helper is accepted', LIMIT, async () => {
  const [fn] = await lower('export function f(a: number, b: number): number { return a % b; }', [{ symbol: 'f' }]);
  const { text } = emitProgram(fn!);
  assert.ok(text.includes('==> js_rem_nan(result)'));
  assert.equal(textProblem(text, fn!), undefined);
  assert.equal(textProblem(text.replace('==> js_rem_nan(result)', '==> false'), fn!), 'js_num_rem has no body');
});

test('a clause computes % on numbers as Node does', () => {
  for (const a of VALUES) {
    for (const b of VALUES) {
      const expression: Expression = { kind: 'binary', operator: '%', left: literal(a), right: literal(b), type: 'number', span };
      assert.ok(Object.is(evaluate(expression, NONE), a % b), `${a} % ${b}`);
    }
  }
});

test('% and %= on numbers are accepted under their own rules', LIMIT, async (t) => {
  const plain = await checked(t, 'export function f(x: number, y: number): number { return x % y; }', {}, {});
  assert.deepEqual(plain.rejections, []);
  assert.ok(plain.rules.includes('remainder-number'), plain.rules.join());
  const update = await checked(t, 'export function f(x: number, y: number): number { let r = x; r %= y; return r; }', {}, {});
  assert.deepEqual(update.rejections, []);
  assert.ok(update.rules.includes('remainder-number') && update.rules.includes('remainder-assign-number'), update.rules.join());
});

const text = () => readFileSync(new URL('../../semantics/remainder.vpr', import.meta.url), 'utf8');

test('a program with % holds the domains of remainder.vpr and its functions, and no other program does', LIMIT, async () => {
  const [rem, plain] = await lower(`
export function rem(x: number, y: number): number { let r = x; r %= y; return r % y; }
export function plain(x: number): number { return x + 1; }
`, [{ symbol: 'rem', ensures: ['result === result % y'] }, { symbol: 'plain' }]);
  const program = emitProgram(rem!);
  const prelude = text().slice(0, text().indexOf('\nfunction ') + 1);
  assert.equal(program.text.split(prelude).length, 2, 'the domains, once');
  assert.deepEqual(program.members.slice(0, -1).sort(), ['js_num_rem_integers', 'js_rem_magnitude']);
  assert.match(program.text, /^function js_num_rem\(/m);
  for (const name of program.members.slice(0, -1)) assert.equal(program.text.split(`\nfunction ${name}(`).length, 2, name);
  assert.match(program.text, /:= js_num_rem\(/);
  assert.match(program.text, /ensures .*js_num_rem\(r_result, /);
  assert.equal(rules.find((rule) => rule.id === 'remainder-number')!.helper, 'js_num_rem');
  const other = emitProgram(plain!);
  assert.deepEqual(other.members.slice(0, -1), []);
  assert.doesNotMatch(other.text, /js_rem_/);
});

// The one function without a body: its postconditions are taken as given (design, "Trusted facts").
test('js_num_rem is the only function of remainder.vpr without a body, and stands last', () => {
  const functions = text().split(/^(?=function )/m).slice(1);
  assert.deepEqual(functions.filter((one) => !/^\{$/m.test(one)).map((one) => /function (\w+)/.exec(one)![1]), ['js_num_rem']);
  assert.ok(functions.at(-1)!.startsWith('function js_num_rem('));
});

// The postconditions of js_num_rem, read from the file and computed step by step in Node, on all pairs of edge
// values and on random pairs: the check of the axiom that does not ask the solver (R-VIP-01). A wrong line would
// make a false claim provable, and a changed line is the line that is computed here.
test('every ensures line of js_num_rem in remainder.vpr holds for what Node computes', () => {
  const lines = ensuresOf(['number', 'remainder'], 'js_num_rem');
  const view = new DataView(new ArrayBuffer(8));
  let state = 0x9e3779b9;
  const word = () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
    return state;
  };
  const double = () => {
    view.setUint32(0, word());
    view.setUint32(4, word());
    return view.getFloat64(0);
  };
  const integer = () => (word() % 2 ? -1 : 1) * Math.floor((word() * 2 ** 21 + (word() >>> 11)) / 2 ** (word() % 53));
  const edges = [...VALUES, 2, -2, 7, -7, 2 ** 31, 2 ** 52 + 1, 2 ** 53 - 1, -(2 ** 53), 2.5, -5.5, 2 ** -1022];
  const pairs: [number, number][] = edges.flatMap((a) => edges.map((b): [number, number] => [a, b]));
  for (let i = 0; i < 200_000; i += 1) {
    const b = integer();
    pairs.push([double(), double()], [integer(), b], [b * (word() % 5) + (word() % 3) - 1, b]);
    const near = double();
    pairs.push([near * (1 + (word() % 1000) / 1000), near]);
    if (i % 100 === 0) pairs.push([near, i % 200 === 0 ? Infinity : -Infinity]);
  }
  const held = lines.map(() => 0);
  for (const [a, b] of pairs) {
    const env = { a, b, result: a % b };
    let met = 0;
    for (const [i, { text, premise, holds }] of lines.entries()) {
      if (!premise(env)) continue;
      met += 1;
      held[i]! += 1;
      assert.ok(holds(env), `${a} % ${b} = ${a % b}: ${text}`);
    }
    assert.ok(met > 0, `no line says anything about ${a} % ${b}`);
  }
  // Each line is met often enough to have been tried.
  assert.equal(lines.length, 7);
  assert.ok(held.every((n) => n > 100), held.join());
});
