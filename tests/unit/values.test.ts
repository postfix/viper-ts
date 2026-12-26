import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadSchema } from '../../src/json.ts';
import { nextHigher, nextLower, numberBits, numberOf, numberText, VALUE_TYPES, stringOf, stringText } from '../../src/values.ts';

const MAX = 1.7976931348623157e308;
const SMALLEST_NORMAL = 2 ** -1022;
const GREATEST_SUBNORMAL = 2 ** -1022 - 2 ** -1074;

// The 16 digits of each value, from the format of binary64.
const TEXTS: [number, string][] = [
  [0, '0000000000000000'], [-0, '8000000000000000'], [1, '3ff0000000000000'], [-1, 'bff0000000000000'],
  [0.1, '3fb999999999999a'], [NaN, '7ff8000000000000'], [Infinity, '7ff0000000000000'], [-Infinity, 'fff0000000000000'],
  [5e-324, '0000000000000001'], [-5e-324, '8000000000000001'], [MAX, '7fefffffffffffff'], [-MAX, 'ffefffffffffffff'],
  [SMALLEST_NORMAL, '0010000000000000'], [GREATEST_SUBNORMAL, '000fffffffffffff'],
];

test('the value types', () => {
  assert.deepEqual(VALUE_TYPES, ['bigint', 'boolean', 'number', 'string']);
});

test('bits and text of each special value, and back', () => {
  for (const [value, text] of TEXTS) {
    assert.equal(numberText(value), text, String(value));
    assert.equal(numberBits(value), BigInt(`0x${text}`), String(value));
    assert.ok(Object.is(numberOf(text), value), String(value));
  }
});

test('there is one NaN', () => {
  const view = new DataView(new ArrayBuffer(8));
  for (const bits of [0x7ff8000000000001n, 0x7ff0000000000001n, 0xfff8000000000000n]) {
    view.setBigUint64(0, bits);
    assert.equal(numberText(view.getFloat64(0)), '7ff8000000000000', bits.toString(16));
  }
});

// [value, next lower, next higher]
const NEIGHBORS: [number, number, number][] = [
  [0, -5e-324, 5e-324],
  [-0, -5e-324, 5e-324],
  [5e-324, 0, 1e-323],
  [-5e-324, -1e-323, -0],
  [1, 1 - 2 ** -53, 1 + 2 ** -52],
  [-1, -1 - 2 ** -52, -1 + 2 ** -53],
  [MAX, MAX - 2 ** 971, Infinity],
  [-MAX, -Infinity, -(MAX - 2 ** 971)],
  [Infinity, MAX, Infinity],
  [-Infinity, -Infinity, -MAX],
  [SMALLEST_NORMAL, GREATEST_SUBNORMAL, SMALLEST_NORMAL + 2 ** -1074],
  [GREATEST_SUBNORMAL, GREATEST_SUBNORMAL - 2 ** -1074, SMALLEST_NORMAL],
  [-SMALLEST_NORMAL, -(SMALLEST_NORMAL + 2 ** -1074), -GREATEST_SUBNORMAL],
  [NaN, NaN, NaN],
];

test('the neighbors at the zeros, the greatest finite number, the infinities and the subnormals', () => {
  for (const [value, lower, higher] of NEIGHBORS) {
    assert.ok(Object.is(nextLower(value), lower), `below ${Object.is(value, -0) ? '-0' : value}: ${nextLower(value)}`);
    assert.ok(Object.is(nextHigher(value), higher), `above ${Object.is(value, -0) ? '-0' : value}: ${nextHigher(value)}`);
  }
});

// The same value object in each of the three files, as its schema has it.
test('the schemas accept every finite value, both infinities and one NaN as a number', () => {
  const identity = { image: 'i', moduleSha256: 'a'.repeat(64), harnessSha256: 'a'.repeat(64) };
  const validators = [
    (value: unknown) => loadSchema('witnesses')({ schemaVersion: 1, targets: [{ file: 'a.ts', symbol: 'f', inputs: [[value]] }] }),
    (value: unknown) => loadSchema('replay')({ schemaVersion: 2, executionIdentity: identity, runs: [{ input: [value], returned: value, violates: null }] }),
  ];
  const accepted = TEXTS.map(([, text]) => text);
  const refused = ['7ff8000000000001', '7ff0000000000001', 'fff8000000000000', 'fff0000000000001', '7fffffffffffffff',
    '3FF0000000000000', '3ff000000000000', '3ff00000000000000', '1'];
  for (const [i, valid] of validators.entries()) {
    for (const value of accepted) assert.equal(valid({ type: 'number', value }), null, `${i} ${value}`);
    for (const value of refused) assert.notEqual(valid({ type: 'number', value }), null, `${i} ${value}`);
    assert.notEqual(valid({ type: 'number', value: 1 }), null, `${i}`);
  }
});

test('the receipt schema has the same number value, the type number and all four profiles', () => {
  const schema = JSON.parse(readFileSync(new URL('../../schemas/receipt.schema.json', import.meta.url), 'utf8'));
  const witnesses = JSON.parse(readFileSync(new URL('../../schemas/witnesses.schema.json', import.meta.url), 'utf8'));
  const number = (value: { oneOf: { properties: { type: { const: string } } }[] }) =>
    value.oneOf.find((one) => one.properties.type.const === 'number');
  assert.deepEqual(number(schema.definitions.value), number(witnesses.definitions.value));
  const { properties } = schema.definitions.claim;
  assert.deepEqual(properties.profile, { enum: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'] });
  // A parameter is a value, or a record with fields that are values.
  assert.deepEqual(schema.definitions.field.properties.type, { enum: VALUE_TYPES });
  assert.deepEqual(properties.inputDomain.items,
    { anyOf: ['field', 'recordParameter', 'arrayParameter'].map((name) => ({ $ref: `#/definitions/${name}` })) });
});

// A string in a file is four hex digits for each code unit (doc/viper-ts-strings-design.md, "Values in
// files"): no encoding can then change a lone surrogate, and no character of it reaches a terminal.
test('a string travels as the hex digits of its code units, also a lone surrogate', () => {
  const texts: [string, string][] = [
    ['', ''], ['a', '0061'], ['\0\n\u001b', '0000000a001b'], ['\ud800', 'd800'], ['\udc00x', 'dc000078'],
    ['\u{1F600}', 'd83dde00'], ['\u00e9', '00e9'], ['e\u0301', '00650301'], ['\uffff', 'ffff'],
  ];
  for (const [value, text] of texts) {
    assert.equal(stringText(value), text);
    assert.equal(stringOf(text), value);
  }
  // Longer than the arguments of one call can be.
  const long = 'ab\udfff'.repeat(100_000);
  assert.equal(stringOf(stringText(long)), long);
});
