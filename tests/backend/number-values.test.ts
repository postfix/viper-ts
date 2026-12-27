// Every number rule of semantics/rules.json against Node, the whole way: parser, typed form, Viper,
// Silicon (M2 design "Backend tests"). rule-values.test.ts covers the rules without number.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runRunner, type RunnerRun } from '../../src/backend/runner.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { numberBits, nextHigher } from '../../src/values.ts';
import { lower, type Example } from '../unit/fixtures/lowered.ts';
import { exact, other, VALUES, written } from './fixtures/numbers.ts';
import { run, together } from './fixtures/together.ts';
import { hostTools, script, temporaryFolder } from './helpers/tools.ts';

interface Rule { id: string; capability: string; syntax: string | null; signatures: { operands: string[]; result: string }[] }
const rules = ['rules', 'rules-closed'].flatMap((file) => (JSON.parse(readFileSync(new URL(`../../semantics/${file}.json`, import.meta.url), 'utf8')) as { rules: Rule[] }).rules);
// read-field-number has a number signature, but its operand is a record: it has its own test below.
// The rules of `Math` have their own cases in math.test.ts.
const NUMBER = rules.filter((rule) => !['scalar.math', 'scalar.number-bits', 'scalar.number-shift', 'scalar.number-remainder', 'scalar.builtins', 'heap.array', 'contract.quantifier'].includes(rule.capability) && rule.signatures.some((s) =>
  !s.operands.includes('record') && !s.operands.includes('string') && [...s.operands, s.result].includes('number')));

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

type Result = number | boolean;
const node = (expression: string, a?: number, b?: number): Result => new Function('a', 'b', `return (${expression});`)(a, b);
const why = (got: RunnerRun) => got.log.toString() + JSON.stringify(got.result?.errors.slice(0, 5));
const operand = (value: number) => `(${written(value)})`;

const LITERALS = ['0', '5.', '.5', '1.50', '1e3', '1E+3', '1e-7', '0x1F', '0XfF', '0o17', '0b11', '1_000_000', '0.1',
  '9007199254740993', '5e-324', '1e-400', '1.7976931348623157e308', '1e400'];

/** The expressions of one rule over constants, each with every value or pair of values as operands. */
function constants(rule: Rule): string[][] {
  if (rule.id === 'literal-number') return LITERALS.map((literal) => [literal]);
  if (rule.id === 'negate-number') return VALUES.map((a) => [operand(a)]);
  const pairs = VALUES.flatMap((a) => VALUES.map((b) => [operand(a), operand(b)]));
  return rule.id === 'conditional-number' ? ['true', 'false'].flatMap((c) => pairs.map((pair) => [c, ...pair])) : pairs;
}

/** The expression that a rule makes of its operands, which are TypeScript texts. */
function form(rule: Rule, operands: string[]): string {
  const [first, second, third] = operands;
  if (rule.id === 'literal-number') return first!;
  if (rule.id === 'conditional-number') return `${first} ? ${second} : ${third}`;
  return operands.length === 1 ? `${rule.syntax} ${first}` : `${first} ${rule.syntax} ${second}`;
}

/** The same with a wrong rule in its place. */
function wrongForm(rule: Rule, operands: string[]): string {
  const [first, second, third] = operands;
  if (rule.id === 'literal-number') {
    // The next higher value; the value -0 has its own case below.
    return written(nextHigher(Number(first!.replaceAll('_', ''))));
  }
  if (rule.id === 'negate-number') return first!;
  if (rule.id === 'conditional-number') return `${first} ? ${third} : ${second}`;
  // The next number rule with the same signature, and after the last one the first.
  const at = NUMBER.indexOf(rule);
  const next = [...NUMBER.slice(at + 1), ...NUMBER.slice(0, at)].find((found) =>
    JSON.stringify(found.signatures) === JSON.stringify(rule.signatures))!;
  return form(next, operands);
}

const symbol = (rule: Rule) => rule.id.replaceAll('-', '_');
const empty = (name: string) => `export function ${name}(): boolean { return true; }`;

// At most 100 clauses for a method.
function methods(name: string, claims: string[]): Example[] {
  const found: Example[] = [];
  for (let i = 0; i < claims.length; i += 100) found.push({ symbol: `${name}_${i / 100}`, ensures: claims.slice(i, i + 100) });
  return found;
}

