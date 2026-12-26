// The record types that a parameter or a variable can have (M3 design "Record types").
import assert from 'node:assert/strict';
import { checked } from './helpers/loops.ts';
import { test } from 'node:test';
import { ruleFor } from '../../src/lower/lower.ts';
import { checkSource } from './helpers/check.ts';

const LIMIT = { timeout: 600_000 };
const VALUE = [{ name: 'value', type: 'bigint' }];
// The function reads the field `value` of its one record parameter.
const reading = (preamble: string, type = 'Cell') => `${preamble}\nexport function f(a: ${type}): bigint { return a.value; }\n`;

const ACCEPTED: Record<string, string> = {
  interface: reading('interface Cell { value: bigint }'),
  'type literal alias': reading('type Cell = { value: bigint };'),
  inline: reading('', '{ value: bigint }'),
  'alias of an alias': reading('type A = { value: bigint }; type Cell = (A);'),
  'alias of an interface': reading('interface A { value: bigint } type Cell = A;'),
  'readonly field': reading('interface Cell { readonly value: bigint }'),
  'unused fields of other types': reading('interface Cell { value: bigint; name: string; next?: Cell; both: bigint | boolean; 2?: never }'.replace(' 2?: never ', ' ')),
  'unused method': reading('interface Cell { value: bigint; show(): string }'),
  'alias of a field type': reading('type Big = bigint; interface Cell { value: Big }'),
};
for (const [name, source] of Object.entries(ACCEPTED)) {
  test(`accepted record type: ${name}`, LIMIT, async () => {
    const found = await checkSource(source);
    assert.deepEqual(found.rejections, []);
    assert.deepEqual(found.parameters, [{ name: 'a', type: 'record', fields: VALUE }]);
    assert.deepEqual(found.fields, VALUE);
  });
}

test('an imported record type is accepted, also behind import type', LIMIT, async () => {
  for (const clause of ['import { type Cell }', 'import type { Cell }']) {
    const found = await checkSource(reading(`${clause} from './types.ts';`), [], { 'types.ts': 'export interface Cell { value: bigint }\n' });
    assert.deepEqual(found.rejections, [], clause);
    assert.deepEqual(found.fields, VALUE);
  }
});

