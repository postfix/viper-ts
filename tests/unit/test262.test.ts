// The differential observation of the Test262 cases (spec section 11): each contract is run in the
// pinned Node. A true case holds for every candidate input that its preconditions admit, and some
// candidate input breaks a false one. No prover takes part.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../corpus/cases/', import.meta.url);
const CANDIDATES: Record<string, unknown[]> = {
  number: [0, -0, 1, -1, NaN, Infinity, -Infinity, 0.5, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE, -Number.MIN_VALUE, 2 ** 53],
  boolean: [true, false],
};

test('every Test262 case says in Node what its contract claims', async () => {
  const ids = readdirSync(root).filter((id) => id.startsWith('t262-'));
  assert.ok(ids.length > 0);
  for (const id of ids) {
    const at = (file: string) => new URL(`${id}/${file}`, root);
    const module = await import(at('src.ts').href);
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
      const broken = admitted.filter((args) => {
        const result = module[symbol](...args);
        return !ensures.every((clause: string) => holds(clause, args, result) === true);
      });
      if (id.startsWith('t262-true-')) assert.deepEqual(broken, [], id);
      else assert.ok(broken.length > 0, `${id}: no input breaks the contract`);
    }
  }
});
