// One fault in the emitted text of a program with loops or calls. The correct program must have the right
// result and the changed one the wrong result, which shows that the program detects the fault (M4 design
// "Backend tests").
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { RunnerRun } from '../../src/backend/runner.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { textProblem } from '../../src/silver/text.ts';
import { lowerControl, type Controlled } from '../unit/fixtures/controlled.ts';
import { BUMP, BUMP_CONTRACT, CELL } from './fixtures/control.ts';
import { run } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

type Source = string | Record<string, string>;
const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));

async function emitted(source: Source, contracts: Controlled[]) {
  const fn = (await lowerControl(source, contracts)).at(-1)!;
  return { fn, ...emitProgram(fn) };
}

let files = 0;
/** The kinds and clauses that Silicon rejects; none when it proves the program. */
async function prove(text: string, obligations: Parameters<typeof judgeProof>[0]): Promise<string[]> {
  const got = await run(folder, `control${files++}`, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', why(got) + text);
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], text);
  const rejected = judged.obligations.filter((o) => o.state === 'REJECTED')
    .map((o) => `${o.kind} ${o.clauseId ?? o.callee?.id ?? '-'}`);
  assert.equal(got.outcome === 'success', rejected.length === 0, why(got) + text);
  return rejected;
}

// The changed text is run by itself: its positions can have moved.
async function outcome(text: string): Promise<RunnerRun> {
  const got = await run(folder, `changed${files++}`, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', why(got) + text);
  return got;
}

function replace(text: string, from: string | RegExp, to: string): string {
  const changed = text.replace(from, to);
  assert.notEqual(changed, text, `${from} is not in\n${text}`);
  return changed;
}

/** The claim is false: Silicon rejects the program, and proves it with the fault. */
function fault(
  name: string, source: Source, contracts: Controlled[], change: (text: string) => string, rejected: string[],
  found: { text?: RegExp } = {},
): void {
  test(name, LIMIT, async () => {
    const { fn, text, obligations } = await emitted(source, contracts);
    assert.equal(textProblem(text, fn), undefined);
    assert.deepEqual(await prove(text, obligations), rejected, text);
    const faulty = change(text);
    if (found.text) assert.match(textProblem(faulty, fn) ?? 'no problem', found.text, faulty);
    const got = await outcome(faulty);
    assert.equal(got.outcome, 'success', why(got) + faulty);
  });
}

const UP = 'export function f(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }';
// It returns n, which is greater than 0.
const UP_FALSE: Controlled = { symbol: 'f', requires: ['n > 0n'], ensures: ['result === 0n'], invariants: [['i === 0n']] };

fault('the exit of a loop without its ! proves a false claim', UP, [UP_FALSE],
  (text) => replace(text, 'if (!t0) {', 'if (t0) {'), ['invariant_kept invariants[0].clauses[0]'],
  { text: /exit at a wrong place/ });

// The invariant holds after every round, so the loop without its exit never ends and proves everything.
fault('a loop without its exit proves a false claim',
  'export function f(n: bigint): bigint { let i = 0n; let k = 0n; while (i < n) { i = i + 1n; } return k; }',
  [{ symbol: 'f', ensures: ['result === 1n'], invariants: [['k === 0n']] }],
  (text) => replace(text, /    if \(!t0\) \{\n      goto l_exit0\n    \}\n/, ''), ['postcondition ensures[0]'],
  { text: /loop 0 has 0 exits/ });

fault('the update of a for left out proves a false claim',
  'export function f(n: bigint): bigint { let k = 0n; for (let i = 0n; i < n; i = i + 1n) { } return k; }',
  [{ symbol: 'f', requires: ['n > 0n'], ensures: ['result === 1n'], invariants: [['i === 0n', 'k === 0n']] }],
  (text) => replace(text, /    v\d_i := t\d\n/, ''), ['invariant_kept invariants[0].clauses[0]'],
  { text: /v\d_i is assigned 1 times and not 2/ });

// The callee writes a.value and restores it, and the caller may only read it.
const TOUCH = `${CELL}export function touch(p: Cell): bigint { const t = p.value; p.value = 0n; p.value = t; return 0n; }
export function f(a: Cell): bigint { return touch(a); }`;
fault('a call without the check of an effect proves a caller that breaks its effects', TOUCH,
  [{ symbol: 'touch', effects: ['w p.value'], ensures: ['p.value === old(p.value)'] },
    { symbol: 'f', effects: ['r a.value'], ensures: ['a.value === old(a.value)'] }],
  (text) => replace(text, /  assert \(v0_a != v0_a\)\n|  assert \(\(v0_a != v0_a\)\)\n/, ''), ['call_effect effects[0]']);

// The callee writes p.value and reads q.value, and the two can be one object.
const TWO = `${CELL}export function two(p: Cell, q: Cell): bigint { p.value = p.value + 1n; return q.value - q.value; }
export function f(a: Cell): bigint { return two(a, a); }`;
fault('the frame in a header without its condition proves a false claim', TWO,
  [{ symbol: 'two', effects: ['w p.value', 'r q.value'] },
    { symbol: 'f', effects: ['w a.value'], ensures: ['a.value === old(a.value)'] }],
  (text) => replace(text, 'ensures (v1_q != v0_p) ==> (v1_q.f0_value', 'ensures (v1_q.f0_value'), ['postcondition ensures[0]']);

// `a.value - bump(a)` is -1. With the read behind the call it is 0.
fault('a field read moved behind a call proves a false claim',
  `${CELL}${BUMP}export function f(a: Cell): bigint { return a.value - bump(a); }`,
  [BUMP_CONTRACT, { symbol: 'f', effects: ['w a.value'], ensures: ['result === 0n'] }],
  (text) => replace(text, /(  assert [^\n]*\n  t\d := v0_a\.f0_value\n)((?:  assert [^\n]*\n)*  t\d := m0_bump\(v0_a\)\n)/, '$2$1'),
  ['postcondition ensures[0]']);

const STEP = 'export function step(x: bigint): bigint { return x + 1n; }\n';
fault('an ensures line of a callee changed to a stronger one proves a false claim',
  `${STEP}export function f(x: bigint): bigint { return step(x); }`,
  [{ symbol: 'step', ensures: ['result > x'] }, { symbol: 'f', ensures: ['result === x + 1n'] }],
  (text) => replace(text, 'ensures (r_result > v0_x)', 'ensures (r_result == (v0_x + 1))'), ['postcondition ensures[0]']);

// `f(a, b)` passes b on, and the claim is that of a.
const PASSED: [type: string, contracts: Controlled[]][] = [
  ['bigint', [{ symbol: 'id', ensures: ['result === x'] }, { symbol: 'f', ensures: ['result === a'] }]],
  ['boolean', [{ symbol: 'id', ensures: ['result === x'] }, { symbol: 'f', ensures: ['result === a'] }]],
  ['number', [{ symbol: 'id', requires: ['x === x'], ensures: ['result === x'] },
    { symbol: 'f', requires: ['a === a', 'b === b'], ensures: ['result === a'] }]],
  ['Cell', [{ symbol: 'id', effects: ['r x.value'], ensures: ['result === x.value'] },
    { symbol: 'f', effects: ['r a.value', 'r b.value'], ensures: ['result === a.value'] }]],
];
test('an argument replaced by another of its type proves a false claim', LIMIT, async () => {
  for (const [type, contracts] of PASSED) {
    const [result, value] = type === 'Cell' ? ['bigint', 'x.value'] : [type, 'x'];
    const source = `${type === 'Cell' ? CELL : ''}export function id(x: ${type}): ${result} { return ${value}; }
      export function f(a: ${type}, b: ${type}): ${result} { return id(b); }`;
    const { text, obligations } = await emitted(source, contracts);
    assert.deepEqual(await prove(text, obligations), ['postcondition ensures[0]'], `${type}\n${text}`);
    const got = await outcome(replace(text, 'm0_id(v1_b)', 'm0_id(v0_a)'));
    assert.equal(got.outcome, 'success', `${type}: ${why(got)}`);
  }
});

test('a call bound to a function of the same name in another file proves a false claim', LIMIT, async () => {
  const files = {
    'a.ts': STEP,
    'b.ts': 'export function step(x: bigint): bigint { return x + 2n; }',
    'c.ts': "import { step } from './a.js';\nexport function f(x: bigint): bigint { return step(x); }",
  };
  const contracts = (bound: string): Controlled[] => [
    { symbol: 'step', ensures: ['result === x + 1n'] }, { symbol: 'step', file: 'b.ts', ensures: ['result === x + 2n'] },
    { symbol: 'f', file: 'c.ts', ensures: ['result === x + 2n'], bound: { step: bound } },
  ];
  const right = await emitted(files, contracts('a.ts:step'));
  assert.deepEqual(await prove(right.text, right.obligations), ['postcondition ensures[0]']);
  const wrong = await emitted(files, contracts('b.ts:step'));
  assert.deepEqual(await prove(wrong.text, wrong.obligations), []);
});

function retarget(text: string, from: string, to: string): string {
  const call = text.match(new RegExp(`(m\\d+_${from})(\\(v\\d+_x\\))`));
  const binding = text.match(new RegExp(`m\\d+_${to}(?=\\()`))?.[0];
  assert.ok(call, `call to ${from} not in\n${text}`);
  assert.ok(binding, `binding for ${to} not in\n${text}`);
  return replace(text, call[0], `${binding}${call[2]}`);
}

async function runSource(source: Source): Promise<bigint> {
  const files = typeof source === 'string' ? { 'a.ts': source } : source;
  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-control-source-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name.replace(/\.ts$/, '.js')), stripTypeScriptTypes(text, { mode: 'strip', sourceUrl: name }));
    }
    const entry = typeof source === 'string' ? 'a.js' : 'b.js';
    const module = await import(pathToFileURL(join(dir, entry)).href) as { f(x: bigint): bigint };
    return module.f(0n);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function functionValueBinding(source: Source, contracts: Controlled[]): Promise<void> {
  const { fn, text, obligations } = await emitted(source, contracts);
  assert.equal(textProblem(text, fn), undefined);
  assert.equal(await runSource(source), -1n);
  assert.deepEqual(await prove(text, obligations), []);
  assert.deepEqual(await prove(retarget(text, 'step', 'other'), obligations), ['postcondition ensures[0]']);
}

