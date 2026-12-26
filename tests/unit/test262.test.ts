// The differential observation of the Test262 cases (spec section 11): each contract is run in the
// pinned Node. A true case holds for every candidate input that its preconditions admit, and some
// candidate input breaks a false one. No prover takes part.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { entryOf, inputs } from './helpers/qualification.ts';

const root = new URL('../../corpus/cases/', import.meta.url);
const CANDIDATES: Record<string, unknown[]> = {
  number: [0, -0, 1, -1, 3, NaN, Infinity, -Infinity, 0.5, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE, -Number.MIN_VALUE, 2 ** 53],
  boolean: [true, false],
  // The last two are operands of the Test262 files about a zero divisor.
  bigint: [0n, 1n, -1n, 10n, 1000000000000000000n],
};

interface Target { file: string; symbol: string; requires: string[]; ensures: string[] }

const targetsOf = (cases: string, id: string): Target[] => JSON.parse(readFileSync(join(cases, id, 'contracts.json'), 'utf8')).targets;

// Every choice of one value from each list.
const combined = (lists: unknown[][]): unknown[][] =>
  lists.reduce<unknown[][]>((heads, list) => heads.flatMap((head) => list.map((value) => [...head, value])), [[]]);

// The makers of the candidates of one parameter. A record type is an interface of the file with scalar fields,
// and each call gets a new object, because the function can write it. Two parameters are never one object.
function candidatesOf(type: string, source: string, where: string): (() => unknown)[] {
  if (CANDIDATES[type]) return CANDIDATES[type].map((value) => () => value);
  const body = new RegExp(`interface ${type} \\{([^}]*)\\}`).exec(source)?.[1];
  assert.ok(body, `${where}: no candidate inputs of type ${type}`);
  const fields = body.split(/[;\n]/).map((one) => one.split(':').map((part) => part.trim())).filter(([name]) => name);
  for (const [, field] of fields) assert.ok(CANDIDATES[field!], `${where}: no candidate inputs of type ${field}`);
  return combined(fields.map(([, field]) => CANDIDATES[field!]!))
    .map((values) => () => Object.fromEntries(fields.map(([name], i) => [name, values[i]])));
}

// The cases as the pinned compiler emits them: Node's own type stripping refuses a name with an escape.
function emitted(t: TestContext, cases: string, ids: string[]): string {
  const out = mkdtempSync(join(tmpdir(), 'viper-ts-test262-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  writeFileSync(join(out, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, target: 'es2022', module: 'esnext', types: [], rootDir: cases, outDir: 'js' },
    // A target can be in a file that src.ts does not import.
    files: ids.flatMap((id) => [...new Set(['src.ts', ...targetsOf(cases, id).map(({ file }) => file)])].map((file) => join(cases, id, file))),
  }));
  const compiler = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url));
  execFileSync(process.execPath, [compiler, '-p', out]);
  writeFileSync(join(out, 'js/package.json'), '{"type":"module"}');
  return join(out, 'js');
}

interface Observed { id: string; symbol: string; admitted: number; broken: number; thrown: unknown[] }

