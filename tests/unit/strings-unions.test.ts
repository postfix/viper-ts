// Literal unions (doc/viper-ts-strings-design.md, "Accepted forms" and "Assumptions and obligations"): the
// domain is assumed of an input and proved wherever it is relied on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInput } from '../../src/evidence/input.ts';
import { candidates } from '../../src/evidence/witness.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitPrecondition, emitProgram } from '../../src/silver/emit.ts';
import { stringText } from '../../src/values.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
const ON = stringText('on');
const OFF = stringText('off');
const unit = (text: string) => [...text].map((c) => c.charCodeAt(0));
const literal = (text: string) => {
  const units = (from: number, to: number): string => to - from === 1 ? `js_str_one(js_unit(${unit(text)[from]}))`
    : `js_str_cat(${units(from, (from + to) >> 1)}, ${units((from + to) >> 1, to)})`;
  return units(0, text.length);
};
const domain = (of: string) => `${of} == ${literal('off')} || ${of} == ${literal('on')}`;

test('a literal union is a string type with its strings, also through aliases', LIMIT, async (t) => {
  const source = `type On = "on"; type Mode = On | "off";
interface C { mode: Mode }
export function f(x: Mode, y: "on", c: C): Mode { return x; }`;
  const found = await checked(t, source, { f: { effects: [{ root: 'c', field: 'mode', mode: 'read' }], invariants: [] } });
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.parameters, [
    { name: 'x', type: 'string', literals: [OFF, ON].sort() }, { name: 'y', type: 'string', literals: [ON] },
    { name: 'c', type: 'record', fields: [{ name: 'mode', type: 'string', literals: [OFF, ON].sort() }] },
  ]);
  assert.deepEqual(found.returnLiterals, [OFF, ON].sort());
});

const REFUSED: Record<string, string> = {
  'a literal and a string': 'export function f(x: string | "a"): boolean { return true; }',
  'a literal and a number': 'export function f(x: "a" | 1): boolean { return true; }',
  'more than 100 strings': `export function f(x: ${Array.from({ length: 101 }, (_, i) => `"s${i}"`).join(' | ')}): boolean { return true; }`,
  'one field with two domains': 'export function f(a: { m: "a" }, b: { m: "b" }): boolean { return a.m === a.m; }',
  'one field with a domain and without': 'export function f(a: { m: "a" }, b: { m: string }): boolean { return a.m === b.m; }',
};

for (const [name, source] of Object.entries(REFUSED)) {
  test(`literal union, refused: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, source);
    assert.notEqual(found.reasonCode, null, source);
  });
}

const SOURCE = `type Mode = "on" | "off";
interface C { mode: Mode }
export function set(c: C, x: Mode): Mode { c.mode = x; return x; }
export function caller(c: C, x: Mode): Mode { return set(c, x); }
export function read(c: C, y: Mode, n: bigint): Mode { while (n > 0n) { c.mode = y; y = c.mode; n = n - 1n; } return y; }`;

test('the program assumes the domain of each input and proves it of the result and of a written field', LIMIT, async () => {
  const [set] = await lower(SOURCE, [{ symbol: 'set', effects: ['w c.mode'] }]) as FunctionIr[];
  const program = emitProgram(set!);
  const cell = /acc\((v0_c\.\w+)\)/.exec(program.text)![1]!;
  assert.ok(program.text.includes(`\n  requires (${domain('v1_x')})\n`), program.text);
  assert.ok(program.text.includes(`\n  requires (${domain(cell)})\n`), program.text);
  assert.ok(program.text.includes(`\n  ensures (${domain('r_result')})`), program.text);
  assert.ok(program.text.includes(`\n  ensures (${domain(cell)})`), program.text);
  assert.ok(emitPrecondition(set!).text.includes(`requires (${domain(cell)})`), 'the precondition program');
  assert.equal(program.obligations.filter(({ kind, clauseId }) => kind === 'declared_type' && clauseId === undefined).length, 2);
});

test('a candidate and an input hold only the strings of the domain', LIMIT, async () => {
  const [set] = await lower(SOURCE, [{ symbol: 'set', effects: ['w c.mode'] }]) as FunctionIr[];
  const found = [...candidates(set!)];
  const values = new Set(found.flatMap(({ arguments: [, x], objects }) => [String((x as { value: string }).value),
    ...objects.map(({ fields }) => String((Object.values(fields!)[0] as { value: unknown }).value))]));
  assert.deepEqual([...values].sort(), [OFF, ON].sort());
  const parameters = [{ name: 'x', type: 'string' as const, literals: [ON] }];
  const input = (value: string) => ({ arguments: [{ type: 'string' as const, value }], objects: [] });
  assert.equal(checkInput(input(ON), parameters), null);
  assert.equal(checkInput(input(OFF), parameters), 'needs one of the strings of its type for x');
  const record = [{ name: 'c', type: 'record' as const, fields: [{ name: 'm', type: 'string' as const, literals: [ON] }] }];
  assert.equal(checkInput({ arguments: [{ type: 'record', ref: 'o0' }], objects: [{ id: 'o0', fields: { m: { type: 'string', value: OFF } } }] }, record),
    'needs one of the strings of its type for the field m of o0');
});
