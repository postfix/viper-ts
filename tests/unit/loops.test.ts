// Which fields a loop touches, its heads and its writers, for each case of the definitions (M4 design "Loops").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionIr, Statement } from '../../src/lower/ir.ts';
import {  isElementLine, loopLines, type Loop } from '../../src/lower/loops.ts';
import { viperName } from '../../src/silver/emit.ts';
import { lowerControl, type Controlled } from './fixtures/controlled.ts';
import { HANG_MS } from './helpers/hang.ts';
import { counting } from './helpers/steps.ts';

const LIMIT = { timeout: 600_000 };
const CELL = 'interface Cell { value: bigint; other: bigint }\n';
const PUT = 'export function put(p: Cell, q: Cell): bigint { p.value = q.value; return 0n; }\n';
const PUT_CONTRACT: Controlled = { symbol: 'put', effects: ['w p.value', 'r q.value'] };

const loopsIn = (list: Statement[]): Loop[] => list.flatMap((s) =>
  s.kind === 'loop' ? [s, ...loopsIn(s.body)] : s.kind === 'if' ? loopsIn([...s.thenBody, ...s.elseBody]) : []);

function described(fn: FunctionIr, loop: Loop): string[] {
  return [...loopLines(fn, loop)].map((line) => {
    if (isElementLine(line) || line.kind === 'record-set' || line.kind === 'record-member' || line.kind === 'record-element-read') return line.kind;
    if (line.kind === 'domain') return `domain ${viperName(line.variable)}${line.field ? `.${line.field}` : ''}`;
    if (line.kind === 'reference') return `reference ${viperName(line.variable)}`;
    if (line.kind === 'distinct') return `distinct ${viperName(line.variable)} not ${line.others.map(viperName).join(' ')}`;
    const cell = `${viperName(line.variable)}.${line.field}`;
    if (line.kind === 'read') return `read ${cell}`;
    const unless = line.unless.map(viperName).join(' ');
    return `${line.kind} ${cell}${unless && ` unless ${unless}`}`;
  });
}

/** The lines of each loop of `f`, in source order. */
async function lines(parameters: string, body: string, contract: Partial<Controlled>, clauses = [['true']]): Promise<string[][]> {
  const source = `${CELL}${PUT}export function f(${parameters}): bigint { ${body} return 0n; }`;
  const fns = await lowerControl(source, [PUT_CONTRACT, { symbol: 'f', invariants: clauses, ...contract }]);
  const fn = fns.at(-1)!;
  return loopsIn(fn.body).map((loop) => described(fn, loop));
}

test('a field that the loop does not touch gets no line', LIMIT, async () => {
  assert.deepEqual(await lines('a: Cell, n: bigint', 'let i = a.value; while (i < n) { i = i + 1n; }', { effects: ['r a.value'] }),
    [[]]);
});

test('a read, a write, a new object, a callee and a clause touch a field', LIMIT, async () => {
  const effects = ['w a.value', 'r a.other', 'r b.value'];
  const parameters = 'a: Cell, b: Cell, p: boolean';
  const touched = async (body: string, clauses = [['true']]) =>
    (await lines(parameters, body, { effects }, clauses))[0]!.filter((line) => line.startsWith('permission'));
  const value = ['permission v0_a.value', 'permission v1_b.value unless v0_a'];
  assert.deepEqual(await touched('while (p) { const x = a.value; }'), value);
  assert.deepEqual(await touched('while (p) { a.value = 1n; }'), value);
  assert.deepEqual(await touched('while (p) { const c = { other: 1n }; }'), ['permission v0_a.other']);
  assert.deepEqual(await touched('while (a.other > 0n) { }'), ['permission v0_a.other']);
  assert.deepEqual(await touched('for (; p; a.value = 1n) { }'), value);
  assert.deepEqual(await touched('while (p) { put(a, b); }'), value);
  assert.deepEqual(await touched('while (p) { }', [['a.other === old(a.other)']]), ['permission v0_a.other']);
});

