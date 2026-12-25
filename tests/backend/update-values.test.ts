// `++`, `--` and compound assignments in Silicon (doc/viper-ts-updates-design.md): for one input, `requires`
// fixes it and the contract claims what Node returns, with the final fields. It must be proved, and one wrong
// value must be rejected. The random functions compare the emitted program with Node.
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { lowerControl, type Controlled } from '../unit/fixtures/controlled.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { randomFunctions, type Argument, type Cell } from '../unit/fixtures/updates.ts';
import { programOf, proveAll } from './fixtures/control.ts';
import { exact, other } from './fixtures/numbers.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

type Scalar = bigint | number | boolean;
const claim = (e: string, value: Scalar) =>
  typeof value === 'bigint' ? `${e} === ${value}n` : exact(e, value);

interface Claimed {
  /** All functions of the source; the last is judged, and those before it are its callees. */
  source: string;
  callees: Controlled[];
  name: string;
  /** Each parameter with its name. */
  parameters: string[];
  args: Argument[];
  effects?: string[];
  invariants?: string[][];
}

// The right and the wrong contract of one input, by running the source in Node.
function contracts({ source, name, parameters, args, effects = [], callees, invariants }: Claimed) {
  const run = new Function(`${stripTypeScriptTypes(source.replaceAll('export function', 'function'))}\nreturn ${name};`)() as
    (...values: Argument[]) => bigint | number;
  const copies = new Map<object, Cell<bigint | number>>();
  const own = args.map((value) => {
    if (typeof value !== 'object') return value;
    if (!copies.has(value)) copies.set(value, { ...value });
    return copies.get(value)!;
  });
  const records = parameters.flatMap((parameter, i) => (typeof args[i] === 'object' ? [{ parameter, i }] : []));
  const requires = parameters.flatMap((parameter, i) => {
    const value = args[i]!;
    if (typeof value !== 'object') return [claim(parameter, value)];
    const identity = records.filter((earlier) => earlier.i < i)
      .map((earlier) => `${parameter} ${args[earlier.i] === value ? '===' : '!=='} ${earlier.parameter}`);
    return [claim(`${parameter}.value`, value.value), ...identity];
  });
  const result = run(...own);
  const fields = records.map(({ parameter, i }) => claim(`${parameter}.value`, (own[i] as Cell<bigint | number>).value));
  const wrong = typeof result === 'bigint' ? result + 1n : other(result) as number;
  const f: Controlled = { symbol: name, requires, effects, ...(invariants && { invariants }) };
  return {
    callees,
    right: { ...f, ensures: [...fields, claim('result', result)] },
    wrong: { ...f, ensures: [...fields, claim('result', wrong)] },
  };
}

// Proves both claims of every input. The right ones must be proved, the wrong ones rejected by a postcondition.
async function proveBoth(name: string, cases: Claimed[]): Promise<void> {
  // One at a time: each lowering starts a compiler process.
  const built: ReturnType<typeof programOf>[][] = [];
  for (const [i, one] of cases.entries()) {
    const { callees, right, wrong } = contracts(one);
    const both: ReturnType<typeof programOf>[] = [];
    for (const [j, contract] of [right, wrong].entries()) {
      const fns = await lowerControl(one.source, [...callees, contract]);
      both.push(fns.map((fn, k) => programOf(fn, `${name}${i}_${j}_${k}_${fn.name}`)).at(-1)!);
    }
    built.push(both);
  }
  const right = await proveAll(folder, `${name}_right`, built.map(([right]) => right!));
  const wrong = await proveAll(folder, `${name}_wrong`, built.map(([, wrong]) => wrong!));
  assert.deepEqual(right.flatMap((found, i) => (found.length > 0 ? [`${i}: ${cases[i]!.source} ${found}`] : [])), []);
  assert.deepEqual(wrong.flatMap((found, i) =>
    (found.length > 0 && found.every((r) => r.startsWith('postcondition ')) ? [] : [`${i}: ${cases[i]!.source} ${found}`])), []);
}

const scalar = (body: string, type: string, args: Scalar[], invariants?: string[][]): Claimed => ({
  source: `export function f(x: ${type}, y: ${type}): ${type} { ${body} }`,
  callees: [], name: 'f', parameters: ['x', 'y'], args, ...(invariants && { invariants }),
});

const BIGINT_FORMS = ['x++', '++x', 'x--', '--x', 'x += y', 'x -= y', 'x *= y', 'x /= y', 'x %= y'];
const NUMBER_FORMS = ['x++', '++x', 'x--', '--x', 'x += y', 'x -= y', 'x *= y', 'x /= y'];

test("an update on bigint: Node's result is proved and a wrong one rejected", LIMIT, () => proveBoth('bigint',
  BIGINT_FORMS.flatMap((form) => [[7n, -3n], [-8n, 5n]].map((args) => scalar(`${form}; return x;`, 'bigint', args)))));

