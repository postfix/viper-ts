// Compare the quantified corpus contracts with small, independent Node predicates.
// The source fixtures are compiled and executed, but no production contract evaluator is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cases = fileURLToPath(new URL('../../corpus/cases/', import.meta.url));
const compiler = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url));
const FIXTURES = [
  'true-fill', 'false-fill', 'true-max', 'false-max', 'true-fill-other', 'false-fill-alias',
  'false-sorted-nan', 'true-add-one', 'false-add-one-alias',
];

async function compiledFixtures(t: TestContext) {
  const out = mkdtempSync(join(tmpdir(), 'viper-ts-quantifier-node-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  writeFileSync(join(out, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, target: 'es2022', module: 'esnext', types: [], rootDir: cases, outDir: 'js' },
    files: FIXTURES.map((id) => join(cases, id, 'src.ts')),
  }));
  execFileSync(process.execPath, [compiler, '-p', out]);
  const js = join(out, 'js');
  mkdirSync(js, { recursive: true });
  writeFileSync(join(js, 'package.json'), '{"type":"module"}');
  const loaded = new Map<string, Record<string, (...args: unknown[]) => unknown>>();
  for (const id of FIXTURES) {
    const path = join(js, id, 'src.js');
    loaded.set(id, await import(pathToFileURL(path).href) as Record<string, (...args: unknown[]) => unknown>);
  }
  return loaded;
}

function arrays<T>(values: readonly T[], maxLength: number): T[][] {
  const out: T[][] = [[]];
  let level: T[][] = [[]];
  for (let length = 1; length <= maxLength; length++) {
    level = level.flatMap((head) => values.map((value) => [...head, value]));
    out.push(...level);
  }
  return out;
}

type Quantified = { kind: 'defined'; value: boolean } | { kind: 'invalid-range' };
function quantify<T>(
  values: readonly T[], lo: number, hi: number, kind: 'forall' | 'exists', predicate: (value: T, index: number) => boolean,
): Quantified {
  if (!Number.isInteger(lo) || !Number.isInteger(hi)) {
    return { kind: 'invalid-range' };
  }
  if (hi <= lo) return { kind: 'defined', value: kind === 'forall' };
  if (lo < 0 || hi > values.length) return { kind: 'invalid-range' };
  const range = values.slice(lo, hi);
  return { kind: 'defined', value: kind === 'forall'
    ? range.every((value, offset) => predicate(value, lo + offset))
    : range.some((value, offset) => predicate(value, lo + offset)) };
}

function holds(result: Quantified): boolean {
  if (result.kind !== 'defined') throw new Error('an invalid range has no boolean truth value');
  return result.value;
}

// All arrays are dense; lengths 0–3 include vacuity and small non-empty domains.
test('Node agrees with forall and exists clauses on dense bigint arrays of lengths zero through three', async (t) => {
  const fixtures = await compiledFixtures(t);
  const allCandidates = arrays([-1n, 0n, 1n], 3);

  for (const candidate of allCandidates) {
    const written = [...candidate];
    fixtures.get('true-fill')!.f(written, 7n);
    assert.equal(holds(quantify(written, 0, written.length, 'forall', (value) => value === 7n)), true,
      `true-fill after f(${candidate})`);
  }
  const partial = [0n];
  fixtures.get('false-fill')!.f(partial, 7n);
  assert.equal(holds(quantify(partial, 0, partial.length, 'forall', (value) => value === 7n)), false,
    'false-fill has a concrete counterexample');

  for (const candidate of allCandidates.filter((values) => values.length > 0)) {
    const result = fixtures.get('true-max')!.f([...candidate]) as bigint;
    assert.equal(holds(quantify(candidate, 0, candidate.length, 'forall', (value) => value <= result)), true);
    assert.equal(holds(quantify(candidate, 0, candidate.length, 'exists', (value) => value === result)), true);
  }
  const knownFalse = [1n, 2n];
  const falseResult = fixtures.get('false-max')!.f([...knownFalse]) as bigint;
  assert.equal(holds(quantify(knownFalse, 0, knownFalse.length, 'forall', (value) => value <= falseResult)), false);
  assert.equal(holds(quantify(knownFalse, 0, knownFalse.length, 'exists', (value) => value === falseResult)), true);
});

