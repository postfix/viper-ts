import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ScriptTarget } from 'typescript/async';
import { numberLiteralProblem, numberLiteralValue } from '../../src/frontend/number-literal.ts';
import { numberText } from '../../src/values.ts';

// What subset.ts gives: the length from the positions, the text only on demand, and whether the compile
// target is missing or below ES2021.
const problem = (text: string, old = false) => numberLiteralProblem(text.length, () => text, old);

// The table under "Literals" of the design.
const ACCEPTED = [
  '9007199254740993.0001', '9007199254740992.99999', '9007199254740995.00001', '9007199254740993.00010000001',
  '9007199254740993.00000000000', '3.14159265358979323846264338327950288',
  '0.1000000000000000055511151231257827021181583404541015625', '1.79769313486231580801e308', '1.79769313486231580781e308',
  '2.4703282292062327209e-324', '2.47032822920623272091e-324', '123456789012345678901e400', '99999999999999999999.9',
];
const REFUSED = [
  '9007199254740993.00001', '9007199254740994.99999', '1.00000000000000011102', '1.00000000000000011103',
  '1.79769313486231580791e308', '2.47032822920623272082e-324', '2.2250738585072011360574e-308',
  '9_007_199_254_740_993.000_01', '0.0100000000000000011102e2',
];

test('a decimal literal is refused only when its two readings differ', () => {
  for (const text of ACCEPTED) assert.equal(problem(text), undefined, text);
  for (const text of REFUSED) assert.match(problem(text)!, /at most 20 significant digits/, text);
  assert.ok(Object.is(numberLiteralValue('1.79769313486231580801e308'), Infinity));
});

// Without digits to choose from, also with a very long exponent.
test('a literal with a huge exponent, and zeros only after the 20th digit', () => {
  for (const text of [`1e${'9'.repeat(9000)}`, `1e-${'9'.repeat(9000)}`, `0.${'0'.repeat(9000)}`,
    `123456789012345678901e-${'9'.repeat(9000)}`, `1${'0'.repeat(300)}`]) {
    assert.equal(problem(text), undefined, text.slice(0, 40));
  }
});

test('the value of every form is the one that Node reads', () => {
  const forms = [
    '0', '1', '42', '007e1'.slice(2), '5.', '.5', '1.50', '1e3', '1E+3', '1e-7', '0x1F', '0XfF', '0o17', '0O17', '0b11',
    '0B11', '1_000_000', '0xF_F', '0b1_0', '1_0.0_1e1_0', '0.1', '9007199254740993', '5e-324', '1e-400',
    '1.7976931348623157e308', '1e400', '0x20000000000001', `0x${'f'.repeat(300)}`,
  ];
  for (const text of forms) {
    assert.equal(problem(text), undefined, text);
    assert.equal(numberText(numberLiteralValue(text)), numberText((0, eval)(text) as number), text);
  }
});

test('a literal longer than 10,000 units is refused without reading it', () => {
  assert.equal(problem('1'.padEnd(10_000, '0')), undefined);
  const unread = () => assert.fail('the text was read');
  assert.match(numberLiteralProblem(10_001, unread, false)!, /longer than 10000 UTF-16 units/);
});

// The targets as the compiler's options give them: missing, ES2020, ES2021 and ES2022.
const TARGETS: [ScriptTarget | undefined, boolean][] =
  [[undefined, true], [ScriptTarget.ES2020, true], [ScriptTarget.ES2021, false], [ScriptTarget.ES2022, false]];

test('a separated literal that is Infinity is refused under an old target', () => {
  for (const [target] of TARGETS) {
    // The formula of the design, which project.ts uses.
    const old = (target ?? 0) < ScriptTarget.ES2021;
    for (const text of ['1_0e400', `0xF_F${'f'.repeat(300)}`]) {
      assert.equal(problem(text, old) === undefined, !old, `${target} ${text.slice(0, 10)}`);
      assert.equal(problem(text.replace('_', ''), old), undefined, `${target} ${text.slice(0, 10)}`);
    }
    // A separator alone, or Infinity alone, is no reason.
    assert.equal(problem('1_000', old), undefined);
  }
  assert.deepEqual(TARGETS.map(([target]) => (target ?? 0) < ScriptTarget.ES2021), TARGETS.map(([, old]) => old));
});
