// What a source file of the host does that could run a text as code, load a module that the project selects or
// start a program (spec R-SEC-01). Read from the syntax tree, so comments and types are no findings.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  SyntaxKind, type CallExpression, type ElementAccessExpression, type ExportDeclaration, type Identifier,
  type ImportDeclaration, type Node, type StringLiteral,
} from "typescript/ast";
import { API } from "typescript/async";

// The modules that src may import beside its own files.
// `ajv` makes functions out of schemas with `new Function`: only the schemas of Viper-TS itself are given to it.
// The list of forms below is not complete; it is a guard against mistakes, not against a hostile author of src.
const MODULES = new Set([
  "ajv", "typescript/ast", "typescript/ast/scanner", "typescript/async", "typescript/fs",
  ...["crypto", "events", "fs", "fs/promises", "os", "path", "stream/consumers", "timers/promises", "url", "util"]
    .map((name) => `node:${name}`),
]);
// The files that may import another one, with what they may take from it and why.
const LISTED: Record<string, Record<string, string[]>> = {
  // Starts every program, without a shell.
  "process.ts": { "node:child_process": ["spawn"] },
  // Finds the installed packages; it loads none of them.
  "toolchain.ts": { "node:module": ["findPackageJSON"] },
  // The three below do not run on the host: they are the programs of the replay container. The harness runs
  // the inputs in a worker thread, so that it can end one that takes too long, and the hooks give Node the
  // host's table of which file an import of the project means.
  "evidence/harness.mjs": { "node:worker_threads": ["Worker"] },
  "evidence/harness-worker.mjs": { "node:worker_threads": ["parentPort", "workerData"] },
  "evidence/hooks.mjs": { "node:module": ["registerHooks"] },
};
// Names through which text becomes code, a module is loaded by a computed name, or something is downloaded.
const NAMES = new Set(["eval", "Function", "require", "createRequire", "getBuiltinModule", "fetch", "WebSocket"]);
const DOWNLOADERS = new Set(["npm", "npx", "yarn", "pnpm", "curl", "wget"]);

const own = (specifier: string) => /^\.\.?\//.test(specifier);

function findings(file: string, root: Node): string[] {
  const found: string[] = [];
  const imported = (specifier: string, names: string[] | null) => {
    const listed = LISTED[file]?.[specifier];
    if (own(specifier) || MODULES.has(specifier) || (names !== null && listed && names.every((name) => listed.includes(name)))) return;
    found.push(`imports ${specifier}`);
  };
  const visit = (node: Node, parent: Node) => {
    if (node.kind === SyntaxKind.ImportDeclaration) {
      const { importClause, moduleSpecifier } = node as ImportDeclaration;
      if (importClause?.phaseModifier === SyntaxKind.TypeKeyword) return;
      const bindings = importClause?.namedBindings;
      const elements = !importClause?.name && bindings && "elements" in bindings ? bindings.elements : null;
      imported((moduleSpecifier as StringLiteral).text, elements && elements.map((one) => (one.propertyName ?? one.name).text));
      return;
    }
    if (node.kind === SyntaxKind.ExportDeclaration) {
      const { isTypeOnly, moduleSpecifier } = node as ExportDeclaration;
      if (moduleSpecifier && !isTypeOnly) imported((moduleSpecifier as StringLiteral).text, null);
    }
    if (node.kind === SyntaxKind.CallExpression && (node as CallExpression).expression.kind === SyntaxKind.ImportKeyword) {
      const [argument] = (node as CallExpression).arguments;
      if (argument?.kind !== SyntaxKind.StringLiteral) found.push("import() of a computed name");
      else imported((argument as StringLiteral).text, null);
    }
    if (node.kind === SyntaxKind.Identifier && NAMES.has((node as Identifier).text) && parent.kind !== SyntaxKind.TypeReference) {
      found.push(`uses ${(node as Identifier).text}`);
    }
    if (node.kind === SyntaxKind.ElementAccessExpression) {
      const key = (node as ElementAccessExpression).argumentExpression;
      if (key.kind === SyntaxKind.StringLiteral && NAMES.has((key as StringLiteral).text)) found.push(`uses ${(key as StringLiteral).text}`);
    }
    if (node.kind === SyntaxKind.StringLiteral && DOWNLOADERS.has((node as StringLiteral).text)) {
      found.push(`names ${(node as StringLiteral).text}`);
    }
    node.forEachChild((child) => { visit(child, node); });
  };
  visit(root, root);
  return found;
}

/** The findings in `files`, each with the file's path from `root`. */
export async function forbidden(root: string, files: string[]): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-syntax-"));
  const api = new API({ cwd: dir, runExternalCode: false });
  try {
    const project = join(dir, "tsconfig.json");
    writeFileSync(project, JSON.stringify({ compilerOptions: { allowJs: true, noEmit: true, noLib: true, noResolve: true, types: [] }, files }));
    const { program } = (await api.createSnapshot({ openProjects: [project] })).getProjects()[0]!;
    const found: string[] = [];
    for (const file of files) {
      const source = await program.getSourceFile(file);
      if (!source) throw new Error(`the compiler gives no syntax tree of ${file}`);
      const name = relative(root, file);
      found.push(...findings(name, source).map((what) => `${name}: ${what}`));
    }
    return found;
  } finally {
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
