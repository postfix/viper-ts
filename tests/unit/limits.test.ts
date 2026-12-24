// The limits of one target and of its program (M3 design "Limits of one target"): each at its value and one over.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emitProgram, ProgramLimitError } from '../../src/silver/emit.ts';
import { lower } from './fixtures/lowered.ts';
import { checkSource } from './helpers/check.ts';

const LIMIT = { timeout: 600_000 };
const names = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => `${prefix}${i.toString(36)}`);
const members = (fields: string[]) => `{ ${fields.map((f) => `${f}: bigint`).join('; ')} }`;
const literal = (fields: string[]) => `{ ${fields.map((f) => `${f}: 1n`).join(', ')} }`;

async function refused(source: string, message: RegExp, effects: { root: string; field: string }[] = []) {
  const found = await checkSource(source, effects);
  assert.equal(found.reasonCode, 'UNSUPPORTED_SYNTAX', JSON.stringify(found.rejections.slice(0, 2)));
  assert.equal(found.rejections.length, 1);
  assert.match(found.rejections[0]!.message, message);
  assert.deepEqual(found.parameters, []);
}
async function accepted(source: string, effects: { root: string; field: string }[] = []) {
  const found = await checkSource(source, effects);
  assert.deepEqual(found.rejections, []);
  return found;
}

test('at most 256 record parameters', LIMIT, async () => {
  const source = (count: number) =>
    `interface C { v: bigint } export function f(${names(count, 'p').map((p) => `${p}: C`).join(', ')}, n: bigint): bigint { return n; }`;
  await accepted(source(256));
  await refused(source(257), /more than 256 record parameters/);
});

test('at most 4,096 effects', LIMIT, async () => {
  const source = 'export function f(a: { v: bigint }): bigint { return 0n; }';
  const effects = (count: number) => names(count, 'v').map((field) => ({ root: 'a', field }));
  await accepted(source, effects(4096));
  await refused(source, /more than 4096 effects/, effects(4097));
});

test('at most 4,096 modeled fields', LIMIT, async () => {
  const source = (count: number) => `export function f(): bigint { const c = ${literal(names(count, 'f'))}; return 0n; }`;
  assert.equal((await accepted(source(4096))).fields.length, 4096);
  await refused(source(4097), /more than 4096 modeled fields/);
});

test('at most 4,096 fields of record parameters, each parameter counted', LIMIT, async () => {
  const fields = names(2048, 'f');
  const source = (more: string) =>
    `interface C ${members(fields)} export function f(a: C, b: C${more}): bigint { return 0n; }`;
  const effects = fields.map((field) => ({ root: 'a', field }));
  const found = await accepted(source(''), effects);
  // One list for one record type, not one for each parameter.
  const [a, b] = found.parameters;
  assert.equal(a!.type === 'record' && b!.type === 'record' && a!.fields === b!.fields, true);
  await refused(source(', c: { f0: bigint }'), /more than 4096 fields of record parameters/, effects);
});

test('the names of the fields of record parameters have at most 262,144 UTF-16 units', LIMIT, async () => {
  // Each of the two fields counts the name of its parameter and its own.
  const source = (length: number) =>
    `export function f(${'a'.repeat(length)}: { x: bigint; y: bigint }): bigint { return 0n; }`;
  const effects = (length: number) => ['x', 'y'].map((field) => ({ root: 'a'.repeat(length), field }));
  await accepted(source(131_071), effects(131_071));
  await refused(source(131_072), /names of the fields of record parameters/, effects(131_072));
});

test('the text of a program is counted while it is written', LIMIT, async () => {
  const [fn] = await lower('export function f(a: { v: bigint }, b: { v: bigint }): bigint { a.v = b.v; return 0n; }',
    [{ symbol: 'f', effects: ['w a.v', 'r b.v'] }]);
  const { length } = emitProgram(fn!).text;
  assert.equal(emitProgram(fn!, { maxBytes: length }).text.length, length);
  assert.throws(() => emitProgram(fn!, { maxBytes: length - 1 }), ProgramLimitError);
  assert.throws(() => emitProgram(fn!, { maxBytes: length - 1 }), /Viper program would be longer than/);
  assert.throws(() => emitProgram(fn!, { maxBytes: 10 }), ProgramLimitError);
});
