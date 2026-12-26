// The functions of semantics/bits.vpr, read from the file and computed in Node on many values. That the solver gives
// each operation the meaning that is assumed here is asked of Silicon on edge values, in
// tests/backend/operators-prelude.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { EDGES, randomNumbers } from '../backend/fixtures/bit-values.ts';
import { FAULTS } from '../backend/fixtures/bit-faults.ts';
import { functionsOf } from './helpers/vpr.ts';

const NODE: Record<string, (a: number, b: number) => number> = {
  js_bit_and: (a, b) => a & b, js_bit_or: (a, b) => a | b, js_bit_xor: (a, b) => a ^ b, js_bit_not: (a) => ~a,
  js_shift_left: (a, b) => a << b, js_shift_right: (a, b) => a >> b, js_shift_right_unsigned: (a, b) => a >>> b,
};
const random = randomNumbers(4000, 20261226);
const PAIRS: [number, number][] = [
  ...EDGES.flatMap((a) => EDGES.map((b): [number, number] => [a, b])),
  ...Array.from({ length: 2000 }, (_, i): [number, number] => [random[2 * i]!, random[2 * i + 1]!]),
];
const text = readFileSync(new URL('../../semantics/bits.vpr', import.meta.url), 'utf8');

// The first pair on which the function `name` of this text does not give what Node gives.
function differs(vpr: string, name: string): [number, number] | undefined {
  const call = functionsOf(['number'], vpr);
  const unary = name === 'js_bit_not';
  return PAIRS.find(([a, b]) => !Object.is(call(name, unary ? [a] : [a, b]), NODE[name]!(a, b)));
}

test('every function of bits.vpr gives what Node computes', () => {
  for (const name of Object.keys(NODE)) assert.equal(differs(text, name), undefined, name);
});

test('each fault of the text is seen on these values', () => {
  for (const [fault, name, from, to] of FAULTS) {
    assert.equal(text.split(from).length, 2, from);
    assert.notEqual(differs(text.replace(from, to), name), undefined, fault);
  }
});