const REFUSED: Record<string, [source: string, message: RegExp]> = {
  class: [reading('class Cell { value = 0n }'), /record type/],
  extends: [reading('interface Base { value: bigint } interface Cell extends Base {}'), /extends/],
  'generic interface': [reading('interface Cell<T = bigint> { value: T }'), /type parameters/],
  'generic alias': [reading('type Cell<T = bigint> = { value: T };'), /type parameters/],
  'type arguments': [reading('interface C { value: bigint }', 'Readonly<C>'), /record type/],
  union: [reading('interface C { value: bigint }', 'C | null'), /record type/],
  intersection: [reading('interface C { value: bigint }', 'C & { value: bigint }'), /record type/],
  mapped: [reading("type Cell = { [K in 'value']: bigint };"), /record type/],
  'indexed access': [reading('interface C { c: { value: bigint } }', "C['c']"), /record type/],
  typeof: [reading('const c = { value: 1n };', 'typeof c'), /record type/],
  // Arrays and tuples are types of their own; with the gate closed the refusal names it.
  tuple: [reading('', '[bigint]'), /heap\.array is closed/],
  array: [reading('', '{ value: bigint }[]'), /heap\.array is closed/],
  enum: [reading('enum Cell { value }'), /record type/],
  object: [reading('', 'object'), /record type/],
  'empty type literal': [reading('', '{}'), /without a property/],
  'empty interface': [reading('interface Cell {}'), /without a property/],
  'only a method': [reading('interface Cell { value(): bigint }'), /without a property/],
  any: [reading('', 'any'), /record type/],
  unknown: [reading('', 'unknown'), /record type/],
  'qualified name': [reading('namespace N { export interface Cell { value: bigint } }', 'N.Cell'), /record type/],
  'import type expression': [reading('', "import('./c.ts').Cell"), /record type/],
  'merged interfaces': [reading('interface Cell { value: bigint } interface Cell { more: bigint }'), /more than one declaration/],
  'interface beside a const': [reading('interface Cell { value: bigint } const Cell = 1;'), /more than one declaration/],
  'interface beside a namespace': [reading('interface Cell { value: bigint } namespace Cell { export const c = 1; }'), /more than one declaration/],
  accessor: [reading('interface Cell { value: bigint; get more(): bigint }'), /getter or setter/],
  'index signature': [reading('interface Cell { value: bigint; [name: string]: bigint }'), /index signature/],
  'call signature': [reading('interface Cell { value: bigint; (): void }'), /signature/],
  'construct signature': [reading('interface Cell { value: bigint; new (): Cell }'), /signature/],
  'quoted name': [reading("interface Cell { value: bigint; 'more': bigint }"), /quoted, numeric or computed/],
  'numeric name': [reading('interface Cell { value: bigint; 1: bigint }'), /quoted, numeric or computed/],
  'computed name': [reading("interface Cell { value: bigint; ['more']: bigint }"), /quoted, numeric or computed/],
  'a member named __proto__': [reading('interface Cell { value: bigint; __proto__: bigint }'), /__proto__/],
  '101 aliases': [reading(Array.from({ length: 100 }, (_, i) => `type A${i} = A${i + 1};`).join(' ') + ' type A100 = { value: bigint };', 'A0'), /record type/],
};
for (const [name, [source, message]] of Object.entries(REFUSED)) {
  test(`refused record type: ${name}`, LIMIT, async () => {
    const found = await checkSource(source);
    assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE', JSON.stringify(found.rejections));
    const [first] = found.rejections;
    assert.match(first!.message, message);
    // The span is that of the type node.
    assert.equal(source.slice(first!.range!.start, first!.range!.end), /\(a: ([\s\S]*)\): bigint \{/.exec(source)![1]);
  });
}

test('100 aliases in a row are followed', LIMIT, async () => {
  const chain = Array.from({ length: 99 }, (_, i) => `type A${i} = A${i + 1};`).join(' ') + ' type A99 = { value: bigint };';
  assert.deepEqual((await checkSource(reading(chain, 'A0'))).rejections, []);
});

test('a refused type of another file names the file', LIMIT, async () => {
  const found = await checkSource(reading("import type { Cell } from './types.ts';"), [], { 'types.ts': 'export interface Cell {}\n' });
  assert.match(found.rejections[0]!.message, /\.\/types\.ts/);
});

test('a field that is optional, a method, of another type or undeclared is refused where it is read', LIMIT, async () => {
  for (const [type, field] of [['{ value?: bigint }', 'value'], ['{ value: symbol }', 'value'], ['{ x: bigint; value(): bigint }', 'value'],
    ['{ value: bigint }', 'constructor'], ['{ value: 1n }', 'value'], ['{ value: { x: bigint } }', 'value']] as const) {
    const source = `export function f(a: ${type}): bigint { a.${field}; return 0n; }`.replace(`a.${field}; return 0n;`, `const c = a.${field}; return 0n;`);
    const found = await checkSource(source);
    assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE', source);
    assert.equal(found.rejections.length, 1, source);
    const { start, end } = found.rejections[0]!.range!;
    assert.equal(source.slice(start, end), field, source);
  }
});

test('the modeled fields are the used ones, ordered as UTF-16 text', LIMIT, async () => {
  const preamble = 'interface C { b: bigint; a: boolean; B: number; unused: bigint; é: bigint }';
  const source = `${preamble}
export function f(x: C, y: { a: boolean; z: bigint }): bigint { x.é = x.b; const n = x.B; return y.a ? x.b : y.z; }`;
  const found = await checkSource(source);
  assert.deepEqual(found.rejections, []);
  const field = (name: string, type: string) => ({ name, type });
  const all = [field('B', 'number'), field('a', 'boolean'), field('b', 'bigint'), field('z', 'bigint'), field('é', 'bigint')];
  assert.deepEqual(found.fields, all);
  assert.deepEqual(found.parameters, [
    { name: 'x', type: 'record', fields: [all[0], all[1], all[2], all[4]] },
    { name: 'y', type: 'record', fields: [all[1], all[3]] },
  ]);
});

test('an effect makes a field modeled, when its root declares it with a value type', LIMIT, async () => {
  const source = 'export function f(a: { value: bigint; name: symbol }, n: bigint): bigint { return n; }';
  const effects = [{ root: 'a', field: 'value' }, { root: 'a', field: 'name' }, { root: 'n', field: 'value' }, { root: 'a', field: 'no' }];
  const found = await checkSource(source, effects);
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.fields, [{ name: 'value', type: 'bigint' }]);
});

test('an effect on a field that its root does not declare as a value models nothing', LIMIT, async () => {
  const source = 'export function f(a: { value: symbol; n: bigint }, b: { value: bigint }): bigint { return a.n; }';
  const found = await checkSource(source, [{ root: 'a', field: 'value' }]);
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.fields, [{ name: 'n', type: 'bigint' }]);
});

test('the written type of a local counts among the record types that must agree', LIMIT, async () => {
  const source = 'export function f(a: { value: bigint }): bigint { const c: { value: number } = { value: 1 }; return a.value; }';
  const found = await checkSource(source);
  assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE');
  assert.equal(found.rejections.length, 1);
  const { start, end } = found.rejections[0]!.range!;
  assert.equal(source.slice(start, end), '{ value: number }');
});

