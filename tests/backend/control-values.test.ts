// Loops and calls against Node (M4 design "Backend tests"): for each input, `requires` fixes it and the
// contract claims exactly what Node returns, with the final fields. It must be proved, and one wrong value
// must be rejected.
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { lowerControl, type Controlled } from '../unit/fixtures/controlled.ts';
import { CASES, programOf, proveAll, type Case, type Program, type Value } from './fixtures/control.ts';
import { exact, other } from './fixtures/numbers.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

/** `f` of a case as JavaScript: the functions of all files in one scope, a re-exported name as a second name. */
function inNode({ files }: Case): (...args: Value[]) => Value {
  const aliases: string[] = [];
  const code = Object.values(files).map((source) => stripTypeScriptTypes(source
    .replace(/^export \{ (\w+) as (\w+) \} from .*$/gm, (_, from: string, to: string) => {
      aliases.push(`const ${to} = ${from};`);
      return '';
    })
    .replace(/^import .*$/gm, '').replaceAll('export function', 'function'))).join('\n');
  return new Function(`${code}\n${aliases.join('\n')}\nreturn f;`)() as (...args: Value[]) => Value;
}

const isRecord = (value: Value): value is { value: bigint } => typeof value === 'object';
const claim = (e: string, value: Value) =>
  typeof value === 'number' ? exact(e, value) : `${e} === ${typeof value === 'bigint' ? `${value}n` : value}`;

// The clauses of one input: what fixes it, what Node returns, and the final field of each record.
function contracts(one: Case, input: Value[]) {
  const effects = new Set((one.f.effects ?? []).map((effect) => effect.slice(2, -'.value'.length)));
  const requires = one.parameters.flatMap((name, i) => {
    const value = input[i]!;
    if (!isRecord(value)) return [typeof value === 'number' ? exact(name, value) : claim(name, value)];
    if (!effects.has(name)) return [];
    const earlier = one.parameters.slice(0, i).filter((other, j) => isRecord(input[j]!) && effects.has(other));
    return [claim(`${name}.value`, value.value),
      ...earlier.map((other) => `${name} ${input[one.parameters.indexOf(other)] === value ? '===' : '!=='} ${other}`)];
  });
  const copies = new Map<object, object>();
  const run = input.map((value): Value => {
    if (!isRecord(value)) return value;
    const copy = copies.get(value) as { value: bigint } | undefined ?? { ...value };
    copies.set(value, copy);
    return copy;
  });
  const result = inNode(one)(...run);
  const fields = one.parameters.flatMap((name, i) => {
    const value = run[i]!;
    return isRecord(value) && effects.has(name) ? [claim(`${name}.value`, value.value)] : [];
  });
  const wrong = typeof result === 'bigint' ? result + 1n : other(result as number | boolean);
  return { requires, right: [...fields, claim('result', result)], wrong: [...fields, claim('result', wrong)] };
}

async function programs(one: Case): Promise<{ right: Program; wrong: Program; name: string }[]> {
  const inputs = one.inputs.map((input) => contracts(one, input));
  const source = one.files['a.ts']!;
  const own = source.slice(source.indexOf('export function f('));
  // One copy of `f` for each claim, in the same project.
  const names = inputs.flatMap((_, i) => [`f_${i}`, `g_${i}`]);
  const files = { ...one.files, 'a.ts': source + names.map((name) => `\n${own.replace('function f(', `function ${name}(`)}`).join('') };
  const targets: Controlled[] = inputs.flatMap(({ requires, right, wrong }, i) => [right, wrong].map((ensures, j) =>
    ({ ...one.f, symbol: names[2 * i + j]!, requires: [...one.f.requires ?? [], ...requires], ensures })));
  const lowered = await lowerControl(files, [...one.callees, ...targets]);
  const prefix = one.id.replaceAll('-', '_');
  return inputs.map((_, i) => {
    const [right, wrong] = [0, 1].map((j) => {
      const fn = lowered[one.callees.length + 2 * i + j]!;
      return programOf(fn, `${prefix}_${fn.name}`);
    });
    return { right: right!, wrong: wrong!, name: `${one.id} ${i}` };
  });
}

const all = (async () => (await Promise.all(CASES.map(programs))).flat())();

test("Node's result is proved for every loop and call", LIMIT, async () => {
  const found = await all;
  const rejected = await proveAll(folder, 'right', found.map(({ right }) => right));
  assert.deepEqual(found.flatMap(({ name }, i) => (rejected[i]!.length > 0 ? [`${name}: ${rejected[i]}`] : [])), []);
});

test('a result that Node does not give is rejected for every loop and call', LIMIT, async () => {
  const found = await all;
  const rejected = await proveAll(folder, 'wrong', found.map(({ wrong }) => wrong));
  assert.deepEqual(found.flatMap(({ name }, i) => (rejected[i]!.some((r) => r.startsWith('postcondition ')) &&
    rejected[i]!.every((r) => r.startsWith('postcondition ')) ? [] : [`${name}: ${rejected[i]}`])), []);
});