test('the heads are the roots in parameter order and then the variables in the order of their declaration', LIMIT, async () => {
  const [found] = await lines('a: Cell, b: Cell, c: Cell, p: boolean',
    'const d = a; const e = { other: 1n }; c = b; const g = c; while (p) { const x = a.value; }',
    { effects: ['r c.value', 'w a.value'] });
  assert.deepEqual(found, [
    'permission v0_a.value',
    'permission v2_c.value unless v0_a',
    // The copy of `c`, then the locals; `e` has no field `value`.
    'permission c2_c.value unless v0_a v1_b v2_c',
    'permission v4_d.value unless v0_a v1_b v2_c c2_c',
    'permission v6_g.value unless v0_a v1_b v2_c c2_c v4_d',
    'frame v0_a.value',
    'frame v2_c.value unless v0_a',
    // A variable is compared with the record parameters only: an earlier variable can be assigned by the loop.
    'frame c2_c.value unless v0_a v1_b v2_c',
    'frame v4_d.value unless v0_a v1_b v2_c',
    'frame v6_g.value unless v0_a v1_b v2_c',
  ]);
});

test('a frame names the writers that are in scope and not assigned, and no frame stands behind another writer', LIMIT, async () => {
  const effects = ['r a.value', 'w b.value'];
  const parameters = 'a: Cell, b: Cell, p: boolean';
  const frames = async (before: string, body: string) =>
    (await lines(parameters, `${before} while (p) { ${body} }`, { effects }))[0]!.filter((line) => line.startsWith('frame'));
  // A writer that is a root has no line of its own.
  assert.deepEqual(await frames('', 'b.value = 1n;'), ['frame v0_a.value unless v1_b']);
  assert.deepEqual(await frames('', 'put(b, a);'), ['frame v0_a.value unless v1_b']);
  // `put` only reads its second argument.
  assert.deepEqual(await frames('', 'put(a, b);'), ['frame v1_b.value unless v0_a']);
  assert.deepEqual(await frames('const c = b;', 'c.value = 1n;'),
    ['frame v0_a.value unless v3_c', 'frame v1_b.value unless v0_a v3_c']);
  // Declared inside the loop, or assigned by it.
  assert.deepEqual(await frames('', 'const c = b; c.value = 1n;'), []);
  assert.deepEqual(await frames('let c = b;', 'c.value = 1n; c = a;'), []);
  assert.deepEqual(await frames('let c = b;', 'c.value = 1n; if (p) { c = a; }'), []);
  // A variable that the loop assigns and does not write through has no line.
  assert.deepEqual(await frames('let c = b;', 'c = a;'), ['frame v0_a.value', 'frame v1_b.value unless v0_a']);
});

test('what an inner loop does counts for the outer one', LIMIT, async () => {
  const [outer, inner] = await lines('a: Cell, b: Cell, p: boolean',
    'const c = b; while (p) { let d = a; while (p) { put(c, a); d = b; } }', { effects: ['r a.value', 'w b.value'] },
    [['true'], ['true']]);
  assert.deepEqual(outer!.filter((line) => line.startsWith('frame')),
    ['frame v0_a.value unless v3_c', 'frame v1_b.value unless v0_a v3_c']);
  // `d` is a head of the inner loop only, which assigns it.
  assert.ok(inner!.includes('permission v4_d.value unless v0_a v1_b v3_c'));
  assert.ok(!outer!.some((line) => line.includes('v4_d')));
});

test('a field that only a clause of an inner loop names, or an inner loop assigns, is touched outside too', LIMIT, async () => {
  const [outer] = await lines('p: boolean',
    'const c = { value: 1n }; while (p) { while (p) { } }', {}, [['true'], ['c.value === 1n']]);
  assert.deepEqual(outer, ['permission v1_c.value', 'frame v1_c.value']);
  const [around] = await lines('p: boolean',
    'const c = { value: 1n }; while (p) { let d = c; while (p) { d = c; } }', {}, [['true'], ['true']]);
  assert.deepEqual(around, ['permission v1_c.value', 'frame v1_c.value']);
});

