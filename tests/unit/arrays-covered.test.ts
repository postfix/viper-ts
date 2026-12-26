// Every line of a proved method that Silicon can reject belongs to an obligation: an error at a line without one
// ends the target as a fault of the tool and not as `NOT_PROVED` (M6 design "Obligations").
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { emitProgram } from '../../src/silver/emit.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lowerControl, type Controlled } from './fixtures/controlled.ts';

const LIMIT = { timeout: 600_000 };

// The lines of the method of each function that no obligation covers.
async function uncovered(source: string | Record<string, string>, contracts: Controlled[]): Promise<string[]> {
  const found: string[] = [];
  for (const fn of await lowerControl(source, contracts)) {
    const { text, obligations } = emitProgram(fn);
    const method = text.slice(text.lastIndexOf('\nmethod m_') + 1);
    const lines = method.split('\n');
    const offset = text.slice(0, text.length - method.length).split('\n').length - 1;
    const covered = new Set(obligations.map(({ silverSpan }) => silverSpan.startLine));
    for (let i = 0; i < lines.length && lines[i] !== '}'; i++) {
      if (/^\s*(assert|ensures|invariant) /.test(lines[i]!) && !covered.has(offset + i + 1)) found.push(lines[i]!.trim());
    }
  }
  return found;
}

const long = ['a.length >= 1'];
const read = ['r a.[]'];
const write = ['w a.[]'];
const one = (body: string, effects: string[], invariants?: string[][]): [string, Controlled[]] => [
  `export function f(a: bigint[]): bigint { ${body} }`,
  [{ symbol: 'f', requires: long, effects, ensures: ['result === result'], ...(invariants && { invariants }) }],
];
const WRITER = 'export function w(x: bigint[]): bigint { x[0] = 1n; return 0n; }\n';

const CASES: Record<string, [string, Controlled[]]> = {
  literal: one('const c = [1n, 2n]; c[0] = a[0]!; return c[1]!;', read),
  emptyLiteral: one('const c: bigint[] = []; return 0n;', read),
  literalInLoop: one('for (let i = 0; i < 2; i++) { const d = [0n, 1n]; d[1] = 1n; } return a[0]!;', read, [['i >= 0']]),
  copyInLoop: one('const d = [0n]; for (let i = 0; i < 2; i++) { const c = d; c[0] = 1n; } return a[0]!;', read, [['i >= 0']]),
  assignedInLoop: one('let d = [0n]; for (let i = 0; i < 2; i++) { d = [2n]; } d[0] = 3n; return a[0]!;', read, [['i >= 0']]),
  counter: one('let s = 0n; for (let i = 0; i < a.length; i++) { s = s + a[i]!; } return s;', read, [['i >= 0']]),
  countdown: one('let i = a.length - 1; while (i >= 0) { a[i] = 0n; i -= 1; } return 0n;', write, [['i < a.length']]),
  noEffect: one('return 1n;', []),
  calleeWritesLiteral: [`${WRITER}export function f(a: bigint[]): bigint { const c = [0n]; w(c); return a[0]!; }`,
    [{ symbol: 'w', requires: ['x.length >= 1'], effects: ['w x.[]'] }, { symbol: 'f', requires: long, effects: write }]],
};

for (const [name, [source, contracts]] of Object.entries(CASES)) {
  test(`each line of ${name} has an obligation`, LIMIT, async () => {
    assert.deepEqual(await uncovered(source, contracts), []);
  });
}

// The array cases of the corpus, with their own contracts.
const corpus = new URL('../../corpus/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', corpus), 'utf8')) as
  { cases: { id: string; categories?: string[]; expected: { status: string } }[] };
interface Entry {
  file: string; symbol: string; requires?: string[]; ensures?: string[];
  effects?: { root: string; field?: string; elements?: true; mode: 'read' | 'write' }[];
  invariants?: { clauses: string[] }[];
}
const sources = (id: string) => {
  const folder = new URL(`cases/${id}/`, corpus);
  return Object.fromEntries(readdirSync(folder).filter((file) => file.endsWith('.ts'))
    .map((file) => [file, readFileSync(new URL(file, folder), 'utf8')]));
};
const arrays = manifest.cases.filter(({ id, categories, expected }) => categories?.includes('heap')
  && !['UNSUPPORTED', 'INPUT_ERROR'].includes(expected.status)
  && Object.values(sources(id)).some((text) => /(number|bigint|boolean|string)\[\]|readonly \[/.test(text)));

test('the array cases of the corpus are found', () => {
  assert.ok(arrays.length > 30, String(arrays.length));
});

for (const { id } of arrays) {
  test(`each line of the case ${id} has an obligation`, LIMIT, async () => {
    const { targets } = JSON.parse(readFileSync(new URL(`cases/${id}/contracts.json`, corpus), 'utf8')) as { targets: Entry[] };
    assert.deepEqual(await uncovered(sources(id), targets.map(({ effects = [], invariants, file, ...rest }) => ({
      ...rest, file,
      effects: effects.map(({ mode, root, field }) => `${mode === 'write' ? 'w' : 'r'} ${root}.${field ?? '[]'}`),
      ...(invariants && { invariants: invariants.map(({ clauses }) => clauses) }),
    }))), []);
  });
}

// Without it the frame line of the method fails after the loop, in a correct program (M6 design "Loops").
test('a loop says of each array variable that it assigns that it is a parameter array or new', LIMIT, async () => {
  const [fn] = await lowerControl('export function f(a: bigint[], b: bigint[]): bigint { let d = [0n]; for (let i = 0; i < 2; i++) { d = [2n]; } return 0n; }',
    [{ symbol: 'f', effects: ['r a.[]', 'r b.[]'], invariants: [['i >= 0']] }]);
  const { text, obligations } = emitProgram(fn!);
  const line = 'invariant (v2_d == v0_a || v2_d == v1_b || (forall k: Int :: {js_slot(v2_d, k)} 0 <= k && k < js_length(v2_d) ==> !(js_slot(v2_d, k) in js_locs_bigint)))';
  assert.ok(text.includes(`${line}\n`), text);
  const at = text.split('\n').findIndex((one) => one.trim() === line) + 1;
  assert.deepEqual(obligations.filter((one) => one.silverSpan.startLine === at).map((one) => one.kind), ['loop_frame_entry', 'loop_frame_kept']);
});

// Silicon reports the part of a conjunction that fails.
test('an error at a part of an asserted fact belongs to its translation_check', LIMIT, async () => {
  const [fn] = await lowerControl('export function f(a: bigint[], i: number): bigint { return a[i]!; }', [{ symbol: 'f', effects: ['r a.[]'] }]);
  const { text, obligations } = emitProgram(fn!);
  const found = obligations.find((one) => one.kind === 'translation_check')!;
  const line = text.split('\n')[found.silverSpan.startLine - 1]!;
  const column = line.indexOf('js_ix_compare') + 1;
  assert.ok(column > 1, line);
  const at = { line: found.silverSpan.startLine, column };
  const error = { kind: 'assert.failed', reason: 'assertion.false', member: 'm_f', message: '', start: at, end: { ...at, column: column + 5 } };
  const judged = judgeProof(obligations, { outcome: 'verification_failure', result: { errors: [error] } } as never);
  assert.deepEqual(judged.unmatched, []);
  assert.deepEqual(judged.obligations.filter((one) => one.state === 'REJECTED').map((one) => one.kind), ['translation_check']);
});
