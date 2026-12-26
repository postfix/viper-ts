// Copies of the functions of the corpus with loops and calls (M4 design "Corpus"), and what the backend tests
// need to prove several of their programs in one run of Silicon. The invariants here are those that pin the
// result of one input, which can be more than the corpus asks for.
import type { RunnerRun } from '../../../src/backend/runner.ts';
import type { FunctionIr } from '../../../src/lower/ir.ts';
import { emitProgram } from '../../../src/silver/emit.ts';
import { judgeProof, type Listed } from '../../../src/silver/obligations.ts';
import type { Controlled } from '../../unit/fixtures/controlled.ts';
import { run } from './together.ts';

export const CELL = 'interface Cell { value: bigint }\n';

export const COUNT = 'export function count(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }\n';
export const ADD = `export function add(a: Cell, n: bigint): bigint {
  let i = 0n;
  while (i < n) { a.value = a.value + 1n; i = i + 1n; }
  return a.value;
}
`;
export const BUMP = 'export function bump(a: Cell): bigint { a.value = a.value + 1n; return a.value; }\n';

export const COUNT_CONTRACT: Controlled =
  { symbol: 'count', requires: ['n >= 0n'], ensures: ['result === n'], invariants: [['i <= n']] };
export const ADD_CONTRACT: Controlled = {
  symbol: 'add', requires: ['n >= 0n'], effects: ['w a.value'],
  ensures: ['a.value === old(a.value) + n', 'result === a.value'], invariants: [['i <= n', 'a.value === old(a.value) + i']],
};
export const BUMP_CONTRACT: Controlled =
  { symbol: 'bump', effects: ['w a.value'], ensures: ['a.value === old(a.value) + 1n', 'result === a.value'] };

export type Value = bigint | boolean | number | { value: bigint };

export interface Case {
  id: string;
  /** The files; `f` stands in `a.ts`. */
  files: Record<string, string>;
  /** The targets that `f` needs, callees first. */
  callees: Controlled[];
  /** Of `f`, without the clauses of an input. */
  f: Controlled;
  /** The parameters of `f`, by name. */
  parameters: string[];
  inputs: Value[][];
}

const one = (id: string, source: string, callees: Controlled[], f: Omit<Controlled, 'symbol'>, parameters: string[],
  inputs: Value[][]): Case => ({ id, files: { 'a.ts': source }, callees, f: { symbol: 'f', ...f }, parameters, inputs });

const cell = (value: bigint) => ({ value });
// Two records as two objects, and as one.
const pairs = (x: bigint, y: bigint, ...rest: Value[]): Value[][] => {
  const same = cell(x);
  return [[cell(x), cell(y), ...rest], [same, same, ...rest]];
};

