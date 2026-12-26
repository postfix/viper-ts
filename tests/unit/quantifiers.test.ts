// The forms `forall(i, start, end, condition)` and `exists` in contract clauses: what is accepted, what is
// refused and what they lower to (doc/viper-ts-quantifiers-design.md, "Syntax").
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DIRECT } from '../../src/confine.ts';
import { checkClauses, namedConstants, parseClauses, type Clause, type TargetContract } from '../../src/frontend/contracts.ts';
import { capabilitiesOf, openCapabilities } from '../../src/frontend/capabilities.ts';
import { openProject } from '../../src/frontend/project.ts';
import type { Parameter } from '../../src/frontend/subset.ts';
import { resolvedExpression } from '../../src/evidence/contract.ts';
import { divisionsOf } from '../../src/analysis.ts';
import { rules } from '../../src/lower/lower.ts';
import { lowerControl } from './fixtures/controlled.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };

const PARAMETERS: Parameter[] = [
  { name: 'a', type: 'array', element: 'bigint' }, { name: 'b', type: 'array', element: 'bigint' },
  { name: 'c', type: 'array', element: 'bigint' }, { name: 'd', type: 'array', element: 'bigint' },
  { name: 'e', type: 'array', element: 'bigint' }, { name: 'f', type: 'array', element: 'number' },
  { name: 'n', type: 'number' }, { name: 'm', type: 'number', nullable: ['undefined'] },
  { name: 'x', type: 'bigint' }, { name: 'u', type: 'bigint', nullable: ['undefined'] },
  { name: 'flag', type: 'boolean' }, { name: 'p', type: 'boolean', nullable: ['undefined'] },
];

const span = { file: 'contracts.json', startUtf16: 0, endUtf16: 1, startByte: 0, endByte: 1 };

/** The messages of each clause as a `requires` (or `ensures`) of its own, without the clause ID. */
async function messages(clauses: string[], list: 'requires' | 'ensures' = 'requires', more: Parameter[] = []): Promise<string[][]> {
  const made = clauses.map((text): Clause => ({ id: `${list}[0]`, text, span }));
  const parsed = await parseClauses(made, DIRECT);
  return made.map((clause) => {
    const contract: TargetContract = {
      file: 'a.ts', symbol: 'f', requires: [], ensures: [], invariants: [],
      effects: ['a', 'b', 'c', 'd', 'e', 'f'].map((root) => ({ root, elements: true as const, mode: 'read' as const })),
    };
    contract[list] = [clause];
    const found = checkClauses(contract, { parameters: [...PARAMETERS, ...more], returnType: 'number' }, parsed);
    return found.rejections.map(({ message }) => message.replace(`${list}[0]: `, ''));
  });
}

async function accepted(clauses: string[], list?: 'requires' | 'ensures'): Promise<void> {
  const found = await messages(clauses, list);
  for (const [i, clause] of clauses.entries()) assert.deepEqual(found[i], [], clause);
}

async function refused(rows: [clause: string, message: string][], list?: 'requires' | 'ensures'): Promise<void> {
  const found = await messages(rows.map(([clause]) => clause), list);
  for (const [i, [clause, message]] of rows.entries()) assert.deepEqual(found[i], [message], clause);
}

test('both forms are accepted, with each form of a bound and of a use of the name', LIMIT, async () => {
  await accepted([
    'forall(i, 0, a.length, a[i] > 0n)',
    'exists(i, 0, a.length, a[i] === x)',
    'forall(i, -1, a.length - 1, i < 0 || a[i] > 0n)',
    'forall(i, n + 1, a.length + -1, a[(i)]! > 0n)',
    'forall(i, 0, n, i !== n - 1 && a[i] === b[i])',
    'forall(i, 0, a.length, forall(j, i + 1, a.length, a[i] <= a[j] || i >= j))',
    'exists(i, 0, a.length, exists(j, i, a.length - 1, a[i] < b[j]))',
    'n === 0 || forall(i, 0, n, a[i] > 0n) && exists(i, 0, n, a[i] > 1n)',
    'n > 0 ? forall(i, 0, n, a[i] > 0n) : (exists(i, 0, 1, a[i] === 0n))',
    'forall(i, 0, a.length, a[i] === a[0])',
    '(forall(i, 0, a.length, a[i] > 0n))',
  ]);
  await accepted([
    'forall(i, 0, a.length, a[i] === old(a[i]))',
    'forall(i, 0, result, old(a[i] > 0n) && a[i] > 0n)',
  ], 'ensures');
});

