// The facts of semantics/index.vpr are trusted (M6 design "Prelude"). Each is asked of the pinned Z3: with its
// premise, the negation of its conclusion is unsatisfiable for the key `js_to_index(x)` as the unsigned value
// of `x`, rounded to zero. Node is asked the same at the ends of the range.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { hostTools } from './helpers/tools.ts';

const LIMIT = { timeout: 900_000 };
const MAX = 4294967295;
const STEPS = [1, 2, 3, 7, 32, MAX];

const bits = (k: number) => `#x${k.toString(16).padStart(16, '0')}`;
// Pure bit vectors and floats: the indexes are 64 bits wide, where no sum of two indexes wraps.
const DEFINITIONS = `
(define-const top (_ BitVec 64) ${bits(MAX)})
(define-fun of ((k (_ BitVec 64))) Float64 ((_ to_fp_unsigned 11 53) RNE k))
(define-fun ix ((x Float64)) (_ BitVec 64) ((_ fp.to_ubv 64) RTZ x))
(define-fun whole ((x Float64)) Float64 (fp.roundToIntegral RTZ x))
(define-fun zero () Float64 (_ +zero 11 53))
(define-fun rep ((x Float64)) Bool (and (fp.eq x (of (ix x))) (bvule (ix x) top)))
(declare-const x Float64)
(declare-const k (_ BitVec 64))
`;
// [premise, conclusion]
const FACTS: Record<string, [string, string]> = {
  literal: ['(bvule k top)', '(= (ix (of k)) k)'],
  length: ['(bvule k top)', `(and (fp.eq (whole (of k)) (of k)) (fp.geq (of k) zero) (fp.leq (of k) (of top))
    (= (ix (of k)) k) (= (fp.lt zero (of k)) (bvult #x0000000000000000 k)))`],
  whole: ['(and (fp.eq (whole x) x) (fp.geq x zero) (fp.leq x (of top)))', '(rep x)'],
  wholeZero: ['(fp.eq x zero)', '(= (ix x) #x0000000000000000)'],
  compare: ['(and (rep x) (bvule k top))', '(and (= (fp.lt x (of k)) (bvult (ix x) k)) (= (fp.leq x (of k)) (bvule (ix x) k)))'],
};
for (const step of STEPS) {
  const by = bits(step);
  const sum = `(fp.add RNE x (of ${by}))`;
  const difference = `(fp.sub RNE x (of ${by}))`;
  FACTS[`add ${step}`] = [`(and (rep x) (bvule (bvadd (ix x) ${by}) top))`, `(and (rep ${sum}) (= (ix ${sum}) (bvadd (ix x) ${by})))`];
  FACTS[`sub ${step}`] = [`(and (rep x) (bvule ${by} (ix x)))`, `(and (rep ${difference}) (= (ix ${difference}) (bvsub (ix x) ${by})))`];
  FACTS[`sub ${step} below zero`] = [`(and (rep x) (bvult (ix x) ${by}))`, `(fp.lt ${difference} zero)`];
}

test('each fact about array keys holds in the pinned Z3', LIMIT, () => {
  const queries = Object.values(FACTS)
    .map(([premise, conclusion]) => `(push)\n(assert ${premise})\n(assert (not ${conclusion}))\n(check-sat)\n(pop)\n`);
  const answered = execFileSync(hostTools().z3Path, ['-smt2', '-in'],
    { input: DEFINITIONS + queries.join(''), encoding: 'utf8', timeout: 800_000 }).trim().split('\n');
  assert.deepEqual(Object.keys(FACTS).map((name, i) => [name, answered[i]]), Object.keys(FACTS).map((name) => [name, 'unsat']));
  // A premise that nothing satisfies would make its query say nothing.
  const premises = Object.values(FACTS).map(([premise]) => `(push)\n(assert ${premise})\n(check-sat)\n(pop)\n`);
  const met = execFileSync(hostTools().z3Path, ['-smt2', '-in'],
    { input: DEFINITIONS + premises.join(''), encoding: 'utf8', timeout: 800_000 }).trim().split('\n');
  assert.deepEqual(met, premises.map(() => 'sat'));
});

test('the facts of the file are those that are asked, and Node has each at the ends of the range', () => {
  const text = readFileSync(new URL('../../semantics/index.vpr', import.meta.url), 'utf8');
  assert.deepEqual([...text.matchAll(/^function (js_ix_\w+)/gm)].map((found) => found[1]),
    ['literal', 'length', 'whole', 'compare', 'add', 'sub'].map((name) => `js_ix_${name}`));
  assert.equal(text.match(/^ {2}ensures /gm)?.length, 14);
  const rep = (x: number) => Number.isInteger(x) && x >= 0 && x <= MAX;
  for (const x of [0, -0, 1, 2 ** 31, MAX - 1, MAX]) {
    assert.ok(rep(x) && Math.trunc(x) === x && x >>> 0 === x + 0 && (0 < x) === (0 < x >>> 0), String(x));
    for (const n of [0, 1, 2 ** 31, MAX]) assert.deepEqual([x < n, x <= n], [x >>> 0 < n, x >>> 0 <= n]);
    for (const k of STEPS) {
      if (x + k <= MAX) assert.ok(rep(x + k) && (x + k) >>> 0 === (x >>> 0) + k);
      if (k <= x) assert.ok(rep(x - k) && (x - k) >>> 0 === (x >>> 0) - k);
      else assert.ok(x - k < 0);
    }
  }
});
