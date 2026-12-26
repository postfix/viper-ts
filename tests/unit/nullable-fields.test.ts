// Fields that can be `null` or `undefined` (doc/viper-ts-strings-design.md): two Viper fields, the tag and the
// payload, with the permission of the field, and the domain of the tag assumed and proved.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeable } from '../../src/evidence/replay.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { lowerControl } from './fixtures/controlled.ts';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
const C = 'interface C { v: bigint | null; m: "on" | undefined; k: bigint }\n';

test('a nullable field is read, written, compared, narrowed, updated and made in a literal', LIMIT, async (t) => {
  const source = `${C}export function f(c: C, x: bigint | null): bigint {
  const was = c.v;
  c.v = x;
  c.v = 1n;
  c.v += 1n;
  c.m = undefined;
  const d: C = { v: null, m: "on", k: 0n };
  d.v = was;
  return d.v === null ? c.k : d.v;
}`;
  const found = await checked(t, source);
  assert.deepEqual(found.rejections, []);
  for (const id of ['read-field-tagged', 'write-field-tagged', 'initial-field-tagged', 'narrow']) {
    assert.ok(found.rules.includes(id), `${id} in ${found.rules.join()}`);
  }
  assert.deepEqual(found.fields, [{ name: 'k', type: 'bigint' },
    { name: 'm', type: 'string', literals: ['006f006e'], nullable: ['undefined'] }, { name: 'v', type: 'bigint', nullable: ['null'] }]);
  const effects = ['w c.v', 'w c.m', 'r c.k'];
  const [f] = await lowerControl(source, [{ symbol: 'f', effects, ensures: ['c.v !== null', 'old(c.v) === x || c.m === undefined'] }]) as FunctionIr[];
  const { text, obligations } = emitProgram(f!);
  assert.match(text, /\nfield f2t_v: Int\n/);
  assert.match(text, /\nfield f2_v: Int\n/);
  assert.match(text, /\n {2}requires acc\(v0_c\.f2t_v\)\n {2}requires acc\(v0_c\.f2_v\)\n/);
  assert.match(text, /\n {2}requires \(v0_c\.f2t_v == 0 \|\| v0_c\.f2t_v == 1\)\n/);
  assert.match(text, /\n {2}ensures acc\(v0_c\.f2t_v\)\n {2}ensures acc\(v0_c\.f2_v\)\n/);
  assert.match(text, /\n {2}t\d+_t := v0_c\.f2t_v\n {2}t\d+ := v0_c\.f2_v\n/);
  assert.match(text, /\n {2}v0_c\.f2t_v := v1_x_t\n {2}v0_c\.f2_v := v1_x\n/);
  assert.match(text, /:= new\(f0_k, f1t_m, f1_m, f2t_v, f2_v\)\n/);
  assert.match(text, /old\(v0_c\.f2t_v\)/);
  // One obligation for each effect that is returned, and one for each domain of a written field.
  assert.equal(obligations.filter(({ kind }) => kind === 'permission_return').length, 3);
  assert.equal(obligations.filter(({ kind }) => kind === 'declared_type').length, 2);
});

test('a loop keeps both parts and the domain, a call gives and returns both', LIMIT, async () => {
  const source = `${C}export function set(c: C, x: bigint | null): void_ { c.v = x; return true; }
export function f(c: C, n: bigint): boolean { let i = 0n; while (i < n) { c.v = i; i++; } return set(c, null); }`.replace('void_', 'boolean');
  const [, f] = await lowerControl(source, [
    { symbol: 'set', effects: ['w c.v'], ensures: ['c.v === x'] },
    { symbol: 'f', effects: ['w c.v'], ensures: ['c.v === null'], invariants: [['i >= 0n']] },
  ]) as FunctionIr[];
  const { text } = emitProgram(f!);
  assert.match(text, /invariant acc\(v0_c\.f0t_v\)/);
  assert.match(text, /invariant acc\(v0_c\.f0_v\)/);
  assert.match(text, /invariant \(v0_c\.f0t_v == 0 \|\| v0_c\.f0t_v == 1\)/);
  assert.match(text, /m\d+_set\(v0_c, 1, 0\)/);
});

test('a kept nullable field that only a reader names keeps both parts, in one line', LIMIT, async () => {
  const source = `${C}export function f(a: C, b: C): boolean { b.v = null; return a.v === null; }`;
  const [f] = await lowerControl(source, [{ symbol: 'f', effects: ['r a.v', 'w b.v'] }]) as FunctionIr[];
  assert.match(emitProgram(f!).text,
    /ensures \(v0_a != v1_b\) ==> !\(v0_a\.f0t_v != old\(v0_a\.f0t_v\) \|\| v0_a\.f0_v != old\(v0_a\.f0_v\)\)\n/);
});

const REFUSED: Record<string, string> = {
  'one name with and without null': `interface A { v: bigint | null }\ninterface B { v: bigint }
export function f(a: A, b: B): boolean { return a.v === b.v; }`,
  'one name with null and with undefined': `interface A { v: bigint | null }\ninterface B { v: bigint | undefined }
export function f(a: A, b: B): boolean { return a.v === null && b.v === undefined; }`,
  'an optional field': 'export function f(c: { v?: bigint }): boolean { return c.v === undefined; }',
  'a nullable value in a literal without a type': 'export function f(x: bigint | null): boolean { const c = { v: x }; return true; }',
};

for (const [name, source] of Object.entries(REFUSED)) {
  test(`nullable fields, refused: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, source);
    assert.notEqual(found.reasonCode, null, source);
  });
}

test('a final heap holds a type of the domain of each field', LIMIT, async () => {
  const [f] = await lowerControl(`${C}export function f(c: C): boolean { c.v = null; return true; }`,
    [{ symbol: 'f', effects: ['w c.v'] }]) as FunctionIr[];
  const input = { arguments: [{ type: 'record' as const, ref: 'o0' }], objects: [{ id: 'o0', fields: { v: { type: 'bigint' as const, value: '1' } } }] };
  const after = (v: unknown, operation = 'write') => judgeable(f!, input, {
    returned: { type: 'boolean', value: true }, heap: [{ id: 'o0', fields: { v } }], accesses: [{ operation, object: 'o0', field: 'v' }], agree: true,
  } as Parameters<typeof judgeable>[2]);
  assert.equal(after({ type: 'null' }), true);
  assert.equal(after({ type: 'undefined' }), false);
  assert.equal(after({ type: 'boolean', value: true }), false);
  assert.equal(after({ type: 'null' }, 'read'), false);
});
