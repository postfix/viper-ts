// The rules that the front end records for each target of the corpus are those of the nodes in its lowered form,
// and the manifest lists them.
// The programs of the unit tests are held to this where they are lowered, in fixtures/.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CallExpression } from 'typescript/ast';
import { DIRECT } from '../../src/confine.ts';
import { callsOf } from '../../src/frontend/calls.ts';
import { checkClauses, namedConstants, parseClauses, readContracts, type TargetContract } from '../../src/frontend/contracts.ts';
import { openProject, type OpenProject } from '../../src/frontend/project.ts';
import { checkFunction, type CalleeEntry, type FunctionCheck } from '../../src/frontend/subset.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { lowerFunction, type Callee } from '../../src/lower/lower.ts';
import { assertRules } from './helpers/ir-rules.ts';

const corpus = new URL('../../corpus/', import.meta.url);
const { cases } = JSON.parse(readFileSync(new URL('manifest.json', corpus), 'utf8')) as
  { cases: { id: string; rules?: string[]; expected: { status: string; reasonCode: string | null; targets?: { reasonCode: string | null }[] } }[] };
// A refused case has no lowered form. A vacuous precondition is found after the lowering.
const lowered = cases.filter(({ expected }) =>
  !['UNSUPPORTED', 'INPUT_ERROR'].includes(expected.status) || expected.reasonCode === 'VACUOUS_CONTRACT');

interface Target { check: FunctionCheck; fn: FunctionIr; contract: TargetContract }

// The rules of all targets of a case.
async function targetsOf(project: OpenProject, contracts: TargetContract[]): Promise<string[]> {
  const used = new Set<string>();
  const parsed = await parseClauses(
    contracts.flatMap((c) => [...c.requires, ...c.ensures, ...c.invariants.flatMap((i) => i.clauses)]), DIRECT);
  const done = new Map<string, Target>();
  const target = async (file: string, symbol: string): Promise<Target> => {
    const key = `${file}:${symbol}`;
    const known = done.get(key);
    if (known) return known;
    const found = await project.target(file, symbol);
    const contract = contracts.find((c) => c.file === file && c.symbol === symbol)!;
    const entries = new Map<CallExpression, CalleeEntry>();
    const callees = new Map<CallExpression, Callee>();
    for (const { node, callee } of await callsOf(found, project)) {
      assert.ok(!('problem' in callee), key);
      // The rules of how the callee is reached, which no node of the target shows.
      for (const rule of callee.rules ?? []) used.add(rule);
      const index = contracts.findIndex((c) => c.file === callee.file && c.symbol === callee.symbol);
      const own = await target(callee.file, callee.symbol);
      entries.set(node, { signature: { target: index, check: own.check, effects: own.contract.effects } });
      callees.set(node, { file: callee.file, symbol: callee.symbol, target: index, fn: own.fn });
    }
    const result = await project.analyze(async () => {
      // The corpus runs with every gate open (tests/corpus/harness.ts).
      const check = await checkFunction(found.node.getSourceFile(), found.node, found.checker, contract, found, entries,
        { inferResult: true, constants: true, arrays: true, taggedArrays: true, recordArrays: true });
      assert.equal(check.reasonCode, null, key);
      const named = await namedConstants(found, contract, parsed, check.loops);
      const signature = {
        ...(check.constants && { constants: check.constants }),
        parameters: check.parameters, returnType: check.returnType!, fields: check.fields,
        ...(check.returnNullable && { returnNullable: check.returnNullable }),
        ...(check.undefinedHidden && { undefinedHidden: true }),
        ...(check.returnLiterals && { returnLiterals: check.returnLiterals }),
        ...(check.localDomains && { localDomains: check.localDomains }),
        ...(check.math && { math: true }),
      };
      const clauses = checkClauses(contract, { parameters: check.parameters, returnType: check.returnType!, ...(check.returnNullable && { returnNullable: check.returnNullable }),
        ...(check.undefinedHidden && { undefinedHidden: true }), ...(check.math && { math: true }), moduleNames: named }, parsed, check.loops);
      assert.deepEqual(clauses.rejections, [], key);
      const fn = await lowerFunction(found, contract, { ...signature, clauseConstants: clauses.constants }, parsed, check.loops, callees);
      assertRules(fn, [...check.rules, ...clauses.rules]);
      for (const rule of [...check.rules, ...clauses.rules]) used.add(rule);
      return { check, fn, contract };
    });
    done.set(key, result);
    return result;
  };
  for (const { file, symbol } of contracts) await target(file, symbol);
  return [...used].sort();
}

for (const { id, rules, expected } of lowered) {
  test(`${id} is lowered with the rules that the front end records`, { timeout: 600_000 }, async () => {
    const folder = new URL(`cases/${id}/`, corpus);
    const contracts = await readContracts(readFileSync(new URL('contracts.json', folder)));
    const project = await openProject({ projectFile: fileURLToPath(new URL('tsconfig.json', folder)), projectCompiler: 'skip', start: DIRECT });
    try {
      const used = await targetsOf(project, contracts);
      if (process.env.PRINT_RULES) console.error('RULES', id, JSON.stringify(used));
      // A case that ends before its program lists no rules, and a caller of an unproved callee makes none.
      if (rules?.length && !expected.targets?.some(({ reasonCode }) => reasonCode === 'CALLEE_NOT_PROVED')) {
        assert.deepEqual(used, rules);
      }
    } finally {
      await project.close();
    }
  });
}