test('a variable that the loop assigns is touched in the fields of its type, and then has no frame', LIMIT, async () => {
  const [found] = await lines('p: boolean', 'let c = { value: 1n }; while (p) { c = { value: 2n }; }', {});
  assert.deepEqual(found, ['permission v1_c.value']);
});

test('a clause that reads a local or an assigned parameter gets the check of a read, once for each field', LIMIT, async () => {
  const [found] = await lines('a: Cell, b: Cell, p: boolean', 'b = a; const c = a; while (p) { }',
    { effects: ['r a.value'] }, [['c.value > 0n && c.value < 9n', 'b.value === a.value']]);
  assert.deepEqual(found!.filter((line) => line.startsWith('read')), ['read v3_c.value', 'read c1_b.value']);
});

test('an assigned variable without a modeled field gets a line that says that it is an object', LIMIT, async () => {
  const [found] = await lines('p: boolean', 'let c = { value: 1n }; const d = c; while (p) { c = d; }', {});
  assert.deepEqual(found, ['permission v1_c.value', 'permission v2_d.value unless v1_c', 'frame v2_d.value']);
  const source = `export function f(p: boolean): bigint {
    let c: { tag: bigint } = { tag: 1n }; while (p) { c = { tag: 2n }; } return 0n; }`;
  const fn = (await lowerControl(source, [{ symbol: 'f', invariants: [['true']] }])).at(-1)!;
  // The literal creates `tag`, so the field is modeled and no such line is needed.
  assert.deepEqual(described(fn, loopsIn(fn.body)[0]!), ['permission v1_c.tag']);
  const bare = (await lowerControl(`export function g(t: { tag: bigint }, p: boolean): bigint {
    let c = t; while (p) { c = t; } return 0n; }`, [{ symbol: 'g', invariants: [['true']] }])).at(-1)!;
  assert.deepEqual(described(bare, loopsIn(bare.body)[0]!), ['reference v2_c']);
});

const distinct = async (parameters: string, body: string, effects: string[] = []) =>
  (await lines(parameters, body, { effects }, [['true'], ['true']]))
    .map((loop) => loop.filter((line) => line.startsWith('distinct')));
const one = async (parameters: string, body: string) =>
  (await lines(parameters, body, {}, [['true']]))[0]!.filter((line) => line.startsWith('distinct'));

test('an assigned variable differs from the parameters and the variables that it can never be', LIMIT, async () => {
  const parameters = 'a: Cell, b: Cell, p: boolean';
  const locals = 'let d = { value: 1n }; let c = { value: 1n }; let e = { value: 1n };';
  // Passed on in a circle: after every round the three are three objects again.
  assert.deepEqual(await one(parameters, `${locals} while (p) { const t = d; d = c; c = e; e = t; }`),
    ['distinct v3_d not v0_a v1_b', 'distinct v4_c not v0_a v1_b v3_d', 'distinct v5_e not v0_a v1_b v3_d v4_c']);
  // `c` takes the object of `d`, and `d` gets a new one before the round ends.
  assert.deepEqual(await one(parameters, `${locals} while (p) { c = d; d = { value: 2n }; }`),
    ['distinct v3_d not v0_a v1_b v5_e', 'distinct v4_c not v0_a v1_b v3_d v5_e']);
  // Without a record parameter the variables still differ from each other.
  assert.deepEqual(await one('p: boolean', `${locals} while (p) { c = { value: 2n }; }`),
    ['distinct v2_c not v1_d v3_e']);
});

