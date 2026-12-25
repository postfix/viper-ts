// A function without a written result type (doc/viper-ts-m5-rest-design.md, "Inferred result types").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
const OPEN = { inferResult: true };

const ACCEPTED: Record<string, [string, string]> = {
  bigint: ['export function f(x: bigint) { if (x < 0n) { return -x; } return x; }', 'bigint'],
  boolean: ['export function f(x: bigint) { return x > 0n; }', 'boolean'],
  number: ['export function f(x: number) { return x > 0 ? x : -x; }', 'number'],
  string: ['export function f(m: "a" | "b") { if (m === "a") { return m; } return "c"; }', 'string'],
};

for (const [name, [source, type]] of Object.entries(ACCEPTED)) {
  test(`without a written type, returns of ${name} give the result`, LIMIT, async (t) => {
    const found = await checked(t, source, {}, {}, OPEN);
    assert.deepEqual(found.rejections, []);
    assert.deepEqual([found.returnType, found.returnLiterals, found.returnNullable], [type, undefined, undefined]);
    assert.ok(found.rules.includes(`inferred-result-${name}`) && found.rules.includes(name === 'bigint' ? 'return' : `return-${name}`), found.rules.join());
  });
}

const MUST = 'the result type must be written';
const REFUSED: Record<string, [string, string, string]> = {
  'two types': ['export function f(x: bigint) { if (x < 0n) { return true; } return x; }', 'UNSUPPORTED_TYPE', MUST],
  'a nullable return': ['export function f(x: bigint | null) { return x; }', 'UNSUPPORTED_TYPE', MUST],
  'a null return': ['export function f() { return null; }', 'UNSUPPORTED_TYPE', MUST],
  'an undefined return': ['export function f(x: bigint) { if (x < 0n) { return undefined; } return x; }', 'UNSUPPORTED_TYPE', MUST],
  'a record': ['interface C { v: bigint }\nexport function f(c: C) { return c; }', 'UNSUPPORTED_TYPE', MUST],
  'no return with a value': ['export function f(x: bigint) { x = x + 1n; }', 'UNSUPPORTED_TYPE', MUST],
  'a path without a return': ['export function f(x: bigint) { if (x < 0n) { return x; } }', 'MISSING_RETURN', 'a path can reach the end without a value'],
};

for (const [name, [source, reasonCode, message]] of Object.entries(REFUSED)) {
  test(`without a written type, refused: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, source, {}, {}, OPEN);
    assert.equal(found.reasonCode, reasonCode, JSON.stringify(found.rejections));
    assert.ok(found.rejections.some((one) => one.message === message), JSON.stringify(found.rejections));
  });
}

test('without a written type, async and generator functions stay refused', LIMIT, async (t) => {
  for (const source of ['export async function f(x: bigint) { return x; }', 'export function* f(x: bigint) { return x; }']) {
    assert.equal((await checked(t, source, {}, {}, OPEN)).reasonCode, 'UNSUPPORTED_SYNTAX', source);
  }
});

test('a caller has the inferred result of its callee', LIMIT, async (t) => {
  const source = 'function g(x: bigint) { return x + 1n; }\nexport function f(x: bigint) { return g(x); }';
  const found = await checked(t, source, {}, {}, OPEN);
  assert.deepEqual(found.rejections, []);
  assert.equal(found.returnType, 'bigint');
});

// TypeScript infers `v is bigint` for such a callee, and the caller type-checks only because of it. The tool takes
// no predicate: the result is a boolean, and the use of the value is an obligation.
test('a caller of a function for which TypeScript infers a predicate has to prove the narrowing', LIMIT, async (t) => {
  const source = `function isBig(v: bigint | null) { return v !== null; }
export function f(v: bigint | null): bigint { if (isBig(v)) { return v + 1n; } return 0n; }`;
  const found = await checked(t, source, {}, {}, OPEN);
  assert.deepEqual(found.rejections, []);
  assert.ok(found.rules.includes('call-boolean') && found.rules.includes('narrow'), found.rules.join());
});

test('while the gate is closed, a result type has to be written', LIMIT, async (t) => {
  const found = await checked(t, ACCEPTED.bigint![0]);
  assert.deepEqual(found.rejections.map(({ reasonCode, message }) => [reasonCode, message]), [['UNSUPPORTED_TYPE', MUST]]);
});
