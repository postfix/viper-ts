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
  repWhole: ['(rep x)', '(fp.eq (whole x) x)'],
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

// One run of Z3 for each fact, with no clock of its own: a busy computer makes it slower, never wrong.
const answers = (queries: string) =>
  execFileSync(hostTools().z3Path, ['-smt2', '-in'], { input: DEFINITIONS + queries, encoding: 'utf8' }).trim().split('\n');

for (const [name, [premise, conclusion]] of Object.entries(FACTS)) {
  test(`the fact about array keys holds in the pinned Z3: ${name}`, LIMIT, () => {
    // The first query is the fact. The second says that something satisfies its premise: else the first says nothing.
    assert.deepEqual(answers(`(push)\n(assert ${premise})\n(assert (not ${conclusion}))\n(check-sat)\n(pop)\n` +
      `(push)\n(assert ${premise})\n(check-sat)\n(pop)\n`), ['unsat', 'sat']);
  });
}

// The whole file, so that no premise or conclusion changes without the question that is asked about it. A change of
// a fact is made here and in the file, and its query above is changed with it.
const FILE = `domain JSIndex {
  function js_of_index(k: Int): JSNumber
  function js_to_index(x: JSNumber): Int
}
define js_ix_rep(x) (js_num_eq(x, js_of_index(js_to_index(x))) && 0 <= js_to_index(x) && js_to_index(x) <= 4294967295)
function js_ix_literal(k: Int): Bool
  ensures result
  ensures 0 <= k && k <= 4294967295 ==> js_of_index(k) == js_num_u(js_bits64(k)) && js_to_index(js_of_index(k)) == k
function js_ix_length(n: Int): Bool
  ensures result
  ensures 0 <= n && n <= 4294967295 ==> js_num_eq(js_math_trunc(js_of_index(n)), js_of_index(n)) && js_num_geq(js_of_index(n), js_num(js_bits64(0))) && js_num_leq(js_of_index(n), js_num(js_bits64(4751297606873776128))) && js_to_index(js_of_index(n)) == n && js_num_lt(js_num(js_bits64(0)), js_of_index(n)) == (0 < n)
function js_ix_whole(x: JSNumber): Bool
  ensures result
  ensures js_num_eq(js_math_trunc(x), x) && js_num_geq(x, js_num(js_bits64(0))) && js_num_leq(x, js_num(js_bits64(4751297606873776128))) ==> js_ix_rep(x)
  ensures js_num_eq(x, js_num(js_bits64(0))) ==> js_to_index(x) == 0
  ensures js_ix_rep(x) ==> js_num_eq(js_math_trunc(x), x)
function js_ix_compare(x: JSNumber, n: Int): Bool
  ensures result
  ensures js_ix_rep(x) && 0 <= n && n <= 4294967295 ==> js_num_lt(x, js_of_index(n)) == (js_to_index(x) < n) && js_num_leq(x, js_of_index(n)) == (js_to_index(x) <= n)
function js_ix_add(x: JSNumber, k: Int): Bool
  ensures result
  ensures js_ix_rep(x) && 0 <= k && js_to_index(x) + k <= 4294967295 ==> js_ix_rep(js_num_add(x, js_of_index(k))) && js_to_index(js_num_add(x, js_of_index(k))) == js_to_index(x) + k
function js_ix_sub(x: JSNumber, k: Int): Bool
  ensures result
  ensures js_ix_rep(x) && 0 <= k && k <= js_to_index(x) ==> js_ix_rep(js_num_sub(x, js_of_index(k))) && js_to_index(js_num_sub(x, js_of_index(k))) == js_to_index(x) - k
  ensures js_ix_rep(x) && js_to_index(x) < k && k <= 4294967295 ==> js_num_lt(js_num_sub(x, js_of_index(k)), js_num(js_bits64(0)))
`;

test('the facts of the file are those that are asked, and Node has each at the ends of the range', () => {
  const text = readFileSync(new URL('../../semantics/index.vpr', import.meta.url), 'utf8');
  assert.equal(text, FILE);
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
