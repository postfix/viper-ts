import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkClauses, parseClauses } from '../../src/frontend/contracts.ts';
import { DIRECT } from '../../src/confine.ts';
import { checked, clause } from './helpers/loops.ts';
import type { Entries } from './helpers/project.ts';

const source = `interface Cell { value: bigint }
export function f(a: Cell[], i: number, value: bigint): bigint {
  const before = a[i].value;
  a[i]!.value = value;
  a[i].value += 1n;
  return before;
}`;
const open = { arrays: true, recordArrays: true };
const effect: Entries = { effects: [{ root: 'a', elements: true, field: 'value', mode: 'write' }], invariants: [] };
const readEffect: Entries = { effects: [{ root: 'a', elements: true, field: 'value', mode: 'read' }], invariants: [] };

test('record array element fields can be read, assigned, and updated directly', async (t) => {
  const found = await checked(t, source, { f: effect }, {}, open);
  assert.equal(found.reasonCode, null, JSON.stringify(found.rejections));
  assert.ok(found.rules.includes('read-element-record'));
  assert.ok(found.rules.includes('read-field'));
  assert.ok(found.rules.includes('write-field'));
});

test('record array element fields stay limited to a named array', async (t) => {
  const found = await checked(t, `interface Cell { value: bigint }
    export function f(a: Cell[], b: Cell[], choose: boolean, i: number): bigint {
      return (choose ? a : b)[i].value;
    }`, {}, {}, open);
  assert.equal(found.reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.match(found.rejections[0]!.message, /field can be read and written only as a\.f/);
});

test('a clause that reads an element field requires its field-specific effect', async (t) => {
  const found = await checked(t, `interface Cell { value: bigint }
    export function f(a: Cell[], i: number): boolean { return true; }`, { f: readEffect }, {}, open);
  const requires = [clause('a[i].value === 1n')];
  const result = checkClauses({ file: 'src/main.ts', symbol: 'f', effects: [], requires, ensures: [], invariants: [] },
    { parameters: found.parameters, returnType: 'boolean' }, await parseClauses(requires, DIRECT));

  assert.ok(result.rejections.some(({ message }) => /elements.*field.*value.*read/.test(message)), result.rejections.map(({ message }) => message).join('\n'));

  const withEffect = checkClauses({ file: 'src/main.ts', symbol: 'f',
    effects: readEffect.effects, requires, ensures: [], invariants: [] },
  { parameters: found.parameters, returnType: 'boolean' }, await parseClauses(requires, DIRECT));
  assert.deepEqual(withEffect.rejections, []);
});

test('record arrays with overlapping values require one modeled field representation', async (t) => {
  const found = await checked(t, `
    export function f(a: [{ x: bigint }], b: [{ x: bigint; y: bigint }]): bigint {
      return a[0].x + b[0].y;
    }`, {}, {}, open);
  assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE');
  assert.ok(found.rejections.some(({ message }) => /record array views must have the same modeled fields/.test(message)));
});
