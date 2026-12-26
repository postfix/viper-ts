// semantics/bits.vpr against Node (doc/viper-ts-operators-design.md, "Corpus and tests"): every operator on the
// edges and on random pairs, then the same claims with one fault.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { RunnerRun } from '../../src/backend/runner.ts';
import { numberBits } from '../../src/values.ts';
import { EDGES, randomNumbers } from './fixtures/bit-values.ts';
import { run } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };
const read = (name: string) => readFileSync(new URL(`../../semantics/${name}.vpr`, import.meta.url), 'utf8');
const bits = read('bits');
const prelude = `${read('number')}\n`;

const literal = (value: number) => `js_num(js_bits64(${numberBits(value)}))`;

const BINARY: Record<string, (a: number, b: number) => number> = {
  js_bit_and: (a, b) => a & b, js_bit_or: (a, b) => a | b, js_bit_xor: (a, b) => a ^ b,
  js_shift_left: (a, b) => a << b, js_shift_right: (a, b) => a >> b, js_shift_right_unsigned: (a, b) => a >>> b,
};
// Each edge with a few partners, which reach each case of the count, and pairs from a fixed seed.
const PARTNERS = [0, 1, 31, 32, -1, 2 ** 31, 0x55555555];
const random = randomNumbers(400, 20261226);
const pairs: [number, number][] = [
  ...EDGES.flatMap((a) => PARTNERS.map((b): [number, number] => [a, b])),
  ...EDGES.map((b): [number, number] => [-123456789, b]),
  ...Array.from({ length: 200 }, (_, i): [number, number] => [random[2 * i]!, random[2 * i + 1]!]),
];
// No result of these operators is -0 or NaN, so == says that the value is exactly this one.
const CLAIMS = new Map<string, string[]>([
  ['js_bit_not', [...EDGES, ...random].map((a) => `js_bit_not(${literal(a)}) == ${literal(~a)}`)],
  ...Object.entries(BINARY).map(([name, of]): [string, string[]] =>
    [name, pairs.map(([a, b]) => `${name}(${literal(a)}, ${literal(b)}) == ${literal(of(a, b))}`)]),
]);

// At most 100 claims for a method: one method with all of them overflows Java's stack.
function program(text: string, claims: string[]): string {
  let methods = '';
  for (let i = 0; i < claims.length; i += 100) {
    const ensures = claims.slice(i, i + 100).map((claim) => `  ensures ${claim}\n`).join('');
    methods += `method claims${i / 100}()\n${ensures}{\n}\n`;
  }
  return `${prelude}${text}\n${methods}`;
}

const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));

// One run of Silicon has at most this many claims: all claims of one operator did not end in 290 s on a loaded computer.
const PART = 100;

for (const [name, claims] of CLAIMS) {
  const parts = Math.ceil(claims.length / PART);
  for (let part = 0; part < parts; part++) {
    test(`Silicon proves what Node computes for ${name}, part ${part + 1} of ${parts}`, LIMIT, async () => {
      const got = await run(folder, `${name}_${part}`, program(bits, claims.slice(part * PART, (part + 1) * PART)));
      assert.equal(got.outcome, 'success', why(got));
      assert.ok(got.result!.checkedMembers.includes('claims0'), why(got));
    });
  }

  // The false twins of the first claims: each must be rejected, so each has its own method.
  test(`Silicon rejects the negation of a claim of ${name}`, LIMIT, async () => {
    const wrong = claims.slice(0, 12).map((claim, i) => `method wrong${i}()\n  ensures !(${claim})\n{\n}\n`);
    const got = await run(folder, `${name}_wrong`, `${prelude}${bits}\n${wrong.join('')}method vacuity()\n  ensures false\n{\n}\n`);
    assert.equal(got.outcome, 'verification_failure', why(got));
    assert.equal(got.result!.errors.length, wrong.length + 1, why(got));
  });
}

// What a fault is tried on, in one run. For two operands: a hundred claims that take each edge as the left operand with
// three of the partners, and each edge as the right operand. `~`: its edges and the first random values.
const sample = (name: string) => {
  const claims = CLAIMS.get(name)!;
  if (name === 'js_bit_not') return claims.slice(0, PART);
  const crossed = EDGES.length * PARTNERS.length;
  return [...Array.from({ length: PART }, (_, i) => claims[(i % EDGES.length) * PARTNERS.length + (i % PARTNERS.length)]!),
    ...claims.slice(crossed, crossed + EDGES.length)];
};