const lowerAll = (examples: Example[]) => lower(examples.map((e) => empty(e.symbol)).join('\n'), examples);

/** Runs the methods in one program and gives the methods of which Silicon rejected a clause. */
async function rejected(name: string, programs: FunctionIr[]): Promise<{ got: RunnerRun; members: string[] }> {
  const { text, obligations } = together(programs);
  const got = await run(folder, name, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', why(got));
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], why(got));
  for (const fn of programs) assert.ok(got.result!.checkedMembers.includes(`m_${fn.name}`), fn.name);
  const members = judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [`${obligations[i]!.member} ${o.clauseId}`] : []));
  return { got, members };
}

test('the cases cover every number rule', () => {
  assert.equal(NUMBER.length, 13);
  assert.equal(VALUES.length, 19);
  assert.equal(new Set(VALUES.map(numberBits)).size, 19);
});

const constantMethods = NUMBER.map((rule) => {
  const claims = constants(rule).map((operands) => exact(form(rule, operands), node(form(rule, operands))));
  const first = constants(rule)[0]!;
  const wrong = { symbol: `${symbol(rule)}_wrong`, ensures: [exact(form(rule, first), other(node(form(rule, first))))] };
  return { rule, examples: [...methods(symbol(rule), claims), wrong] };
});
const loweredConstants = lowerAll(constantMethods.flatMap(({ examples }) => examples));

for (const { rule, examples } of constantMethods) {
  test(`${rule.id} on constants: Node's value is proved and a wrong one rejected`, LIMIT, async () => {
    const programs = (await loweredConstants).filter((fn) => examples.some((e) => e.symbol === fn.name));
    assert.equal(programs.length, examples.length);
    const { members } = await rejected(`constants_${symbol(rule)}`, programs);
    assert.deepEqual(members, [`m_${symbol(rule)}_wrong ensures[0]`]);
  });
}

// Each rule with the parameters a and b, which the preconditions fix. A literal has no operands.
const PAIRS: [number, number][] = [[0.1, 0.2], [0, -0], [NaN, 1], [Number.MAX_VALUE, Number.MAX_VALUE],
  [Number.MIN_VALUE, 3], [2 ** 53, 1], [Infinity, -Infinity]];
const PARAMETER_FORMS = NUMBER.filter((rule) => rule.id !== 'literal-number').map((rule) => ({
  name: symbol(rule),
  expressions: rule.id === 'negate-number' ? [form(rule, ['a'])]
    : rule.id === 'conditional-number' ? [form(rule, ['true', 'a', 'b']), form(rule, ['false', 'a', 'b'])]
    : [form(rule, ['a', 'b'])],
}));

const parameterCases = (kind: 'right' | 'wrong') => PARAMETER_FORMS.flatMap(({ name, expressions }) =>
  PAIRS.flatMap(([a, b], p) => expressions.map((expression, e): Example => {
    const value = node(expression, a, b);
    return {
      symbol: `${kind}_${name}_${p}_${e}`,
      requires: [exact('a', a), exact('b', b)],
      ensures: [exact(expression, kind === 'right' ? value : other(value))],
    };
  })));
const loweredParameters = (() => {
  const examples = [...parameterCases('right'), ...parameterCases('wrong')];
  const source = examples.map((e) => `export function ${e.symbol}(a: number, b: number): boolean { return true; }`);
  return lower(source.join('\n'), examples);
})();

test('every number rule on parameters: Node\'s value is proved', LIMIT, async () => {
  const programs = (await loweredParameters).filter((fn) => fn.name.startsWith('right_'));
  assert.equal(programs.length, 7 * 13);
  assert.deepEqual((await rejected('parameters', programs)).members, []);
});

// One program for each rule: together they take several minutes.
for (const { name, expressions } of PARAMETER_FORMS) {
  test(`${name} on parameters: every wrong value is rejected`, LIMIT, async () => {
    const programs = (await loweredParameters).filter((fn) => fn.name.startsWith(`wrong_${name}_`));
    assert.equal(programs.length, 7 * expressions.length);
    const { members } = await rejected(`parameters_${name}`, programs);
    assert.deepEqual(members.sort(), programs.map((fn) => `m_${fn.name} ensures[0]`).sort());
  });
}