test('empty, out-of-bounds, and rejected preconditions remain distinct from false', async (t) => {
  assert.deepEqual(quantify([], 1, 0, 'forall', () => false), { kind: 'defined', value: true });
  assert.deepEqual(quantify([], 1, 0, 'exists', () => true), { kind: 'defined', value: false });
  assert.deepEqual(quantify([1n], 0, 2, 'forall', () => true), { kind: 'invalid-range' });
  assert.deepEqual(quantify([1n], 0, 1, 'forall', () => false), { kind: 'defined', value: false });

  const noPrecondition = (values: bigint[]) => values.length > 0;
  assert.equal(noPrecondition([]), false, 'empty max input is inadmissible, not a false quantified postcondition');
});

test('shared and distinct array references preserve the old-value distinction', async (t) => {
  const fixtures = await compiledFixtures(t);
  const untouched = fixtures.get('true-fill-other')!.f;
  const requiresDistinct = (a: bigint[], b: bigint[]) => a !== b && b.length > 0;
  const a = [3n];
  const b = [9n];
  const beforeB = [...b];
  assert.equal(requiresDistinct(a, b), true);
  untouched(a, b);
  assert.equal(b[0], beforeB[0], 'old(b[0]) still matches for distinct arrays');

  const aliased = [9n];
  assert.equal(requiresDistinct(aliased, aliased), false, 'the requires clause rejects a shared reference');
  const allowsAlias = fixtures.get('false-fill-alias')!.f;
  const same = [9n];
  const oldSame = same[0];
  allowsAlias(same, same);
  assert.equal(same[0], 0n);
  assert.equal(same[0] === oldSame, false, 'the old-value clause is false for the allowed shared reference');

  const separateA = [4n];
  const separateB = [9n];
  const oldSeparateB = separateB[0];
  allowsAlias(separateA, separateB);
  assert.equal(separateB[0], oldSeparateB, 'the same clause is true for distinct references');
});

test('Node agrees with nested forall clauses on NaN and signed-zero arrays', async (t) => {
  const sorted = (await compiledFixtures(t)).get('false-sorted-nan')!.f;
  const candidates = arrays([NaN, -0, 0, -1, 1], 3);
  const nestedForall = (values: number[]) => quantify(values, 0, values.length, 'forall', (left, i) =>
    holds(quantify(values, i + 1, values.length, 'forall', (_right, j) => !(left > values[j]!))));
  for (const values of candidates.filter((one) => one.length > 0)) {
    const result = sorted([...values]) as boolean;
    const clause = holds(nestedForall(values));
    const nativeReference = values.every((left, i) => values.slice(i + 1).every((right) => !(left > right)));
    assert.equal(clause, nativeReference, `nested forall on ${values}`);
    assert.equal(!result || clause, !result || nativeReference, `false-sorted-nan contract on ${values}`);
  }
  assert.equal(sorted([-0, 0]), true);
  assert.equal(sorted([NaN, -0]), true);
  const falseWitness = [0, NaN, -1];
  assert.equal(sorted([...falseWitness]), true);
  assert.equal(holds(nestedForall(falseWitness)), false,
    'the source only compares adjacent values, while its quantified clause checks every pair');
});

test('Node agrees with quantified old-array clauses for distinct and shared references', async (t) => {
  const fixtures = await compiledFixtures(t);
  const trueAddOne = fixtures.get('true-add-one')!.f;
  const falseAlias = fixtures.get('false-add-one-alias')!.f;
  for (const values of arrays([-1n, 0n, 1n], 3)) {
    const a = [...values];
    const oldA = [...a];
    const b = values.map(() => 99n);
    assert.notEqual(a, b, 'true-add-one requires distinct array objects');
    trueAddOne(a, b);
    assert.equal(holds(quantify(a, 0, a.length, 'forall', (_value, i) => b[i] === oldA[i]! + 1n)), true,
      `new b values satisfy forall for ${values}`);
    assert.equal(holds(quantify(a, 0, a.length, 'forall', (value, i) => value === oldA[i])), true,
      `old(a[i]) is preserved for ${values}`);
  }

  const shared = [2n, -1n];
  const oldShared = [...shared];
  const allowsShared = (a: bigint[], b: bigint[]) => a.length === b.length;
  assert.equal(allowsShared(shared, shared), true, 'false-add-one-alias admits the shared reference');
  falseAlias(shared, shared);
  assert.equal(holds(quantify(shared, 0, shared.length, 'forall', (_value, i) => shared[i] === shared[i]! + 1n)), false);
  assert.equal(holds(quantify(shared, 0, shared.length, 'forall', (value, i) => value === oldShared[i])), false,
    'shared writes also violate the quantified old(a[i]) clause');
});