test('an exported function value is the function proved at its call site', LIMIT, async () => {
  await functionValueBinding(
    'export const step = (x: bigint): bigint => x + 1n;\n' +
      'export function other(x: bigint): bigint { return x + 2n; }\n' +
      'export function f(x: bigint): bigint { return step(x) - other(x); }',
    [
      { symbol: 'step', ensures: ['result === x + 1n'] },
      { symbol: 'other', ensures: ['result === x + 2n'] },
      { symbol: 'f', ensures: ['result === -1n'] },
    ],
  );
});

test('a default import is the function proved at its call site', LIMIT, async () => {
  await functionValueBinding(
    {
      'a.ts': 'export default function step(x: bigint): bigint { return x + 1n; }',
      'b.ts': "import step from './a.js';\n" +
        'function other(x: bigint): bigint { return x + 2n; }\n' +
        'export function f(x: bigint): bigint { return step(x) - other(x); }',
    },
    [
      { symbol: 'step', file: 'a.ts', ensures: ['result === x + 1n'] },
      { symbol: 'other', file: 'b.ts', ensures: ['result === x + 2n'] },
      { symbol: 'f', file: 'b.ts', ensures: ['result === -1n'] },
    ],
  );
});

// b.value is written, and a can be the same object: the result is not the value at entry.
const WRITER = `${CELL}export function f(a: Cell, b: Cell, n: bigint): bigint {
  let i = 0n; while (i < n) { b.value = 7n; i = i + 1n; } return a.value; }`;
