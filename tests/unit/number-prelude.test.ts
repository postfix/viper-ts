// semantics/number.vpr is the one domain that a program may contain (M2 design D2): every function has a
// meaning in Z3, and nothing is assumed about them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { rules } from '../../src/lower/lower.ts';

const prelude = () => readFileSync(new URL('../../semantics/number.vpr', import.meta.url), 'utf8');

test('two domains and twelve functions, each with an interpretation, and no other line', () => {
  const lines = prelude().split('\n');
  assert.equal(lines.pop(), '');
  const domain = /^domain \w+ interpretation \(SMTLIB: "[^"]+"\) \{$/;
  const fn = /^ {2}function (js_\w+)\([^()]*\): \w+ interpretation "[^"]+"$/;
  const other = lines.filter((line) => !domain.test(line) && !fn.test(line) && line !== '}' && line !== '');
  assert.deepEqual(other, []);
  assert.equal(lines.filter((line) => domain.test(line)).length, 2);
  assert.equal(lines.filter((line) => line === '}').length, 2);
  assert.equal(lines.filter((line) => fn.test(line)).length, 12);
});

test('the number rules use exactly the functions of the prelude', () => {
  // `.length` of a string has a number result: its conversion stands in length.vpr, its length in string.vpr.
  const length = readFileSync(new URL('../../semantics/length.vpr', import.meta.url), 'utf8');
  const declared = [...`${prelude()}${length}`.matchAll(/function (js_\w+)/g)].map((found) => found[1]!).concat('js_str_len');
  // The rules of Math have the functions of math.vpr: math.test.ts has the same check for them.
  // Those of arrays have the functions of array.vpr and index.vpr.
  // Built-ins and bit operators have their own prelude checks.
  // Quantifier range conversion is in the separate quantifier emitter test.
  const numbers = rules.filter((rule) => !['scalar.math', 'scalar.builtins', 'scalar.number-bits', 'scalar.number-shift', 'scalar.number-remainder', 'heap.array', 'contract.quantifier'].includes(rule.capability) &&
    rule.signatures.some((s) => s.result === 'number' || s.operands.includes('number')));
  const named = numbers.flatMap((rule) => rule.viper!.match(/js_\w+/g) ?? []);
  assert.deepEqual([...new Set(named)].sort(), declared.sort());
  assert.ok(numbers.some((rule) => rule.viper === 'js_num(js_bits64({0}))'));
});

test('the 13 number rules follow the M1 rules, as the table of the design has them', () => {
  const at = rules.findIndex((rule) => rule.id === 'return-number');
  // The cases adapted from Test262 are linked too; corpus/test262.json and the corpus harness check those.
  const designed = (cases: string[]) => cases.filter((id) => !id.startsWith('t262-'));
  const found = rules.slice(at + 1, at + 14).map((r) => [r.id, r.syntax, r.signatures, r.viper, r.helper, r.ecmascript,
    designed(r.cases.true), designed(r.cases.false)]);
  const of = (operands: string[], result: string) => [{ operands, result }];
  const two = (result: string) => of(['number', 'number'], result);
  const row = (id: string, syntax: string | null, signatures: object[], viper: string, ecmascript: string,
    yes: string, no: string) =>
    [id, syntax, signatures, viper, null, `sec-${ecmascript}`, [`true-number-${yes}`], [`false-number-${no}`]];
  assert.deepEqual(found, [
    row('literal-number', null, of([], 'number'), 'js_num(js_bits64({0}))', 'literals-numeric-literals', 'literals', 'decimal-sum'),
    row('conditional-number', null, of(['boolean', 'number', 'number'], 'number'), '({0} ? {1} : {2})', 'conditional-operator', 'abs', 'abs-nan'),
    row('negate-number', '-', of(['number'], 'number'), 'js_num_neg({0})', 'unary-minus-operator', 'negative-zero', 'negate-zero'),
    row('add-number', '+', two('number'), 'js_num_add({0}, {1})', 'addition-operator-plus', 'decimal-sum', 'increment'),
    row('subtract-number', '-', two('number'), 'js_num_sub({0}, {1})', 'subtraction-operator-minus', 'subnormal', 'subtract-self'),
    row('multiply-number', '*', two('number'), 'js_num_mul({0}, {1})', 'multiplicative-operators', 'square', 'overflow'),
    row('divide-number', '/', two('number'), 'js_num_div({0}, {1})', 'multiplicative-operators', 'zero-sign', 'underflow'),
    row('less-number', '<', two('boolean'), 'js_num_lt({0}, {1})', 'relational-operators', 'nan', 'not-less'),
    row('less-equal-number', '<=', two('boolean'), 'js_num_leq({0}, {1})', 'relational-operators', 'clamp', 'less-equal'),
    row('greater-number', '>', two('boolean'), 'js_num_gt({0}, {1})', 'relational-operators', 'max', 'max-swapped'),
    row('greater-equal-number', '>=', two('boolean'), 'js_num_geq({0}, {1})', 'relational-operators', 'infinity', 'not-less'),
    row('equal-number', '===', two('boolean'), 'js_num_eq({0}, {1})', 'equality-operators', 'nan-value', 'self-equal'),
    row('not-equal-number', '!==', two('boolean'), '(!js_num_eq({0}, {1}))', 'equality-operators', 'nan', 'not-equal'),
  ]);
});