const wrongRules = NUMBER.map((rule) => {
  const claims = constants(rule).map((operands) => exact(wrongForm(rule, operands), node(form(rule, operands))));
  const examples = methods(`${symbol(rule)}_replaced`, claims);
  // A literal -0 written as 0, in its own method: Silicon assumes a claim that failed, which would hide the
  // claims behind it.
  if (rule.id === 'literal-number') examples.push({ symbol: `${symbol(rule)}_zero`, ensures: [exact('0', -0)] });
  return { rule, examples };
});
const loweredWrongRules = lowerAll(wrongRules.flatMap(({ examples }) => examples));

for (const { rule, examples } of wrongRules) {
  test(`Silicon rejects a wrong rule in the place of ${rule.id}`, LIMIT, async () => {
    const programs = (await loweredWrongRules).filter((fn) => examples.some((e) => e.symbol === fn.name));
    assert.equal(programs.length, examples.length);
    const { members } = await rejected(`replaced_${symbol(rule)}`, programs);
    assert.ok(members.some((member) => member.startsWith(`m_${symbol(rule)}_replaced_`)), members.join());
    if (rule.id === 'literal-number') assert.ok(members.includes(`m_${symbol(rule)}_zero ensures[0]`), members.join());
  });
}

// Literals in a function body and in a clause, and their bits in the program.
test('each form of literal has Node\'s value in the program', LIMIT, async () => {
  const examples = LITERALS.map((literal, i): Example => ({ symbol: `l${i}`, ensures: [exact('result', node(literal) as number)] }));
  const programs = await lower(LITERALS.map((literal, i) => `export function l${i}(): number { return ${literal}; }`).join('\n'), examples);
  for (const [i, fn] of programs.entries()) {
    const value = node(LITERALS[i]!) as number;
    assert.ok(emitProgram(fn).text.includes(`r_result := js_num(js_bits64(${numberBits(value)}))`), LITERALS[i]);
  }
  assert.deepEqual((await rejected('literals', programs)).members, []);
});

// read-field on a number field, against the value itself: each value in a field x, and another one in y. The
// wrong rule reads the other field.
test('read-field has the value of its number field, and not that of another', LIMIT, async () => {
  const R = '{ x: number; y: number }';
  const examples = (['right', 'wrong'] as const).flatMap((kind) => VALUES.map((value, i): Example => ({
    symbol: `${kind}_${i}`,
    effects: ['r a.x', 'r a.y'],
    requires: [exact('a.x', value), exact('a.y', other(value) as number)],
    ensures: [exact(kind === 'right' ? 'a.x' : 'a.y', value)],
  })));
  const programs = await lower(examples.map((e) => `export function ${e.symbol}(a: ${R}): boolean { return true; }`)
    .join('\n'), examples);
  const { members } = await rejected('read_field_number', programs);
  assert.deepEqual(members.sort(), VALUES.map((_, i) => `m_wrong_${i} ensures[0]`).sort());
});

const MINUSES = `export function minuses(x: number): number { return ${'- '.repeat(200)}x; }`;
let nested = 'x';
for (let n = 0; n < 199; n++) nested = `x > ${n} ? (${nested}) : x`;
const CONDITIONALS = `export function conditionals(x: number): number { return ${nested}; }`;

for (const [name, source, wrong] of [['minuses', MINUSES, 'result === -x'], ['conditionals', CONDITIONALS, 'result === 0']]) {
  test(`200 nested levels of ${name}`, LIMIT, async () => {
    for (const [claim, expected] of [['result === x', []], [wrong!, [`m_${name} ensures[0]`]]] as const) {
      const [fn] = await lower(source!, [{ symbol: name!, requires: ['x === x'], ensures: [claim] }]);
      assert.deepEqual((await rejected(`${name}_${expected.length}`, [fn!])).members, expected, claim);
    }
  });
}