export const CASES: Case[] = [
  one('true-loop-while', `export function f(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }`,
    [], { invariants: [['i <= n']] }, ['n'], [[0n], [3n]]),
  one('true-loop-for', `export function f(n: bigint): bigint {
    let s = 0n; for (let i = 0n; i < n; i = i + 1n) { s = s + i; } return s; }`,
  [], { invariants: [['i <= n', 's * 2n === i * (i - 1n)']] }, ['n'], [[0n], [4n]]),
  one('true-loop-no-iteration', `export function f(n: bigint): bigint { let i = 5n; while (i < n) { i = i + 1n; } return i; }`,
    [], { invariants: [['i === 5n']] }, ['n'], [[0n], [5n]]),
  one('true-loop-nested', `export function f(n: bigint, m: bigint): bigint {
    let c = 0n;
    for (let i = 0n; i < n; i = i + 1n) { for (let j = 0n; j < m; j = j + 1n) { c = c + 1n; } }
    return c; }`,
  [], { invariants: [['i <= n', 'c === i * m'], ['j <= m', 'c === i * m + j']] }, ['n', 'm'], [[0n, 2n], [2n, 3n]]),
  one('true-loop-parameter', `export function f(n: bigint): bigint { while (n > 0n) { n = n - 1n; } return n; }`,
    [], { invariants: [['n >= 0n']] }, ['n'], [[0n], [2n]]),
  {
    ...one('true-loop-field', `${CELL}${ADD.replace('add', 'f')}`, [], {
      effects: ['w a.value'], invariants: ADD_CONTRACT.invariants,
    }, ['a', 'n'], [[cell(5n), 0n], [cell(5n), 2n]]),
  },
  one('true-loop-frame', `${CELL}export function f(a: Cell, b: Cell, n: bigint): bigint {
    let i = 0n; while (i < n) { a.value = i; i = i + 1n; } return b.value; }`,
  [], {
    effects: ['w a.value', 'r b.value'],
    invariants: [['i >= 0n', 'i <= n', 'i === 0n ? a.value === old(a.value) : a.value === i - 1n',
      'a !== b ? b.value === old(b.value) : i !== 0n || b.value === old(b.value)']],
  }, ['a', 'b', 'n'], [...pairs(1n, 7n, 0n), ...pairs(1n, 7n, 2n)]),
  one('true-loop-fresh', `${CELL}export function f(a: Cell, n: bigint): bigint {
    let c: Cell = { value: 0n }; let i = 0n; while (i < n) { c = { value: i * i }; i = i + 1n; } return c.value; }`,
  [], { invariants: [['i >= 0n', 'i <= n', 'c !== a', 'i === 0n ? c.value === 0n : c.value === (i - 1n) * (i - 1n)']] }, ['a', 'n'],
  [[cell(1n), 0n], [cell(1n), 3n]]),
  one('true-loop-number', `export function f(n: number): number { let i = 0; while (i < n) { i = i + 1; } return i; }`,
    [], { invariants: [['i === 0 || i === 1 || i === 2 || i === 3', 'i === 0 || i - 1 < n', 'i !== 0 || 1 / i > 0']] }, ['n'], [[0], [2.5]]),
  one('true-loop-call-condition', `${CELL}${BUMP}export function f(a: Cell): bigint {
    while (bump(a) < 3n) { } return a.value; }`,
  [BUMP_CONTRACT], { effects: ['w a.value'], invariants: [['a.value < 3n']] }, ['a'], [[cell(0n)], [cell(2n)]]),
  one('true-call-alias', `${CELL}${ADD}export function f(a: Cell, b: Cell): bigint { add(a, 2n); return add(b, 3n); }`,
    [ADD_CONTRACT], { effects: ['w a.value', 'w b.value'] }, ['a', 'b'], pairs(1n, 10n)),
  one('true-call-order', `${CELL}${BUMP}export function f(a: Cell): bigint { return a.value - bump(a); }`,
    [BUMP_CONTRACT], { effects: ['w a.value'] }, ['a'], [[cell(4n)]]),
  one('true-call-skipped', `${CELL}${BUMP}export function f(a: Cell, p: boolean): bigint {
    if (p && bump(a) > 0n) { return 1n; } return 0n; }`,
  [BUMP_CONTRACT], { effects: ['w a.value'] }, ['a', 'p'], [[cell(0n), true], [cell(0n), false]]),
  one('true-call-chain', `export function h(x: bigint): bigint { return x + 1n; }
    export function g(x: bigint): bigint { return h(x) + 1n; }
    export function f(x: bigint): bigint { return g(x) + 1n; }`,
  [{ symbol: 'h', ensures: ['result === x + 1n'] }, { symbol: 'g', ensures: ['result === x + 2n'] }], {},
  ['x'], [[2n]]),
  one('true-call-fresh', `${CELL}${BUMP}export function f(): bigint { const c: Cell = { value: 1n }; bump(c); return c.value; }`,
    [BUMP_CONTRACT], {}, [], [[]]),
  {
    id: 'true-call-import',
    files: {
      'a.ts': "import { tally } from './b.js';\nexport function f(n: bigint): bigint { return tally(n); }",
      'b.ts': "export { count as tally } from './c.js';",
      'c.ts': COUNT,
    },
    callees: [{ ...COUNT_CONTRACT, file: 'c.ts' }],
    f: { symbol: 'f', requires: [], bound: { tally: 'c.ts:count' } },
    parameters: ['n'],
    inputs: [[0n], [3n]],
  },
  one('true-call-number', `export function g(x: number): number { return x; }
    export function f(x: number): number { return g(x); }`,
  [{ symbol: 'g', requires: ['x === x'], ensures: ['result === x'] }], {}, ['x'], [[2.5]]),
  one('true-call-flag', `export function pick(p: boolean): bigint { return p ? 1n : 2n; }
    export function f(p: boolean): bigint { return pick(p); }`,
  [{ symbol: 'pick', ensures: ['result === (p ? 1n : 2n)'] }], {}, ['p'], [[true], [false]]),
  // A callee with a boolean result, for the rule call-boolean.
  one('call-boolean-result', `export function g(p: boolean): boolean { return !p; }
    export function f(p: boolean): boolean { return g(p); }`,
  [{ symbol: 'g', ensures: ['result === !p'] }], {}, ['p'], [[true], [false]]),
  // A record without a modeled field, which a loop assigns and a callee takes.
  one('record-without-fields', `export function kept(t: { tag: bigint }): bigint { return 1n; }
    export function f(n: bigint): bigint {
      let c: { tag: bigint } = { tag: 1n }; let i = 0n; while (i < n) { c = { tag: i }; i = i + 1n; } return kept(c); }`,
  [{ symbol: 'kept', ensures: ['result === 1n'] }], { invariants: [['i <= n']] }, ['n'], [[2n]]),
  // A variable that an inner loop alone assigns, and a field that only an inner invariant names.
  one('inner-only', `${CELL}export function f(n: bigint): bigint {
    const c: Cell = { value: 5n }; let i = 0n;
    while (i < n) { let j = 0n; while (j < 1n) { j = j + 1n; } i = i + 1n; }
    return c.value; }`,
  [], { invariants: [['i <= n'], ['j <= 1n', 'c.value === 5n']] }, ['n'], [[2n]]),
  // A record whose name an inner block hides keeps its permission, when the loop moves an alias of it away: a
  // local, and a parameter that is assigned.
  one('record-hidden-local', `${CELL}export function f(n: bigint): bigint {
    const c: Cell = { value: 7n }; let d: Cell = c; let k = 0n;
    { const c = 0n; let i = c; while (i < n) { d = { value: i }; i = i + 1n; } k = i; }
    return c.value + k; }`,
  [], { invariants: [['i <= n']] }, ['n'], [[2n]]),
  one('record-hidden-parameter', `${CELL}export function f(a: Cell, n: bigint): bigint {
    a = { value: 7n }; let d: Cell = a; let k = 0n;
    { const a = 0n; let i = a; while (i < n) { d = { value: i }; i = i + 1n; } k = i; }
    return a.value + k; }`,
  [], { invariants: [['i <= n']] }, ['a', 'n'], [[{ value: 1n }, 2n]]),
];

