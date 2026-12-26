// Functions without a written result type against Node, the whole way: parser, typed form, Viper, Silicon
// (doc/viper-ts-m5-rest-design.md, "Inferred result types").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

// By function: its parameters, and the Node value of the first one for one input, as a contract writes it.
const FUNCTIONS = [
  { symbol: 'integer', type: 'bigint', values: ['7n', '-7n'] },
  { symbol: 'flag', type: 'boolean', values: ['true', 'false'] },
  { symbol: 'float', type: 'number', values: ['1.5', '-2'] },
  { symbol: 'text', type: 'string', values: ['"a"', '"b"'] },
] as const;
const source = FUNCTIONS.map(({ symbol, type }) => `export function ${symbol}(x: ${type}, y: ${type}) { return x; }`).join('\n');

/** The methods that Silicon rejects, when x and y are the two values and the result is claimed to be `claimed`. */
async function rejected(name: string, claimed: 0 | 1, edit = (method: string) => method): Promise<string[]> {
  const programs = await lower(source, FUNCTIONS.map(({ symbol, values }) => ({
    symbol, requires: [`x === ${values[0]}`, `y === ${values[1]}`], ensures: [`result === ${values[claimed]}`],
  }))) as FunctionIr[];
  const { text } = together(programs, edit);
  const got = await run(folder, name, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', got.log.toString() + text);
  return [...new Set(got.result!.errors.map(({ member }) => member!))].sort();
}

const ALL = FUNCTIONS.map(({ symbol }) => `m_${symbol}`).sort();

test('a result of an inferred type is the one of Node, and not another', LIMIT, async () => {
  // What Node gives for the first argument, and for the second in its place.
  assert.deepEqual(await rejected('right', 0), []);
  assert.deepEqual(await rejected('other', 1), ALL);
});

test('a wrong result of an inferred type is rejected', LIMIT, async () => {
  const found = await rejected('fault', 0, (method) => {
    assert.ok(method.includes('r_result := v0_x'), method);
    return method.replace('r_result := v0_x', 'r_result := v1_y');
  });
  assert.deepEqual(found, ALL);
});