// The option that a number program gets must not change a result (M2 design "Solver options").
const x = '(x: number): number';
const CONTRACTS: [boolean, string, string, string, Omit<Example, 'symbol'>][] = [
  [true, 'abs', x, 'return x < 0 ? -x : x;',
    { ensures: ['x !== x || result >= 0', 'x !== x || result === x || result === -x'] }],
  [true, 'ties_even', x, 'return x + 1;', {
    requires: ['x === 9007199254740992 || x === 9007199254740994'],
    ensures: ['x === 9007199254740994 || result === 9007199254740992', 'x === 9007199254740992 || result === 9007199254740996'],
  }],
  [true, 'overflow', x, 'return x + x;', { requires: ['x >= 1e308'], ensures: ['result === 1 / 0'] }],
  [true, 'zero_sign', x, 'return 1 / x;', { requires: ['x === 0'], ensures: ['result === 1 / 0 || result === -1 / 0'] }],
  [true, 'nan_value', '(): number', 'return 0 / 0;', { ensures: ['result !== result', '!(result === 0 / 0)'] }],
  [true, 'negative_zero', '(): number', 'return -0;', { ensures: ['result === 0', '1 / result === -1 / 0'] }],
  [false, 'abs_nan', x, 'return x < 0 ? -x : x;', { ensures: ['result >= 0'] }],
  [false, 'max_swapped', '(a: number, b: number): number', 'if (a > b) { return b; } return a;',
    { requires: ['a === a && b === b'], ensures: ['result >= b'] }],
  [false, 'less_equal', '(x: number, y: number): boolean', 'return x <= y;', { ensures: ['result === !(x > y)'] }],
  [false, 'zero_sign_false', x, 'return 1 / x;', { requires: ['x === 0'], ensures: ['result === 1 / 0'] }],
  [false, 'negate_zero', x, 'return 0 - x;', { requires: ['x === 0'], ensures: ['1 / result === 1 / -x'] }],
  [false, 'subtract_self', x, 'return x - x;', { requires: ['x === x'], ensures: ['result === 0'] }],
];

// The runner gives every program the solver option, so this stand-in for Java takes it out of the
// configuration again and starts Java. The runner compares the options in the result with the ones it
// sent, so the result gets the option back, but only if Silicon ran with exactly the others.
function javaWithoutOption(javaPath: string): string {
  return script(folder, 'java-without-option', `const fs = require("node:fs");
const args = process.argv.slice(2);
const file = (flag) => args[args.indexOf(flag) + 1];
const read = (flag) => JSON.parse(fs.readFileSync(file(flag), "utf8"));
const config = read("--config");
const option = config.siliconOptions.pop();
if (option !== "--proverConfigArgs=smt.relevancy=0") process.exit(9);
fs.writeFileSync(file("--config"), JSON.stringify(config));
const { status } = require("node:child_process").spawnSync(${JSON.stringify(javaPath)}, args, { stdio: "inherit" });
if (fs.existsSync(file("--output"))) {
  const result = read("--output");
  if (JSON.stringify(result.options) === JSON.stringify(config.siliconOptions)) result.options.push(option);
  else if (result.outcome !== "internal_error") process.exit(9);
  fs.writeFileSync(file("--output"), JSON.stringify(result));
}
process.exit(status ?? 1);`);
}

test('twelve contracts give the same results with and without the solver option', { timeout: 2_400_000 }, async () => {
  const programs = await lower(
    CONTRACTS.map(([, name, signature, body]) => `export function ${name}${signature} { ${body} }`).join('\n'),
    CONTRACTS.map(([, symbol, , , contract]) => ({ symbol, ...contract })),
  );
  const tools = hostTools();
  const without = { ...tools, javaPath: javaWithoutOption(tools.javaPath) };
  const decided = new Set<boolean>();
  for (const [i, fn] of programs.entries()) {
    const [holds, name] = CONTRACTS[i]!;
    const { text, obligations } = emitProgram(fn);
    assert.match(text, /^domain JSNumber /m, name);
    const programPath = join(folder, `option_${name}.vpr`);
    writeFileSync(programPath, text);
    for (const option of [true, false]) {
      const got = await runRunner({ ...(option ? tools : without), programPath, workDir: folder, timeoutMs: 60_000 });
      const at = `${name}, ${option ? 'with' : 'without'} the option: ${why(got)}`;
      if (!option && got.outcome === 'timeout') continue;
      assert.equal(got.outcome, holds ? 'success' : 'verification_failure', at);
      assert.deepEqual(judgeProof(obligations, got).unmatched, [], at);
      if (!option) decided.add(holds);
    }
  }
  assert.deepEqual([...decided].sort(), [false, true]);
});
