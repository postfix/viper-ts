// Qualification of one compiler release: what the 7.1 API gives Viper-TS.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { API, DiagnosticCategory, SymbolFlags, TypeFlags, type APIOptions, type Program } from "typescript/async";
import {
  NodeFlags, SyntaxKind, type BinaryExpression, type CallExpression, type ExportDeclaration, type ExpressionStatement, type FunctionDeclaration,
  type Identifier, type NamedExports, type Node, type ParenthesizedExpression, type PrefixUnaryExpression,
  type SourceFile, type StringLiteral, type VariableStatement,
} from "typescript/ast";
import { isImportDeclaration } from "typescript/ast/is";
import { serverFS, type FileSystemCallbacks } from "typescript/fs";
import { HANG_MS } from "../unit/helpers/hang.ts";

const DIAGNOSTIC_CALLS = [
  "getConfigFileParsingDiagnostics", "getProgramDiagnostics", "getSyntacticDiagnostics",
  "getBindDiagnostics", "getSemanticDiagnostics", "getGlobalDiagnostics",
] as const;

// An outer limit so that a regression fails by name instead of hanging. It is
// generous: no wait inside a test depends on the speed of the machine.
const LIMIT = { timeout: HANG_MS };

function folder(t: TestContext, files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-api-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

/**
 * After the test, also one that reached its limit, kills the compilers. No hook
 * calls `api.close()` or another request: a stuck or just killed compiler may
 * never answer, and the run would hang. This kills every child of the process,
 * so the tests of this file must run one after another.
 */
function killAfter(t: TestContext): void {
  t.after(() => compilers().forEach(kill));
}

function client(t: TestContext, options: Exclude<APIOptions, { transport: unknown }>): API {
  const api = new API({ runExternalCode: false, ...options });
  killAfter(t);
  return api;
}

async function open(api: API, config: string) {
  const snapshot = await api.createSnapshot({ openProjects: [config] });
  const project = snapshot.getConfiguredProject(config);
  assert.ok(project, `no project for ${config}`);
  return project;
}

async function codes(program: Program, call: (typeof DIAGNOSTIC_CALLS)[number], file?: string): Promise<number[]> {
  const found = call === "getConfigFileParsingDiagnostics" || call === "getProgramDiagnostics" ||
    call === "getGlobalDiagnostics" ? await program[call]() : await program[call](file);
  // The design stops on errors, so each of these must be one.
  assert.deepEqual(found.map((d) => d.category), found.map(() => DiagnosticCategory.Error));
  return found.map((d) => d.code);
}

/** The calls that returned something, with the codes. */
async function diagnostics(program: Program): Promise<Record<string, number[]>> {
  const found: Record<string, number[]> = {};
  for (const call of DIAGNOSTIC_CALLS) {
    const list = await codes(program, call);
    if (list.length > 0) found[call] = list;
  }
  return found;
}

function identifiers(root: SourceFile): Identifier[] {
  const found: Identifier[] = [];
  const visit = (node: Node): void => {
    if (node.kind === SyntaxKind.Identifier) found.push(node as Identifier);
    node.forEachChild(visit);
  };
  root.forEachChild(visit);
  return found;
}

/** Each output file of one source file, by its path inside `dir`. */
async function emit(program: Program, dir: string, file: string): Promise<Record<string, string>> {
  const output = await program.getJavaScriptEmit([join(dir, file)]);
  assert.equal(output.emitSkipped, false);
  return Object.fromEntries([...output.outputFiles].map(([name, out]) => [name.slice(dir.length + 1), out.text]));
}

/** Callbacks that leave everything to the compiler's own file access, except `over`. */
function callbacks(over: Partial<FileSystemCallbacks> = {}): FileSystemCallbacks {
  return {
    readFile: serverFS.useOS, fileExists: serverFS.useOS, directoryExists: serverFS.useOS,
    getAccessibleEntries: serverFS.useOS, realpath: serverFS.useOS, stat: serverFS.useOS,
    writeFile: serverFS.error, removeFile: serverFS.error, ...over,
  };
}

test("symbols tell two variables with the same name apart", LIMIT, async (t) => {
  const source = "export function f(x: bigint): bigint {\n  const r = x;\n  { const r = true; r; }\n  return r;\n}\n";
  const dir = folder(t, { "tsconfig.json": "{}", "a.ts": source });
  const { program, checker } = await open(client(t, { cwd: dir }), join(dir, "tsconfig.json"));
  const file = (await program.getSourceFile(join(dir, "a.ts")))!;
  const names = identifiers(file).filter((id) => id.text === "r");
  const symbols = await checker.getSymbolAtLocation(names);
  assert.equal(names.length, 4);
  const [outer, inner] = [symbols[0]!, symbols[1]!];
  assert.notEqual(outer.id, inner.id);
  assert.deepEqual(symbols.map((s) => s!.id), [outer.id, inner.id, inner.id, outer.id]);
  const declaredAt = async (symbol: typeof outer) => (await symbol.declarations![0]!.resolve())!.pos;
  assert.equal(await declaredAt(outer), names[0]!.pos);
  assert.equal(await declaredAt(inner), names[1]!.pos);
});

test("types of parameters, results, variables and expressions", LIMIT, async (t) => {
  const source = [
    "type Big = bigint;",
    "export function f(a: Big, b: boolean, lit: 0n, union: 1n | 2n, opt?: bigint) {",
    "  const c = 0n;",
    "  let v: bigint | boolean = a;",
    "  return b ? v : -a + c;",
    "}",
  ].join("\n");
  const dir = folder(t, { "tsconfig.json": "{}", "a.ts": source });
  const { program, checker } = await open(client(t, { cwd: dir }), join(dir, "tsconfig.json"));
  const file = (await program.getSourceFile(join(dir, "a.ts")))!;
  const declaration = file.statements[1]!;
  const signature = await checker.getSignatureFromDeclaration(declaration);
  const parameters = await Promise.all(
    [0, 1, 2, 3, 4].map(async (i) => checker.typeToString(await checker.getParameterType(signature, i))),
  );
  assert.deepEqual(parameters, ["bigint", "boolean", "0n", "1n | 2n", "bigint | undefined"]);
  // The inferred result type is available, also when none is written. It follows narrowing.
  assert.equal(await checker.typeToString(await checker.getReturnTypeOfSignature(signature)), "bigint");

  const names = identifiers(file);
  const last = (name: string) => names.filter((id) => id.text === name).at(-1)!;
  const c = await checker.getTypeAtLocation(last("c"));
  assert.equal(c.flags, TypeFlags.BigIntLiteral);
  assert.equal((await checker.getBaseTypeOfLiteralType(c)).flags, TypeFlags.BigInt);
  // The use is narrowed to the assigned type; the symbol keeps the declared type.
  const use = last("v");
  assert.equal(await checker.typeToString(await checker.getTypeAtLocation(use)), "bigint");
  const symbol = (await checker.getSymbolAtLocation(use))!;
  assert.equal(await checker.typeToString(await checker.getTypeOfSymbol(symbol)), "bigint | boolean");
  const sum = await checker.getTypeAtLocation(last("c").parent);
  assert.equal(sum.flags, TypeFlags.BigInt);
});

test("syntax that differs only in flags, operators and modifiers is told apart", LIMIT, async (t) => {
  const source = [
    "export default async function* g<T>(a?: T, b = 1n, ...c: bigint[]) {}",
    "declare function d(): void;",
    "const k = 1n;",
    "let l = 1n;",
    "var v = 1n;",
    "using u = null;",
    "await using w = null;",
    "+v; -v; !v; ~v; ++v;",
    "v = v ** 2n; v += v; v == v; v === v; v && v; v ?? v;",
  ].join("\n");
  const dir = folder(t, { "tsconfig.json": "{}", "a.ts": source });
  const { program } = await open(client(t, { cwd: dir }), join(dir, "tsconfig.json"));
  const file = (await program.getSourceFile(join(dir, "a.ts")))!;
  const of = (kind: SyntaxKind) => file.statements.filter((statement) => statement.kind === kind);

  const [g, d] = of(SyntaxKind.FunctionDeclaration) as unknown as [FunctionDeclaration, FunctionDeclaration];
  const modifiers = (node: FunctionDeclaration) => [...node.modifiers!].map((modifier) => modifier.kind);
  assert.deepEqual(modifiers(g), [SyntaxKind.ExportKeyword, SyntaxKind.DefaultKeyword, SyntaxKind.AsyncKeyword]);
  assert.deepEqual(modifiers(d), [SyntaxKind.DeclareKeyword]);
  assert.deepEqual([g.asteriskToken?.kind, g.typeParameters?.length, g.body?.kind],
    [SyntaxKind.AsteriskToken, 1, SyntaxKind.Block]);
  assert.deepEqual([d.asteriskToken, d.typeParameters, d.body], [undefined, undefined, undefined]);
  assert.deepEqual(
    [...g.parameters].map((p) => [p.questionToken?.kind, p.initializer?.kind, p.dotDotDotToken?.kind]),
    [
      [SyntaxKind.QuestionToken, undefined, undefined],
      [undefined, SyntaxKind.BigIntLiteral, undefined],
      [undefined, undefined, SyntaxKind.DotDotDotToken],
    ],
  );

  // One syntax kind; only the flags differ, and `await using` is Const and Using.
  const mask = NodeFlags.Let | NodeFlags.Const | NodeFlags.Using;
  assert.deepEqual(
    (of(SyntaxKind.VariableStatement) as unknown as VariableStatement[]).map((s) => s.declarationList.flags & mask),
    [NodeFlags.Const, NodeFlags.Let, NodeFlags.None, NodeFlags.Using, NodeFlags.Const | NodeFlags.Using],
  );

  const operators = (of(SyntaxKind.ExpressionStatement) as unknown as ExpressionStatement[]).map(({ expression }) => {
    if (expression.kind === SyntaxKind.PrefixUnaryExpression) return (expression as PrefixUnaryExpression).operator;
    return (expression as BinaryExpression).operatorToken.kind;
  });
  assert.deepEqual(operators, [
    SyntaxKind.PlusToken, SyntaxKind.MinusToken, SyntaxKind.ExclamationToken, SyntaxKind.TildeToken,
    SyntaxKind.PlusPlusToken, SyntaxKind.EqualsToken, SyntaxKind.PlusEqualsToken, SyntaxKind.EqualsEqualsToken,
    SyntaxKind.EqualsEqualsEqualsToken, SyntaxKind.AmpersandAmpersandToken, SyntaxKind.QuestionQuestionToken,
  ]);
  const power = (of(SyntaxKind.ExpressionStatement)[5] as unknown as ExpressionStatement).expression as BinaryExpression;
  assert.equal((power.right as BinaryExpression).operatorToken.kind, SyntaxKind.AsteriskAsteriskToken);
});

test("every declaration of an overloaded or merged function, and the targets of an export list", LIMIT, async (t) => {
  const source = [
    "function o(x: bigint): void;",
    "function o(x: boolean): void;",
    "function o(x: bigint | boolean) {}",
    "interface o {}",
    "const k = 1n;",
    "export { o, k as renamed };",
  ].join("\n");
  const dir = folder(t, { "tsconfig.json": "{}", "a.ts": source });
  const { program, checker } = await open(client(t, { cwd: dir }), join(dir, "tsconfig.json"));
  const file = (await program.getSourceFile(join(dir, "a.ts")))!;
  const [first, second, third, merged, constant] = file.statements;
  const symbol = (await checker.getSymbolAtLocation((first as unknown as FunctionDeclaration).name!))!;
  const declarations = await Promise.all(symbol.declarations!.map(async (d) => (await d.resolve())!.pos));
  assert.deepEqual(declarations, [first!.pos, second!.pos, third!.pos, merged!.pos]);

  const list = (file.statements[5] as unknown as ExportDeclaration).exportClause as NamedExports;
  const exported = [...list.elements];
  assert.deepEqual(exported.map((e) => (e.name as Identifier).text), ["o", "renamed"]);
  const targets = await Promise.all(exported.map((e) => checker.getExportSpecifierLocalTargetSymbol(e)));
  const k = (await targets[1]!.declarations![0]!.resolve())!;
  assert.equal(targets[0]!.id, symbol.id);
  assert.deepEqual([k.kind, k.parent.parent.pos], [SyntaxKind.VariableDeclaration, constant!.pos]);
});

test("positions count UTF-16 units and not the byte order mark; CRLF counts as two", LIMIT, async (t) => {
  // "é" is 1 UTF-16 unit and 2 bytes; "𝕏" is 2 units and 4 bytes.
  const source = "/* é𝕏 */\r\nexport const s: bigint = true;\r\n";
  const dir = folder(t, { "tsconfig.json": "{}", "plain.ts": source, "bom.ts": `\uFEFF${source}` });
  const config = join(dir, "tsconfig.json");
  // Once with the compiler's own file access, once with contents from a callback,
  // decoded as TextDecoder does by default: without the byte order mark.
  const contents = (decode: (bytes: Buffer) => string) => callbacks({
    readFile: (path) => path.startsWith(dir) ? decode(readFileSync(path)) : serverFS.useOS,
  });
  const fromCallback = contents((bytes) => new TextDecoder().decode(bytes));
  for (const fs of [undefined, fromCallback]) {
    const { program } = await open(client(t, { cwd: dir, ...(fs && { fs }) }), config);
    for (const name of ["plain.ts", "bom.ts"]) {
      const file = (await program.getSourceFile(join(dir, name)))!;
      assert.equal(file.text, source, name);
      const statement = file.statements[0]!;
      assert.deepEqual([statement.pos, statement.getStart(file), statement.end], [0, 11, 41], name);
      const [error] = await program.getSemanticDiagnostics(join(dir, name));
      assert.deepEqual([error!.code, error!.pos, error!.end], [2322, 24, 25], name);
    }
    assert.deepEqual(await emit(program, dir, "bom.ts"), { "bom.js": "/* é𝕏 */\nexport const s = true;\n" });
  }
  // A callback must not pass the mark on: the compiler then counts it, while the
  // client's text does not have it, so every position is one too high.
  const { program } = await open(client(t, { cwd: dir, fs: contents((bytes) => bytes.toString("utf8")) }), config);
  const file = (await program.getSourceFile(join(dir, "bom.ts")))!;
  assert.equal(file.text, source);
  assert.equal(file.statements[0]!.end, 42);
  const [error] = await program.getSemanticDiagnostics(file.fileName);
  assert.deepEqual([error!.pos, error!.end], [25, 26]);
});

test("imports and path mappings resolve", LIMIT, async (t) => {
  const dir = folder(t, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@m/*": ["./lib/*"] } }, include: ["src"] }),
    "lib/k.ts": "export const k: bigint = 1n;\n",
    "src/near.ts": "export const near: boolean = true;\n",
    "src/main.ts": 'import { k } from "@m/k";\nimport { near } from "./near.js";\nexport const sum = near ? k : 0n;\n',
  });
  const { program, checker } = await open(client(t, { cwd: dir }), join(dir, "tsconfig.json"));
  const file = (await program.getSourceFile(join(dir, "src/main.ts")))!;
  const resolved: string[] = [];
  for (const statement of file.statements.filter(isImportDeclaration)) {
    const found = await program.getResolvedModuleFromModuleSpecifier(statement.moduleSpecifier as StringLiteral, file.fileName);
    resolved.push(found!.resolvedFileName);
  }
  assert.deepEqual(resolved, [join(dir, "lib/k.ts"), join(dir, "src/near.ts")]);
  const use = identifiers(file).filter((id) => id.text === "k").at(-1)!;
  const alias = (await checker.getSymbolAtLocation(use))!;
  const target = await checker.getAliasedSymbol(alias);
  assert.equal((await target.declarations![0]!.resolve())!.getSourceFile().fileName, join(dir, "lib/k.ts"));
  assert.deepEqual(await diagnostics(program), {});
});

test("packages resolve, and a linked package is reported under its real path", LIMIT, async (t) => {
  const dir = folder(t, {
    "tsconfig.json": JSON.stringify({ files: ["main.ts"] }),
    "main.ts": 'import { plain } from "plain";\nimport { linked } from "linked";\nexport const sum = plain + linked;\n',
    "node_modules/plain/package.json": '{"name":"plain","version":"1.0.0","exports":{".":{"types":"./t.d.ts"}}}',
    "node_modules/plain/t.d.ts": "export declare const plain: bigint;\n",
    "store/linked/package.json": '{"name":"linked","version":"2.0.0","types":"index.d.ts"}',
    "store/linked/index.d.ts": "export declare const linked: bigint;\n",
  });
  symlinkSync("../store/linked", join(dir, "node_modules/linked"));
  const asked: string[] = [];
  const fs = callbacks({ realpath: (path) => (asked.push(path), serverFS.useOS) });
  const { program } = await open(client(t, { cwd: dir, fs }), join(dir, "tsconfig.json"));
  const file = join(dir, "main.ts");
  const resolve = async (name: string) => (await program.getResolvedModule(file, name, 99))!;
  const plain = await resolve("plain");
  assert.equal(plain.resolvedFileName, join(dir, "node_modules/plain/t.d.ts"));
  assert.equal(plain.isExternalLibraryImport, true);
  assert.equal(plain.packageId!.version, "1.0.0");
  const linked = await resolve("linked");
  assert.equal(linked.resolvedFileName, join(dir, "store/linked/index.d.ts"));
  assert.equal(linked.originalPath, join(dir, "node_modules/linked/index.d.ts"));
  assert.ok(asked.includes(join(dir, "node_modules/linked/index.d.ts")), asked.join("\n"));
  assert.deepEqual(await diagnostics(program), {});
});

test("callbacks alone can answer for a project, with a link", LIMIT, async (t) => {
  // Nothing under this root is on disk, as when `reproduce` works from a bundle.
  const root = "/viper-ts-virtual";
  const files = new Map(Object.entries({
    [`${root}/tsconfig.json`]: '{"include":["src"]}',
    [`${root}/src/main.ts`]: 'import { p } from "p";\nexport const r = p;\n',
    [`${root}/store/p/package.json`]: '{"name":"p","types":"index.d.ts"}',
    [`${root}/store/p/index.d.ts`]: "export declare const p: bigint;\n",
  }));
  const real = (path: string) => path.replace(`${root}/node_modules/p`, `${root}/store/p`);
  const directories = () => new Set([...files.keys()].flatMap((name) => {
    const parts = name.split("/").slice(1, -1);
    return parts.map((_, i) => `/${parts.slice(0, i + 1).join("/")}`);
  }));
  const read: string[] = [];
  const inside = (path: string) => path === root || path.startsWith(`${root}/`);
  const fs = callbacks({
    readFile: (path) => (read.push(path), inside(path) ? files.get(real(path)) : serverFS.useOS),
    fileExists: (path) => inside(path) ? files.has(real(path)) : serverFS.useOS,
    directoryExists: (path) =>
      inside(path) ? directories().has(real(path)) || real(path) === `${root}/node_modules` : serverFS.useOS,
    getAccessibleEntries: (path) => {
      if (!inside(path)) return serverFS.useOS;
      const names = (all: Iterable<string>) =>
        [...all].filter((name) => dirname(name) === path).map((name) => name.slice(path.length + 1));
      return { files: names(files.keys()), directories: names(directories()), symlinks: undefined };
    },
    realpath: (path) => inside(path) ? real(path) : serverFS.useOS,
  });
  const { program } = await open(client(t, { cwd: root, fs }), `${root}/tsconfig.json`);
  const resolved = (await program.getResolvedModule(`${root}/src/main.ts`, "p", 99))!;
  assert.equal(resolved.resolvedFileName, `${root}/store/p/index.d.ts`);
  assert.deepEqual(await diagnostics(program), {});
  assert.ok(read.includes(`${root}/store/p/index.d.ts`), read.join("\n"));
  // The library files go through the callbacks too, so the snapshot sees them.
  const libraries = (await program.getSourceFileNames()).filter((name) => !inside(name));
  assert.ok(libraries.length > 0 && libraries.every((name) => read.includes(name)), read.join("\n"));
});

test("a file that the callbacks refuse is missing, except when fileExists still says yes", LIMIT, async (t) => {
  const dir = folder(t, {
    "imported.json": '{"files":["main.ts"]}',
    "listed.json": '{"files":["refused.ts","other.ts"]}',
    "main.ts": 'import { q } from "./refused.js";\nexport const r = q;\n',
    "other.ts": "export {};\n",
    // On disk, so that only the refusal can hide it.
    "refused.ts": "export const q: bigint = 1n;\n",
  });
  const refused = join(dir, "refused.ts");
  const cases: [string, boolean, Record<string, number[]>][] = [
    ["imported.json", false, { getSemanticDiagnostics: [2307] }],
    ["imported.json", true, { getSemanticDiagnostics: [2307] }],
    ["listed.json", false, { getProgramDiagnostics: [6053], getGlobalDiagnostics: [6053] }],
    // The file is left out and nothing says so. This is why a caller must ask
    // snapshot.check() and cannot rely on diagnostics.
    ["listed.json", true, {}],
  ];
  for (const [config, exists, expected] of cases) {
    const fs = callbacks({
      readFile: (path) => path === refused ? undefined : serverFS.useOS,
      fileExists: (path) => path === refused ? exists : serverFS.useOS,
    });
    const { program } = await open(client(t, { cwd: dir, fs }), join(dir, config));
    const name = `${config}, fileExists ${exists}`;
    assert.deepEqual(await diagnostics(program), expected, name);
    assert.equal((await program.getSourceFileNames() as readonly string[]).includes(refused), false, name);
  }
});

test("project references use the referenced source; its type errors show only in its own project", LIMIT, async (t) => {
  const dir = folder(t, {
    "tsconfig.json": JSON.stringify({ references: [{ path: "./lib" }], files: ["main.ts"] }),
    "main.ts": 'import { L } from "./lib/l.js";\nexport const m: bigint = L;\n',
    "lib/tsconfig.json": JSON.stringify({ compilerOptions: { composite: true, outDir: "out", rootDir: "." }, files: ["l.ts"] }),
    "lib/l.ts": "export const L = 2n;\nexport const bad: bigint = true;\n",
    // A stale build output that the compiler must not use.
    "lib/out/l.d.ts": "export declare const L: string;\n",
  });
  const api = client(t, { cwd: dir });
  const root = await open(api, join(dir, "tsconfig.json"));
  assert.deepEqual(root.program.getProjectReferences()!.map((r) => r.path), [join(dir, "lib")]);
  const own = (await root.program.getSourceFileNames()).filter((name) => name.startsWith(dir));
  assert.deepEqual(own, [join(dir, "lib/l.ts"), join(dir, "main.ts")]);
  assert.deepEqual(await diagnostics(root.program), {});
  assert.deepEqual(await codes(root.program, "getSemanticDiagnostics", join(dir, "lib/l.ts")), []);
  const lib = await open(api, join(dir, "lib/tsconfig.json"));
  assert.deepEqual(await diagnostics(lib.program), { getSemanticDiagnostics: [2322] });
});

test("options are reported after extends, without the compiler's defaults", LIMIT, async (t) => {
  const dir = folder(t, {
    "base.json": '{"compilerOptions":{"strictNullChecks":false}}',
    "tsconfig.json": '{"extends":"./base.json","files":["a.ts"]}',
    "plain.json": '{"files":["a.ts"]}',
    "a.ts": "export const s: string = null;\nawait 0;\nexport const m = import.meta;\n",
  });
  const api = client(t, { cwd: dir });
  const extended = await open(api, join(dir, "tsconfig.json"));
  assert.equal(extended.program.getCompilerOptions()["strictNullChecks"], false);

  const plain = await open(api, join(dir, "plain.json"));
  assert.deepEqual(Object.keys(plain.program.getCompilerOptions()), ["configFilePath"]);
  // The unwritten defaults of this release, seen through their effect: strict
  // null checks (2322), checking is on, `await` and `import.meta` are allowed
  // (module), and the library is the newest one (target).
  assert.deepEqual(await diagnostics(plain.program), { getSemanticDiagnostics: [2322] });
  const libraries = await plain.program.getSourceFileNames();
  assert.ok(libraries.some((name) => name.endsWith("/lib.es2026.full.d.ts")), libraries.join("\n"));
});

test("JavaScript output is returned in memory, also with noEmit or emitDeclarationOnly", LIMIT, async (t) => {
  const cases: [object, string][] = [
    [{}, "a.js"],
    [{ noEmit: true }, "a.js"],
    [{ emitDeclarationOnly: true, declaration: true }, "a.js"],
    [{ outDir: "out", rootDir: "." }, "out/a.js"],
  ];
  const api = client(t, { cwd: tmpdir() });
  for (const [compilerOptions, output] of cases) {
    const dir = folder(t, {
      "tsconfig.json": JSON.stringify({ compilerOptions, files: ["a.ts"] }),
      "a.ts": "export function f(x: bigint): bigint {\r\n  return x;\r\n}\r\n",
    });
    const { program } = await open(api, join(dir, "tsconfig.json"));
    assert.deepEqual(await emit(program, dir, "a.ts"), { [output]: "export function f(x) {\n    return x;\n}\n" });
    assert.deepEqual(readdirSync(dir).sort(), ["a.ts", "tsconfig.json"]);
  }
});

test("each diagnostics call that the design names reports its errors", LIMIT, async (t) => {
  const ok = { "a.ts": "export {};\n" };
  const cases: [string, object | string, Record<string, string>, Record<string, number[]>][] = [
    ["broken JSON", '{"compilerOptions":{},, }', ok, { getConfigFileParsingDiagnostics: [1136] }],
    ["unknown option", { compilerOptions: { foo: 1 } }, ok, { getConfigFileParsingDiagnostics: [5023] }],
    ["option conflict", { compilerOptions: { emitDeclarationOnly: true } }, ok, { getProgramDiagnostics: [5069] }],
    ["syntax", {}, { "a.ts": "export const = ;\n" }, { getSyntacticDiagnostics: [1134] }],
    ["bind", {}, { "a.ts": "export {};\nlet a = 1; let a = 2;\n" },
      { getBindDiagnostics: [2451, 2451], getSemanticDiagnostics: [2451, 2451] }],
    ["semantic", {}, { "a.ts": "export const s: bigint = true;\n" }, { getSemanticDiagnostics: [2322] }],
    ["global", { compilerOptions: { noLib: true } }, ok, { getGlobalDiagnostics: Array(10).fill(2318) }],
    // Why the design refuses noCheck.
    ["noCheck", { compilerOptions: { noCheck: true } }, { "a.ts": "export const s: bigint = true;\n" }, {}],
  ];
  const api = client(t, { cwd: tmpdir() });
  for (const [name, config, files, expected] of cases) {
    const dir = folder(t, { "tsconfig.json": typeof config === "string" ? config : JSON.stringify(config), ...files });
    const { program } = await open(api, join(dir, "tsconfig.json"));
    assert.deepEqual(await diagnostics(program), expected, name);
  }
});

test("the module format of a file under nodenext is reported", LIMIT, async (t) => {
  const cases: [string, string, number, string][] = [
    ["a.mts", "{}", 99, ""],
    ["a.ts", '{"type":"module"}', 99, "module"],
    ["a.ts", "{}", 1, ""],
    ["a.cts", "{}", 1, ""],
  ];
  const api = client(t, { cwd: tmpdir() });
  for (const [name, packageJson, format, type] of cases) {
    const dir = folder(t, {
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "nodenext" }, files: [name] }),
      "package.json": packageJson,
      [name]: "export const a = 1n;\n",
    });
    const { program } = await open(api, join(dir, "tsconfig.json"));
    const metadata = (await program.getSourceFileMetadata(join(dir, name)))!;
    assert.deepEqual([metadata.impliedNodeFormat, metadata.packageJsonType], [format, type], `${name} ${packageJson}`);
  }
});

test("contract clauses: one program over in-memory files shows every broken clause", LIMIT, async (t) => {
  // [text, syntax codes, statements as [kind, start of the expression, end of the statement, end of the expression]]
  const expression = SyntaxKind.ExpressionStatement;
  const cases: [string, number[], (number | undefined)[][]][] = [
    ["result === old(x)", [], [[expression, 0, 17, 17]]],
    ["  x > 0n\n", [], [[expression, 2, 8, 8]]],
    ["(x > 0n", [1005], [[expression, 0, 7, 7]]],
    ["x > 0n)", [1005], [[expression, 0, 6, 6]]],
    ["a) || (b", [1434, 1128, 1109, 1005], [[expression, 0, 1, 1], [expression, 3, 8, 8]]],
    ["x > 0n;", [], [[expression, 0, 7, 6]]],
    ["x > 0n // c", [], [[expression, 0, 6, 6]]],
    ["/* c */ x", [], [[expression, 8, 9, 9]]],
    ["a; b", [], [[expression, 0, 2, 1], [expression, 3, 4, 4]]],
    ["const q = 1", [], [[SyntaxKind.VariableStatement, undefined, 11, undefined]]],
    ["", [], []],
  ];
  const root = "/viper-ts-clauses";
  const files = new Map(cases.map(([text], i) => [`${root}/c${i}.ts`, text]));
  const fs = callbacks({
    readFile: (path) => files.get(path) ?? serverFS.useOS,
    fileExists: (path) => files.has(path) || serverFS.useOS,
    directoryExists: (path) => path === root || serverFS.useOS,
    realpath: (path) => path.startsWith(root) ? serverFS.identity : serverFS.useOS,
  });
  const program = await client(t, { cwd: "/", fs }).createProgram([...files.keys()], { noLib: true, noResolve: true });
  for (const [i, [text, errors, statements]] of cases.entries()) {
    const file = (await program.getSourceFile(`${root}/c${i}.ts`))!;
    assert.equal(file.text, text);
    assert.deepEqual(await codes(program, "getSyntacticDiagnostics", file.fileName), errors, text);
    const found = file.statements.map((statement) => {
      const inner = (statement as unknown as { expression?: Node }).expression;
      return [statement.kind, inner?.getStart(file), statement.end, inner?.end];
    });
    assert.deepEqual(found, statements, text);
  }
});

test("a clause with 5,000 nested pairs of parentheses is parsed", LIMIT, async (t) => {
  // More than the design's limit of 10,000 UTF-16 units lets through.
  const depth = 5_000;
  const root = "/viper-ts-deep";
  const text = `${"(".repeat(depth)}x${")".repeat(depth)}`;
  const fs = callbacks({
    readFile: (path) => path === `${root}/c.ts` ? text : serverFS.useOS,
    fileExists: (path) => path === `${root}/c.ts` || serverFS.useOS,
    directoryExists: (path) => path === root || serverFS.useOS,
    realpath: (path) => path.startsWith(root) ? serverFS.identity : serverFS.useOS,
  });
  const program = await client(t, { cwd: "/", fs }).createProgram([`${root}/c.ts`], { noLib: true, noResolve: true });
  const file = (await program.getSourceFile(`${root}/c.ts`))!;
  assert.deepEqual(await codes(program, "getSyntacticDiagnostics", file.fileName), []);
  assert.equal(file.statements.length, 1);
  let node: Node = (file.statements[0] as unknown as ExpressionStatement).expression;
  let pairs = 0;
  for (; node.kind === SyntaxKind.ParenthesizedExpression; pairs++) node = (node as ParenthesizedExpression).expression;
  assert.deepEqual([pairs, (node as Identifier).text], [depth, "x"]);
});

test("the JSON syntax tree keeps duplicate keys", LIMIT, async (t) => {
  const json = await client(t, { cwd: tmpdir() }).createSourceFile("x.json", '{"a":1,"a":2}');
  const statement = json.sourceFile.statements[0] as unknown as { expression: { properties: { name: { text: string } }[] } };
  assert.deepEqual(statement.expression.properties.map((p) => p.name.text), ["a", "a"]);
});

test("a content mapper's program runs only with runExternalCode", LIMIT, async (t) => {
  const dir = folder(t, {
    "tsconfig.json": JSON.stringify({ contentMappers: [{ package: "m", extensions: [".foo"] }], include: ["src"] }),
    "node_modules/m/package.json": JSON.stringify({
      name: "m", version: "1.0.0",
      typescript: { contentMapper: { exec: ["/bin/sh", "./mapper.sh"], extensions: [".foo"] } },
    }),
    "node_modules/m/mapper.sh": 'printf ran > "$(dirname "$0")/../../marker"\n',
    "src/a.ts": "export {};\n",
    "src/b.foo": "text\n",
  });
  const run = async (runExternalCode: boolean) => {
    const api = client(t, { cwd: dir, runExternalCode });
    const { program } = await open(api, join(dir, "tsconfig.json"));
    const found = await codes(program, "getProgramDiagnostics");
    // Each pass of the loop below would otherwise leave one more compiler.
    await api.close();
    return found;
  };
  assert.deepEqual(await run(false), [18068]);
  assert.equal(existsSync(join(dir, "marker")), false);
  // The control: the same project does start the program. It only writes the
  // marker and does not speak the protocol, hence 18099. The compiler gives a
  // mapper about 5 seconds to start and reports 18099 also when it gave up, so
  // the control is repeated until the program has run, at most 5 times.
  for (let pass = 1; !existsSync(join(dir, "marker")); pass++) {
    assert.ok(pass <= 5, "the content mapper's program did not run in 5 attempts");
    if (pass > 1) await sleep(1000, undefined, { signal: t.signal });
    assert.deepEqual(await run(true), [18099]);
  }
  assert.equal(readFileSync(join(dir, "marker"), "utf8"), "ran");
});

const bigSource = Array.from(
  { length: 100_000 },
  (_, i) => `export function f${i}(x: bigint): bigint { const y = x + ${i}n; return y * f0(y - 1n); }`,
).join("\n");

function compilers(): number[] {
  return readdirSync("/proc/self/task")
    .flatMap((task) => readFileSync(`/proc/self/task/${task}/children`, "utf8").split(" "))
    .filter(Boolean).map(Number);
}

/** Starts the client's compiler and returns its process id. */
async function start(api: API): Promise<number> {
  const before = new Set(compilers());
  await api.createSnapshot();
  const [pid] = compilers().filter((child) => !before.has(child));
  assert.ok(pid);
  return pid;
}

// No time limits here: a slow machine must not turn a wait into a failure.
// The signal ends the loop when the test reaches its limit.
async function gone(pid: number, signal: AbortSignal): Promise<void> {
  while (existsSync(`/proc/${pid}`)) await sleep(25, undefined, { signal });
}

/** Stops the process, so that it cannot answer a request sent afterwards. */
async function stop(pid: number, signal: AbortSignal): Promise<void> {
  process.kill(pid, "SIGSTOP");
  const stopped = () => readdirSync(`/proc/${pid}/task`)
    .every((task) => readFileSync(`/proc/${pid}/task/${task}/stat`, "utf8").includes(") T "));
  while (!stopped()) await sleep(1, undefined, { signal });
}

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

test("a compiler that exits at once fails the request, at the latest when the client is closed", LIMIT, async (t) => {
  const dir = folder(t);
  const started = join(dir, "started");
  writeFileSync(join(dir, "compiler"), `#!/bin/sh\n: > '${started}'\nexit 1\n`, { mode: 0o755 });
  const api = new API({ cwd: dir, tsserverPath: join(dir, "compiler") });
  killAfter(t);
  let ended = false;
  const request = api.createSnapshot().then(() => "resolved", () => "rejected").finally(() => (ended = true));
  while (!existsSync(started) && !ended) await sleep(25, undefined, { signal: t.signal });
  // Whether the request fails by itself depends on whether it was written before
  // or after the exit, so only close() is certain to end it.
  await api.close().catch(() => {});
  assert.equal(await request, "rejected");
  assert.ok(existsSync(started), "the stand-in compiler did not run");
});

test("a compiler that dies during a request leaves it pending until the client is closed", LIMIT, async (t) => {
  const dir = folder(t, { "a.ts": "export {};\n" });
  const api = new API({ cwd: dir, runExternalCode: false });
  killAfter(t);
  const pid = await start(api);
  t.after(() => kill(pid));
  await stop(pid, t.signal);
  let outcome = "pending";
  const request = api.createProgram([join(dir, "a.ts")], {})
    .then(() => (outcome = "resolved"), (error: Error) => (outcome = error.message));
  // The request is written in a setImmediate queued from a microtask. A kill
  // before the write would reject it with EPIPE.
  await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
  process.kill(pid, "SIGKILL");
  await gone(pid, t.signal);
  // No rejection and no event: only the caller's time limit ends the wait. A
  // slow machine cannot fail this, since it asserts that nothing happens.
  await sleep(1000);
  assert.equal(outcome, "pending");
  // close() itself rejects here, and it still settles the pending request.
  await assert.rejects(api.close(), /Connection is closed/);
  assert.match(await request, /connection got disposed/);
});

test("after the compiler died while idle, requests and close() reject", LIMIT, async (t) => {
  const api = new API({ cwd: folder(t), runExternalCode: false });
  killAfter(t);
  const pid = await start(api);
  process.kill(pid, "SIGKILL");
  await gone(pid, t.signal);
  await assert.rejects(api.createSnapshot(), /Connection is closed/);
  await assert.rejects(api.close(), /Connection is closed/);
});

test("SIGTERM is handled during an analysis, and closing the client ends the compiler", LIMIT, async (t) => {
  const dir = folder(t, { "big.ts": bigSource, "empty.ts": "export {};\n" });
  const script = fileURLToPath(new URL("./fixtures/typescript/interrupt.ts", import.meta.url));
  const child = spawn(process.execPath, [script, dir], { stdio: ["pipe", "pipe", "inherit"] });
  let output = "";
  const compiler = () => Number(/^compiler (\d+)\n/.exec(output)?.[1]);
  t.after(() => {
    child.kill("SIGKILL");
    if (compiler()) kill(compiler());
  });
  const exit = new Promise<number | null>((resolve) => child.on("close", resolve));
  const sent = new Promise<void>((resolve) => child.stdout.on("data", (data) => {
    output += data;
    if (output.includes("sent\n")) resolve();
  }));
  await Promise.race([sent, exit]);
  child.kill("SIGTERM");
  assert.equal(await exit, 143, output);
  // The handler ran while the request was unanswered. The analysis may finish
  // while the client closes, after the handler.
  assert.ok(output.startsWith(`compiler ${compiler()}\nsent\nsignal\n`), output);
  await gone(compiler(), t.signal);
});

test("the symbol of a called name leads to the function of an import, a re-export and its own file", LIMIT, async (t) => {
  const fn = "(): void { }\n";
  const dir = folder(t, {
    "tsconfig.json": '{"compilerOptions":{"strict":true,"module":"nodenext","types":[]},"files":["main.ts","other.ts"]}',
    "package.json": '{"type":"module"}',
    "main.ts": 'import { count } from "./count.js";\nimport { step } from "./barrel.js";\n' +
      `export function own${fn}export function f(): void { count(); step(); own(); }\n`,
    "count.ts": `export function count${fn}`,
    "barrel.ts": 'export { count as step } from "./count.js";\n',
    // The same names in another file.
    "other.ts": `export function count${fn}export function step${fn}export function own${fn}`,
  });
  const config = join(dir, "tsconfig.json");
  const { program, checker } = await open(client(t, { cwd: dir }), config);
  const file = (await program.getSourceFile(join(dir, "main.ts")))!;
  const names: Identifier[] = [];
  const visit = (node: Node): void => {
    if (node.kind === SyntaxKind.CallExpression) names.push((node as CallExpression).expression as Identifier);
    node.forEachChild(visit);
  };
  visit(file);
  const found: [boolean, string, string, number][] = [];
  for (const name of names) {
    const symbol = (await checker.getSymbolAtLocation(name))!;
    const alias = (symbol.flags & SymbolFlags.Alias) !== 0;
    const target = alias ? await checker.getAliasedSymbol(symbol) : symbol;
    const declaration = (await target.declarations![0]!.resolve())! as FunctionDeclaration;
    found.push([alias, basename(declaration.getSourceFile().fileName), declaration.name!.text, target.declarations!.length]);
  }
  assert.deepEqual(found, [[true, "count.ts", "count", 1], [true, "count.ts", "count", 1], [false, "main.ts", "own", 1]]);
});
