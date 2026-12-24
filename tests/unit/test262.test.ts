// The differential observation of the Test262 cases (spec section 11): each contract is run in the
// pinned Node. A true case holds for every candidate input that its preconditions admit, and some
// candidate input breaks a false one. No prover takes part.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { entryOf, inputs } from './helpers/qualification.ts';

const root = new URL('../../corpus/cases/', import.meta.url);
const CANDIDATES: Record<string, unknown[]> = {
  number: [0, -0, 1, -1, NaN, Infinity, -Infinity, 0.5, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE, -Number.MIN_VALUE, 2 ** 53],
  boolean: [true, false],
  // The last two are operands of the Test262 files about a zero divisor.
  bigint: [0n, 1n, -1n, 10n, 1000000000000000000n],
};

// The cases as the pinned compiler emits them: Node's own type stripping refuses a name with an escape.
function emitted(t: TestContext, ids: string[]): string {
  const out = mkdtempSync(join(tmpdir(), 'viper-ts-test262-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const cases = fileURLToPath(root);
  writeFileSync(join(out, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, target: 'es2022', module: 'esnext', types: [], rootDir: cases, outDir: 'js' },
    files: ids.map((id) => join(cases, id, 'src.ts')),
  }));
  const compiler = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url));
  execFileSync(process.execPath, [compiler, '-p', out]);
  writeFileSync(join(out, 'js/package.json'), '{"type":"module"}');
  return join(out, 'js');
}

test('every Test262 case says in Node what its contract claims', async (t) => {
  const ids = readdirSync(root).filter((id) => id.startsWith('t262-'));
  assert.ok(ids.length > 0);
  const { cases } = JSON.parse(readFileSync(new URL('../manifest.json', root), 'utf8'));
  const expected = new Map<string, string>(cases.map((c: { id: string; expected: { reasonCode: string } }) => [c.id, c.expected.reasonCode]));
  const compiled = emitted(t, ids);
  for (const id of ids) {
    const at = (file: string) => new URL(`${id}/${file}`, root);
    const module = await import(pathToFileURL(join(compiled, id, 'src.js')).href);
    const source = readFileSync(at('src.ts'), 'utf8');
    for (const { symbol, requires, ensures } of JSON.parse(readFileSync(at('contracts.json'), 'utf8')).targets) {
      const signature = new RegExp(`function ${symbol}\\(([^)]*)\\)`).exec(source)![1]!;
      const parameters = signature.split(',').filter(Boolean).map((one) => one.split(':').map((part) => part.trim()));
      const names = parameters.map(([name]) => name!);
      let inputs: unknown[][] = [[]];
      for (const [, type] of parameters) {
        assert.ok(CANDIDATES[type!], `${id}: no candidate inputs of type ${type}`);
        inputs = inputs.flatMap((head) => CANDIDATES[type!]!.map((value) => [...head, value]));
      }
      // The clauses are files of this repository. A parameter is never assigned in these cases,
      // and no clause uses old().
      const holds = (clause: string, args: unknown[], result?: unknown) =>
        new Function(...names, 'result', `return (${clause});`)(...args, result) as boolean;
      const admitted = inputs.filter((args) => requires.every((clause: string) => holds(clause, args)));
      assert.ok(admitted.length > 0, `${id}: no input meets the preconditions`);
      // A thrown value breaks every contract: the claim also says that the function has a result.
      const thrown: unknown[] = [];
      const broken = admitted.filter((args) => {
        let result: unknown;
        try {
          result = module[symbol](...args);
        } catch (error) {
          thrown.push(error);
          return true;
        }
        return !ensures.every((clause: string) => holds(clause, args, result) === true);
      });
      // Such a case is adapted from a file that expects a RangeError for every one of its operands.
      if (expected.get(id) === 'RUNTIME_ERROR') {
        assert.equal(thrown.length, admitted.length, id);
        assert.ok(thrown.every((error) => error instanceof RangeError), id);
      }
      if (id.startsWith('t262-true-')) assert.deepEqual(broken, [], id);
      else assert.ok(broken.length > 0, `${id}: no input breaks the contract`);
    }
  }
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
  assert.match(listed('return'), /block-scope\/return-from\/block-let\.js/);
  assert.match(listed('literal-boolean'), /types\/boolean\/S8\.3_A3\.js/);
  assert.match(listed('not'), /types\/boolean\/S8\.3_A3\.js/);
});
