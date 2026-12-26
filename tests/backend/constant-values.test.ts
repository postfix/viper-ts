// Module constants against Node, the whole way: parser, typed form, Viper, Silicon
// (doc/viper-ts-m5-rest-design.md, "Module constants").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

// By function: the constant that it returns, its value in Node, another value, and another translation.
const CONSTANTS = [
  { symbol: 'integer', type: 'bigint', value: '7n', other: '8n', form: 'r_result := 7', wrong: 'r_result := 8' },
  { symbol: 'flag', type: 'boolean', value: 'true', other: 'false', form: 'r_result := true', wrong: 'r_result := false' },
  { symbol: 'float', type: 'number', value: '1.5', other: '2',
    form: 'js_bits64(4609434218613702656)', wrong: 'js_bits64(4611686018427387904)' },
  { symbol: 'text', type: 'string', value: '"a"', other: '"b"', form: 'js_unit(97)', wrong: 'js_unit(98)' },
  { symbol: 'nothing', type: 'bigint | null | undefined', value: 'null', other: 'undefined', form: 'r_result_t := 1', wrong: 'r_result_t := 2' },
  { symbol: 'missing', type: 'bigint | null | undefined', value: 'undefined', other: 'null', form: 'r_result_t := 2', wrong: 'r_result_t := 1' },
] as const;
const source = CONSTANTS.map(({ symbol, type, value }) =>
  `const K_${symbol} = ${value};\nexport function ${symbol}(): ${type} { return K_${symbol}; }`).join('\n');

/** The methods that Silicon rejects, when each result is claimed to be `claimed`. */
async function rejected(name: string, claimed: 'value' | 'other', edit?: (method: string, fn: FunctionIr) => string): Promise<string[]> {
  const programs = await lower(source, CONSTANTS.map((one) => ({ symbol: one.symbol, ensures: [`result === ${one[claimed]}`] }))) as FunctionIr[];
  const { text } = together(programs, edit);
  const got = await run(folder, name, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', got.log.toString() + text);
  return [...new Set(got.result!.errors.map(({ member }) => member!))].sort();
}

const ALL = CONSTANTS.map(({ symbol }) => `m_${symbol}`).sort();

test('a constant of each type has the value of Node, and not another', LIMIT, async () => {
  for (const { value, other } of CONSTANTS) assert.notEqual(new Function(`return ${value};`)(), new Function(`return ${other};`)());
  assert.deepEqual(await rejected('right', 'value'), []);
  assert.deepEqual(await rejected('other', 'other'), ALL);
});

test('another value of a constant is rejected', LIMIT, async () => {
  const found = await rejected('fault', 'value', (method, fn) => {
    const { form, wrong } = CONSTANTS.find(({ symbol }) => symbol === fn.name)!;
    assert.ok(method.includes(form), `${form} is not in\n${method}`);
    return method.replace(form, wrong);
  });
  assert.deepEqual(found, ALL);
});