test('two variables that can be one object get no such line for each other', LIMIT, async () => {
  const locals = 'let d = { value: 1n }; let c = { value: 1n }; let e = { value: 1n };';
  for (const assigned of ['c = d;', 'if (p) { c = d; }', 'c = p ? d : c;', 'const t = d; c = t;',
    'for (let i = 0n; i < 1n; i = i + 1n) { c = d; }']) {
    const got = await lines('a: Cell, p: boolean', `${locals} while (p) { ${assigned} }`, {},
      assigned.startsWith('for') ? [['true'], ['true']] : [['true']]);
    assert.ok(got[0]!.includes('distinct v3_c not v0_a v4_e'), `${assigned} ${got[0]}`);
  }
  // Also when it is the next round that brings them together: after two rounds all three are the object of `d`.
  assert.deepEqual(await one('a: Cell, p: boolean', `${locals} while (p) { e = c; c = d; }`),
    ['distinct v3_c not v0_a', 'distinct v4_e not v0_a']);
});

test('an inner loop assigns for the outer one, and a hidden variable has the line too', LIMIT, async () => {
  assert.deepEqual(await distinct('a: Cell, p: boolean',
    'let c = { value: 1n }; let d = c; { const d = 1n; while (p) { while (p) { c = { value: d }; } } }'),
  [['distinct v2_c not v0_a'], ['distinct v2_c not v0_a']]);
  assert.deepEqual(await one('a: Cell, p: boolean',
    'let d = { value: 1n }; let c = d; { const c = 1n; while (p) { d = { value: c }; } }'), ['distinct v2_d not v0_a']);
});

test('a variable that can be a record parameter at the loop gets no line that says otherwise', LIMIT, async () => {
  const parameters = 'a: Cell, b: Cell, p: boolean';
  const start = 'let c = { value: 1n, other: 1n }; let d = { value: 1n, other: 1n };';
  // Parameters can be one object, so a variable that can be `b` can be `a`.
  for (const assigned of ['c = a;', 'c = b;', 'if (p) { c = a; }']) {
    assert.deepEqual(await one(parameters, `${start} while (p) { ${assigned} }`), ['distinct v3_c not v4_d'], assigned);
  }
  assert.deepEqual(await one(parameters, `${start} while (p) { c = p ? d : a; }`), []);
  // Given one before the loop, also through a loop before it.
  assert.deepEqual(await one(parameters, `${start} c = a; while (p) { d = c; }`), []);
  assert.deepEqual((await distinct(parameters, `${start} while (p) { c = a; } while (p) { d = c; }`))[1], []);
  // Given one only after the loop.
  assert.deepEqual(await one(parameters, `${start} while (p) { c = { value: 2n, other: 2n }; } c = a;`),
    ['distinct v3_c not v0_a v1_b v4_d']);
  // The copy of an assigned parameter starts as that parameter.
  assert.deepEqual(await one(parameters, `${start} while (p) { d = a; a = c; }`), []);
});

// A function with `aliases` variables that all hold the object of `c`, then `copies` times `d = c`, and a loop
// that assigns `c`. It is built by hand: the front end takes longer than the lines that are measured here.
function large(aliases: number, copies: number): { fn: FunctionIr; loop: Loop } {
  const record = (kind: 'parameter' | 'local', index: number) =>
    ({ kind, index, name: `v${index}`, type: 'record' as const, fields: ['value'] });
  const [a, c, d] = [record('parameter', 0), record('local', 1), record('local', 2)];
  const others = Array.from({ length: aliases }, (_, i) => record('local', 3 + i));
  const span = undefined as never;
  const assign = (variable: typeof c, value: typeof c): Statement =>
    ({ kind: 'assign', variable, value: { kind: 'variable', variable: value, span }, span } as unknown as Statement);
  const fresh: Statement = { kind: 'assign', variable: c, span,
    value: { kind: 'allocate', type: 'record', fields: [], span } } as unknown as Statement;
  const loop = { kind: 'loop', index: 0, form: 'while', test: [], body: [assign(c, d)], update: [], invariants: [],
    condition: { kind: 'literal', type: 'boolean', value: true, span }, scope: [c, d], span } as unknown as Loop;
  const body = [fresh, ...others.map((other) => assign(other, c)),
    ...Array.from({ length: copies }, () => assign(d, c)), loop];
  const fn = { parameters: [a], locals: [c, d, ...others], fields: [{ name: 'value', type: 'bigint' }],
    effects: [], callees: [], body } as unknown as FunctionIr;
  return { fn, loop };
}