// What Node does with each target of each case, for every candidate input that its preconditions admit.
async function observe(t: TestContext, cases: string, ids: string[]): Promise<Observed[]> {
  const compiled = emitted(t, cases, ids);
  const found: Observed[] = [];
  for (const id of ids) {
    for (const { file, symbol, requires, ensures } of targetsOf(cases, id)) {
      const module = await import(pathToFileURL(join(compiled, id, file.replace(/\.ts$/, '.js'))).href);
      const source = readFileSync(join(cases, id, file), 'utf8');
      const declaration = new RegExp(`(?:function\\s+${symbol}|(?:const|let)\\s+${symbol}\\s*=)\\s*\\(([^)]*)\\)`).exec(source);
      assert.ok(declaration, `${id} ${symbol}: no supported function declaration`);
      const parameters = declaration[1]!.split(',').filter(Boolean).map((one) => one.split(':').map((part) => part.trim()));
      const names = parameters.map(([name]) => name!);
      const inputs = combined(parameters.map(([, type]) => candidatesOf(type!, source, `${id} ${symbol}`))) as (() => unknown)[][];
      // The clauses are files of this repository. No clause uses old(). A clause sees the argument as the caller
      // gave it, also where the function assigns its parameter.
      const holds = (clause: string, args: unknown[], result?: unknown) =>
        new Function(...names, 'result', `return (${clause});`)(...args, result) as boolean;
      const admitted = inputs.filter((make) => {
        const args = make.map((one) => one());
        return requires.every((clause) => holds(clause, args));
      });
      // A thrown value breaks every contract: the claim also says that the function has a result.
      const thrown: unknown[] = [];
      const broken = admitted.filter((make) => {
        const args = make.map((one) => one());
        const run = module[symbol] ?? module.default;
        assert.ok(typeof run === 'function', `${id} ${symbol}: no exported function binding`);
        let result: unknown;
        try {
          result = run(...args);
        } catch (error) {
          thrown.push(error);
          return true;
        }
        return !ensures.every((clause) => holds(clause, args, result) === true);
      });
      found.push({ id, symbol, admitted: admitted.length, broken: broken.length, thrown });
    }
  }
  return found;
}

test('every Test262 case says in Node what its contract claims', async (t) => {
  const ids = readdirSync(root).filter((id) => id.startsWith('t262-'));
  assert.ok(ids.length > 0);
  const { cases } = JSON.parse(readFileSync(new URL('../manifest.json', root), 'utf8'));
  const expected = new Map<string, string>(cases.map((c: { id: string; expected: { reasonCode: string } }) => [c.id, c.expected.reasonCode]));
  for (const { id, symbol, admitted, broken, thrown } of await observe(t, fileURLToPath(root), ids)) {
    assert.ok(admitted > 0, `${id} ${symbol}: no input meets the preconditions`);
    // Such a case is adapted from a file that expects a RangeError for every one of its operands.
    if (expected.get(id) === 'RUNTIME_ERROR') {
      assert.equal(thrown.length, admitted, id);
      assert.ok(thrown.every((error) => error instanceof RangeError), id);
    }
    if (id.startsWith('t262-true-')) assert.equal(broken, 0, `${id} ${symbol}`);
    else assert.ok(broken > 0, `${id} ${symbol}: no input breaks the contract`);
  }
});

test('a target in another file and one with a record parameter are run in Node', async (t) => {
  const cases = mkdtempSync(join(tmpdir(), 'viper-ts-observed-'));
  t.after(() => rmSync(cases, { recursive: true, force: true }));
  const target = (file: string, symbol: string, ensures: string[], requires: string[] = []) =>
    ({ file, symbol, requires, ensures, effects: [], invariants: [] });
  const write = (id: string, files: Record<string, string>, targets: object[]) => {
    mkdirSync(join(cases, id));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cases, id, name), text);
    writeFileSync(join(cases, id, 'contracts.json'), JSON.stringify({ schemaVersion: 1, targets }));
  };
  // g is reached through a re-export; h only stands in the contracts.
  write('files', {
    'src.ts': 'import { k } from "./barrel.js";\nexport function f(): number { return k(); }\n',
    'barrel.ts': 'export { g as k } from "./g.js";\n',
    'g.ts': 'export function g(): number { return 1; }\n',
    'h.ts': 'export function f(x: number): number { return x; }\n',
  }, [target('g.ts', 'g', ['result === 2']), target('h.ts', 'f', ['result === x'], ['x === x']), target('src.ts', 'f', ['result === 1'])]);
  write('records', {
    'src.ts': `interface Obj { foo: number; on: boolean }
export function set(arg: Obj): number { arg.foo = 7; return arg.foo; }
export function get(arg: Obj): number { return arg.foo; }
`,
  }, [
    target('src.ts', 'set', ['arg.foo === 7', 'result === 7']),
    target('src.ts', 'get', ['result === 0'], ['arg.foo === 0']),
    target('src.ts', 'get', ['result === 0'], ['arg.on']),
  ]);
  const found = (await observe(t, cases, ['files', 'records']))
    .map(({ id, symbol, admitted, broken }) => [id, symbol, admitted > 0, broken > 0]);
  assert.deepEqual(found, [
    ['files', 'g', true, true], ['files', 'f', true, false], ['files', 'f', true, false],
    ['records', 'set', true, false], ['records', 'get', true, false], ['records', 'get', true, true],
  ]);
});

