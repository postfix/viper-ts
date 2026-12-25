// What Z3 answers on the emitted programs of claims that it can and cannot decide, with the options of a run
// (M1 design "How a status is chosen"). The last claim is true by Fermat's last theorem, and Z3 gives up on it
// after some seconds. Where the body itself computes the cubes, Z3 runs into the time limit of the run instead.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMainProof } from '../../src/decision.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();

// name, body, the ensures clause, the states that are not PROVED and whether Z3 gave up on them.
// name, the ensures clause, whether a state is REJECTED and whether one is UNKNOWN because Z3 gave up.
const CASES: [string, string, boolean, boolean][] = [
  ['holds', 'result === x', false, false],
  ['fails', 'result !== x', true, false],
  ['fermat', 'x * x * x + y * y * y !== z * z * z', false, true],
];

test('a failed check says that Z3 gave up only when it did', { timeout: 900_000 }, async () => {
  const source = CASES.map(([name]) =>
    `export function ${name}(x: bigint, y: bigint, z: bigint): bigint { return x; }`).join('\n');
  const contracts = CASES.map(([symbol, clause]) =>
    ({ symbol, requires: ['x > 0n && y > 0n && z > 0n'], ensures: [clause] }));
  const functions = await lower(source, contracts);
  for (const [name, , rejected, givesUp] of CASES) {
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
    assert.equal(proof.obligations.some(({ gaveUp }) => gaveUp === true), givesUp, why);
  }
});