test('a plain name `exists` keeps its meaning, and a parameter of that name is no call', LIMIT, async () => {
  const found = await messages(['!exists || n > 0', 'exists', 'exists(i, 0, 1, a[i] > 0n)', 'forall(i, 0, 1, a[i] > 0n) && exists'],
    'requires', [{ name: 'exists', type: 'boolean' }]);
  assert.deepEqual(found, [[], [], ['exists is a form of a clause here and cannot also name a variable or a function'], []]);
});

const SHAPE = 'write forall(i, start, end, condition)';

test('the form has a name, two bounds and a condition', LIMIT, async () => {
  await refused([
    ['forall(0, a.length, i => a[i] > 0n)', `${SHAPE}; a clause has no function expression`],
    ['forall(i, 0, a.length)', SHAPE],
    ['forall(i, 0, a.length, a[i] > 0n, true)', SHAPE],
    ['forall?.(i, 0, a.length, a[i] > 0n)', SHAPE],
    ['forall<number>(i, 0, a.length, a[i] > 0n)', SHAPE],
    ['forall(i + 1, 0, a.length, true)', SHAPE],
    ['exists(i, 0, a.length)', 'write exists(i, start, end, condition)'],
    ['exists(0, a.length, i => a[i] > 0n)', 'write exists(i, start, end, condition); a clause has no function expression'],
    ['forall(i, 0, a.length, a[i])', 'a clause must be boolean'],
    ['forall(i, 0, a.length, a[i] > 0)', 'greater does not accept bigint and number'],
  ]);
});

test('the bound name is a new name', LIMIT, async () => {
  const taken = ['a', 'n', 'x', 'exists', 'result', 'old', 'forall', 'undefined', 'NaN', 'Infinity', 'Math', 'eval',
    'arguments', 'let', 'yield', 'static', 'await'];
  await refused(taken.map((name): [string, string] => [`forall(${name}, 0, a.length, a[${name}] > 0n)`, `${name} is already a name here`]));
  await refused([
    ['forall(\\u0078, 0, a.length, a[x] > 0n)', 'x is already a name here'],
    ['forall(i, 0, a.length, forall(i, 0, a.length, a[i] > 0n))', 'i is already a name here'],
  ]);
  await accepted(['forall(\\u0069, 0, a.length, a[i] > 0n)']);
  // Its bounds do not see it.
  await refused(['forall(i, 0, i, a[i] > 0n)', 'forall(i, i + 1, 2, a[i] > 0n)', 'exists(i, 0, a.length - i, a[i] > 0n)']
    .map((clause): [string, string] => [clause, 'i is not allowed here']));
});

const BOUND = 'a range bound must be a literal, a.length or a number variable, plus or minus a literal';

test('a range bound is an index term', LIMIT, async () => {
  const terms = ['1.5', 'x', 'm', '1 + n', 'n + x', 'n * 2', 'n - 1 - 1', 'n + 0.5', 'a[0]', '-n', 'Math.abs(n)',
    'flag', 'b.length + n', '"0"', 'true'];
  await refused([
    ...terms.map((end): [string, string] => [`forall(i, 0, ${end}, a[i] > 0n)`, BOUND]),
    ['forall(i, x, 1, a[i] > 0n)', BOUND],
    ['forall(i, 0, q, a[i] > 0n)', 'q is not allowed here'],
    ['forall(i, 0, result, a[i] > 0n)', 'result is not allowed here'],
    ['forall(i, 0, old(n), a[i] > 0n)', BOUND],
  ]);
});

const ONLY = 'i can only be an index, as in a[i], or be compared with an index';
const PLUS = (access: string) =>
  `${access} is not supported under a quantifier; compare two bound names, as in forall(i, ..., ..., forall(j, i + 1, ..., ...))`;

