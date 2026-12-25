// Nullable types (doc/viper-ts-strings-design.md, "Tagged values"): a tag and a payload.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInput } from '../../src/evidence/input.ts';
import { candidates } from '../../src/evidence/witness.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };

test('a nullable type is its base type with what it can be beside it, also through aliases', LIMIT, async (t) => {
  const source = `type N = number | null; type Mode = "on" | "off";
export function f(a: N | undefined, b: bigint | undefined, c: Mode | null, d: boolean | null): string | null {
  const m: N = a === undefined ? null : a;
  const n = m;
  if (n === null && b !== undefined && c === "on" && d === true) return "x";
  return null;
}`;
  const found = await checked(t, source);
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.parameters, [
    { name: 'a', type: 'number', nullable: ['null', 'undefined'] }, { name: 'b', type: 'bigint', nullable: ['undefined'] },
    { name: 'c', type: 'string', literals: ['006f00660066', '006f006e'], nullable: ['null'] },
    { name: 'd', type: 'boolean', nullable: ['null'] },
  ]);
  assert.deepEqual([found.returnType, found.returnNullable], ['string', ['null']]);
  assert.ok(['equal-tagged', 'not-equal-tagged', 'conditional-tagged', 'declare-tagged', 'return-tagged', 'wrap-tagged',
    'literal-null', 'literal-undefined'].every((rule) => found.rules.includes(rule)), found.rules.join());
});

const REFUSED: Record<string, string> = {
  'two base types': 'export function f(x: bigint | string): boolean { return true; }',
  'a record in a union': 'interface C { v: bigint }\nexport function f(c: C | null): boolean { return true; }',
  'null alone': 'export function f(x: null): boolean { return true; }',
  'a nullable field that is read': 'export function f(c: { v: bigint | null }): boolean { return c.v === null; }',
  'a variable with null alone and no type': 'export function f(): boolean { let x = null; return true; }',
  'a nullable operand of +, until it is narrowed': 'export function f(x: bigint | null): bigint { return x === null ? 0n : x + 1n; }',
  'a nullable value as its base type, until it is narrowed': 'export function f(x: bigint | null): bigint { return x === null ? 0n : x; }',
  'a nullable value in a literal': 'export function f(x: bigint | null): boolean { const c = { v: x }; return true; }',
};

for (const [name, source] of Object.entries(REFUSED)) {
  test(`nullable, refused: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, source);
    assert.notEqual(found.reasonCode, null, source);
  });
}

const SOURCE = `export function same(a: number | null, b: number | null): boolean { return a === b; }
export function lit(m: "on" | null): boolean { return m === null; }`;

test('a tagged variable is a tag and a payload, and equality compares both', LIMIT, async () => {
  const [same, lit] = await lower(SOURCE, [{ symbol: 'same' }, { symbol: 'lit' }]) as FunctionIr[];
  const first = emitProgram(same!).text;
  assert.ok(first.includes('(v0_a_t: Int, v0_a: JSNumber, v1_b_t: Int, v1_b: JSNumber)'), first);
  assert.ok(first.includes('requires (v0_a_t == 0 || v0_a_t == 1)'), first);
  assert.ok(first.includes('(v0_a_t == v1_b_t ? (v0_a_t != 0 ? true : js_num_eq(v0_a, v1_b)) : false)'), first);
  const third = emitProgram(lit!).text;
  assert.ok(third.includes('requires ((v0_m_t == 0 && v0_m == js_str_cat(js_str_one(js_unit(111)), js_str_one(js_unit(110)))) || v0_m_t == 1)'), third);
});

test('a candidate and an input hold null and undefined only where the type allows them', LIMIT, async () => {
  const [same] = await lower(SOURCE, [{ symbol: 'same' }]) as FunctionIr[];
  const found = new Set([...candidates(same!)].map(({ arguments: [a] }) => a!.type));
  assert.deepEqual([...found].sort(), ['null', 'number']);
  const parameters = [{ name: 'x', type: 'bigint' as const, nullable: ['undefined' as const] }];
  const input = (type: 'null' | 'undefined') => ({ arguments: [{ type }], objects: [] });
  assert.equal(checkInput(input('undefined'), parameters), null);
  assert.equal(checkInput(input('null'), parameters), 'needs a bigint for x');
});
