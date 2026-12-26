// A project on disk, opened as verify opens it, with the check of a function and of the functions that it calls.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { callsOf } from '../../../src/frontend/calls.ts';
import type { TargetContract } from '../../../src/frontend/contracts.ts';
import { openProject, type OpenProject } from '../../../src/frontend/project.ts';
import { checkFunction, type CalleeEntry, type Extensions, type FunctionCheck } from '../../../src/frontend/subset.ts';
import { DIRECT } from '../../../src/confine.ts';

export function folder(t: TestContext, files: Record<string, string>, links: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'viper-ts-calls-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  for (const [path, to] of Object.entries(links)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(to, join(root, path));
  }
  return root;
}

export async function opened(t: TestContext, root: string, config = 'tsconfig.json'): Promise<OpenProject> {
  const project = await openProject({ projectFile: join(root, config), projectCompiler: 'skip', start: DIRECT });
  t.after(() => project.close());
  return project;
}

export const tsconfig = (compilerOptions: object = {}, include = ['src']) => JSON.stringify({
  compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', outDir: 'out', rootDir: 'src', types: [], ...compilerOptions },
  include,
});
export const MODULE = { 'package.json': '{"type":"module"}', 'tsconfig.json': tsconfig() };

export type Entries = Pick<TargetContract, 'effects' | 'invariants'>;
export const NONE: Entries = { effects: [], invariants: [] };

/**
 * Checks `symbol` of `file` as a run does: each function that it calls is checked first, with the contract in
 * `contracts`, under its name.
 */
export async function check(
  project: OpenProject, contracts: Record<string, Entries> = {}, symbol = 'f', file = 'src/main.ts', seen = new Set<string>(), open?: Extensions,
): Promise<FunctionCheck> {
  const found = await project.target(file, symbol);
  const contract = contracts[symbol] ?? NONE;
  seen.add(symbol);
  const callees = new Map<Parameters<typeof checkFunction>[5] extends ReadonlyMap<infer K, unknown> | undefined ? K : never, CalleeEntry>();
  for (const [i, { node, callee }] of (await callsOf(found, project)).entries()) {
    if ('problem' in callee) callees.set(node, callee);
    else if (seen.has(callee.symbol)) callees.set(node, { problem: `${symbol} and ${callee.symbol} are on one cycle` });
    else {
      const own = await check(project, contracts, callee.symbol, callee.file, new Set(seen), open);
      callees.set(node, own.reasonCode === null || own.reasonCode === 'MISSING_INVARIANT'
        ? { signature: { target: i, check: own, effects: (contracts[callee.symbol] ?? NONE).effects } }
        : { refused: i });
    }
  }
  return project.analyze(() => checkFunction(found.node.getSourceFile(), found.node, found.checker, contract, found, callees, open));
}
