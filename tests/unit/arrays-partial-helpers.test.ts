// A helper with a precondition can stand in a clause only where the program can state the check that it holds.
// Under the tag of a value, and in a tagged `? :`, it cannot: a path never calls the helper, and the clause
// would hold on it without the check. Every such helper of semantics/*.vpr has an entry here.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { emitProgram } from '../../src/silver/emit.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };

const SOURCE = `export function f(a: bigint[], b: boolean[], c: number[], d: string[], n: bigint | undefined,
  p: boolean | undefined, q: number | undefined, s: string | undefined, x: bigint, y: bigint): boolean { return true; }`;
const EFFECTS = ['r a.[]', 'r b.[]', 'r c.[]', 'r d.[]'];
type Base = 'bigint' | 'boolean' | 'number' | 'string';
// The name of a value that can be undefined, and how a value of the base type becomes a condition.
const BASES: Record<Base, [string, (e: string) => string]> = {
  bigint: ['n', (e) => `${e} > 0n`], boolean: ['p', (e) => e],
  number: ['q', (e) => `${e} > 0`], string: ['s', (e) => `${e}.length > 0`],
};
// For each helper an expression that calls it.
const CALLS: Record<string, [Base, string]> = {
  js_bigint_div: ['bigint', '(x / y)'],
  js_bigint_mod: ['bigint', '(x % y)'],
  js_bigint_pow: ['bigint', '(x ** y)'],
  js_ix_get_bigint: ['bigint', 'a[0]'],
  js_ix_get_boolean: ['boolean', 'b[0]'],
  js_ix_get_number: ['number', 'c[0]'],
  js_ix_get_string: ['string', 'd[0]'],
  js_narrow_int: ['bigint', '(n + 1n)'],
  js_narrow_bool: ['boolean', '(!p)'],
  js_narrow_number: ['number', '(q + 1)'],
  js_narrow_string: ['string', '(s + "x")'],
};

const clause = (text: string) => lower(SOURCE, [{ symbol: 'f', effects: EFFECTS, ensures: [text] }]);

test('the table names every helper that has a precondition', () => {
  const directory = new URL('../../semantics/', import.meta.url);
  const partial = readdirSync(directory).filter((name) => name.endsWith('.vpr')).flatMap((name) =>
    [...readFileSync(new URL(name, directory), 'utf8').matchAll(/^function (\w+)\(.*\n {2}requires /gm)].map((found) => found[1]!));
  // js_bigint_two_to has a precondition, but only js_bigint_shl calls it after checking its branch.
  // Quantifier range emission and tagged-context refusal are exercised in the quantifier tests.
  assert.ok(partial.includes('js_ix_bound'));
  // The record-array field-read helper is checked by the record-array evidence and backend tests.
  assert.ok(partial.includes('js_record_readable'));
  // The tagged slot helper is checked separately because a direct tagged read binds the checked slot once.
  assert.ok(partial.includes('js_ix_slot_checked'));
  const separate = new Set(['js_bigint_two_to', 'js_ix_bound', 'js_ix_slot_checked', 'js_record_readable']);
  assert.deepEqual(Object.keys(CALLS).sort(), partial.filter((name) => !separate.has(name)).sort());
});

test('a clause calls each helper where no tag stands over it', LIMIT, async () => {
  for (const [helper, [base, call]] of Object.entries(CALLS)) {
    const [fn] = await clause(BASES[base][1](call));
    const { text } = emitProgram(fn!);
    assert.match(text.slice(text.indexOf('method m_f(')), new RegExp(`${helper}\\(`), helper);
  }
});

// One test for each helper: each clause starts the compiler.
for (const [helper, [base, call]] of Object.entries(CALLS)) {
  test(`a clause with ${helper} under a tag is refused, in both orders and nested`, LIMIT, async () => {
    const [other, condition] = BASES[base];
    for (const text of [
      `${other} === ${call}`, `${call} === ${other}`, `${other} !== ${call}`, `${call} !== ${other}`,
      `(x > 0n ? ${call} : ${other}) === ${other}`, `(x > 0n ? ${other} : ${call}) === ${other}`,
      `((${condition(call)}) ? n : undefined) === n`,
      `${other} === (x > 0n ? (y > 0n ? ${call} : ${other}) : ${other})`,
      `x > 0n || !(${other} === ${call})`,
    ]) {
      await assert.rejects(clause(text), /a division, a read of an element or a use of such a value/, `${helper}: ${text}`);
    }
  });
}

test('a direct tagged element binds its bounds check, but one inside a tagged conditional is refused', LIMIT, async () => {
  const source = 'export function f(a: (bigint | null)[], n: bigint | undefined): boolean { return true; }';
  const checked = (text: string) => lower(source,
    [{ symbol: 'f', effects: ['r a.[]'], ensures: [text] }], { taggedArrays: true });
  const [fn] = await checked('a[0] === null');
  const { text } = emitProgram(fn!);
  const method = text.slice(text.indexOf('method m_f('));
  assert.equal([...method.matchAll(/js_ix_slot_checked\(/g)].length, 1);
  await assert.rejects(checked('((a[0] === null) ? n : undefined) === n'), /a division, a read of an element/);
});