test('the bound name is an index or a side of a comparison with an index term', LIMIT, async () => {
  await refused([
    ['forall(i, 0, a.length, a[i] > 0n && f[i] === i)', ONLY],
    ['forall(i, 0, a.length, a[i] > 0n && i + 1 > 0)', ONLY],
    ['forall(i, 0, a.length, a[i] > 0n && i < f[0])', ONLY],
    ['forall(i, 0, a.length, a[i] > 0n && i < i)', ONLY],
    ['forall(i, 0, a.length, a[i] > 0n && i < x)', ONLY],
    ['forall(i, 0, a.length, a[i] > 0n && -i < 0)', ONLY],
    ['forall(i, 0, a.length, a[i + 1] > 0n)', PLUS('a[i + 1]')],
    ['forall(i, 1, a.length, a[i - 1] <= a[i])', PLUS('a[i - 1]')],
    ['forall(i, 0, a.length, a[i] > 0n && a[f[i]] > 0n)', PLUS('a[f[i]]')],
    ['forall(i, 0, a.length, i >= 0)', 'i reads no array'],
    ['forall(i, 0, a.length, forall(j, 0, i, a[j] > 0n))', 'i reads no array'],
    ['forall(i, 0, a.length, a[0] > 0n)', 'i reads no array'],
  ]);
});

test('a clause names at most 4 arrays under its bound names', LIMIT, async () => {
  await accepted(['forall(i, 0, 1, a[i] === b[i] && c[i] === d[i]) && forall(i, 0, 1, a[i] === d[i]) && e[0] > 0n']);
  await refused([
    ['forall(i, 0, 1, a[i] === b[i] && c[i] === d[i] && e[i] > 0n)', 'a clause can name at most 4 arrays under its bound names'],
    ['forall(i, 0, 1, a[i] === b[i] && c[i] === d[i]) && exists(j, 0, 1, e[j] > 0n)', 'a clause can name at most 4 arrays under its bound names'],
  ]);
});

const POSITION = 'forall and exists can stand only as a clause, a side of && or ||, or a branch of ? :';
const NESTED = 'a quantifier can hold only one more of the same kind, as its whole body';

test('a quantifier stands only where a clause reads as it is proved', LIMIT, async () => {
  const q = 'forall(i, 0, a.length, a[i] > 0n)';
  await refused([
    [`!${q}`, POSITION],
    [`${q} === true`, POSITION],
    [`true !== (x > 0n || ${q})`, POSITION],
    [`${q} ? true : false`, POSITION],
    [`!(flag && ${q})`, POSITION],
    [`u !== forall(i, 0, 1.5, true)`, POSITION],
  ]);
  await refused([[`old(${q})`, POSITION], [`old(a[0]) > 0n && old(x > 0n || ${q})`, POSITION]], 'ensures');
  await refused([
    ['forall(i, 0, a.length, exists(j, 0, a.length, a[i] === b[j]))', NESTED],
    ['exists(i, 0, a.length, forall(j, 0, a.length, a[i] === b[j]))', NESTED],
    ['forall(i, 0, a.length, a[i] > 0n && forall(j, 0, a.length, a[j] > 0n))', NESTED],
    ['forall(i, 0, 1, forall(j, 0, 1, forall(k, 0, 1, a[i] === a[j] && a[k] > 0n)))', NESTED],
  ]);
});

const UNDER_TAG = 'a division, a read of an element or a use of such a value as its base type, including a power, is not supported where a value can be null or undefined';

test('a check of a quantifier does not stand under the tag of a value', LIMIT, async () => {
  await refused([
    ['forall(i, 0, 1, a[i] === u)', UNDER_TAG],
    ['forall(i, 0, 1, a[i] > 0n && p !== (i < n))', UNDER_TAG],
    ['forall(i, 0, 1, a[i] > 0n && (n > i) !== p)', UNDER_TAG],
    ['forall(i, 0, 1, a[i] > 0n && p !== (true && !(i < n - 1)))', UNDER_TAG],
  ]);
});

test('a quantifier of the same kind in the whole body is one node with two names', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[], n: number): boolean { return true; }', [{
    symbol: 'f', effects: ['r a.[]'],
    requires: ['forall(i, 0, a.length, forall(j, i + 1, n, a[i] <= a[j]))', 'exists(k, 0, n - 1, a[k] > 0n)'],
    ensures: ['forall(i, 0, a.length, a[i] === old(a[i]))'],
  }]);
  assert.equal(resolvedExpression(fn!.requires[0]!.expression),
    '(forall (i@0 0000000000000000:number (array-length a:bigint[])) (j@1 (+ i@0:number 3ff0000000000000:number) n:number) '
    + '(<= (element a:bigint[] i@0:number):bigint (element a:bigint[] j@1:number):bigint))');
  assert.equal(resolvedExpression(fn!.requires[1]!.expression),
    '(exists (k@0 0000000000000000:number (- n:number 3ff0000000000000:number)) (> (element a:bigint[] k@0:number):bigint 0:bigint))');
  const at = fn!.ensures[0]!.expression;
  assert.ok(at.kind === 'quantifier' && at.body.kind === 'binary' && at.body.right.kind === 'element');
  assert.equal(at.body.right.state, 'entry');
});

