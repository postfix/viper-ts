// The heap cases of the corpus in the checks before lowering, which need no prover (M3 design "Tests"): every
// refused case that ends there gives its reason, and every case that ends later passes them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkClauses, parseClauses, readContracts } from '../../src/frontend/contracts.ts';
import { checkEffects } from '../../src/frontend/effects.ts';
import { openProject } from '../../src/frontend/project.ts';
import { DIRECT } from '../../src/confine.ts';
import { check } from './helpers/project.ts';

interface Case {
  id: string;
  categories?: string[];
  rules?: string[];
  expected: { status: string; reasonCode: string | null };
}

const corpus = new URL('../../corpus/', import.meta.url);
const { cases } = JSON.parse(readFileSync(new URL('manifest.json', corpus), 'utf8')) as { cases: Case[] };
const heap = cases.filter(({ categories }) => categories?.includes('heap'));
// The compiler's error and the vacuous precondition are found by other steps.
const LATER = ['TYPE_ERROR', 'VACUOUS_CONTRACT'];
const HERE = ['UNSUPPORTED', 'INPUT_ERROR'];
const refused = heap.filter(({ expected }) => HERE.includes(expected.status) && !LATER.includes(expected.reasonCode!));

test('30 refused heap cases end in these checks', () => {
  assert.equal(refused.length, 30);
});

// The reason that the three checks give in the order of verify, or null, and the rules that they used, over every
// target in the order of the file: a case with a call uses rules of both.
async function checks(id: string): Promise<{ reasonCode: string | null; rules: string[] }> {
  const folder = new URL(`cases/${id}/`, corpus);
  const contracts = await readContracts(readFileSync(new URL('contracts.json', folder)));
  const project = await openProject({ projectFile: fileURLToPath(new URL('tsconfig.json', folder)), projectCompiler: 'skip', start: DIRECT });
  try {
    const bySymbol = Object.fromEntries(contracts.map((contract) => [contract.symbol, contract]));
    const rules = new Set<string>();
    for (const contract of contracts) {
      const found = await check(project, bySymbol, contract.symbol, contract.file, new Set(), { arrays: true, taggedArrays: true, recordArrays: true });
      for (const rule of found.rules) rules.add(rule);
      if (found.reasonCode !== null) return { reasonCode: found.reasonCode, rules: [...rules].sort() };
      if (checkEffects(contract, found.parameters, found.records).length > 0) return { reasonCode: 'INVALID_CONTRACT', rules: [] };
      const parsed = await parseClauses(
        [...contract.requires, ...contract.ensures, ...contract.invariants.flatMap(({ clauses }) => clauses)], DIRECT);
      const clauses = checkClauses(contract, { ...found, returnType: found.returnType! }, parsed, found.loops);
      if (clauses.rejections.length > 0) return { reasonCode: 'INVALID_CONTRACT', rules: [] };
      for (const rule of clauses.rules) rules.add(rule);
    }
    return { reasonCode: null, rules: [...rules].sort() };
  } finally {
    await project.close();
  }
}

for (const { id, expected } of refused) {
  test(`${id} is refused with ${expected.reasonCode}`, { timeout: 600_000 }, async () => {
    assert.equal((await checks(id)).reasonCode, expected.reasonCode);
  });
}

for (const { id, rules, expected } of heap) {
  if (HERE.includes(expected.status) && expected.reasonCode !== 'VACUOUS_CONTRACT') continue;
  test(`${id} passes the checks with the rules of the manifest`, { timeout: 600_000 }, async () => {
    const found = await checks(id);
    assert.equal(found.reasonCode, null);
    // A case that ends before its program lists no rules.
    if (rules?.length) assert.deepEqual(found.rules, rules);
  });
}
