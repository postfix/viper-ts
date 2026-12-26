// Nullable types (doc/viper-ts-strings-design.md, "Tagged values"): a tag and a payload.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInput } from '../../src/evidence/input.ts';
import { candidates } from '../../src/evidence/witness.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { lowerControl } from './fixtures/controlled.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };

test('a nullable type is its base type with what it can be beside it, also through aliases', LIMIT, async (t) => {
  const source = `type N = number | null; type Mode = "on" | "off";
export function f(a: N | undefined, b: bigint | undefined, c: Mode | null, d: boolean | null): string | null {
  const m: N = a === undefined ? null : a;
  const n = m;
  if (n === null && b !== undefined && c === "on" && d === true) return "x";
  return null;
}`;
  const found = await checked(t, source);
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.parameters, [
    { name: 'a', type: 'number', nullable: ['null', 'undefined'] }, { name: 'b', type: 'bigint', nullable: ['undefined'] },
    { name: 'c', type: 'string', literals: ['006f00660066', '006f006e'], nullable: ['null'] },
    { name: 'd', type: 'boolean', nullable: ['null'] },
  ]);
  assert.deepEqual([found.returnType, found.returnNullable], ['string', ['null']]);
  assert.ok(['equal-tagged', 'not-equal-tagged', 'conditional-tagged', 'declare-tagged', 'return-tagged', 'wrap-tagged',
    'literal-null', 'literal-undefined'].every((rule) => found.rules.includes(rule)), found.rules.join());
});

const REFUSED: Record<string, string> = {
  'two base types': 'export function f(x: bigint | string): boolean { return true; }',
  'a record in a union': 'interface C { v: bigint }\nexport function f(c: C | null): boolean { return true; }',
  'null alone': 'export function f(x: null): boolean { return true; }',
  'a variable with null alone and no type': 'export function f(): boolean { let x = null; return true; }',
  'a nullable value in a literal': 'export function f(x: bigint | null): boolean { const c = { v: x }; return true; }',
};

