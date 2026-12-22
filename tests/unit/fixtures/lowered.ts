// Takes TypeScript source and contract clauses through the real frontend into the typed form.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkClauses, parseClauses, type Clause, type TargetContract } from '../../../src/frontend/contracts.ts';
import { openProject } from '../../../src/frontend/project.ts';
import { checkFunction } from '../../../src/frontend/subset.ts';
import type { FunctionIr } from '../../../src/lower/ir.ts';
import { lowerFunction } from '../../../src/lower/lower.ts';

export interface Example { symbol: string; requires?: string[]; ensures?: string[] }

/** Where the clause `id` of the target stands in the made-up contracts.json. */
export const clauseSpan = (symbol: string, id: string) => {
  const at = [...`${symbol}.${id}`].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 1_000_003, 7);
  return { file: 'contracts.json', startUtf16: at, endUtf16: at + 1, startByte: at, endByte: at + 1 };
};

/** Each example must be accepted by the subset and clause checks. One compiler start for all of them. */
export async function lower(source: string, examples: Example[]): Promise<FunctionIr[]> {
  const contracts = examples.map(({ symbol, requires = [], ensures = [] }): TargetContract => {
    const clauses = (list: string, texts: string[]): Clause[] =>
      texts.map((text, n) => ({ id: `${list}[${n}]`, text, span: clauseSpan(symbol, `${list}[${n}]`) }));
    return { file: 'a.ts', symbol, requires: clauses('requires', requires), ensures: clauses('ensures', ensures),
      effects: [], invariants: [] };
  });
  const parsed = await parseClauses(contracts.flatMap((c) => [...c.requires, ...c.ensures]));
  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-lower-'));
  try {
    writeFileSync(join(dir, 'tsconfig.json'),
      '{"compilerOptions":{"strict":true,"target":"es2022","module":"es2022","allowUnreachableCode":true},"files":["a.ts"]}');
    writeFileSync(join(dir, 'a.ts'), source);
    const project = await openProject({ projectFile: join(dir, 'tsconfig.json'), projectCompiler: 'skip' });
    try {
      const out: FunctionIr[] = [];
      for (const contract of contracts) {
        const target = await project.target('a.ts', contract.symbol);
        out.push(await project.analyze(async () => {
          const file = target.node.getSourceFile();
          const check = await checkFunction(file, target.node, target.checker, contract);
          assert.deepEqual(check.rejections, [], contract.symbol);
          const returnType = check.returnType!;
          assert.deepEqual(checkClauses(contract, { parameters: check.parameters, returnType }, parsed).rejections, []);
          return lowerFunction(target, contract, { parameters: check.parameters, returnType }, parsed);
        }));
      }
      return out;
    } finally {
      await project.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
