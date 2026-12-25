// What Z3 answers on the emitted programs of claims that it can and cannot decide, with the options of a run
// (M1 design "How a status is chosen"). Both claims about sums of cubes are beyond it: one is true by Fermat's
// last theorem, and one is false, as 42 is a sum of three cubes, but only of numbers with 17 digits.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMainProof } from '../../src/decision.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();

// name, body, the ensures clause, the states that are not PROVED and whether Z3 gave up on them.
const CASES: [string, string, string, boolean, boolean][] = [
  ['holds', 'return x + y + z;', 'result === x + y + z', false, false],
  ['fails', 'return x + y + z;', 'result === x + y', true, false],
  ['fermat', 'return x * x * x + y * y * y !== z * z * z;', 'result === true', true, true],
  ['cubes42', 'return x * x * x + y * y * y + z * z * z !== 42n;', 'result === true', true, true],
];

test('a failed check says that Z3 gave up only when it did', { timeout: 900_000 }, async () => {
  const source = CASES.map(([name, body]) => `export function ${name}(x: bigint, y: bigint, z: bigint): ` +
    `${body.includes('!==') ? 'boolean' : 'bigint'} { ${body} }`).join('\n');
  const contracts = CASES.map(([symbol, , clause]) =>
    ({ symbol, requires: symbol === 'cubes42' ? [] : ['x > 0n && y > 0n && z > 0n'], ensures: [clause] }));
  const functions = await lower(source, contracts);
  for (const [name, , , rejected, gaveUp] of CASES) {
    const fn = functions.find((found) => found.name === name)!;
    const { text, obligations } = emitProgram(fn);
    const got = await run(folder, name, text);
    const members = got.result?.checkedMembers ?? [];
    // readMainProof keeps what analysis.ts adds to an obligation, which this test does not read.
    const listed = obligations.map((obligation) => ({ ...obligation, origin: 'source' as const, sourceSha256: '' }));
    const proof = readMainProof({ run: got, members }, listed);
    const why = got.log.toString() + JSON.stringify(got.result?.errors);
    assert.equal(proof.failure, null, why);
    assert.equal(proof.obligations.some(({ state }) => state === 'REJECTED'), rejected, why);
    assert.equal(proof.gaveUp, gaveUp, why);
  }
});