for (const [name, source] of Object.entries(REFUSED)) {
  test(`nullable, refused: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, source);
    assert.notEqual(found.reasonCode, null, source);
  });
}

const SOURCE = `export function same(a: number | null, b: number | null): boolean { return a === b; }
export function lit(m: "on" | null): boolean { return m === null; }`;

test('a tagged variable is a tag and a payload, and equality compares both', LIMIT, async () => {
  const [same, lit] = await lower(SOURCE, [{ symbol: 'same' }, { symbol: 'lit' }]) as FunctionIr[];
  const first = emitProgram(same!).text;
  assert.ok(first.includes('(v0_a_t: Int, v0_a: JSNumber, v1_b_t: Int, v1_b: JSNumber)'), first);
  assert.ok(first.includes('requires (v0_a_t == 0 || v0_a_t == 1)'), first);
  assert.ok(first.includes('(v0_a_t == v1_b_t ? (v0_a_t != 0 ? true : js_num_eq(v0_a, v1_b)) : false)'), first);
  const third = emitProgram(lit!).text;
  assert.ok(third.includes('requires ((v0_m_t == 0 && v0_m == js_str_cat(js_str_one(js_unit(111)), js_str_one(js_unit(110)))) || v0_m_t == 1)'), third);
});

test('a candidate and an input hold null and undefined only where the type allows them', LIMIT, async () => {
  const [same] = await lower(SOURCE, [{ symbol: 'same' }]) as FunctionIr[];
  const found = new Set([...candidates(same!)].map(({ arguments: [a] }) => a!.type));
  assert.deepEqual([...found].sort(), ['null', 'number']);
  const parameters = [{ name: 'x', type: 'bigint' as const, nullable: ['undefined' as const] }];
  const input = (type: 'null' | 'undefined') => ({ arguments: [{ type }], objects: [] });
  assert.equal(checkInput(input('undefined'), parameters), null);
  assert.equal(checkInput(input('null'), parameters), 'needs a bigint for x');
});

const NARROWED = `export function f(x: bigint | null, b: boolean | null, s: string | null): bigint {
  let y = x;
  let n: bigint = 0n;
  if (x !== null && x > 0n) n = x + 1n;
  if (y !== null) y++;
  if (b) { n = y === null ? n : y; }
  return s !== null && s === "a" ? n : 0n;
}`;

test('a tagged value used as its base type is narrowed, only where JavaScript reads it', LIMIT, async (t) => {
  const found = await checked(t, NARROWED);
  assert.deepEqual(found.rejections, []);
  assert.ok(found.rules.includes('narrow'), found.rules.join());
  const [f] = await lower(NARROWED, [{ symbol: 'f', requires: [], ensures: ['result >= 0n'] }]) as FunctionIr[];
  const program = emitProgram(f!);
  assert.ok(program.members.includes('js_narrow_int') && program.members.includes('js_narrow_bool'), program.members.join());
  assert.ok(program.text.includes('function js_narrow_int(t: Int, v: Int): Int\n  requires t == 0'), program.text);
  assert.ok(program.text.includes(':= js_narrow_int(v0_x_t, v0_x)'), program.text);
  const narrowings = program.obligations.filter(({ kind }) => kind === 'narrowing');
  assert.equal(narrowings.length, 5, program.text);
  // Every narrowing of a bigint stands in the branch that reads it; `if (b)` is read in any case.
  assert.ok(!program.text.split('\n').some((line) => /^  t\d+ := js_narrow_int/.test(line)), program.text);
});

test('a narrowing in a clause is an obligation of the clause', LIMIT, async () => {
  const source = 'export function f(x: bigint | undefined): bigint | undefined { return x; }';
  const [f] = await lower(source, [{ symbol: 'f', requires: ['x !== undefined', 'x > 0n'], ensures: ['result === x'] }]) as FunctionIr[];
  const found = emitProgram(f!).obligations.filter(({ kind }) => kind === 'narrowing');
  assert.deepEqual(found.map(({ clauseId }) => clauseId), ['requires[1]']);
});

test('arguments, initial fields and update tokens have the rule of their representation', LIMIT, async (t) => {
  const source = `interface C { s: string; n: number; o: number | null }
export function g(s: string, x: number | null, n: number): number { return n; }
export function f(x: number | null, n: number, s: string): number {
  if (x === null) return n;
  const c: C = { s, n: x, o: n };
  let y = x;
  y += 1;
  return g(s, n, x) + c.n;
}`;
  const found = await checked(t, source);
  assert.deepEqual(found.rejections, []);
  for (const id of ['argument-string', 'argument-tagged', 'argument-number', 'initial-field-string', 'initial-field-tagged',
    'add-assign-number', 'narrow']) assert.ok(found.rules.includes(id), `${id} in ${found.rules.join()}`);
  assert.ok(!found.rules.includes('add-assign'), found.rules.join());
});

test('a conditional of only null and undefined is tagged at every depth', LIMIT, async () => {
  const [f] = await lowerControl('export function f(p: boolean, q: boolean): boolean | null | undefined { return p ? (q ? null : undefined) : null; }',
    [{ symbol: 'f', ensures: ['result === null || result === undefined'] }]) as FunctionIr[];
  const { text } = emitProgram(f!);
  // A payload of another type than that of the result would make the program ill-typed.
  assert.doesNotMatch(text, /: Int\n {2}var t\d+: Int\n/);
  assert.match(text, /var t0: Bool\n/);
  assert.match(text, /var t1: Bool\n/);
});

// A field that the function does not use may differ between the two sides of `? :`, as before strings.
for (const [left, right] of [['string', 'string | null'], ['string', 'string[] | string'], ['"a"', 'string'], ['bigint', 'bigint']]) {
  test(`records of two sides of ? : may differ in an unused field: ${left} and ${right}`, LIMIT, async (t) => {
    const found = await checked(t, `export function f(a: { v: bigint; n: ${left} }, b: { v: bigint; n: ${right} }, p: boolean): bigint { const c = p ? a : b; return c.v; }`);
    assert.equal(found.reasonCode, null, JSON.stringify(found.rejections));
  });
}

test('records of two sides of ? : agree in each field that is used', LIMIT, async (t) => {
  const found = await checked(t, 'export function f(a: { n: string }, b: { n: string | null }, p: boolean): boolean { const c = p ? a : b; return c.n === "a"; }');
  assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE', JSON.stringify(found.rejections));
});

test('a parameter or a local named undefined is a name as any other', LIMIT, async (t) => {
  for (const source of [
    'export function f(undefined: bigint): bigint { return undefined; }',
    'export function f(x: bigint): bigint { const undefined = x; return undefined + 1n; }',
    'export function f(x: bigint | null, p: boolean): boolean { if (p) { const undefined = 1n; return undefined > 0n; } return x === undefined; }',
  ]) {
    const found = await checked(t, source);
    assert.equal(found.reasonCode, null, `${source}: ${JSON.stringify(found.rejections)}`);
  }
  const [f] = await lowerControl('export function f(undefined: bigint): bigint { return undefined; }',
    [{ symbol: 'f', ensures: ['result === undefined'] }]) as FunctionIr[];
  assert.match(emitProgram(f!).text, /ensures \(r_result == v0_undefined\)/);
});

// Where a value changes its representation, the rule is that of the place that takes it. Each program has one
// such place, and lowerControl holds the recorded rules to the nodes of the lowered form.
const G = 'export function g(a: bigint | null): boolean { return true; }\n';
const G0 = 'export function g(a: bigint): boolean { return true; }\n';
const C = 'interface C { v: bigint | null; k: bigint }\n';
const PLACES: [name: string, source: string, effects?: string[]][] = [
  ['an argument that is wrapped', `${G}export function f(x: bigint): boolean { return g(x); }`],
  ['an argument that is narrowed', `${G0}export function f(x: bigint | null): boolean { return x === null ? true : g(x); }`],
  ['a result that is wrapped', 'export function f(x: bigint): bigint | null { return x; }'],
  ['a result that is narrowed', 'export function f(x: bigint | null): bigint { if (x === null) return 0n; return x; }'],
  ['a declaration that wraps', 'export function f(x: bigint): boolean { const y: bigint | null = x; return true; }'],
  ['a declaration that narrows', 'export function f(x: bigint | null): boolean { if (x !== null) { const y: bigint = x; } return true; }'],
  ['a declaration without a type', 'export function f(x: bigint | null): boolean { if (x !== null) { const y = x; } return true; }'],
  ['an assignment that wraps', 'export function f(x: bigint): boolean { let y: bigint | null = null; y = x; return true; }'],
  ['an assignment that narrows', 'export function f(x: bigint | null): boolean { let y: bigint = 0n; if (x !== null) y = x; return true; }'],
  ['a field that wraps', `${C}export function f(c: C): boolean { c.v = 1n; return true; }`, ['w c.v']],
  ['a field that narrows', `${C}export function f(c: C): boolean { if (c.v !== null) c.k = c.v; return true; }`, ['r c.v', 'w c.k']],
  ['a literal field that wraps', `${C}export function f(): boolean { const c: C = { v: 1n, k: 2n }; return true; }`],
  ['a literal field that narrows', 'export function f(x: bigint | null): boolean { if (x !== null) { const c: { k: bigint } = { k: x }; } return true; }'],
  ['a clause that compares both representations', 'export function f(x: bigint | null): bigint { return 1n; }'],
  ['a shorthand field', `${C}export function f(v: bigint): boolean { const k: bigint = 1n; const c: C = { v, k }; return true; }`],
];

for (const [name, source, effects = []] of PLACES) {
  test(`${name} records the rules of the lowered form`, LIMIT, async () => {
    const symbols = source.includes('function g') ? ['g', 'f'] : ['f'];
    await lowerControl(source, symbols.map((symbol) => ({
      symbol, effects: symbol === 'f' ? effects : [], ensures: name.startsWith('a clause') ? ['result === x || x === null || x === result'] : [],
    })));
  });
}
