// The true record functions against Node, the whole way: for every way in which their parameters can be the
// same object, with two sets of values, a method fixes the input and claims the result and the fields that
// Node gives. The same with one wrong value must be rejected (M3 design "Backend tests").
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import type { FunctionIr, ValueType } from '../../src/lower/ir.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { TRUE_CASES, type HeapCase } from './fixtures/heap.ts';
import { exact, other } from './fixtures/numbers.ts';
import { compatible, run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

type Value = bigint | boolean | number;
type Cells = Record<string, Value>;

// The values of each type in the two sets; each place takes the next one.
const VALUES: Record<Exclude<ValueType, 'string'>, Value[][]> = {
  bigint: [[2n, 5n, 11n, 23n], [-3n, 0n, -1n, 4n]],
  boolean: [[true, false], [false, true]],
  number: [[0.5, 3, -2.25, 7], [-0, NaN, 0, Infinity]],
};

const claim = (e: string, value: Value) => (typeof value === 'bigint' ? `(${e}) === ${value}n` : exact(e, value));
const wrongClaim = (e: string, value: Value) =>
  claim(e, typeof value === 'bigint' ? value + 1n : other(value));

/** Each way to split `n` parameters into objects, as the object of each parameter. */
function aliasCases(n: number): number[][] {
  if (n === 0) return [[]];
  return aliasCases(n - 1).flatMap((one) => Array.from({ length: Math.max(-1, ...one) + 2 }, (_, object) => [...one, object]));
}

interface Input {
  /** What fixes the input, and what Node then gives: each as an expression and its value. */
  requires: string[];
  claims: [string, Value][];
}

// The inputs of one function, each run in Node.
function inputs(one: HeapCase, fn: FunctionIr): Input[] {
  const real = new Function(`${stripTypeScriptTypes(one.source).replace('export ', '')}; return f;`)() as
    (...args: unknown[]) => Value;
  const records = fn.parameters.filter((p) => p.type === 'record');
  const scalarBooleans = fn.parameters.filter((p) => p.type === 'boolean').length;
  const typeOf = (field: string) => fn.fields.find(({ name }) => name === field)!.type;
  const found: Input[] = [];
  for (const alias of aliasCases(records.length)) {
    for (const set of [0, 1]) {
      // Every value of the boolean parameters.
      for (let bits = 0; bits < 2 ** scalarBooleans; bits++) {
        let next = 0;
        const value = (type: ValueType) => {
          const list = VALUES[type as keyof typeof VALUES][set]!;
          return list[next++ % list.length]!;
        };
        const objects: Cells[] = [];
        for (const [i, parameter] of records.entries()) {
          const object = (objects[alias[i]!] ??= {});
          for (const field of parameter.fields!) object[field] ??= value(typeOf(field));
        }
        let boolean = 0;
        const args = fn.parameters.map((p) => {
          if (p.type === 'record') return objects[alias[records.indexOf(p)]!]!;
          return p.type === 'boolean' ? Boolean((bits >> boolean++) & 1) : value(p.type as ValueType);
        });
        const requires = fn.parameters.flatMap((p, i) => (p.type === 'record' ? [] : [claim(p.name, args[i] as Value)]));
        for (const [i, a] of records.entries()) {
          for (const [j, b] of records.entries()) {
            if (j > i) requires.push(`${a.name} ${alias[i] === alias[j] ? '===' : '!=='} ${b.name}`);
          }
        }
        // Only a field with an effect can be named in a clause.
        const cells = one.effects.map((effect) => {
          const [, root, field] = effect.split(/[ .]/) as [string, string, string];
          return { text: `${root}.${field}`, object: objects[alias[records.findIndex((p) => p.name === root)]!]!, field };
        });
        requires.push(...cells.map(({ text, object, field }) => claim(text, object[field]!)));
        const result = real(...args);
        found.push({ requires, claims: [['result', result], ...cells.map(({ text, object, field }) =>
          [text, object[field]!] as [string, Value])] });
      }
    }
  }
  return found;
}

const CASES = TRUE_CASES.filter(({ source }) => /export function f\(\w+: (Cell|Account|Left|Metres|Flag)/.test(source));
let wrongNumber = 0;

// The right and the wrong method of every input of one case.
async function methods(one: HeapCase, n: number): Promise<{ right: FunctionIr[]; wrong: FunctionIr[] }> {
  const [original] = await lower(one.source, [{ symbol: 'f', effects: one.effects, requires: one.requires, ensures: one.ensures }]);
  const records = original!.parameters.filter((p) => p.type === 'record').length;
  if (records > 3) return { right: [], wrong: [] };
  // An input must satisfy the preconditions of the case, which are relations between the records.
  const [fixed] = [inputs(one, original!).filter(({ requires }) => (one.requires ?? []).every((r) => requires.includes(r)))];
  assert.ok(fixed!.length > 0, one.id);
  const declaration = one.source.indexOf('export function f(');
  const [types, body] = [one.source.slice(0, declaration), one.source.slice(declaration)];
  const examples: Example[] = fixed!.flatMap(({ requires, claims }, i) => {
    // One claim of each wrong method is wrong, a different one from method to method.
    const at = wrongNumber++ % claims.length;
    return [
      { symbol: `right_${n}_${i}`, effects: one.effects, requires, ensures: claims.map(([e, value]) => claim(e, value)) },
      { symbol: `wrong_${n}_${i}`, effects: one.effects, requires,
        ensures: claims.map(([e, value], j) => (j === at ? wrongClaim(e, value) : claim(e, value))) },
    ];
  });
  const source = types + examples.map(({ symbol }) => body.replace('function f(', `function ${symbol}(`)).join('');
  const lowered = await lower(source, examples);
  return { right: lowered.filter((fn) => fn.name.startsWith('right_')), wrong: lowered.filter((fn) => fn.name.startsWith('wrong_')) };
}

const lowered = (async () => {
  const all = [];
  for (const [n, one] of CASES.entries()) all.push(await methods(one, n));
  return all;
})();

test('every true case with one to three record parameters is here', () => {
  assert.equal(CASES.length, 19);
});

test('Silicon proves what Node computes, in every alias case', LIMIT, async () => {
  const programs = (await lowered).flatMap(({ right }) => right);
  // 19 cases, each alias case that their preconditions allow, two sets of values and both values of `p`.
  assert.equal(programs.length, 74);
  for (const [i, group] of compatible(programs).entries()) {
    const { text, obligations } = together(group);
    const got = await run(folder, `right${i}`, text);
    const failed = judgeProof(obligations, got).obligations.flatMap((o, j) =>
      (o.state === 'REJECTED' ? [`${obligations[j]!.member} ${o.id} ${o.clauseId}`] : []));
    assert.deepEqual(failed, []);
    assert.equal(got.outcome, 'success', got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 3)));
    for (const fn of group) assert.ok(got.result!.checkedMembers.includes(`m_${fn.name}`), fn.name);
  }
});

test('Silicon rejects one wrong value in each of them', LIMIT, async () => {
  const programs = (await lowered).flatMap(({ wrong }) => wrong);
  for (const [i, group] of compatible(programs).entries()) {
    const { text, obligations } = together(group);
    const got = await run(folder, `wrong${i}`, text);
    assert.equal(got.outcome, 'verification_failure', got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 3)));
    const judged = judgeProof(obligations, got);
    assert.deepEqual(judged.unmatched, []);
    const caught = new Set(judged.obligations.flatMap((o, j) => (o.state === 'REJECTED' ? [obligations[j]!.member] : [])));
    assert.deepEqual(group.map((fn) => `m_${fn.name}`).filter((member) => !caught.has(member)), []);
  }
});
