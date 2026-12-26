// The exact built-ins of number (doc/viper-ts-builtins-design.md).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { rules } from '../../src/lower/lower.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';
import { NONE } from './helpers/project.ts';

const LIMIT = { timeout: 600_000 };
const found = async (t: Parameters<typeof checked>[0], source: string) => {
  const { rejections, rules } = await checked(t, source, { f: NONE }, {}, { constants: true });
  return { rejections: rejections.map((one) => one.message), rules };
};
const f = (body: string, parameters = 'x: number') => `export function f(${parameters}): number { return ${body}; }`;

const GLOBALS: Record<string, [string, string]> = { NaN: ['NaN', 'global-nan'], Infinity: ['Infinity', 'global-infinity'], '-Infinity': ['-Infinity', 'global-infinity'] };
for (const [name, [value, rule]] of Object.entries(GLOBALS)) {
  test(`the global is read: ${name}`, LIMIT, async (t) => {
    const got = await found(t, f(value));
    assert.deepEqual(got.rejections, []);
    assert.ok(got.rules.includes(rule) && got.rules.includes('literal-number'), got.rules.join());
  });
}

test('NaN and Infinity are lowered as number literals, in a body and in a clause', async () => {
  const [fn] = await lower(f('x < 0 ? NaN : Infinity'), [{ symbol: 'f', requires: ['x !== Infinity'], ensures: ['result !== result || result === Infinity'] }]);
  const literals: unknown[] = [];
  JSON.stringify(fn, (_, v) => {
    if (v?.kind === 'literal') literals.push(Object.is(v.value, NaN) ? 'NaN' : v.value === Infinity ? 'Infinity' : v.value);
    return typeof v === 'bigint' ? `${v}` : v;
  });
  assert.ok(literals.includes('NaN') && literals.filter((v) => v === 'Infinity').length === 3, literals.join());
});

const SHADOWED: Record<string, string> = {
  'a constant of the file': `const NaN = 1;\n${f('NaN')}`,
  'declare global': `export {};\ndeclare global { var NaN: number; }\n${f('NaN')}`,
};
for (const [name, source] of Object.entries(SHADOWED)) {
  test(`a shadowed NaN is not the global one: ${name}`, LIMIT, async (t) => {
    assert.ok(!(await found(t, source)).rules.includes('global-nan'));
  });
}

test('a parameter named Infinity is the parameter', LIMIT, async (t) => {
  const got = await found(t, f('Infinity', 'Infinity: number'));
  assert.deepEqual(got.rejections, []);
  assert.ok(!got.rules.includes('global-infinity'), got.rules.join());
});

const PREDICATES: Record<string, string> = {
  isNaN: 'number-is-nan', isFinite: 'number-is-finite', isInteger: 'number-is-integer', isSafeInteger: 'number-is-safe-integer',
};
const g = (body: string, parameters = 'x: number') => `export function f(${parameters}): boolean { return ${body}; }`;

for (const [name, rule] of Object.entries(PREDICATES)) {
  for (const parameters of ['x: number', 'x: number | undefined']) {
    test(`Number.${name} is read on ${parameters}, without a narrowing`, LIMIT, async (t) => {
      const got = await found(t, g(`Number.${name}(x)`, parameters));
      assert.deepEqual(got.rejections, []);
      assert.ok(got.rules.includes(rule) && !got.rules.includes('narrow'), got.rules.join());
    });
  }
}

test('Number.MAX_SAFE_INTEGER is read', LIMIT, async (t) => {
  const got = await found(t, f('Number.MAX_SAFE_INTEGER'));
  assert.deepEqual(got.rejections, []);
  assert.ok(got.rules.includes('number-max-safe-integer'), got.rules.join());
});

const REFUSED: Record<string, [string, RegExp]> = {
  'two arguments': [g('Number.isNaN(x, x)'), /only with 1 argument|Expected 1 argument/],
  'a predicate as a value': [`export function f(x: number): boolean { const p = Number.isNaN; return p(x); }`, /./],
  'a string key': [g('Number["isNaN"](x)'), /./],
  '?.': [g('Number?.isNaN(x)'), /./],
  'a bigint argument': [g('Number.isNaN(x)', 'x: bigint'), /number-is-nan does not accept bigint/],
  'another member': [f('Number.EPSILON'), /./],
  'an augmented member': [`export {};\ndeclare global { interface NumberConstructor { isNaN(n: number): boolean } }\n${g('Number.isNaN(x)')}`, /./],
  'a declared Number': [`export {};\ndeclare global { var Number: NumberConstructor; }\n${g('Number.isNaN(x)')}`, /./],
  'a parameter named Number': [g('Number.isNaN(1)', 'Number: { isNaN: number }'), /./],
};
for (const [name, [source, message]] of Object.entries(REFUSED)) {
  test(`refused: ${name}`, LIMIT, async (t) => {
    const got = await checked(t, source, { f: NONE }, {}, { constants: true }).catch(() => undefined);
    if (!got) return;
    assert.ok(got.rejections.some((one) => message.test(one.message)), JSON.stringify(got.rejections));
    assert.ok(!got.rules.some((rule) => rule.startsWith('number-is')), got.rules.join());
  });
}

const SAME: Record<string, [type: string, rule: string]> = {
  numbers: ['number', 'object-is-number'], bigints: ['bigint', 'object-is-bigint'], booleans: ['boolean', 'object-is-boolean'],
  strings: ['string', 'object-is-string'], 'tagged numbers': ['number | undefined', 'object-is-tagged'],
};
for (const [name, [type, rule]] of Object.entries(SAME)) {
  test(`Object.is is read on ${name}`, LIMIT, async (t) => {
    const got = await found(t, g('Object.is(x, y)', `x: ${type}, y: ${type}`));
    assert.deepEqual(got.rejections, []);
    assert.ok(got.rules.includes(rule) && !got.rules.includes('narrow'), got.rules.join());
  });
}

const NOT_SAME: Record<string, [string, RegExp]> = {
  'two base types': [g('Object.is(x, y)', 'x: number, y: bigint'), /does not accept number and bigint/],
  'one argument': [g('Object.is(x)'), /only with 2 arguments|Expected 2 arguments/],
  'another member': [g('Object.keys(x).length === 0', 'x: number'), /./],
  'as a value': [`export function f(x: number): boolean { const p = Object.is; return p(x, x); }`, /./],
  'an augmented member': [`export {};\ndeclare global { interface ObjectConstructor { is(a: number, b: number): boolean } }\n${g('Object.is(x, x)')}`, /./],
};
for (const [name, [source, message]] of Object.entries(NOT_SAME)) {
  test(`Object.is is refused: ${name}`, LIMIT, async (t) => {
    const got = await checked(t, source, { f: NONE }, {}, { constants: true }).catch(() => undefined);
    if (!got) return;
    assert.ok(got.rejections.some((one) => message.test(one.message)), JSON.stringify(got.rejections));
    assert.ok(!got.rules.some((rule) => rule.startsWith('object-is')), got.rules.join());
  });
}

test('the built-in rules name only functions of their preludes', () => {
  const read = (file: string) => readFileSync(new URL(`../../semantics/${file}`, import.meta.url), 'utf8');
  const declared = new Set([...`${read('number.vpr')}${read('builtins.vpr')}`.matchAll(/function (js_\w+)/g)].map((found) => found[1]!));
  const named = rules.filter((rule) => rule.capability === 'scalar.builtins').flatMap((rule) => rule.viper?.match(/js_\w+/g) ?? []);
  assert.ok(named.includes('js_object_is_number'), named.join());
  assert.deepEqual(named.filter((name) => !declared.has(name)), []);
});
