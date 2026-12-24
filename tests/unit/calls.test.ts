// The order in which the targets of a run are judged (M4 design "Order of a run").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callsOf, runOrder } from '../../src/frontend/calls.ts';

test('without calls the targets keep the order of the contract', () => {
  assert.deepEqual(runOrder([]), { order: [], cycles: [] });
  assert.deepEqual(runOrder([[], [], []]), { order: [0, 1, 2], cycles: [] });
});

test('a callee comes before its callers, and otherwise the lower index first', () => {
  // 0 calls 2, twice; 1 calls nothing; 3 calls 0.
  assert.deepEqual(runOrder([[2, 2], [], [], [0]]), { order: [1, 2, 0, 3], cycles: [] });
});

test('a chain of 100 functions, each calling the next, is judged from its end', () => {
  const chain = Array.from({ length: 100 }, (_, i) => (i < 99 ? [i + 1] : []));
  assert.deepEqual(runOrder(chain), { order: chain.map((_, i) => 99 - i), cycles: [] });
});

test('a function that calls itself is a cycle of one, and its callers come after it', () => {
  assert.deepEqual(runOrder([[1], [1]]), { order: [1, 0], cycles: [[1]] });
});

test('the members of a cycle stand where they would without their calls, and their callers after all of them', () => {
  assert.deepEqual(runOrder([[1], [0]]), { order: [0, 1], cycles: [[0, 1]] });
  // 1, 2 and 4 call each other in a ring; 0 calls 1, which alone does not let it go before 2 and 4.
  assert.deepEqual(runOrder([[1], [2], [4], [], [1]]), { order: [1, 2, 3, 4, 0], cycles: [[1, 2, 4]] });
});

test('two cycles that share a caller, and a caller before and after its cycle in the contract', () => {
  // 0 calls into both cycles, {3, 1} and {4, 2}; 5 calls the first one.
  assert.deepEqual(runOrder([[1, 2], [3], [4], [1], [2], [3]]),
    { order: [1, 2, 3, 4, 0, 5], cycles: [[1, 3], [2, 4]] });
});

test('a cycle keeps its own callees before it', () => {
  // 0 and 1 call each other, and 1 also calls 2.
  assert.deepEqual(runOrder([[1], [0, 2], []]), { order: [0, 2, 1], cycles: [[0, 1]] });
});

// Unit 2 of M4 builds it. It may give no list before: a missing call would pass for no call.
test('callsOf says that it is not built yet', () => {
  assert.throws(() => callsOf(undefined as never, undefined as never), /loops and calls are not built yet/);
});