test("an update on number: Node's result is proved and a wrong one rejected", LIMIT, () => proveBoth('number',
  NUMBER_FORMS.flatMap((form) => [[0.1, 0.2], [-0, 0], [2 ** 53, 1]].map((args) => scalar(`${form}; return x;`, 'number', args)))));

test("a logical assignment: Node's result is proved and a wrong one rejected", LIMIT, () => proveBoth('logical',
  ['&&=', '||='].flatMap((operator) => [[true, false], [false, true], [true, true]].map((args): Claimed => ({
    source: `export function f(x: boolean, y: boolean): bigint { x ${operator} y; return x ? 1n : 0n; }`,
    callees: [], name: 'f', parameters: ['x', 'y'], args,
  })))));

const HEAD = 'interface Cell { value: bigint }\nexport function bump(p: Cell): bigint { p.value += 10n; return p.value; }\n';
const BUMP: Controlled =
  { symbol: 'bump', effects: ['w p.value'], ensures: ['p.value === old(p.value) + 10n', 'result === p.value'] };
const one = { value: 1n };

test('the field of an update is read before the call on the right, also for one object', LIMIT, () => proveBoth('order',
  ['a.value += bump(a)', 'a.value += bump(b)', 'a.value -= bump(a)', 'a.value *= bump(b)', 'a.value /= bump(a)',
    'b.value %= bump(a)', 'a.value++; a.value += bump(b)'].flatMap((body) => [[one, one], [{ value: 7n }, { value: 3n }]].map(
    (args): Claimed => ({
      source: `${HEAD}export function f(a: Cell, b: Cell): bigint { ${body}; return a.value - b.value; }`,
      callees: [BUMP], name: 'f', parameters: ['a', 'b'], args, effects: ['w a.value', 'w b.value'],
    })))));

test('a loop with i++ and s += i', LIMIT, () => proveBoth('loop', [0n, 4n].map((n): Claimed => ({
  source: 'export function f(n: bigint): bigint { let s = 0n; for (let i = 0n; i < n; i++) { s += i; } return s; }',
  callees: [], name: 'f', parameters: ['n'], args: [n], invariants: [['i <= n', 's * 2n === i * (i - 1n)']],
}))));

// Each operator alone: after the first failed obligation, Silicon takes the divisor as nonzero.
test('a division in an update has its obligation, at the whole update', LIMIT, async () => {
  const programs = [];
  for (const [i, operator] of ['/=', '%='].entries()) {
    const source = `export function f(x: bigint, y: bigint): bigint { x ${operator} y; return x; }`;
    const fns = await lowerControl(source, [{ symbol: 'f' }]);
    const [{ sourceSpan } = assert.fail('no division')] = emitProgram(fns[0]!).obligations.filter(({ kind }) => kind === 'source_division');
    assert.equal(source.slice(sourceSpan.startUtf16, sourceSpan.endUtf16), `x ${operator} y`);
    programs.push(programOf(fns[0]!, `f_unguarded${i}`));
  }
  assert.deepEqual(await proveAll(folder, 'unguarded', programs), [['source_division -'], ['source_division -']]);
});

// The first two inputs of each function that Node runs to the end. Silicon needs much longer for `number`, so it
// gets half the functions.
for (const [type, count] of [['bigint', 12], ['number', 6]] as const) {
  test(`the emitted program agrees with Node on random functions with updates on ${type}`, LIMIT, async () => {
    const { short, functions } = randomFunctions(type, count, 7, { loops: false, calls: type === 'bigint' });
    const head = short.slice(0, short.indexOf('export function r0('));
    const bump: Controlled = type === 'bigint'
      ? { symbol: 'bump', effects: ['w p.value'], ensures: ['p.value === old(p.value) + 1n', 'result === p.value'] }
      : { symbol: 'bump', effects: ['w p.value'] };
    const cases = functions.flatMap(({ name, inputs }) => {
      const at = short.indexOf(`export function ${name}(`);
      const source = head + short.slice(at).split(/^(?=export function )/m)[0]!;
      return inputs.map((args): Claimed => ({
        source, callees: [bump], name, args, parameters: ['a', 'b', 'n', 'm', 'p'], effects: ['w a.value', 'w b.value'],
      })).filter((found) => {
        try {
          contracts(found);
          return true;
        } catch (error) {
          assert.equal((error as Error).message, 'Division by zero');
          return false;
        }
      }).slice(0, 2);
    });
    assert.ok(cases.length >= count);
    await proveBoth(`random_${type}`, cases);
  });
}

// The callee of the order test is itself proved.
test('bump is proved', LIMIT, async () => {
  const fns = await lowerControl(HEAD, [BUMP]);
  assert.deepEqual((await proveAll(folder, 'bump', [programOf(fns[0]!, 'bump_alone')]))[0], []);
});