test('the time of the lines grows with the size of a function, not with its square', { timeout: HANG_MS }, async (t) => {
  const loops = new URL('../../src/lower/loops.ts', import.meta.url);
  const { loaded, steps, close } = await counting<typeof import('../../src/lower/loops.ts')>(loops);
  t.after(close);
  const count = (aliases: number, copies: number) => {
    const { fn, loop } = large(aliases, copies);
    return steps(() => assert.equal([...loaded.loopLines(fn, loop)].filter((line) => line.kind === 'distinct').length, 1));
  };
  // Four times the size: a linear walk takes four times as many steps, a quadratic one sixteen times.
  const sizes: [[number, number], [number, number]][] = [[[10_000, 0], [40_000, 0]], [[200, 10_000], [200, 40_000]]];
  for (const [small, big] of sizes) {
    const [one, four] = [await count(...small), await count(...big)];
    assert.ok(one > small[0] + small[1] && four < 5 * one, `${big}: ${four} steps after ${one}`);
  }
});

test('a function with more than 256 record variables compares them with the parameters only', LIMIT, () => {
  for (const [aliases, others] of [[254, 'v0 v2'], [255, 'v0']] as const) {
    const { fn, loop } = large(aliases, 0);
    // Nothing but `c = new` in the loop: `c` is then not `d`, which the parameters alone do not say.
    fn.body.splice(1, fn.body.length - 2);
    loop.body.splice(0, 1, fn.body[0]!);
    const [line] = [...loopLines(fn, loop)].filter((found) => found.kind === 'distinct');
    assert.equal(line?.kind === 'distinct' && line.others.map((other) => other.name).join(' '), others, `${aliases}`);
  }
});

// Copying the pairs one by one at each `if` took minutes, and no time limit stops the lowering. The steps are
// counted as additions to sets and maps, which the load of the computer does not change.
test('the pairs of a function with many branches are not copied one by one', LIMIT, () => {
  const variables = 255;
  const branches = 400;
  const { fn, loop } = large(variables - 2, 0);
  const statement: Statement = { kind: 'if', condition: loop.condition, thenBody: [fn.body[1]!], elseBody: [], span: loop.span };
  loop.body.push(...Array.from({ length: branches }, () => statement));
  // The mocks of the test runner keep every call, which is too much memory here.
  const { add } = Set.prototype;
  const { set } = Map.prototype;
  let steps = 0;
  // A few for each variable and statement, far below one for each pair and branch (26 million).
  const most = 20 * (variables + branches);
  const counted = () => { if (++steps > most) throw new Error(`more than ${most} steps`); };
  Set.prototype.add = function (value) { counted(); return add.call(this, value); };
  Map.prototype.set = function (key, value) { counted(); return set.call(this, key, value); };
  try {
    assert.ok([...loopLines(fn, loop)].length > 0);
  } finally {
    Set.prototype.add = add;
    Map.prototype.set = set;
  }
});

test('a loop states the domain of each literal union that it assigns or writes', LIMIT, async () => {
  const [found] = await lines('c: { mode: "on" | "off" }, y: "on" | "off", z: "on" | "off", n: bigint',
    'let m: "on" | "off" = y; while (n > 0n) { c.mode = m; y = c.mode; m = y; const k: "on" = "on"; n = n - 1n; }', { effects: ['w c.mode'] });
  assert.deepEqual(found!.filter((line) => line.startsWith('domain')), ['domain c1_y', 'domain v4_m', 'domain v0_c.mode']);
});
