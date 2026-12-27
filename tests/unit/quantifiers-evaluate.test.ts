// What `forall` and `exists` mean on concrete values (doc/viper-ts-quantifiers-design.md, "Meaning" and
// "Replay and witnesses").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { argumentsOf, brokenClause, clauseValue, emptyPreconditions, falseAt, OutOfWork, resultOf, Work } from '../../src/evaluate.ts';
import type { Input } from '../../src/evidence/input.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { numberText, type Value } from '../../src/values.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };
// Of one key of the clause below over an empty array: the key, and what the condition evaluates.
const PER_KEY = 7;

const big = (value: number): Value => ({ type: 'bigint', value: String(value) });
const num = (value: number): Value => ({ type: 'number', value: numberText(value) });

/** `f(a, b, n)`. */
const input = (a: number[], b: number[] = [], n = 0): Input => ({
  arguments: [{ type: 'record', ref: 'a' }, { type: 'record', ref: 'b' }, num(n)],
  objects: [{ id: 'a', elements: a.map(big) }, { id: 'b', elements: b.map(big) }],
});

const SOURCE = 'export function f(a: bigint[], b: bigint[], n: number): boolean { return true; }';

async function clauses(requires: string[]): Promise<FunctionIr> {
  const [fn] = await lower(SOURCE, [{ symbol: 'f', effects: ['r a.[]', 'r b.[]'], requires }]);
  return fn!;
}

/** Each row is a clause, the input and the value, `undefined` for a clause without one. */
async function values(rows: [string, Input, boolean | undefined][]): Promise<void> {
  const fn = await clauses(rows.map(([text]) => text));
  for (const [i, [text, given, expected]] of rows.entries()) {
    assert.equal(clauseValue(fn.requires[i]!, argumentsOf(given), new Work()), expected, `${text} on ${JSON.stringify(given)}`);
  }
}

test('forall and exists over a range, an empty one too', LIMIT, async () => {
  await values([
    ['forall(i, 0, a.length, a[i] > 0n)', input([1, 2]), true],
    ['forall(i, 0, a.length, a[i] > 0n)', input([1, 0]), false],
    ['forall(i, 0, a.length, a[i] > 0n)', input([]), true],
    ['exists(i, 0, a.length, a[i] === 0n)', input([1, 0]), true],
    ['exists(i, 0, a.length, a[i] === 0n)', input([1, 2]), false],
    ['exists(i, 0, a.length, a[i] === 0n)', input([]), false],
    ['forall(i, 0, a.length - 1, a[i] > 0n)', input([]), true],
    ['exists(i, -1, a.length, i >= 0 && a[i] === 1n)', input([1]), true],
    ['forall(i, 2, 1, a[i] > 0n)', input([]), true],
    ['forall(i, 1, a.length, a[i] > a[0])', input([1, 2, 3]), true],
  ]);
});

test('no value for any key means no value of the clause, whatever the other keys give', LIMIT, async () => {
  await values([
    ['forall(i, 0, a.length + 1, a[i] > 0n)', input([0]), undefined],
    ['exists(i, 0, a.length + 1, a[i] === 0n)', input([0]), undefined],
    ['forall(i, -1, a.length, a[i] > 0n)', input([0]), undefined],
    ['forall(i, 0, a.length + 1, i >= a.length || a[i] > 0n)', input([1]), true],
    ['forall(i, 0, a.length, forall(j, 0, a.length + 1, a[i] <= a[j]))', input([2, 1]), undefined],
    ['forall(i, 0, a.length + 1, a[i] > 0n) || a.length > 0', input([0]), undefined],
  ]);
});

test('a number variable in a range or a comparison is a whole number from 0 to 4294967295', LIMIT, async () => {
  await values([
    ['forall(i, 0, n, a[i] > 0n)', input([1, 1], [], 2), true],
    ['forall(i, 0, n, a[i] > 0n)', input([1, 1], [], 1.5), undefined],
    ['forall(i, 0, n, a[i] > 0n)', input([1, 1], [], -1), undefined],
    ['forall(i, 0, n, a[i] > 0n)', input([1, 1], [], -0), true],
    ['forall(i, n, n, a[i] > 0n)', input([], [], 4294967295), true],
    ['forall(i, n, n, a[i] > 0n)', input([], [], 4294967296), undefined],
    ['forall(i, 0, a.length, i < n && a[i] > 0n)', input([1], [], 1), true],
    ['forall(i, 0, a.length, i < n && a[i] > 0n)', input([1], [], 1.5), undefined],
    ['forall(i, 0, a.length, n > i && a[i] > 0n)', input([1], [], NaN), undefined],
    ['forall(i, 0, a.length, i !== n - 1 || a[i] > 0n)', input([1, 0], [], 3), true],
    ['forall(i, 0, a.length, i <= n + -1 && a[i] > 0n)', input([1, 1], [], 2), true],
    // Computed as integers: the empty array ends at -1, and a sum passes the bounds of a number variable.
    ['forall(i, 0, a.length, i < n + 1 && a[i] > 0n)', input([1], [], 4294967295), true],
  ]);
});

