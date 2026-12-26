// The search for an input takes from the preconditions what they say of one parameter or field alone
// (design "Witness search"): `===` with a literal fixes it, `!==` with a literal leaves that value out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { satisfies } from '../../src/evaluate.ts';
import { candidates, narrowing, prepareCandidates } from '../../src/evidence/witness.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { numberOf, numberText, stringText, type Value } from '../../src/values.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };
const R = '{ v: bigint | undefined; w: bigint }';
// Ten values that the preconditions say nothing of: without the facts, those that they do are not reached.
const MORE = 'p: bigint, q: bigint, r: bigint';

const TARGETS: Record<string, { parameters: string; requires: string[]; effects?: string[] }> = {
  undefined_and_not_zero: { parameters: 'n: bigint | undefined, u: bigint | undefined, m: bigint | null, b: bigint', requires: ['n === undefined', 'b !== 0n'] },
  null_reversed: { parameters: `m: bigint | null, ${MORE}`, requires: ['null === m', 'p !== 0n'] },
  three_without_a_value: {
    parameters: 'n: bigint | undefined, u: bigint | undefined, m: bigint | null, b: bigint',
    requires: ['n === undefined && u === undefined && m === null && b !== 0n'],
  },
  negative_literal: { parameters: `k: bigint, ${MORE}`, requires: ['-12345n === k', 'p === 77n', 'q === -3n'] },
  booleans: { parameters: `${MORE}, c: boolean, d: boolean, e: boolean`, requires: ['!c && d', 'e === false', 'p !== 0n', 'q !== 0n', 'r !== 0n'] },
  numbers: { parameters: 'a: number, b: number, c: number, d: number', requires: ['a !== 0', 'b !== 0', 'c === 2', 'd === 0.5'] },
  strings: { parameters: `s: string, t: 'x' | 'y' | 'z' | null, ${MORE}`, requires: ['s === "query"', 't === "z"', 'p !== 0n'] },
  fields: { parameters: `a: R, ${MORE}`, requires: ['a.v === undefined', 'a.w !== 0n', 'p !== 0n'], effects: ['r a.v', 'r a.w'] },
};

const lowered = lower(Object.entries(TARGETS).map(([name, { parameters }]) =>
  `export function ${name}(${parameters}): boolean { return true; }`).join('\n').replace(/^/, `interface R ${R}\n`),
  Object.entries(TARGETS).map(([symbol, { requires, effects }]) => ({ symbol, requires, ...(effects && { effects }) })));

const satisfied = (fn: FunctionIr) => [...candidates(fn)].map((input) => satisfies(fn.requires, input));

for (const [i, name] of Object.keys(TARGETS).entries()) {
  test(`the first input satisfies the preconditions: ${name}`, LIMIT, async () => {
    assert.equal(satisfied((await lowered)[i]!).indexOf(true), 0);
  });
}

// Few enough combinations that all are tried with and without the facts.
const SMALL: Record<string, string[]> = {
  'a value or none': ['n !== undefined', 'b !== 1n'],
  'one of two values': ['n === undefined || n === 1n', 'b !== 0n'],
  'facts that no value has': ['n === undefined', 'n !== undefined'],
  'a fact inside a disjunction': ['b === 0n || b !== 0n'],
  'a comparison with another parameter': ['n === b', 'b !== 0n'],
};

test('no input that satisfies the preconditions is left out', LIMIT, async () => {
  const names = Object.keys(SMALL);
  const source = names.map((_, i) => `export function f${i}(n: bigint | undefined, b: bigint): boolean { return true; }`).join('\n');
  const fns = await lower(source, names.map((name, i) => ({ symbol: `f${i}`, requires: SMALL[name]! })));
  for (const [i, fn] of fns.entries()) {
    const of = (from: FunctionIr) => [...candidates(from)].filter((input) => satisfies(fn.requires, input)).map((input) => JSON.stringify(input)).sort();
    assert.deepEqual(of(fn), of({ ...fn, requires: [] }), names[i]);
  }
});

// code-review-25: in the first input each parameter or field takes a value that no earlier one of its type took.
test('the first input has different values also where a list lost some', LIMIT, async () => {
  const names = ['a', 'b', 'c', 'd', 'e'];
  const pairs = names.flatMap((x, i) => names.slice(i + 1).map((y) => `${x}.id !== ${y}.id`));
  const [fn] = await lower(`interface R { id: bigint }\nexport function f(${names.map((n) => `${n}: R`).join(', ')}): bigint { return 1n; }`,
    [{ symbol: 'f', requires: ['b.id !== 5n', ...pairs], effects: names.map((n) => `r ${n}.id`) }]);
  assert.equal(satisfied(fn!).indexOf(true), 0);
});