test('the files of the pinned commit that apply to a scalar rule have a case', () => {
  const { folders, files } = JSON.parse(readFileSync(new URL('../test262.json', root), 'utf8'));
  const cases = (file: string): string[] => files.find((one: { file: string }) => one.file === `test/language/${file}`)?.cases ?? [];
  const separators = 'literals/numeric/numeric-separators/numeric-separator-literal-dd-dot-dd-ep-sign-plus-';
  for (const file of [
    'block-scope/return-from/block-let.js', 'block-scope/return-from/block-const.js',
    'block-scope/shadowing/dynamic-lookup-in-and-through-block-contexts.js',
    'expressions/modulus/bigint-modulo-zero.js', 'expressions/division/bigint-complex-infinity.js',
    `${separators}dd-nsl-dd.js`, `${separators}dds-nsl-dd.js`,
    'types/boolean/S8.3_A1_T1.js', 'types/boolean/S8.3_A1_T2.js', 'types/boolean/S8.3_A3.js',
    'expressions/grouping/S11.1.6_A3_T1.js', 'expressions/grouping/S11.1.6_A3_T2.js',
  ]) assert.ok(cases(file).length > 0, file);
  for (const folder of ['types/boolean', 'expressions/grouping']) assert.ok(folders.includes(`test/language/${folder}`), folder);
  assert.equal(files.filter((one: { file: string }) => /language\/(types\/boolean|expressions\/grouping)\//.test(one.file)).length, 14);
  const found = inputs();
  const listed = (rule: string) => entryOf(found.rules.find((one) => one.id === rule)!, found).test262.files.join(' ');
  const returns = ['return', 'return-boolean', 'return-number'].map(listed).join(' ');
  assert.match(returns, /block-scope\/return-from\/block-let\.js/);
  assert.match(listed('literal-boolean'), /types\/boolean\/S8\.3_A3\.js/);
  assert.match(listed('not'), /types\/boolean\/S8\.3_A3\.js/);
});


test('a typed arrow and a default-exported function run through their exported bindings', async (t) => {
  const cases = mkdtempSync(join(tmpdir(), 'viper-ts-bindings-'));
  t.after(() => rmSync(cases, { recursive: true, force: true }));
  const write = (id: string, files: Record<string, string>, targets: object[]) => {
    mkdirSync(join(cases, id));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cases, id, name), text);
    writeFileSync(join(cases, id, 'contracts.json'), JSON.stringify({ schemaVersion: 1, targets }));
  };
  const target = (file: string, symbol: string, requires: string[], ensures: string[]) =>
    ({ file, symbol, requires, ensures, effects: [], invariants: [] });
  write('arrow', {
    'src.ts': 'export const f = (value: number): number => value + 1;\n',
  }, [target('src.ts', 'f', ['value === 1'], ['result === 2'])]);
  write('default', {
    'src.ts': 'import imported from "./default.js";\nexport function f(): number { return imported(); }\n',
    'default.ts': 'export default function fName(): number { return 7; }\n',
  }, [target('default.ts', 'fName', [], ['result === 7']), target('src.ts', 'f', [], ['result === 7'])]);
  const found = (await observe(t, cases, ['arrow', 'default']))
    .map(({ id, symbol, admitted, broken }) => [id, symbol, admitted > 0, broken > 0]);
  assert.deepEqual(found, [
    ['arrow', 'f', true, false],
    ['default', 'fName', true, false], ['default', 'f', true, false],
  ]);
});