const WRITER_CONTRACT = (ensures: string): Controlled =>
  ({ symbol: 'f', effects: ['r a.value', 'w b.value'], ensures: [ensures], invariants: [['true']] });

test('a writer left out of the condition of a frame line is rejected, and the line with it is checked', LIMIT, async () => {
  // Without the writer in its condition the line says that a.value stays, also when a is b.
  const { text, obligations } = await emitted(WRITER, [WRITER_CONTRACT('a === b || result === old(a.value)')]);
  assert.match(text, /invariant \(v0_a != v1_b\) ==> \(v0_a\.f0_value == old\[l_loop0\]\(v0_a\.f0_value\)\)/);
  assert.deepEqual(await prove(text, obligations), []);
  const got = await outcome(replace(text, 'invariant (v0_a != v1_b) ==> (v0_a.f0_value == old[l_loop0](v0_a.f0_value))',
    'invariant v0_a.f0_value == old[l_loop0](v0_a.f0_value)'));
  assert.deepEqual(got.result!.errors.map(({ kind }) => kind), ['invariant.not.preserved']);
});

// A line that is assumed and not checked is what no program may hold: here it proves a false claim.
fault('a frame line that is assumed and not checked proves a false claim', WRITER,
  [WRITER_CONTRACT('result === old(a.value)')],
  (text) => replace(text, '  label l_exit0\n', '  label l_exit0\n  inhale v0_a.f0_value == old(v0_a.f0_value)\n'),
  ['postcondition ensures[0]']);