test('a read at a bound name has no obligation of its own, and any other read and a division keep theirs', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[], x: bigint): boolean { return true; }', [{
    symbol: 'f', effects: ['r a.[]'], requires: ['forall(i, 0, a.length, a[i] / x > a[0])'],
  }]);
  assert.deepEqual(divisionsOf({ requires: fn!.requires, ensures: [], body: [] }).map(({ kind }) => kind), ['contract_division', 'contract_index']);
});

test('the names of a bound name are not looked up, and `forall` and `exists` only as callees', LIMIT, async () => {
  const clause: Clause = { id: 'requires[0]', text: 'forall(i, 0, a.length, a[i] > N) && exists', span };
  const parsed = await parseClauses([clause], DIRECT);
  const asked: string[][] = [];
  const found = await namedConstants({
    node: {} as never,
    constantsNamed: async (names) => { asked.push([...names].sort()); return new Map(); },
    valuesNamed: async (names) => [...names],
  }, { requires: [clause], ensures: [], invariants: [] }, parsed, []);
  assert.deepEqual(asked, [['N', 'a', 'exists', 'i', 'length']]);
  assert.deepEqual([...found.get(clause)!.keys()], ['forall()']);

  const nested: Clause = {
    id: 'requires[0]',
    text: 'forall(i, 0, a.length, forall(i, i + 1, a.length, a[i] > N) && forall(j, 0, a.length, a[j] > M))',
    span,
  };
  const nestedParsed = await parseClauses([nested], DIRECT);
  const nestedAsked: string[][] = [];
  await namedConstants({
    node: {} as never,
    constantsNamed: async (names) => { nestedAsked.push([...names].sort()); return new Map(); },
    valuesNamed: async (names) => [...names],
  }, { requires: [nested], ensures: [], invariants: [] }, nestedParsed, []);
  assert.deepEqual(nestedAsked, [['M', 'N', 'a', 'i', 'j', 'length']]);
});