export interface Program { text: string; obligations: Listed[] }

/** The program of `fn` with its method renamed to `name`, so that programs can share one run. */
export function programOf(fn: FunctionIr, name: string): Program {
  return emitProgram({ ...fn, name });
}

/**
 * The programs in as few runs as their fields allow: those with the same text in front of their methods share
 * one, and a callee with one header stands there once. Obligations stand only in the last method of a program,
 * so their positions move by lines only. For each program, the obligations that Silicon rejected.
 */
export async function proveAll(folder: string, name: string, programs: Program[]): Promise<string[][]> {
  interface Group { prefix: string; headers: Map<string, string>; bodies: { index: number; text: string; from: number }[] }
  const groups: Group[] = [];
  for (const [index, { text }] of programs.entries()) {
    const at = text.search(/^method /m);
    const methods = text.slice(at).split(/^(?=method )/m);
    const body = methods.pop()!;
    const named = methods.map((method) => [method.slice(0, method.indexOf('(')), method] as const);
    let group = groups.find((g) => g.prefix === text.slice(0, at) && named.every(([n, m]) => (g.headers.get(n) ?? m) === m));
    if (!group) groups.push(group = { prefix: text.slice(0, at), headers: new Map(), bodies: [] });
    for (const [n, m] of named) group.headers.set(n, m);
    group.bodies.push({ index, text: body, from: text.length - body.length });
  }
  const lines = (text: string) => text.split('\n').length - 1;
  const rejected: string[][] = programs.map(() => []);
  for (const [g, { prefix, headers, bodies }] of groups.entries()) {
    let text = prefix + [...headers.values()].join('');
    const moved = bodies.map(({ index, text: body, from }) => {
      const shift = lines(text) - lines(programs[index]!.text.slice(0, from));
      text += body;
      return programs[index]!.obligations.map((o) => ({
        ...o, silverSpan: { ...o.silverSpan, startLine: o.silverSpan.startLine + shift, endLine: o.silverSpan.endLine + shift },
      }));
    });
    const got: RunnerRun = await run(folder, `${name}_${g}`, text);
    const why = () => `${got.log}${JSON.stringify(got.result?.errors.slice(0, 5))}\n${text}`;
    if (got.outcome !== 'success' && got.outcome !== 'verification_failure') throw new Error(why());
    const judged = judgeProof(moved.flat(), got);
    if (judged.unmatched.length > 0) throw new Error(`errors without an obligation: ${JSON.stringify(judged.unmatched)}\n${why()}`);
    let next = 0;
    for (const [i, { index }] of bodies.entries()) {
      for (const _ of moved[i]!) {
        const o = judged.obligations[next++]!;
        if (o.state === 'REJECTED') rejected[index]!.push(`${o.kind} ${o.clauseId ?? o.callee?.id ?? '-'}`);
      }
    }
  }
  return rejected;
}