test('without the permission line of an assigned variable the field cannot be read after the loop', LIMIT, async () => {
  const { text, obligations } = await emitted(`${CELL}export function f(n: bigint): bigint {
    let c: Cell = { value: 0n }; let i = 0n; while (i < n) { c = { value: 1n }; i = i + 1n; } return c.value; }`,
  [{ symbol: 'f', ensures: ['result >= 0n'], invariants: [['c.value >= 0n']] }]);
  assert.deepEqual(await prove(text, obligations), [], text);
  const got = await outcome(replace(text, /    invariant acc\(v1_c\.f0_value\)\n/, ''));
  assert.equal(got.outcome, 'verification_failure');
});

test('a call whose requires does not hold is rejected, also without its assert', LIMIT, async () => {
  const { text, obligations } = await emitted(
    'export function half(x: bigint): bigint { return x; }\nexport function f(y: bigint): bigint { return half(y); }',
    [{ symbol: 'half', requires: ['x >= 0n'] }, { symbol: 'f' }]);
  assert.deepEqual(await prove(text, obligations), ['call_requires requires[0]']);
  const got = await outcome(replace(text, '  assert (v0_y >= 0)\n', ''));
  assert.deepEqual(got.result!.errors.map(({ kind }) => kind), ['call.precondition']);
});

// `c` is declared after `d`, which the loop assigns, and at the start of a round both can be one object. The frame
// line of `c` must not depend on `d`, or no round keeps it. In the first two `c` is hidden in the loop.
for (const [name, inner, returned, truth, lie] of [
  ['hidden', 'const c: bigint = 1n;', 'n', 'result === n', 'result === n + 1n'],
  ['hidden and then read', 'const c: bigint = 1n;', 'c.value', 'result === 3n', 'result === 1n'],
  ['visible', 'const e: bigint = 1n;', 'c.value', 'result === 3n', 'result === 1n'],
] as const) {
  test(`a record declared after one that the loop assigns keeps its value without an invariant: ${name}`, LIMIT, async () => {
    const source = `${CELL}export function f(n: bigint): bigint { let d: Cell = { value: 3n }; const c: Cell = d;
      { ${inner} for (let i = 0n; i < n; i = i + 1n) { d = { value: ${name === 'visible' ? 'e' : 'c'} }; } }
      return ${returned}; }`;
    for (const [claim, rejected] of [[truth, []], [lie, ['postcondition ensures[0]']]] as const) {
      const { text, obligations } = await emitted(source, [{ symbol: 'f', ensures: [claim], invariants: [['0n <= i']] }]);
      assert.deepEqual(await prove(text, obligations), rejected, text);
    }
  });
}

