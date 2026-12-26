// The exact built-ins of number (doc/viper-ts-builtins-design.md).
import assert from 'node:assert/strict';
import { test } from 'node:test';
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