test('a minus before a named constant is part of the integer', LIMIT, async () => {
  // As `-N` lowers where N is a module constant: the minus of a literal.
  const source = 'export const N = 2; export function f(a: bigint[], b: bigint[], n: number): boolean { return true; }';
  const [fn] = await lower(source, [{
    symbol: 'f', effects: ['r a.[]'],
    requires: ['forall(i, -N, a.length, i < -N || i >= 0 && a[i] > 0n || i < 0)', 'forall(i, 0, a.length, a[i] > 0n && i > -N)'],
  }], );
  assert.equal(clauseValue(fn!.requires[0]!, argumentsOf(input([1, 1])), new Work()), true);
  assert.equal(clauseValue(fn!.requires[1]!, argumentsOf(input([1, 1])), new Work()), true);
});

test('a bound is computed as an integer, not in binary64', LIMIT, async () => {
  // 2 ** 53 + 1 is 2 ** 53 in binary64, so the range would be empty there.
  const range = 'i, 9007199254740992, 9007199254740992 + 1, i < a.length && a[i] > 0n || a[0] === 1n';
  await values([[`exists(${range})`, input([1]), true], [`forall(${range})`, input([0]), false]]);
});

test('each key costs work, and a huge range ends at the limit', LIMIT, async () => {
  const fn = await clauses([
    'forall(i, 0, 100000000000, i >= a.length || a[i] > 0n)',
    'forall(i, 0, 100000000000, forall(j, i, i, a[i] > a[j]))',
    'forall(i, 0, a.length, a[i] > 0n)',
  ]);
  for (const clause of fn.requires.slice(0, 2)) {
    const work = new Work(10_000);
    assert.throws(() => clauseValue(clause, argumentsOf(input([1])), work), OutOfWork);
  }
  const short = new Work();
  const long = new Work();
  clauseValue(fn.requires[2]!, argumentsOf(input([1])), short);
  clauseValue(fn.requires[2]!, argumentsOf(input([1, 1, 1, 1])), long);
  assert.ok(long.used > short.used);
});

// Work is counted, not time: a walk that the budget does not see cannot be stopped, as it is synchronous.
test('each key of a range costs a unit of work, also one for which nothing is evaluated', LIMIT, async () => {
  const fn = await clauses(['forall(i, 0, 1000, i >= a.length || a[i] > 0n)', 'forall(i, 0, 2000, i >= a.length || a[i] > 0n)']);
  const used = fn.requires.map((clause) => {
    const work = new Work();
    clauseValue(clause, argumentsOf(input([])), work);
    return work.used;
  });
  assert.equal(used[1]! - used[0]!, 1000 * PER_KEY);
});

test('the search for an empty precondition ends at the first key, however long the range is', LIMIT, async () => {
  const fn = await clauses([
    'n === 0 || forall(i, 0, 1e300, i >= a.length || a[i] > 0n)',
    'exists(i, 0, a.length, a[i] > 0n) || forall(i, 0, 1e300, i >= a.length || a[i] > 0n)',
  ]);
  const work = new Work(10_000);
  assert.equal(emptyPreconditions(fn.requires, input([1]), work), false);
  assert.ok(work.used < 100, `${work.used}`);
});

test('a false clause names the first failing key, or the range of an exists', LIMIT, async () => {
  const [fn] = await lower(SOURCE, [{
    symbol: 'f', effects: ['r a.[]', 'r b.[]'],
    ensures: [
      'forall(i, 0, a.length, a[i] > 0n)',
      'forall(i, 0, a.length, forall(j, i + 1, a.length, a[i] <= a[j]))',
      'exists(i, 0, a.length, a[i] === 7n)',
      'exists(i, 0, a.length, exists(j, i + 1, a.length, a[i] === a[j]))',
      'n > 100 || forall(i, 0, a.length, a[i] !== 0n)',
      'n === 100 && forall(i, 0, a.length, a[i] !== 0n)',
      'n === 100 ? exists(i, 0, b.length, b[i] === 0n) : forall(i, 0, a.length, a[i] > 1n)',
      '(forall(i, 0, a.length, a[i] !== 0n) || n === 0) && n === 5',
      'forall(i, 0, a.length + 1, a[i] > 0n)',
    ],
  }]);
  const given = input([1, 3, 2, 0]);
  const found = fn!.ensures.map((clause) => falseAt(clause, argumentsOf(given), new Work(), resultOf({ type: 'boolean', value: true })));
  assert.deepEqual(found, [
    'ensures[0] is false for i = 3',
    'ensures[1] is false for i = 0, j = 3',
    'ensures[2] is false for every i from 0 to below 4',
    'ensures[3] is false for every i from 0 to below 4 and every j in its range',
    'ensures[4] is false for i = 3',
    undefined,
    'ensures[6] is false for i = 0',
    undefined,
    undefined,
  ]);
  assert.equal(brokenClause([fn!.ensures[8]!], given, { type: 'boolean', value: true }, []), null);
});

test('a witness for which each quantified precondition has only empty ranges is told', LIMIT, async () => {
  const fn = await clauses([
    'forall(i, 0, a.length, a[i] > 0n)',
    'forall(i, 0, b.length - 1, forall(j, i + 1, b.length, b[i] <= b[j]))',
    'n >= 0',
  ]);
  assert.equal(emptyPreconditions(fn.requires, input([], [])), true);
  assert.equal(emptyPreconditions(fn.requires, input([], [1])), true);
  assert.equal(emptyPreconditions(fn.requires, input([1], [])), false);
  assert.equal(emptyPreconditions(fn.requires, input([], [1, 2])), false);
  assert.equal(emptyPreconditions(fn.requires.slice(2), input([])), false);
});
