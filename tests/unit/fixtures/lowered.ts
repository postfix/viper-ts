// Takes TypeScript source and contract clauses through the real frontend into the typed form.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Identifier, Node } from 'typescript/ast';
import { checkClauses, namedConstants, parseClauses, type Clause, type TargetContract } from '../../../src/frontend/contracts.ts';
import { checkEffects } from '../../../src/frontend/effects.ts';
import { openProject } from '../../../src/frontend/project.ts';
import { checkFunction, type Extensions } from '../../../src/frontend/subset.ts';
import type { FunctionIr } from '../../../src/lower/ir.ts';
import { lowerFunction } from '../../../src/lower/lower.ts';
import { assertRules } from '../helpers/ir-rules.ts';
import { DIRECT } from '../../../src/confine.ts';

/** An effect is written as `w a.value` or `r b.value`. */
export interface Example { symbol: string; requires?: string[]; ensures?: string[]; effects?: string[] }

/** Where the clause `id` of the target stands in the made-up contracts.json. */
export const clauseSpan = (symbol: string, id: string) => {
  const at = [...`${symbol}.${id}`].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 1_000_003, 7);
  return { file: 'contracts.json', startUtf16: at, endUtf16: at + 1, startByte: at, endByte: at + 1 };
};

/** Each example must be accepted by the subset and clause checks. One compiler start for all of them. */
export async function lower(source: string, examples: Example[], extensions: Extensions = {}): Promise<FunctionIr[]> {
  return (await run(source, examples, true, undefined, extensions)) as FunctionIr[];
}

/**
 * For each example, what lowerFunction does without the checks before it: the name of its error, or
 * 'lowered'. Every parameter and the result count as bigint. `edit` can change the syntax tree of each
 * target before it is lowered.
 */
export async function lowerUnchecked(source: string, examples: Example[], edit?: (fn: Node) => void): Promise<string[]> {
  // The compiler reports most of these forms as errors, which would stop openProject.
  return (await run(`// @ts-nocheck\n${source}`, examples, false, edit)) as string[];
}

async function run(
  source: string, examples: Example[], checked: boolean, edit?: (fn: Node) => void, extensions: Extensions = {},
): Promise<(FunctionIr | string)[]> {
  const contracts = examples.map(({ symbol, requires = [], ensures = [], effects = [] }): TargetContract => {
    const clauses = (list: string, texts: string[]): Clause[] =>
      texts.map((text, n) => ({ id: `${list}[${n}]`, text, span: clauseSpan(symbol, `${list}[${n}]`) }));
    return { file: 'a.ts', symbol, requires: clauses('requires', requires), ensures: clauses('ensures', ensures),
      effects: effects.map((text) => {
        const [mode, root, field, elementField] = text.split(/[ .]/) as [string, string, string, string?];
        const access = mode === 'w' ? 'write' as const : 'read' as const;
        // `r a.[]` is an effect on the elements of a.
        return field === '[]' ? { root, elements: true as const, ...(elementField && { field: elementField }), mode: access } : { root, field, mode: access };
      }),
      effectSpans: effects.map((_, n) =>
        ({ root: clauseSpan(symbol, `effects[${n}].root`), field: clauseSpan(symbol, `effects[${n}].field`) })),
      invariants: [] };
  });
  const parsed = await parseClauses(contracts.flatMap((c) => [...c.requires, ...c.ensures]), DIRECT);
  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-lower-'));
  try {
    writeFileSync(join(dir, 'tsconfig.json'),
      '{"compilerOptions":{"strict":true,"target":"es2022","module":"es2022","allowUnreachableCode":true},"files":["a.ts"]}');
    writeFileSync(join(dir, 'a.ts'), source);
    const project = await openProject({ projectFile: join(dir, 'tsconfig.json'), projectCompiler: 'skip', start: DIRECT });
    try {
      const out: (FunctionIr | string)[] = [];
      for (const contract of contracts) {
        const target = await project.target('a.ts', contract.symbol);
        const lowered = project.analyze(async () => {
          if (!checked) {
            edit?.(target.node);
            const parameters = target.node.parameters
              .map((p) => ({ name: (p.name as Identifier).text, type: 'bigint' as const }));
            return lowerFunction(target, contract, { parameters, returnType: 'bigint' }, parsed);
          }
          const file = target.node.getSourceFile();
          const { readable, printsSeparatedLiterals, isLibrary, constants } = target;
          const check = await checkFunction(file, target.node, target.checker, contract, { readable, printsSeparatedLiterals, isLibrary, constants, runsAsScript: false, runsAsCommonJs: async () => false, packageOf: () => undefined },
            new Map(), { inferResult: true, constants: true, arrays: true, ...extensions });
          assert.deepEqual(check.rejections, [], contract.symbol);
          const returnType = check.returnType!;
          assert.deepEqual(checkEffects(contract, check.parameters, check.records), [], contract.symbol);
          const signature = {
            parameters: check.parameters, returnType, fields: check.fields,
            ...(check.returnNullable && { returnNullable: check.returnNullable }),
            ...(check.undefinedHidden && { undefinedHidden: true }),
            ...(check.returnLiterals && { returnLiterals: check.returnLiterals }),
            ...(check.localDomains && { localDomains: check.localDomains }),
            ...(check.constants && { constants: check.constants }),
            ...(check.math && { math: true }),
            ...(check.globals && { globals: check.globals }),
          };
          // The clauses are typed by the same signature as the lowering, as in analysis.ts: a result that can be
          // null or undefined is tagged, and no clause then wraps it.
          const moduleNames = await namedConstants(target, contract, parsed, []);
          const clauses = checkClauses(contract, { ...signature, moduleNames }, parsed);
          assert.deepEqual(clauses.rejections, []);
          const fn = await lowerFunction(target, contract, { ...signature, clauseConstants: clauses.constants }, parsed);
          assertRules(fn, [...check.rules, ...clauses.rules]);
          return fn;
        });
        out.push(checked ? await lowered : await lowered.then(() => 'lowered', (error: Error) => error.name));
      }
      return out;
    } finally {
      await project.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