/** The rejections of each clause as a `requires` of `f` of this file, with the names of the file looked up. */
async function inFile(source: string, clauses: string[]): Promise<string[][]> {
  const made = clauses.map((text): Clause => ({ id: 'requires[0]', text, span }));
  const parsed = await parseClauses(made, DIRECT);
  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-quantifiers-'));
  try {
    writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true,"target":"es2022","module":"es2022"},"files":["a.ts"]}');
    writeFileSync(join(dir, 'a.ts'), source);
    const project = await openProject({ projectFile: join(dir, 'tsconfig.json'), projectCompiler: 'skip', start: DIRECT });
    try {
      const target = await project.target('a.ts', 'f');
      const out: string[][] = [];
      for (const clause of made) {
        const contract: TargetContract = {
          file: 'a.ts', symbol: 'f', requires: [clause], ensures: [], invariants: [],
          effects: [{ root: 'a', elements: true, mode: 'read' }],
        };
        const moduleNames = await project.analyze(() => namedConstants(target, contract, parsed, []));
        const found = checkClauses(contract, { parameters: [PARAMETERS[0]!], returnType: 'number', moduleNames }, parsed);
        out.push(found.rejections.map(({ message }) => message.replace('requires[0]: ', '')));
      }
      return out;
    } finally {
      await project.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const TAKEN = (form: string) => `${form} is a form of a clause here and cannot also name a variable or a function`;

test('the names of the file: a constant can be a bound, and a form cannot also name what the file has', LIMIT, async () => {
  const source = `export const exists = true; export function forall(): void {}
    export function f(a: bigint[]): boolean { return true; }`;
  assert.deepEqual(await inFile(source, [
    'forall(k, 0, a.length, a[k] > 0n)',
    'exists(k, 0, a.length, a[k] > 0n)',
  ]), [[TAKEN('forall')], [TAKEN('exists')]]);
  // Used as a value, the constant is what it was, also while the gate is closed.
  assert.deepEqual(await inFile('export const exists = true; export function f(a: bigint[]): boolean { return true; }',
    ['exists', '!exists || a.length > 0']), [[], []]);
  // A local of another function is no name of the clause.
  const plain = `export const N = 3; export const HALF = 1.5; function g(): void { const forall = 1; const i = 2; }
    export function f(a: bigint[]): boolean { return true; }`;
  assert.deepEqual(await inFile(plain, [
    'forall(i, N - 4, a.length - N, i < 0 || a[i] > 0n)',
    'forall(k, 0, HALF, a[k] > 0n)',
    'forall(N, 0, 1, a[N] > 0n)',
  ]), [[], [BOUND], ['N is already a name here']]);
});

test('a minus stands before a constant with a whole value, once, in a bound and in a comparison', LIMIT, async () => {
  const source = `export const N = 3; export const M = -2; export const HALF = 1.5;
    export function f(a: bigint[]): boolean { return true; }`;
  assert.deepEqual(await inFile(source, [
    'forall(i, -N, a.length, i < 0 || a[i] > 0n)',
    'forall(i, -M, a.length - N, a[i] > 0n && i > -N && -M <= i)',
    'forall(i, - -N, a.length, a[i] > 0n)',
    'forall(i, -HALF, a.length, a[i] > 0n)',
  ]), [[], [], [BOUND], [BOUND]]);
});

test('a constant that a clause cannot use is refused in a range bound with its own message', LIMIT, async () => {
  const source = `export let K = 3; export function f(a: bigint[]): boolean { return true; }`;
  const [plain, ...rows] = await inFile(source, [
    'a.length > K',
    'forall(i, 0, K, a[i] > 0n)',
    'forall(i, K + 1, a.length, a[i] > 0n)',
    'forall(i, -K, a.length, a[i] > 0n)',
    'forall(i, 0, a.length - K, a[i] > 0n)',
  ]);
  assert.equal(plain!.length, 1);
  assert.match(plain![0]!, /^K is not /);
  for (const row of rows) assert.deepEqual(row, plain);
  // It does not block its name as a bound name.
  assert.deepEqual(await inFile(source, ['forall(K, 0, a.length, a[K] > 0n)']), [[]]);
});

const elementOf = (text: string) => `${text} is not supported under a quantifier; compare two bound names, as in `
  + 'forall(i, ..., ..., forall(j, i + 1, ..., ...))';

test('only the outermost access that is refused is quoted, on one line and not at any length', LIMIT, async () => {
  const nested = (depth: number) => `forall(i, 0, f.length, ${'f['.repeat(depth)}i + 1${']'.repeat(depth)} > 0)`;
  const [short, long, hidden] = await messages([nested(3), nested(150), 'forall(i, 0, a.length, a[i /* \u202E\u0007\n */ + 1] > 0n)']);
  assert.deepEqual(short, [elementOf('f[f[f[i + 1]]]')]);
  assert.deepEqual(long, [elementOf(`${'f['.repeat(150).slice(0, 80)}...`)]);
  assert.deepEqual(hidden, [elementOf('a[i /* \\u202e\\u0007 */ + 1]')]);
});

// The check of a receipt asks for the capability of the type that a rule works on; these rules work on no type.
test('the rules of both forms have no representation', () => {
  assert.deepEqual(['forall', 'exists'].map((id) => rules.find((rule) => rule.id === id)!.representation), [null, null]);
});

test('the capability of both forms is closed, and a target that uses one needs it', () => {
  for (const rule of ['forall', 'exists']) {
    assert.ok(capabilitiesOf([rule], ['bigint[]']).capabilities.includes('contract.quantifier'), rule);
  }
  assert.equal(openCapabilities().has('contract.quantifier'), false);
});

test('a loop invariant reads both forms, with a local as a bound', LIMIT, async () => {
  const source = `export function f(a: bigint[], n: number): number {
    let j = 0; while (j < n) { j = j + 1; } return j; }`;
  const [fn] = await lowerControl(source, [{
    symbol: 'f', effects: ['r a.[]'], invariants: [['forall(k, 0, j, a[k] > 0n) || exists(k, j, a.length, old(a[k]) === a[k])']],
  }]);
  const loop = fn!.body.find((one) => one.kind === 'loop')!;
  const clause = resolvedExpression(loop.invariants[0]!.expression);
  assert.ok(clause.startsWith('(|| (forall (k@0 0000000000000000:number j#'), clause);
  assert.ok(clause.includes('(exists (k@0 j#'), clause);
  await assert.rejects(lowerControl(source, [{ symbol: 'f', effects: ['r a.[]'], invariants: [['forall(j, 0, 1, a[j] > 0n)']] }]),
    /j is already a name here/);
});
