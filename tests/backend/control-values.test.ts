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

async function programs(one: Case): Promise<{ id: string; right: Program; wrong: Program; name: string }[]> {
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
    return { id: one.id, right: right!, wrong: wrong!, name: `${one.id} ${i}` };
  });
}

const all = (async () => (await Promise.all(CASES.map(programs))).flat())();

// Whether a case of one file calls a function with a result of this type.
const calls = ({ callees, files }: Case, type: string) => callees.length > 0 && Object.keys(files).length === 1 &&
  callees.some(({ symbol }) => new RegExp(`function ${symbol}\\([^)]*\\): ${type}\\b`).test(Object.values(files).join('\n')));

// Whether a case of one file passes an argument of this type to a function.
const passes = ({ callees, files }: Case, type: string) => Object.keys(files).length === 1 && callees.some(({ symbol }) =>
  new RegExp(`function ${symbol}\\((?:[^()]*, )?\\w+: ${type}`).test(Object.values(files).join('\n')));

// The cases of each rule of loops and calls, which are the names of these tests (semantics/qualification.json).
const RULES: Record<string, (one: Case) => boolean> = {
  while: (one) => Object.values(one.files).some((source) => /\bwhile \(/.test(source)),
  for: (one) => Object.values(one.files).some((source) => /\bfor \(/.test(source)),
  call: (one) => calls(one, 'bigint'),
  'call-boolean': (one) => calls(one, 'boolean'),
  'call-number': (one) => calls(one, 'number'),
  argument: (one) => passes(one, 'bigint\\b'),
  'argument-boolean': (one) => passes(one, 'boolean\\b'),
  'argument-number': (one) => passes(one, 'number\\b'),
  'argument-record': (one) => passes(one, '(?:Cell\\b|\\{)'),
  'import-function': (one) => Object.keys(one.files).length > 1,
};

// Each claim is proved once, and every test of a rule reads its cases from that.
const proofs = (async () => {
  const found = await all;
  const right = await proveAll(folder, 'right', found.map(({ right }) => right));
  const wrong = await proveAll(folder, 'wrong', found.map(({ wrong }) => wrong));
  return found.map(({ id, name }, i) => ({ id, name, right: right[i]!, wrong: wrong[i]! }));
})();

test('every case has a rule whose test proves it', () => {
  assert.deepEqual(CASES.filter((one) => !Object.values(RULES).some((uses) => uses(one))).map(({ id }) => id), []);
});

// One test for each rule, each with its name in full: the qualification reads the names from this text.
async function provedByRule(rule: string): Promise<void> {
  const ids = new Set(CASES.filter(RULES[rule]!).map(({ id }) => id));
  const found = (await proofs).filter(({ id }) => ids.has(id));
  assert.ok(found.length > 0);
  assert.deepEqual(found.flatMap(({ name, right }) => (right.length > 0 ? [`${name}: ${right}`] : [])), []);
  assert.deepEqual(found.flatMap(({ name, wrong }) => (wrong.some((r) => r.startsWith('postcondition ')) &&
    wrong.every((r) => r.startsWith('postcondition ')) ? [] : [`${name}: ${wrong}`])), []);
}

test("Node's result is proved and a wrong one rejected, for while", LIMIT, () => provedByRule('while'));
test("Node's result is proved and a wrong one rejected, for for", LIMIT, () => provedByRule('for'));
test("Node's result is proved and a wrong one rejected, for call", LIMIT, () => provedByRule('call'));
test("Node's result is proved and a wrong one rejected, for call-boolean", LIMIT, () => provedByRule('call-boolean'));
test("Node's result is proved and a wrong one rejected, for call-number", LIMIT, () => provedByRule('call-number'));
test("Node's result is proved and a wrong one rejected, for argument", LIMIT, () => provedByRule('argument'));
test("Node's result is proved and a wrong one rejected, for argument-boolean", LIMIT, () => provedByRule('argument-boolean'));
test("Node's result is proved and a wrong one rejected, for argument-number", LIMIT, () => provedByRule('argument-number'));
test("Node's result is proved and a wrong one rejected, for argument-record", LIMIT, () => provedByRule('argument-record'));
test("Node's result is proved and a wrong one rejected, for import-function", LIMIT, () => provedByRule('import-function'));
