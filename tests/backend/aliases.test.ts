// The alias benchmark (M3 design "Backend tests"): the time of each proof with 2 to 7 roots, and each alias
// case of 2 to 4 roots refuted by name, so that no case is excluded without a precondition of the user.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lowerControl } from '../unit/fixtures/controlled.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
// Each run has 600 s of its own; a test can hold two runs.
const LIMIT = { timeout: 1_300_000 };
const NAMES = 'abcdefg';

const roots = (n: number) => [...NAMES.slice(0, n)];
const source = (symbol: string, n: number, body: string) =>
  `export function ${symbol}(${roots(n).map((p) => `${p}: { value: bigint }`).join(', ')}): bigint { ${body} }`;

// One writer, a: the others are read, and each is 1 when it is a.
const oneWriter = (n: number) => {
  const read = roots(n).slice(1);
  return {
    effects: ['w a.value', ...read.map((p) => `r ${p}.value`)],
    body: `a.value = 1n; return ${read.map((p) => `${p}.value`).join(' + ')};`,
    right: `result === ${read.map((p) => `(a === ${p} ? 1n : old(${p}.value))`).join(' + ')}`,
    wrong: `result === ${read.map((p) => `old(${p}.value)`).join(' + ')}`,
  };
};
// Every root writes its own number once, and the last write of the object of a counts.
const everyWriter = (n: number) => ({
  effects: roots(n).map((p) => `w ${p}.value`),
  body: `${roots(n).map((p, i) => `${p}.value = ${i + 1}n;`).join(' ')} return a.value;`,
  right: `result === ${roots(n).slice(1).reduce((rest, p, i) => `(a === ${p} ? ${i + 2}n : ${rest})`, '1n')}`,
  wrong: 'result === 1n',
});

async function proofs(t: TestContext, kind: string, n: number, shape: ReturnType<typeof oneWriter>) {
  for (const [claim, holds] of [[shape.right, true], [shape.wrong, false]] as const) {
    const symbol = `${kind}_${n}_${holds}`;
    const [fn] = await lower(source(symbol, n, shape.body), [{ symbol, effects: shape.effects, ensures: [claim] }]);
    const { text, obligations } = emitProgram(fn!);
    const start = performance.now();
    const got = await run(folder, symbol, text);
    t.diagnostic(`${kind}, ${n} roots, ${holds ? 'true' : 'false'} claim: ${((performance.now() - start) / 1000).toFixed(1)} s`);
    assert.equal(got.outcome, holds ? 'success' : 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
    const rejected = judgeProof(obligations, got).obligations.filter((o) => o.state === 'REJECTED').map((o) => o.id);
    assert.deepEqual(rejected, holds ? [] : ['postcondition:0'], text);
  }
}

for (const n of [2, 3, 4, 5, 6, 7]) {
  test(`${n} roots with one writer: the true claim is proved and the false one rejected`, LIMIT,
    (t) => proofs(t, 'one_writer', n, oneWriter(n)));
}
for (const n of [2, 3, 4]) {
  test(`${n} roots that all write: the true claim is proved and the false one rejected`, LIMIT,
    (t) => proofs(t, 'every_writer', n, everyWriter(n)));
}

// One loop and one call with n roots: the callee writes its first and only reads the others, as the loop does.
async function controlled(t: TestContext, n: number) {
  const read = roots(n).slice(1);
  const effects = ['w a.value', ...read.map((p) => `r ${p}.value`)];
  const parameters = roots(n).map((p) => `${p}: Cell`).join(', ');
  const others = read.map((p) => `${p}.value === old(${p}.value) || ${p} === a`).join(' && ');
  for (const [claim, holds] of [[`${others}`, true], [read.map((p) => `${p}.value === old(${p}.value)`).join(' && '), false]] as const) {
    const fns = await lowerControl(`interface Cell { value: bigint }
      export function set(${parameters}): bigint { a.value = 1n; return 0n; }
      export function f(${parameters}, k: bigint): bigint {
        for (let i = 0n; i < k; i = i + 1n) { set(${roots(n).join(', ')}); }
        return 0n;
      }`, [{ symbol: 'set', effects, ensures: ['a.value === 1n'] },
      { symbol: 'f', requires: ['k > 0n'], effects, ensures: [claim], invariants: [['i <= k']] }]);
    const { text, obligations } = emitProgram(fns[1]!);
    const start = performance.now();
    const got = await run(folder, `controlled_${n}_${holds}`, text);
    t.diagnostic(`a loop and a call, ${n} roots, ${holds ? 'true' : 'false'} claim: ${((performance.now() - start) / 1000).toFixed(1)} s`);
    assert.equal(got.outcome, holds ? 'success' : 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors) + text);
    const rejected = judgeProof(obligations, got).obligations.filter((o) => o.state === 'REJECTED').map((o) => o.kind);
    assert.deepEqual(rejected, holds ? [] : ['postcondition'], text);
  }
}

for (const n of [2, 3, 4, 5, 6, 7]) {
  test(`${n} roots with a loop and a call: the true claim is proved and the false one rejected`, LIMIT,
    (t) => controlled(t, n));
}

/** Each way to split `n` parameters into objects, as the object of each parameter. */
function cases(n: number): number[][] {
  if (n === 0) return [[]];
  return cases(n - 1).flatMap((one) => Array.from({ length: Math.max(-1, ...one) + 2 }, (_, object) => [...one, object]));
}

test('every alias case of 2 to 4 roots is refuted by a counterexample of exactly this case', LIMIT, async () => {
  const all = [2, 3, 4].flatMap((n) => cases(n).map((one) => ({ n, one, symbol: `case_${one.join('')}` })));
  assert.equal(all.length, 22);
  const examples: Example[] = all.map(({ n, one, symbol }) => {
    const names = roots(n);
    const relations = names.flatMap((a, i) => names.slice(i + 1).map((b, j) =>
      `${a} ${one[i] === one[i + 1 + j] ? '===' : '!=='} ${b}`));
    // The claim that the parameters are never this case. Nothing else is said about them.
    return { symbol, effects: everyWriter(n).effects, ensures: [`!(${relations.join(' && ')})`] };
  });
  const programs: FunctionIr[] = await lower(all.map(({ n, symbol }) => source(symbol, n, everyWriter(n).body)).join('\n'), examples);
  const { text } = together(programs);
  const got = await run(folder, 'cases', text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors));
  for (const { n, one, symbol } of all) {
    const errors = got.result!.errors.filter(({ member }) => member === `m_${symbol}`);
    assert.equal(errors.length, 1, symbol);
    const model = errors[0]!.counterexample!;
    const references = roots(n).map((name, i) => model[`v${i}_${name}`]);
    assert.ok(references.every((reference) => reference !== undefined), JSON.stringify(model));
    assert.deepEqual(references.map((reference) => [...new Set(references)].indexOf(reference)), one,
      `${symbol}: ${references.join(', ')}`);
  }
});