test('a used field name has at most 1,000 UTF-16 units', LIMIT, async () => {
  const read = (name: string) => `export function f(a: { ${name}: bigint }): bigint { return a.${name}; }`;
  const unused = (name: string) => `export function f(a: { ${name}: bigint }): bigint { return 0n; }`;
  assert.deepEqual((await checkSource(read('n'.repeat(1000)))).rejections, []);
  assert.deepEqual((await checkSource(unused('n'.repeat(1001)))).rejections, []);
  const long = 'n'.repeat(1001);
  // Read in the body, and named by an effect only. A character outside the first plane counts twice.
  const wide = '\u{20000}'.repeat(501);
  for (const [source, effects] of [[read(long), []], [unused(long), [{ root: 'a', field: long }]], [read(wide), []]] as const) {
    const found = await checkSource(source, [...effects]);
    assert.equal(found.reasonCode, 'UNSUPPORTED_SYNTAX');
    assert.equal(found.rejections.length, 1);
    assert.match(found.rejections[0]!.message, /longer than 1000 UTF-16 units/);
    const { start, end } = found.rejections[0]!.range!;
    assert.equal(source.slice(start, end), /\(a: (.*)\): bigint \{/.exec(source)![1]);
  }
});

test('the result type alone does not select the rule of a field read', () => {
  assert.equal(ruleFor(null, ['record']), undefined);
  for (const type of ['bigint', 'boolean', 'number'] as const) {
    assert.equal(ruleFor(null, ['record'], type)?.rule.id, type === 'bigint' ? 'read-field' : `read-field-${type}`);
  }
});

// A callee brings its fields into the caller (M4 design "Modeled fields").
const BUMP = 'export interface Cell { value: bigint; extra: bigint }\nexport function bump(a: Cell): bigint { a.value = a.value + 1n; const x = a.extra; return a.value; }\n';
const WRITES = { bump: { effects: [{ root: 'a', field: 'value', mode: 'write' as const }, { root: 'a', field: 'extra', mode: 'read' as const }], invariants: [] } };
const caller = (preamble: string, body: string) => `import { bump } from './bump.js';\n${preamble}\nexport function f(a: A): bigint {\n${body}\n}\n`;

test('the fields of the effects of a callee are modeled in the caller, also when the caller never names them', LIMIT, async (t) => {
  const found = await checked(t, caller('interface A { value: bigint; extra: bigint; other: bigint }', 'return bump(a);'), WRITES, { 'src/bump.ts': BUMP });
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.fields, [{ name: 'extra', type: 'bigint' }, { name: 'value', type: 'bigint' }]);
});

test('an argument declares each field of the effects with the same value type', LIMIT, async (t) => {
  // The compiler accepts both: `any` and a literal type are assignable to bigint.
  for (const value of ['any', '1n']) {
    const found = await checked(t, caller(`interface A { value: ${value}; extra: bigint }`, 'return bump(a);'), WRITES, { 'src/bump.ts': BUMP });
    assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE', JSON.stringify(found.rejections));
    assert.match(found.rejections[0]!.message, /bump uses the field value as a bigint/);
  }
});

test('two types that give one field two value types are UNSUPPORTED_TYPE at the call', LIMIT, async (t) => {
  const mine = caller('interface A { value: bigint; extra: bigint }\ninterface B { value: boolean }', 'const b: B = { value: true }; return bump(a);');
  const own = await checked(t, mine, WRITES, { 'src/bump.ts': BUMP });
  assert.deepEqual(own.rejections.map((r) => [r.reasonCode, mine.slice(r.range!.start, r.range!.end)]), [['UNSUPPORTED_TYPE', 'bump(a)']]);
  const differs = 'export interface Cell { value: boolean }\nexport function read(a: Cell): boolean { return a.value; }\n';
  const two = `import { read } from './read.js';\n${caller('interface A { value: boolean; extra: bigint }\ninterface V { value: bigint; extra: bigint }',
    'const v: V = { value: 1n, extra: 1n }; read(a); return bump(v);')}`;
  const clash = await checked(t, two, { ...WRITES, read: { effects: [{ root: 'a', field: 'value', mode: 'read' }], invariants: [] } },
    { 'src/bump.ts': BUMP, 'src/read.ts': differs });
  assert.equal(clash.reasonCode, 'UNSUPPORTED_TYPE', JSON.stringify(clash.rejections));
  assert.deepEqual(clash.rejections.map((r) => two.slice(r.range!.start, r.range!.end)), ['bump(v)']);
});