// Records that the loop passes from one variable to another. None of them can be `a`, on which `f` has no
// effect, and no clause says so. The invariant names no record: a clause that reads one would bring the check
// of its read, which says the same for that variable.
const SET = 'export function set(p: Cell): bigint { p.value = 7n; return 0n; }\n';
const SET_CONTRACT: Controlled = { symbol: 'set', effects: ['w p.value'], ensures: ['p.value === 7n'] };
const HEAD = 'export function f(a: Cell, n: bigint): bigint';
const rounds = (i: string, body: string) => `for (let ${i} = 0n; ${i} < n; ${i} = ${i} + 1n) { ${body} }`;
const PAIR = 'let d: Cell = { value: 1n }; let c: Cell = d;';
const SWAP = 'const x = c.value; c = d; d = { value: x };';
for (const [name, body, loops] of [
  ['swapped', `${PAIR} ${rounds('i', SWAP)}`, ['i']],
  ['of three', `let c: Cell = { value: 1n }; let d: Cell = { value: 2n }; let e: Cell = { value: 3n };
    ${rounds('i', 'const x = c.value; const t = c; c = d; d = e; e = t;')}`, ['i']],
  ['in a nested loop', `${PAIR} ${rounds('i', rounds('j', SWAP))}`, ['i', 'j']],
  ['under a hidden name', `${PAIR} { const c: bigint = 3n; ${rounds('i', 'const x = d.value; d = { value: x + c };')} }`, ['i']],
  ['written by a callee', `${PAIR} ${rounds('i', 'set(c); c = d; d = { value: 7n };')}`, ['i']],
] as const) {
  test(`records that a loop passes on are no record parameter: ${name}`, LIMIT, async () => {
    const invariants = loops.map((i) => [`0n <= ${i}`]);
    for (const [claim, rejected] of [['result === n', []], ['result === n + 1n', ['postcondition ensures[0]']]] as const) {
      const { text, obligations } = await emitted(`${CELL}${SET}${HEAD} { ${body} return n; }`,
        [SET_CONTRACT, { symbol: 'f', ensures: [claim], invariants }]);
      assert.deepEqual(await prove(text, obligations), rejected, text);
    }
  });
}

// Without the lines that say which of them are distinct, the prover tries for eight variables which are one
// object, and gives no answer. Two of the eight have a second field, and one of the six takes from them.
test('eight records that a loop passes in a circle are proved, and a false claim is not', LIMIT, async () => {
  const names = Array.from({ length: 8 }, (_, i) => `c${i}`);
  const body = `${names.map((c) => `let ${c}: Cell = { value: 1n };`).join(' ')}
    ${rounds('i', `const t = c0; ${names.slice(1).map((c, i) => `${names[i]} = ${c};`).join(' ')} c7 = t;`)}`;
  for (const [claim, rejected] of [['result === n', []], ['result === n + 1n', ['postcondition ensures[0]']]] as const) {
    const { text, obligations } = await emitted(`${CELL}${HEAD} { ${body} return n; }`,
      [{ symbol: 'f', ensures: [claim], invariants: [['0n <= i']] }]);
    assert.deepEqual(await prove(text, obligations), rejected, text);
  }
});

test('a record that can be a parameter gets no line that says otherwise', LIMIT, async () => {
  const source = `${CELL}${HEAD} { let d: Cell = { value: 1n }; let c: Cell = d;
    for (let i = 0n; i < n; i = i + 1n) { c = d; d = a; } return 0n; }`;
  const { text, obligations } = await emitted(source, [{ symbol: 'f', ensures: ['result === 0n'], invariants: [['true']] }]);
  assert.doesNotMatch(text, /invariant !\(/);
  assert.deepEqual(await prove(text, obligations), []);
});
