// The heap cases of the corpus in the checks before lowering, which need no prover (M3 design "Tests"): every
// refused case that ends there gives its reason, and every case that ends later passes them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkClauses, parseClauses, readContracts } from '../../src/frontend/contracts.ts';
import { checkEffects } from '../../src/frontend/effects.ts';
import { openProject } from '../../src/frontend/project.ts';
import { checkFunction } from '../../src/frontend/subset.ts';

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

test('19 refused heap cases end in these checks', () => {
  assert.equal(refused.length, 19);
});

// Cases that contradict the design. Each needs a change of the case before it can run.
const BROKEN: Record<string, string> = {
  // Its two objects give the field `prop` the types boolean and number, which D4 refuses.
  't262-true-heap-literal': 'the case gives one field name two types (D4)',
};

// The reason that the three checks give in the order of verify, or null, and the rules that they used.
async function checks(id: string): Promise<{ reasonCode: string | null; rules: string[] }> {
  const folder = new URL(`cases/${id}/`, corpus);
  const [contract] = await readContracts(readFileSync(new URL('contracts.json', folder)));
  const project = await openProject({ projectFile: fileURLToPath(new URL('tsconfig.json', folder)), projectCompiler: 'skip' });
  try {
    const found = await project.target(contract!.file, contract!.symbol);
    const check = await project.analyze(() => checkFunction(found.node.getSourceFile(), found.node, found.checker, contract!, found));
    if (check.reasonCode !== null) return { reasonCode: check.reasonCode, rules: check.rules };
    if (checkEffects(contract!, check.parameters, check.records).length > 0) return { reasonCode: 'INVALID_CONTRACT', rules: [] };
    const parsed = await parseClauses([...contract!.requires, ...contract!.ensures]);
    const clauses = checkClauses(contract!, { parameters: check.parameters, returnType: check.returnType! }, parsed);
    return {
      reasonCode: clauses.rejections.length > 0 ? 'INVALID_CONTRACT' : null,
      rules: [...new Set([...check.rules, ...clauses.rules])].sort(),
    };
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
  const todo = BROKEN[id];
  test(`${id} passes the checks with the rules of the manifest`, { timeout: 600_000, ...(todo && { todo }) }, async () => {
    const found = await checks(id);
    assert.equal(found.reasonCode, null);
    // A case that ends before its program lists no rules.
    if (rules?.length) assert.deepEqual(found.rules, rules);
  });
}