// code-review-26: many preconditions on one parameter must not cost their number times that of the values.
test('each value is read once, however many preconditions speak of it', LIMIT, async () => {
  const [fn] = await lower('export function f(s: string): boolean { return true; }',
    [{ symbol: 'f', requires: [Array.from({ length: 100 }, (_, i) => `s !== "q${i}"`).join(' && '), 's !== ""'] }]);
  let reads = 0;
  const list = ['', 'a', 'q7', 'z'].map((text): Value => ({ type: 'string', get value() { reads += 1; return stringText(text); } }));
  const left = narrowing(fn!.requires)(list, '0');
  assert.equal(reads, list.length);
  assert.deepEqual(left, [list[1], list[3]]);
});

// A part of a precondition that reads one parameter or field alone is judged for each of its values.
const RANGES = 'a: number, b: number, c: number, d: number';
const JUDGED: Record<string, [parameters: string, requires: string[]]> = {
  'ranges of numbers': [RANGES, ['a >= 1000 && a <= 1001', 'b >= 2000 && b <= 2001', 'c >= 3000 && c <= 3001', 'd >= 4000 && d <= 4001']],
  'bounds of bigints': [`${MORE}, s: bigint`, ['p > 5000n', 'q > 6000n', 'r < -7000n', 's < -8000n']],
  'one of two values, with a property': [`${MORE}, s: bigint`, ['p === 41n || p === 43n', 'q * q === 1849n', 'r % 1000n === 999n', 's < -8000n']],
  'a property of a field': [`a: R, ${MORE}`, ['a.w > 500n', 'a.w < 502n', 'p > 600n', 'q > 700n', 'r > 800n']],
};

for (const [name, [parameters, requires]] of Object.entries(JUDGED)) {
  test(`the first input satisfies preconditions that are judged value by value: ${name}`, LIMIT, async () => {
    const [fn] = await lower(`interface R ${R}\nexport function f(${parameters}): boolean { return true; }`,
      [{ symbol: 'f', requires, ...(parameters.startsWith('a: R') && { effects: ['r a.w'] }) }]);
    await prepareCandidates(fn!);
    assert.equal(satisfied(fn!).indexOf(true), 0);
  });
}

// Many parts and many values: the event loop gets its turns, and the work has an end.
async function heavy() {
  const parts = Array.from({ length: 2000 }, (_, i) => `x !== ${i} + 100000`);
  const body = Array.from({ length: 150 }, (_, i) => `if (x === ${i * 10 + 7}) { return false; }`).join(' ');
  const [fn] = await lower(`export function f(x: number): boolean { ${body} return true; }`,
    [{ symbol: 'f', requires: [...parts, 'x > 1000'] }]);
  return fn!;
}

test('the event loop gets its turns while the values are judged', LIMIT, async () => {
  const fn = await heavy();
  let turns = 0;
  let running = true;
  const tick = () => { turns++; if (running) setImmediate(tick); };
  setImmediate(tick);
  await prepareCandidates(fn);
  running = false;
  assert.ok(turns >= 100, `${turns} turns`);
});

test('judging ends at the limit of work, and keeps the values that it did not judge', LIMIT, async () => {
  const values = async (limit?: number) => {
    const [fn] = await lower('export function f(x: number): boolean { if (x === 2000) { return false; } return true; }',
      [{ symbol: 'f', requires: ['x > 1000'] }]);
    await prepareCandidates(fn!, limit);
    return [...candidates(fn!)].map(({ arguments: [x] }) => numberOf((x as { value: string }).value));
  };
  const [none, little, all] = [await values(0), await values(200), await values()];
  // The first values of the list are 1000, 999 and 1001.
  assert.equal(none[0], 1000);
  assert.ok(little.length < none.length && !little.includes(1000) && little.includes(0), little.join());
  assert.ok(all.every((x) => x > 1000) && all.length > 0, all.join());
});

// No clause of a contract can write NaN, so this one is made by hand: `x !== NaN` holds for every x, NaN
// included, and a set of the values ruled out would find NaN in itself (code-review-28).
test('a comparison with NaN takes no value out', () => {
  const span = { file: 'src/f.ts', startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
  const x = { kind: 'parameter', index: 0, name: 'x', type: 'number' } as const;
  const clause = {
    id: 'requires[0]', span,
    expression: {
      kind: 'binary', operator: '!==', type: 'boolean', span,
      left: { kind: 'variable', variable: x, type: 'number', span }, right: { kind: 'literal', value: NaN, type: 'number', span },
    } as const,
  };
  const list: Value[] = [{ type: 'number', value: numberText(NaN) }, { type: 'number', value: numberText(1) }];
  assert.equal(narrowing([clause])(list, '0'), list);
});
