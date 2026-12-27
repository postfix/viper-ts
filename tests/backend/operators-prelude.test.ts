// That Silicon gives each operation of semantics/bits.vpr the meaning that is assumed: what Node computes for each
// function on a few edge values, one fault of each, and no proof of false. That the text of the file equals Node on
// thousands of values is tests/unit/bits.test.ts. Few queries, so that the backend tests end in their time.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { RunnerRun } from '../../src/backend/runner.ts';
import { numberBits } from '../../src/values.ts';
import { FAULTS } from './fixtures/bit-faults.ts';
import { run } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };
const read = (name: string) => readFileSync(new URL(`../../semantics/${name}.vpr`, import.meta.url), 'utf8');
const bits = read('bits');
const prelude = `${read('number')}\n`;

const literal = (value: number) => `js_num(js_bits64(${numberBits(value)}))`;

// Both zeros, NaN, an infinity, the edges at 2^31, 2^32 and 2^53, and one value for each case of the exponent: below 1023,
// 1023 to 1074, 1075 to 1106, 1107 and above.
const VALUES = [0, -0, NaN, Infinity, 1, -1, -1.5, 2 ** 31 - 1, 2 ** 31, -(2 ** 31) - 1, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 1,
  2 ** 53 - 1, 2 ** 53, -(2 ** 53) - 2, (2 ** 52 + 1) * 2 ** 31, 2 ** 84];
const COUNTS = [0, 31, 32, -1];
// And pairs where both operands have several bits.
const MIXED: [number, number][] = [[0x55555555, 0x33333333], [-123456789, 987654321], [2 ** 32 + 5, 33], [-8, 1]];
const pairs: [number, number][] = [...VALUES.flatMap((a) => COUNTS.map((b): [number, number] => [a, b])), ...MIXED];

const NODE: Record<string, (a: number, b: number) => number> = {
  js_bit_and: (a, b) => a & b, js_bit_or: (a, b) => a | b, js_bit_xor: (a, b) => a ^ b,
  js_shift_left: (a, b) => a << b, js_shift_right: (a, b) => a >> b, js_shift_right_unsigned: (a, b) => a >>> b,
};
// No result of these operators is -0 or NaN, so == says that the value is exactly this one.
const CLAIMS = new Map<string, string[]>([
  ['js_bit_not', VALUES.map((a) => `js_bit_not(${literal(a)}) == ${literal(~a)}`)],
  ...Object.entries(NODE).map(([name, of]): [string, string[]] =>
    [name, pairs.map(([a, b]) => `${name}(${literal(a)}, ${literal(b)}) == ${literal(of(a, b))}`)]),
]);
// For all numbers, where the order of the operands of the bit-vector operation is all that differs.
const COMMUTE = ['js_bit_and', 'js_bit_or', 'js_bit_xor'];

function program(text: string, claims: string[], universal?: string): string {
  const ensures = claims.map((claim) => `  ensures ${claim}\n`).join('');
  const commute = universal
    ? `method commutes(a: JSNumber, b: JSNumber)\n  ensures ${universal}(a, b) == ${universal}(b, a)\n{\n}\n` : '';
  return `${prelude}${text}\n${commute}method claims()\n${ensures}{\n}\n`;
}

const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));

for (const [name, claims] of CLAIMS) {
  test(`Silicon proves what Node computes for ${name}`, LIMIT, async () => {
    const got = await run(folder, name, program(bits, claims, COMMUTE.includes(name) ? name : undefined));
    assert.equal(got.outcome, 'success', why(got));
    assert.ok(got.result!.checkedMembers.includes('claims'), why(got));
  });
}

test('Silicon does not prove false with the domains of bits.vpr', LIMIT, async () => {
  const got = await run(folder, 'bits_vacuity', `${prelude}${bits}\nmethod vacuity()\n  ensures false\n{\n}\n`);
  assert.equal(got.outcome, 'verification_failure', why(got));
  assert.equal(got.result!.errors.length, 1, why(got));
});

// The first fault of each function; all faults are seen in Node by tests/unit/bits.test.ts.
for (const [i, [fault, name, from, to]] of FAULTS.filter(([, name], at) => FAULTS.findIndex((one) => one[1] === name) === at).entries()) {
  test(`Silicon rejects a claim of ${name} when ${fault}`, LIMIT, async () => {
    assert.equal(bits.split(from).length, 2, from);
    const got = await run(folder, `fault${i}`, program(bits.replace(from, to), CLAIMS.get(name)!));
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
