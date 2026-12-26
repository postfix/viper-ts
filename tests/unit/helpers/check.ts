// Runs checkFunction on the first function of a source text. Type errors are left in: project.ts stops on them,
// and the check must not rely on that.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { API } from 'typescript/async';
import { SyntaxKind, type FunctionDeclaration } from 'typescript/ast';
import { crashesCompiler } from '../../../src/frontend/precheck.ts';
import { checkFunction, type Extensions, type FunctionCheck } from '../../../src/frontend/subset.ts';

const api = new API({ cwd: tmpdir(), runExternalCode: false });
after(() => api.close());

export async function checkSource(
  source: string,
  effects: { root: string; field?: string; elements?: true }[] = [],
  files: Record<string, string> = {},
  extensions: Extensions = {},
): Promise<FunctionCheck> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viper-ts-check-')));
  try {
    const config = join(dir, 'tsconfig.json');
    writeFileSync(config, '{"compilerOptions":{"strict":true,"target":"es2022","module":"es2022","allowImportingTsExtensions":true,"noEmit":true},"files":["a.ts"]}');
    writeFileSync(join(dir, 'a.ts'), source);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const snapshot = await api.createSnapshot({ openProjects: [config] });
    const { program, checker } = snapshot.getConfiguredProject(config)!;
    const file = (await program.getSourceFile(join(dir, 'a.ts')))!;
    const fn = file.statements.find((s) => s.kind === SyntaxKind.FunctionDeclaration) as FunctionDeclaration;
    const readable = (path: string) => !crashesCompiler(readFileSync(path, 'utf8'));
    return await checkFunction(file, fn, checker, { effects, invariants: [] }, { readable, printsSeparatedLiterals: false, runsAsScript: false, runsAsCommonJs: async () => false, packageOf: () => undefined,
      // The library is what stands in the compiler's own folders.
      isLibrary: async (path: string) => path.includes('/node_modules/') || path.startsWith('bundled:') }, new Map(), extensions);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