// The claims of one function, the text of bits.vpr that is changed, and its new text.
const FAULTS: [string, string, string, string][] = [
  ['AND is OR', 'js_bit_and', 'js_int32_and(a: JSInt32, b: JSInt32): JSInt32 interpretation "bvand"', 'js_int32_and(a: JSInt32, b: JSInt32): JSInt32 interpretation "bvor"'],
  ['OR is XOR', 'js_bit_or', 'js_int32_or(a: JSInt32, b: JSInt32): JSInt32 interpretation "bvor"', 'js_int32_or(a: JSInt32, b: JSInt32): JSInt32 interpretation "bvxor"'],
  ['XOR is OR', 'js_bit_xor', 'interpretation "bvxor"', 'interpretation "bvor"'],
  ['NOT is negation', 'js_bit_not', 'interpretation "bvnot"', 'interpretation "bvneg"'],
  ['<< is a right shift', 'js_shift_left', 'interpretation "bvshl"\n  function js_int32_ashr', 'interpretation "bvlshr"\n  function js_int32_ashr'],
  ['>> fills with zeros', 'js_shift_right', 'interpretation "bvashr"', 'interpretation "bvlshr"'],
  ['>>> keeps the sign', 'js_shift_right_unsigned', 'JSInt32 interpretation "bvlshr"', 'JSInt32 interpretation "bvashr"'],
  ['>>> read as signed', 'js_shift_right_unsigned', '"(_ to_fp_unsigned 11 53) RNE"', '"(_ to_fp 11 53) RNE"'],
  ['a result read as unsigned', 'js_bit_or', '"(_ to_fp 11 53) RNE"', '"(_ to_fp_unsigned 11 53) RNE"'],
  ['a count of 6 bits', 'js_shift_left', 'js_int32_shl(js_to_int32(a), js_int32_and(js_to_int32(b), js_bv32(31)))', 'js_int32_shl(js_to_int32(a), js_int32_and(js_to_int32(b), js_bv32(63)))'],
  ['the last exponent of the low bits left out', 'js_bit_not', 'js_bits64(1107)', 'js_bits64(1106)'],
  ['a negative number not negated', 'js_bit_not', 'js_int32_neg(js_int32_magnitude(b))', 'js_int32_magnitude(b)'],
  ['the leading 1 of the significand left out', 'js_bit_not', 'js_bits64(4503599627370496))) in', 'js_bits64(0))) in'],
];

for (const [i, [fault, name, from, to]] of FAULTS.entries()) {
  test(`Silicon rejects a claim when ${fault}`, LIMIT, async () => {
    assert.equal(bits.split(from).length, 2, from);
    const got = await run(folder, `fault${i}`, program(bits.replace(from, to), sample(name)));
    // A malformed program would give input_error, which does not count.
    assert.equal(got.outcome, 'verification_failure', why(got));
    assert.ok(got.result!.errors.every((error) => error.kind === 'postcondition.violated'), why(got));
  });
}

// The postconditions of js_num_rem are taken as given: where two of them contradicted each other, `false` would be
// provable after the call. One method for each shape of operands (trial M1 of the design).
const remainder = read('remainder');
const CALLS: [number, number][] = [[-6, 3], [5000, 2 ** 64 + 4096], [-0, 5], [7, 7], [-7, -7], [5, -Infinity], [NaN, 3], [5.5, 3], [-5.5, 2]];

test('Silicon does not prove false after a call of js_num_rem', LIMIT, async () => {
  const methods = CALLS.map(([a, b], i) =>
    `method call${i}() returns (r: JSNumber)\n  ensures false\n{\n  r := js_num_rem(${literal(a)}, ${literal(b)})\n}\n`).join('');
  const got = await run(folder, 'remainder_vacuity', `${prelude}${remainder}\n${methods}`);
  assert.equal(got.outcome, 'verification_failure', why(got));
  assert.equal(got.result!.errors.length, CALLS.length, why(got));
  assert.ok(got.result!.errors.every((error) => error.kind === 'postcondition.violated'), why(got));
});

// The exact value on integers has a body, so a fault in it can be seen alone: a fault in what an `ensures` line
// says of js_num_rem would contradict another line and prove every claim.
const SIGN = 'js_rem_negative(a) ? js_num_neg(r) : r';
for (const [name, text, outcome] of [
  ['the exact value of -7 % 3 has the sign of the dividend', remainder, 'success'],
  ['Silicon rejects that claim when the sign is left out', remainder.replace(SIGN, 'r'), 'verification_failure'],
] as const) {
  test(name, LIMIT, async () => {
    assert.equal(remainder.split(SIGN).length, 2);
    const method = `method sign()\n  ensures js_num_rem_integers(${literal(-7)}, ${literal(3)}) == ${literal(-1)}\n{\n}\n`;
    const got = await run(folder, `remainder_sign_${outcome}`, `${prelude}${text}\n${method}`);
    assert.equal(got.outcome, outcome, why(got));
    if (outcome === 'verification_failure') assert.deepEqual(got.result!.errors.map((error) => error.kind), ['postcondition.violated']);
  });
}
