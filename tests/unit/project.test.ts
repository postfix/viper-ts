import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import childProcess from "node:child_process";
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { API, DiagnosticCategory, Program } from "typescript/async";
import { openProject, ProjectError, watched, type OpenOptions, type OpenProject, type ProjectTarget } from "../../src/frontend/project.ts";
import { sha256 } from "../../src/hash.ts";
import { SnapshotError } from "../../src/frontend/snapshot.ts";
import { DIRECT } from "../../src/confine.ts";
import { gone as ended } from "./helpers/gone.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { waitFor } from "./helpers/wait.ts";

// Each test starts a compiler, which on a busy machine takes long.
const LIMIT = { timeout: HANG_MS };

// The paths under which the snapshot holds the files of the project. It names them from the lowest
// folder that contains all files read, which can be above <dir> when a parent folder has a package.json.
function savedFiles(project: OpenProject) {
  const { files, projectPath, links } = project.snapshot.contents();
  const name = (path: string) => join(projectPath, path);
  return {
    hash: (path: string) => files.find((saved) => saved.path === name(path))?.sha256,
    linked: (path: string, target: string) => links.some((link) => link.path === name(path) && link.target === name(target)),
  };
}

// A project in <dir>/app.
function folder(t: TestContext, files: Record<string, string>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-project-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => join(dir, "app", path);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
  }
  mkdirSync(at("."), { recursive: true });
  const link = (path: string, target: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    symlinkSync(target, at(path));
  };
  return { at, link };
}

async function open(t: TestContext, projectFile: string, options: Partial<OpenOptions> = {}) {
  const project = await openProject({ projectFile, projectCompiler: "skip", start: DIRECT, ...options });
  t.after(() => project.close());
  return project;
}

const ABS = "export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}";

test("finds a function: its node, checker, span without the comment before it, and JavaScript", LIMIT, async (t) => {
  const before = "\uFEFF// é\n/** doc */\n";
  const source = `${before}${ABS}\n`;
  const p = folder(t, { "tsconfig.json": '{"compilerOptions":{"noEmit":true}}', "src/abs.ts": source });
  const project = await open(t, p.at("tsconfig.json"));
  const target = await project.target("src/abs.ts", "abs");
  // Without the byte order mark in UTF-16 units; with it (3 bytes, and é takes 2) in bytes.
  const start = before.length - 1;
  const span = {
    file: "src/abs.ts", startUtf16: start, endUtf16: start + ABS.length,
    startByte: start + 4, endByte: start + 4 + ABS.length,
  };
  assert.deepEqual(target.span, span);
  assert.deepEqual(target.position(target.node), span);
  assert.equal(target.sourceSha256, sha256(source));
  assert.equal(target.relativePath, "src/abs.ts");
  assert.match(target.javascript!, /export function abs\(x\) \{/);
  const type = await project.analyze(async () => {
    const signature = await target.checker.getSignatureFromDeclaration(target.node);
    return target.checker.typeToString(await target.checker.getReturnTypeOfSignature(signature));
  });
  assert.equal(type, "bigint");
  project.snapshot.check();
  assert.deepEqual(project.diagnostics(), []);
});

const config = (compilerOptions: object, more: object = {}) => JSON.stringify({ compilerOptions, ...more });
const OK = { "a.ts": "export {};\n" };

const rejected = (reasonCode: string, message?: RegExp) => (error: unknown) => {
  assert.ok(error instanceof ProjectError, String(error));
  assert.equal(error.reasonCode, reasonCode, error.message);
  if (message) assert.match(error.message, message);
  return true;
};

async function refused(t: TestContext, files: Record<string, string>, reasonCode: string, message?: RegExp, name?: string) {
  const p = folder(t, files);
  await assert.rejects(open(t, p.at("tsconfig.json")), rejected(reasonCode, message), name);
}

test("accepts a configuration without strict, target and module, and each allowed module", LIMIT, async (t) => {
  for (const options of [{}, { module: "es2020", target: "es2020" }, { module: "es2022" }, { module: "preserve" }, { module: "nodenext" }]) {
    const p = folder(t, { "tsconfig.json": config(options), ...OK });
    await open(t, p.at("tsconfig.json"));
  }
});

test("refuses each compiler option that the rules do not allow", LIMIT, async (t) => {
  const cases: [object, RegExp][] = [
    [{ strict: false }, /strict/], [{ strictNullChecks: false }, /strictNullChecks/], [{ noImplicitAny: false }, /noImplicitAny/],
    [{ noCheck: true }, /noCheck/], [{ target: "es2019" }, /target/], [{ module: "commonjs" }, /module/],
    [{ module: "es2015" }, /module/],
  ];
  for (const [options, message] of cases) {
    const files = { "tsconfig.json": config(options), ...OK };
    await refused(t, files, "UNSUPPORTED_COMPILER_OPTIONS", message, JSON.stringify(options));
  }
  for (const name of ["strict", "strictNullChecks", "strictFunctionTypes", "strictBindCallApply",
    "strictPropertyInitialization", "strictBuiltinIteratorReturn", "noImplicitAny", "noImplicitThis",
    "useUnknownInCatchVariables"]) {
    const files = { "tsconfig.json": config({ [name]: false }), ...OK };
    await refused(t, files, "UNSUPPORTED_COMPILER_OPTIONS", new RegExp(`${name} must not`), name);
  }
  // Also when the option comes from a file that the configuration extends.
  await refused(t, { "base.json": config({ strict: false }), "tsconfig.json": '{"extends":"./base.json"}', ...OK },
    "UNSUPPORTED_COMPILER_OPTIONS", /strict/);
});

test("refuses a missing or broken tsconfig.json and errors in the options", LIMIT, async (t) => {
  await refused(t, { ...OK }, "INVALID_PROJECT", /tsconfig\.json/);
  await refused(t, { "tsconfig.json": '{"compilerOptions":{},, }', ...OK }, "INVALID_PROJECT");
  await refused(t, { "tsconfig.json": config({ foo: 1 }), ...OK }, "INVALID_PROJECT");
  await refused(t, { "tsconfig.json": config({ emitDeclarationOnly: true }), ...OK }, "INVALID_PROJECT");
  // TypeScript 7 has no such option to turn off: the compiler itself refuses it.
  await refused(t, { "tsconfig.json": config({ alwaysStrict: false }), ...OK }, "INVALID_PROJECT");
  const p = folder(t, {});
  await assert.rejects(open(t, p.at("none/tsconfig.json")), rejected("INVALID_PROJECT"));
});

test("refuses an error from each diagnostics call for the sources, with its position", LIMIT, async (t) => {
  const cases: [string, object, string][] = [
    ["syntax", {}, "export const = ;\n"],
    ["bind and semantic", {}, "export {};\nlet a = 1; let a = 2;\n"],
    ["semantic", {}, "export const s: bigint = true;\n"],
    ["global", { noLib: true }, "export {};\n"],
  ];
  for (const [name, options, source] of cases) {
    await refused(t, { "tsconfig.json": config(options), "a.ts": source }, "TYPE_ERROR", undefined, name);
  }
  const p = folder(t, { "tsconfig.json": "{}", "src/a.ts": "export const s: bigint = true;\n" });
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    const span = { file: "src/a.ts", startByte: 13, endByte: 14, startUtf16: 13, endUtf16: 14 };
    assert.deepEqual(error.diagnostics.map((d) => d.span), [span]);
    assert.match(error.diagnostics[0]!.message, /not assignable/);
    return true;
  });
});

test("an error in a file outside the project root has no span and names the file", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", "a.ts": 'import { n } from "dep";\nexport const m = n;\n' });
  p.link("node_modules/.keep", "none");
  const dep = join(p.at(".."), "node_modules/dep");
  mkdirSync(dep, { recursive: true });
  writeFileSync(join(dep, "index.ts"), "export const n: bigint = true;\n");
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    assert.equal(error.reasonCode, "TYPE_ERROR");
    assert.equal(error.diagnostics[0]!.span, null);
    assert.match(error.diagnostics[0]!.message, /node_modules\/dep\/index\.ts/);
    return true;
  });
});

test("applies the rules to every referenced project, also an indirect one", LIMIT, async (t) => {
  const referencing = (path: string) => config({}, { references: [{ path }], files: ["main.ts"] });
  const lib = (options: object, more: object = {}) => config({ composite: true, ...options }, { files: ["l.ts"], ...more });
  const main = 'import { L } from "./lib/l.js";\nexport const m: bigint = L;\n';
  const files = (libOptions: object, source: string) => ({
    "tsconfig.json": referencing("./lib"), "main.ts": main,
    "lib/tsconfig.json": lib(libOptions), "lib/l.ts": source,
  });
  const good = "export const L = 2n;\n";
  const bad = `${good}export const bad: bigint = true;\n`;
  const p = folder(t, files({}, good));
  await open(t, p.at("tsconfig.json"));
  await refused(t, files({}, bad), "TYPE_ERROR");
  await refused(t, files({ strict: false }, good), "UNSUPPORTED_COMPILER_OPTIONS", /strict/);
  // Through a second project, named by its file.
  const indirect = (libOptions: object, source: string) => ({
    ...files({}, good),
    "lib/tsconfig.json": lib({}, { references: [{ path: "../base/tsconfig.base.json" }] }),
    "base/tsconfig.base.json": config({ composite: true, ...libOptions }, { files: ["b.ts"] }),
    "base/b.ts": source,
  });
  await refused(t, indirect({}, "export const b: bigint = true;\n"), "TYPE_ERROR");
  await refused(t, indirect({ noCheck: true }, "export const b = 1n;\n"), "UNSUPPORTED_COMPILER_OPTIONS", /noCheck/);
});

test("does not believe diagnostics when a file of the project cannot be read", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": '{"files":["a.ts","b.ts"]}', "a.ts": "export {};\n" });
  writeFileSync(p.at("b.ts"), Buffer.from([0x2f, 0x2f, 0xff]));
  await assert.rejects(open(t, p.at("tsconfig.json")), rejected("INVALID_PROJECT", /UTF-8/));
});

test("refuses a configuration file that is a link out of the project", LIMIT, async (t) => {
  const p = folder(t, { ...OK });
  writeFileSync(join(p.at(".."), "tsconfig.json"), "{}");
  p.link("tsconfig.json", "../tsconfig.json");
  await assert.rejects(open(t, p.at("tsconfig.json")), rejected("PATH_NOT_ALLOWED"));
});

const f = (name: string) => `export function ${name}(x: bigint): bigint { return x; }\n`;

test("TARGET_NOT_FOUND: no file, not in the project, or not exactly one top-level function", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": '{"files":["a.ts"]}',
    "a.ts": [
      `namespace n { ${f("nested")} }`,
      "export function outer(): void { function inner(): void {} inner(); }",
      "export let arrow = (x: bigint) => x;",
      "function twice(x: bigint): void;",
      "function twice(x: boolean): void;",
      "function twice(x: bigint | boolean) {}",
      "function merged() {}",
      "namespace merged { export const k = 1n; }",
    ].join("\n"),
    "other.ts": f("g"),
  });
  const project = await open(t, p.at("tsconfig.json"));
  const cases = [["a.ts", "none"], ["a.ts", "nested"], ["a.ts", "inner"], ["a.ts", "arrow"], ["a.ts", "twice"], ["a.ts", "merged"],
    ["none.ts", "f"], ["other.ts", "g"], [".", "f"]] as const;
  for (const [file, symbol] of cases) {
    await assert.rejects(project.target(file, symbol), rejected("TARGET_NOT_FOUND"), `${file} ${symbol}`);
  }
});

test("a class merges with a function, but a declaration of a module or of global does not", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": "{}",
    // A script, so that the module declaration declares a module of its own.
    "a.ts": [
      "function pkg(x: bigint): bigint { return x; }",
      'declare module "pkg" { export const v: bigint; }',
      "function k(x: bigint): bigint { return x; }",
      "declare class k {}",
    ].join("\n"),
    "b.ts": `${f("global")}declare global { const other: bigint; }\n`,
  });
  const project = await open(t, p.at("tsconfig.json"));
  await project.target("a.ts", "pkg");
  await project.target("b.ts", "global");
  await assert.rejects(project.target("a.ts", "k"), rejected("TARGET_NOT_FOUND"));
});

test("PATH_NOT_ALLOWED: a file that leads outside the project, also through a link", LIMIT, async (t) => {
  // Not the default include: a link that leads outside in a listed folder refuses the whole project.
  const p = folder(t, { ...OK, "tsconfig.json": '{"files":["a.ts"]}' });
  writeFileSync(join(p.at(".."), "secret.ts"), f("g"));
  p.link("link.ts", "../secret.ts");
  const project = await open(t, p.at("tsconfig.json"));
  for (const file of ["../secret.ts", "link.ts"]) {
    await assert.rejects(project.target(file, "g"), rejected("PATH_NOT_ALLOWED"), file);
  }
});

test("a .js, .tsx or .d.ts target is unsupported syntax and keeps its position", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ allowJs: true, jsx: "preserve", outDir: "out" }),
    "a.js": "export function js(x) { return x; }\n",
    "b.tsx": f("tsx"),
    "c.d.ts": "export declare function dts(x: bigint): bigint;\n",
    "d.d.mts": "export declare function dmts(x: bigint): bigint;\n",
  });
  const project = await open(t, p.at("tsconfig.json"));
  for (const [file, symbol] of [["a.js", "js"], ["b.tsx", "tsx"], ["c.d.ts", "dts"], ["d.d.mts", "dmts"]] as const) {
    await assert.rejects(project.target(file, symbol), (error: ProjectError) => {
      assert.equal(error.reasonCode, "UNSUPPORTED_SYNTAX", file);
      assert.equal(error.found!.span.file, file);
      assert.match(error.found!.sourceSha256, /^[0-9a-f]{64}$/);
      return true;
    });
  }
});

test("the module format: .cts is refused, and a Node format needs .mts or type module", LIMIT, async (t) => {
  const files = { "a.ts": f("a"), "b.mts": f("b"), "c.cts": f("c"), "esm/d.ts": f("d"), "esm/package.json": '{"type":"module"}', "package.json": "{}" };
  const targets = [["a.ts", "a"], ["b.mts", "b"], ["c.cts", "c"], ["esm/d.ts", "d"]] as const;
  for (const [module, refusedFiles] of [["nodenext", ["a.ts", "c.cts"]], ["node16", ["a.ts", "c.cts"]],
    ["node18", ["a.ts", "c.cts"]], ["node20", ["a.ts", "c.cts"]], ["esnext", ["c.cts"]]] as const) {
    const p = folder(t, { "tsconfig.json": config({ module }), ...files });
    const project = await open(t, p.at("tsconfig.json"));
    for (const [file, symbol] of targets) {
      if ((refusedFiles as readonly string[]).includes(file)) {
        await assert.rejects(project.target(file, symbol), rejected("UNSUPPORTED_COMPILER_OPTIONS"), `${module} ${file}`);
      } else {
        assert.match((await project.target(file, symbol)).javascript!, /export function/, `${module} ${file}`);
      }
    }
  }
});

test("a target in a referenced project is judged and compiled by that project's options", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ module: "esnext" }, { references: [{ path: "./lib" }], files: ["main.ts"] }),
    "main.ts": 'import { l } from "./lib/l.js";\nexport const m = l(1n);\n',
    "lib/tsconfig.json": config({ composite: true, outDir: "out", rootDir: "." }, { files: ["l.ts", "n.ts"] }),
    "lib/l.ts": f("l"),
    "lib/n.ts": f("n"),
  });
  const project = await open(t, p.at("tsconfig.json"));
  assert.match((await project.target("lib/l.ts", "l")).javascript!, /export function l/);
  // Not imported, so it is not part of the project that was given.
  await assert.rejects(project.target("lib/n.ts", "n"), rejected("TARGET_NOT_FOUND"));
});

test("a link does not change the kind of a file: the name in the contract and the compiler's both count", LIMIT, async (t) => {
  const real = ["y.js", "v.jsx", "w.tsx", "y.cts", "y.d.ts", "y.mts"];
  const p = folder(t, {
    "tsconfig.json": config({ allowJs: true, jsx: "preserve", outDir: "out", module: "esnext" }, { files: [...real, "z.ts"] }),
    "y.js": "export function js(x) { return x; }\n",
    "v.jsx": "export function jsx(x) { return x; }\n",
    "w.tsx": f("tsx"),
    "y.cts": f("cts"),
    "y.d.ts": "export declare function dts(x: bigint): bigint;\n",
    "y.mts": f("mts"),
    "z.ts": f("z"),
  });
  const cases = [["y.js", "js", "UNSUPPORTED_SYNTAX"], ["v.jsx", "jsx", "UNSUPPORTED_SYNTAX"], ["w.tsx", "tsx", "UNSUPPORTED_SYNTAX"],
    ["y.cts", "cts", "UNSUPPORTED_COMPILER_OPTIONS"], ["y.d.ts", "dts", "UNSUPPORTED_SYNTAX"],
    // The extensions differ, so the snapshot does not read the file under the link.
    ["y.mts", "mts", "UNSUPPORTED_SYNTAX"]] as const;
  for (const [file, symbol] of cases) p.link(`${symbol}.ts`, file);
  // The other way: the compiler holds a .ts file and the contract names a link of another kind.
  p.link("z.js", "z.ts");
  p.link("z.d.ts", "z.ts");
  const project = await open(t, p.at("tsconfig.json"));
  for (const [, symbol, reasonCode] of cases) {
    await assert.rejects(project.target(`${symbol}.ts`, symbol), rejected(reasonCode), symbol);
  }
  for (const file of ["z.js", "z.d.ts"]) await assert.rejects(project.target(file, "z"), rejected("UNSUPPORTED_SYNTAX"), file);
});

test("a referenced project's file takes that project's format, types and JavaScript, also when both list it", LIMIT, async (t) => {
  const lib = (options: object) => config({ composite: true, outDir: "out", rootDir: "..", ...options }, { include: ["*.ts", "../types/*.ts"] });
  const source = 'import type { T } from "@t";\n// kept\nexport function l(x: T): T { return x; }\n';
  const files = (options: object) => ({
    // Without files or include, the main project lists every file below it.
    "tsconfig.json": config({ module: "esnext", paths: { "@t": ["./types/main.ts"] } }, { references: [{ path: "./lib" }] }),
    "types/main.ts": "export type T = bigint;\n",
    "types/lib.ts": "export type T = boolean;\n",
    "lib/tsconfig.json": lib({ paths: { "@t": ["../types/lib.ts"] }, ...options }),
    "lib/l.ts": source,
  });
  const p = folder(t, files({ removeComments: true }));
  const project = await open(t, p.at("tsconfig.json"));
  const target = await project.target("lib/l.ts", "l");
  const parameter = await project.analyze(async () =>
    target.checker.typeToString(await target.checker.getTypeAtLocation(target.node.parameters[0]!)));
  // T is bigint under the main project's paths.
  assert.equal(parameter, "boolean");
  assert.doesNotMatch(target.javascript!, /kept/);

  const commonjs = folder(t, { ...files({ module: "nodenext" }), "package.json": "{}" });
  const refusing = await open(t, commonjs.at("tsconfig.json"));
  await assert.rejects(refusing.target("lib/l.ts", "l"), rejected("UNSUPPORTED_COMPILER_OPTIONS", /package\.json/));
});

test("a file that several referenced projects list is refused", LIMIT, async (t) => {
  const lib = config({ composite: true, rootDir: "..", outDir: "out" }, { files: ["../shared.ts"] });
  const p = folder(t, {
    "tsconfig.json": config({}, { references: [{ path: "./one" }, { path: "./two" }], files: ["shared.ts"] }),
    "shared.ts": f("s"),
    "one/tsconfig.json": lib,
    "two/tsconfig.json": lib,
  });
  const project = await open(t, p.at("tsconfig.json"));
  await assert.rejects(project.target("shared.ts", "s"), rejected("UNSUPPORTED_COMPILER_OPTIONS", /several/));
});

test("a file in node_modules whose package is commonjs is refused", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ module: "esnext" }, { files: ["node_modules/c/i.ts", "node_modules/m/i.ts"] }),
    "package.json": "{}",
    "node_modules/c/i.ts": f("c"),
    "node_modules/c/package.json": '{"name":"c","type":"commonjs"}',
    "node_modules/m/i.ts": f("m"),
    "node_modules/m/package.json": '{"name":"m","type":"module"}',
  });
  const project = await open(t, p.at("tsconfig.json"));
  await assert.rejects(project.target("node_modules/c/i.ts", "c"), rejected("UNSUPPORTED_COMPILER_OPTIONS", /commonjs/));
  assert.match((await project.target("node_modules/m/i.ts", "m")).javascript!, /export function m/);
});

test("a program that the project's configuration names is not run", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": JSON.stringify({ contentMappers: [{ package: "m", extensions: [".foo"] }], include: ["src"] }),
    "node_modules/m/package.json": JSON.stringify({
      name: "m", version: "1.0.0",
      typescript: { contentMapper: { exec: ["/bin/sh", "./mapper.sh"], extensions: [".foo"] } },
    }),
    "node_modules/m/mapper.sh": 'printf ran > "$(dirname "$0")/../../marker"\n',
    "src/a.ts": "export {};\n",
    "src/b.foo": "text\n",
  });
  await assert.rejects(open(t, p.at("tsconfig.json")), rejected("INVALID_PROJECT", /content mapper/));
  assert.equal(existsSync(p.at("marker")), false);
});

test("a file reached through a link and a linked package: the saved path is the target's path", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": '{"files":["main.ts"]}',
    "main.ts": 'import { a } from "./real/a.js";\nimport { b } from "pkg";\nexport const s = a(1n) + b(1n);\n',
    "real/a.ts": f("a"),
    "store/pkg/index.ts": f("b"),
    "store/pkg/package.json": '{"name":"pkg","type":"module","exports":"./index.ts"}',
  });
  p.link("linked", "real");
  p.link("node_modules/pkg", "../store/pkg");
  const project = await open(t, p.at("tsconfig.json"));
  for (const [file, symbol] of [["linked/a.ts", "a"], ["node_modules/pkg/index.ts", "b"], ["real/a.ts", "a"]] as const) {
    const target = await project.target(file, symbol);
    assert.equal(target.relativePath, file);
    assert.equal(target.span.file, file);
    const saved = savedFiles(project);
    assert.equal(saved.hash(file), target.sourceSha256, file);
    // The bundle must lead reproduce from the contract's path to the program's file.
    if (file === "linked/a.ts") assert.ok(saved.linked("linked/a.ts", "real/a.ts"));
  }
});

test("a file that the program holds only through a link is found under its real name", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": '{"include":["linked"]}', "real/a.ts": f("a") });
  p.link("linked", "real");
  const project = await open(t, p.at("tsconfig.json"));
  const target = await project.target("real/a.ts", "a");
  assert.equal(target.node.getSourceFile().fileName, p.at("linked/a.ts"));
  assert.equal(savedFiles(project).hash("real/a.ts"), target.sourceSha256);
});

// A script that stands in for the compiler. It writes its process ID and never answers.
function standIn(t: TestContext, p: ReturnType<typeof folder>, last: string) {
  const script = p.at("compiler");
  const pidFile = p.at("compiler.pid");
  writeFileSync(script, `#!/bin/sh\necho $$ > '${pidFile}.new' && mv '${pidFile}.new' '${pidFile}'\n${last}\n`, { mode: 0o755 });
  const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : undefined);
  // Also when the test fails, so that no stand-in outlives it. The file is read before the folder goes.
  let last_: number | undefined;
  t.signal.addEventListener("abort", () => kill(last_ ?? pid()), { once: true });
  return { script, pid: () => (last_ = pid() ?? last_) };
}

// Not a setTimeout, which the tests of the time limit replace.
const tick = () => new Promise<void>((done) => {
  const timer = setInterval(() => { clearInterval(timer); done(); }, 25);
});

// Passes the analysis time limit once the stand-in runs, without waiting for it.
async function pastLimit(t: TestContext, hangs: ReturnType<typeof standIn>, request: () => Promise<unknown>) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const asked = request();
  const outcome = assert.rejects(asked, rejected("COMPILER_FAILED", /time/));
  await waitFor(() => hangs.pid() !== undefined, "the stand-in runs", asked);
  t.mock.timers.tick(10 * 60_000);
  await outcome;
  t.mock.timers.reset();
  await gone(t, hangs.pid()!);
}

function kill(pid: number | undefined) {
  if (pid !== undefined && existsSync(`/proc/${pid}`)) process.kill(pid, "SIGKILL");
}

// A zombie has ended: in a PID namespace, the process 1 that adopts it may not collect it.
async function gone(t: TestContext, pid: number) {
  while (!(await ended(pid, 25))) t.signal.throwIfAborted();
}

const children = () => readdirSync("/proc/self/task")
  .flatMap((task) => readFileSync(`/proc/self/task/${task}/children`, "utf8").split(" "))
  .filter(Boolean).map(Number);

test("the project's compiler is checked before anything is opened", LIMIT, async (t) => {
  const p = folder(t, {});
  const pin = { version: "7.1.2", sha256: "0".repeat(64) };
  await assert.rejects(open(t, p.at("tsconfig.json"), { projectCompiler: pin }), rejected("UNSUPPORTED_COMPILER_VERSION"));
});

test("COMPILER_FAILED: a compiler that exits, and one that does not answer in the analysis time", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", ...OK });
  const exits = standIn(t, p, "exit 1");
  await assert.rejects(open(t, p.at("tsconfig.json"), { compiler: exits.script }), rejected("COMPILER_FAILED"));
  await assert.rejects(open(t, p.at("tsconfig.json"), { compiler: p.at("none") }), rejected("COMPILER_FAILED"));
  const hangs = standIn(t, p, "exec sleep 1000");
  rmSync(p.at("compiler.pid"));
  await pastLimit(t, hangs, () => open(t, p.at("tsconfig.json"), { compiler: hangs.script }));
});

test("COMPILER_FAILED: a compiler that the system refuses to start says so, and names no path", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", ...OK });
  // Node throws for ENOMEM. For EAGAIN it gives a child without a process ID, with a negative exit code and its
  // streams, and emits the error in the next tick.
  let throws = false;
  const spawned = t.mock.method(childProcess, "spawn", (program: string) => {
    const code = throws ? "ENOMEM" : "EAGAIN";
    const error = Object.assign(new Error(`spawn ${program} ${code}`), { code, syscall: `spawn ${program}` });
    if (throws) throw error;
    const child = Object.assign(new EventEmitter(), {
      pid: undefined, exitCode: -11, signalCode: null, stdin: new PassThrough(), stdout: new PassThrough(), kill: () => false,
    });
    process.nextTick(() => child.emit("error", error));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { spawned.mock.restore(); syncBuiltinESMExports(); });
  const expected = { reasonCode: "COMPILER_FAILED", message: "TypeScript failed: the compiler process was not started: the system refused a new thread, process or memory" };
  for (throws of [false, true]) {
    await assert.rejects(open(t, p.at("tsconfig.json")), expected);
    // Also for a caller that leaves the compiler's text out.
    await assert.rejects(watched(new API({ cwd: "/" }), async () => {}), expected);
  }
});

test("COMPILER_FAILED: a compiler that dies during a later request, which would stay open forever", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", "a.ts": f("a") });
  const before = new Set(children());
  const project = await open(t, p.at("tsconfig.json"));
  const target = await project.target("a.ts", "a");
  const [pid] = children().filter((child) => !before.has(child));
  process.kill(pid!, "SIGSTOP");
  // Until every thread is stopped, one of them can still answer.
  const stopped = () => readdirSync(`/proc/${pid}/task`)
    .every((task) => readFileSync(`/proc/${pid}/task/${task}/stat`, "utf8").includes(") T "));
  while (!stopped()) await tick();
  const request = project.analyze(() => target.checker.getSignatureFromDeclaration(target.node));
  // The request is written in a setImmediate queued from a microtask.
  await new Promise((done) => setImmediate(() => setImmediate(done)));
  process.kill(pid!, "SIGKILL");
  await assert.rejects(request, rejected("COMPILER_FAILED"));
  await assert.rejects(project.analyze(async () => 1), rejected("COMPILER_FAILED"));
  await assert.rejects(project.target("a.ts", "a"), rejected("COMPILER_FAILED"));
});

// A folder outside the project that no folder above it contains, which no run creates.
const ELSEWHERE = "/srv/viper-ts-none";

test("the compiler's texts name a path outside the project relative to its root", LIMIT, async (t) => {
  const cases: [string, object, string, string][] = [
    ["extends", { extends: `${ELSEWHERE}/tsconfig.json` }, "", "Cannot read file '<up>/tsconfig.json'."],
    ["files", { files: [`${ELSEWHERE}/a.ts`] }, "", "File '<up>/a.ts' not found."],
    ["rootDir", { compilerOptions: { rootDir: ELSEWHERE } }, "", "is not under 'rootDir' '<up>'."],
    ["include", { include: [`${ELSEWHERE}/a`, `${ELSEWHERE}/b`] }, "", `'include' paths were '["<up>/a","<up>/b"]'`],
    ["reference", {}, `/// <reference path="${ELSEWHERE}/x.d.ts" />\nexport {};\n`, "File '<up>/x.d.ts' not found."],
    ["import", {}, `export * from "${ELSEWHERE}/x";\n`, "Cannot find module '<up>/x' "],
    ["file URL", {}, `export * from "file://${ELSEWHERE}/x";\n`, "Cannot find module '<up>/x' "],
    ["file URL, one slash", {}, `export * from "file:${ELSEWHERE}/x";\n`, "Cannot find module '<up>/x' "],
    ["file URL, localhost", {}, `export * from "file://localhost${ELSEWHERE}/x";\n`, "Cannot find module '<up>/x' "],
    ["file URL, capitals", {}, `export * from "FILE://LocalHost${ELSEWHERE}/x";\n`, "Cannot find module '<up>/x' "],
  ];
  for (const [name, configured, source, text] of cases) {
    const p = folder(t, { "tsconfig.json": JSON.stringify(configured), "a.ts": source || "export {};\n" });
    const up = relative(p.at("."), ELSEWHERE);
    await assert.rejects(open(t, p.at("tsconfig.json")), (error) => {
      assert.ok(error instanceof ProjectError, String(error));
      for (const { message } of [error, ...error.diagnostics]) assert.doesNotMatch(message, /(?<![\w.])\/srv\//, name);
      assert.ok(error.message.includes(text.replaceAll("<up>", up)), `${name}: ${error.message}`);
      return true;
    }, name);
  }
  // The project's own folder in a file URL, and in the type of an imported module.
  const p = folder(t, { "tsconfig.json": "{}", ...OK });
  const project = await open(t, p.at("tsconfig.json"));
  const written = async (text: string) => {
    const error = await project.analyze(async () => { throw new ProjectError("TYPE_ERROR", text); }).catch((e) => e);
    return (error as ProjectError).message;
  };
  const up = relative(p.at("."), ELSEWHERE);
  assert.equal(await written(`TS2307: Cannot find module 'file://${p.at("x.ts")}'.`), "TS2307: Cannot find module 'x.ts'.");
  assert.equal(await written(`Type 'import("${ELSEWHERE}/a").A'`), `Type 'import("${up}/a").A'`);
  // A string type or a tuple of them is not a path.
  const types = `Type '"/api"' is not assignable to type '["/api", "/x"]' or '\`/x/\${string}\`'.`;
  assert.equal(await written(types), types);
});

// A quoted property name can start with "/", and it is not a path.
test("the compiler's texts keep a property name that starts with a slash", LIMIT, async (t) => {
  const source = `const x = { "/users": 1 };\nexport const y = x["/user"];\nexport const { "/none": z } = x;\nexport const { "file:/none": w } = x;\n`;
  const p = folder(t, { "tsconfig.json": "{}", "a.ts": source });
  await assert.rejects(open(t, p.at("tsconfig.json")), (error) => {
    assert.ok(error instanceof ProjectError, String(error));
    const messages = error.diagnostics.map((d) => d.message).join("\n");
    assert.match(messages, /^TS2551: Property '\/user' does not exist on type .* Did you mean '\/users'\?$/m);
    assert.match(messages, /^TS2339: Property '\/none' does not exist on type /m);
    assert.match(messages, /^TS2339: Property 'file:\/none' does not exist on type /m);
    return true;
  });
  // A folder above the project and the type of an imported module are still paths there.
  const q = folder(t, { "tsconfig.json": "{}", ...OK });
  const project = await open(t, q.at("tsconfig.json"));
  const text = `Property '/a' does not exist on type 'import("${ELSEWHERE}/a").A'. Did you mean '${q.at("..")}/b'?`;
  const failing = project.analyze(async () => { throw new ProjectError("TYPE_ERROR", text); });
  const up = relative(q.at("."), ELSEWHERE);
  await assert.rejects(failing, { message: `Property '/a' does not exist on type 'import("${up}/a").A'. Did you mean '../b'?` });
});

// Only a message that names files or modules is rewritten: a member can be named like a path.
test("the compiler's texts keep a member name that looks like a path or a file URL", LIMIT, async (t) => {
  const source = `interface R {'/users': number; '/items': number}
export const r: R = {'/users': 1};
interface Z { 'file:/z': number }
export const z: Z = {};
export interface D { '/twice': number; '/twice': string }
export function w(v: { readonly '//fixed': number }) { v['//fixed'] = 2; }
export class C { static '/s' = 1 }
export const s = new C()['/s'];
`;
  const p = folder(t, { "tsconfig.json": "{}", "a.ts": source });
  await assert.rejects(open(t, p.at("tsconfig.json")), (error) => {
    assert.ok(error instanceof ProjectError, String(error));
    const messages = error.diagnostics.map((d) => d.message).join("\n");
    for (const text of [
      `TS2741: Property ''/items'' is missing in type '{ '/users': number; }'`,
      `TS2741: Property ''file:/z'' is missing`,
      `TS2300: Duplicate identifier ''/twice''.`,
      `TS2540: Cannot assign to ''//fixed'' because`,
      `TS2576: Property '/s' does not exist on type 'C'.`,
    ]) assert.ok(messages.includes(text), `${text}\n${messages}`);
    return true;
  });
});

// Every message that the error holds or that the project lists, after a failed open.
async function refusal(t: TestContext, configured: object, files: Record<string, string>) {
  const p = folder(t, { "tsconfig.json": JSON.stringify(configured), "a.ts": "export {};\n", ...files });
  const error = await open(t, p.at("tsconfig.json")).then(() => assert.fail("opened"), (e: unknown) => e);
  assert.ok(error instanceof ProjectError, String(error));
  const messages = [error.message, ...error.diagnostics.map((d) => d.message)].join("\n");
  return { messages, up: relative(p.at("."), ELSEWHERE) };
}

test("a file URL with any host and any number of slashes, and a path after several slashes, are rewritten", LIMIT, async (t) => {
  const host = `file://host${ELSEWHERE}`;
  const imports = (from: string) => ({ "a.ts": `export * from "${from}";\n` });
  const cases: [object, Record<string, string>, string][] = [
    [{}, imports(`${host}/x`), "TS2307: Cannot find module '<up>/x' "],
    [{}, imports(`file:///${ELSEWHERE}/x`), "TS2307: Cannot find module '<up>/x' "],
    [{}, imports(`//${ELSEWHERE}/x`), "TS2307: Cannot find module '<up>/x' "],
    [{ files: [`${host}/a.ts`] }, {}, "TS6053: File '<up>/a.ts' not found."],
    [{ compilerOptions: { rootDir: host } }, {}, "'rootDir' '<up>'."],
    [{ compilerOptions: { types: [`/${ELSEWHERE}/t`] } }, {}, "TS2688: Cannot find type definition file for '<up>/t'."],
    [{ include: [`${host}/a`] }, {}, `'include' paths were '["<up>/a"]'`],
  ];
  for (const [configured, files, text] of cases) {
    const { messages, up } = await refusal(t, configured, files);
    assert.ok(messages.includes(text.replaceAll("<up>", up)), `${text}\n${messages}`);
    assert.doesNotMatch(messages, /(?<![\w.])\/srv\/|file:/, text);
    // In a path that was not read the host is a folder like any other, see the next test but one.
    assert.doesNotMatch(messages.replace(/^Not read: .*$/gm, ""), /host\//, text);
  }
});

test("each kind of message that names a file or a module is rewritten", LIMIT, async (t) => {
  const e = ELSEWHERE;
  const cases: [object, Record<string, string>, number, string][] = [
    [{ include: [`${e}/**`] }, {}, 5010, "'<up>/**'"],
    [{ include: [`${e}/**/../x`] }, {}, 5065, "'<up>/**/../x'"],
    [{ compilerOptions: { paths: { "x/*": [`${e}/*/*`] } } }, {}, 5062, "'<up>/*/*'"],
    [{ compilerOptions: { paths: { [`${e}/*`]: [] } } }, {}, 5066, "'<up>/*'"],
    [{ files: [`${e}/x.js`] }, {}, 6504, "'<up>/x.js'"],
    [{}, { "a.ts": `/// <reference path="${e}/t.txt" />\nexport {};\n` }, 6054, "'<up>/t.txt'"],
    [{}, { "a.ts": `/// <reference lib="${e}/t" />\nexport {};\n` }, 2726, "'<up>/t'"],
    [{}, { "a.ts": `export {};\ndeclare module "${e}/m" { interface A {} }\n` }, 2664, "'<up>/m'"],
    [{}, { "a.ts": `import "${e}/side";\n` }, 2882, "'<up>/side'"],
  ];
  for (const [configured, files, code, text] of cases) {
    const { messages, up } = await refusal(t, configured, files);
    const line = messages.split("\n").find((message) => message.includes(`TS${code}: `));
    assert.ok(line?.includes(text.replaceAll("<up>", up)), `TS${code}\n${messages}`);
  }
});

// The compiler takes a file URL in a configuration or a reference for a relative path.
test("the paths that were not read name a file URL relative to the root", LIMIT, async (t) => {
  for (const url of [`file://${ELSEWHERE}`, `file://host${ELSEWHERE}`]) {
    // A host stays as a folder: the compiler has joined it to the path.
    const inside = url.includes("host") ? `/host${ELSEWHERE}` : ELSEWHERE;
    // The compiler joins such a path to the working folder, which must not show either.
    const working = process.cwd().split("/").slice(-2).join("/");
    const written = (messages: string, app: string) => {
      assert.doesNotMatch(messages, /file:|viper-ts-project-/, app);
      assert.ok(!messages.includes(working), app);
    };
    const listed = await refusal(t, { files: [`${url}/a.ts`, "a.ts"] }, {});
    const referenced = await refusal(t, { references: [{ path: `${url}/p` }] }, {});
    // Nothing else is wrong here, so the message of the error names the paths.
    const alone = await refusal(t, { include: ["a.ts", `${url}/**/*`] }, {});
    const up = listed.up.replace(/srv.*/, inside.slice(1));
    for (const [messages, text] of [
      [listed.messages, `Not read: ${up}/a.ts`],
      [referenced.messages, `${up}/p/tsconfig.json cannot be opened`],
      [referenced.messages, `Not read: ${up}/p/tsconfig.json`],
      [alone.messages, `the compiler asked for paths that are not read: ${up}`],
    ]) {
      written(messages!, url);
      assert.ok(messages!.includes(text!), `${text}\n${messages}`);
    }
  }
});

test("the text of a failed request to the compiler names a path outside the project relative to its root", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", ...OK });
  const project = await open(t, p.at("tsconfig.json"));
  const failing = project.analyze(async () => { throw new Error(`api: no file ${ELSEWHERE}/a b`); });
  await assert.rejects(failing, { message: `TypeScript failed: api: no file ${relative(p.at("."), ELSEWHERE)}/a b` });
});

test("analyze turns an API error into COMPILER_FAILED and passes a fault of Viper-TS on", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", ...OK });
  const project = await open(t, p.at("tsconfig.json"));
  await assert.rejects(project.analyze(async () => { throw new TypeError("a bug"); }), TypeError);
  assert.equal(await project.analyze(async () => 1), 1);
  await assert.rejects(project.analyze(async () => { throw new Error("api: no such node"); }), rejected("COMPILER_FAILED", /no such node/));
});

test("SIGTERM during a request ends with 143, prints nothing and leaves no compiler", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", ...OK });
  const hangs = standIn(t, p, "exec sleep 1000");
  const script = fileURLToPath(new URL("./fixtures/project/interrupt.ts", import.meta.url));
  const child = spawn(process.execPath, [script, p.at("tsconfig.json"), hangs.script], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => {
    child.kill("SIGKILL");
    kill(hangs.pid());
  });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  const exit = new Promise<[number | null, string | null]>((done) => child.on("close", (...end) => done(end)));
  while (hangs.pid() === undefined) await sleep(25, undefined, { signal: t.signal });
  child.kill("SIGTERM");
  assert.deepEqual(await exit, [143, null], output);
  assert.equal(output, "");
  await gone(t, hangs.pid()!);
});

test("record: the files read, their digests, and the options with paths relative to source/", LIMIT, async (t) => {
  const dep = "export declare const d: bigint;\n";
  const options = { outDir: "out", paths: { "@m/*": ["./lib/*"] } };
  const files = {
    "tsconfig.build.json": config(options, { files: ["a.ts"] }),
    "a.ts": 'import { d } from "dep";\nexport const a = d;\n',
    "node_modules/dep/package.json": '{"name":"dep","types":"index.d.ts"}',
    "node_modules/dep/index.d.ts": dep,
  };
  const p = folder(t, files);
  const project = await open(t, p.at("tsconfig.build.json"));
  const { inputs, source } = project.record()!;
  assert.deepEqual(source, project.snapshot.contents());
  const { projectPath } = source;
  const name = (path: string) => join(projectPath, path);
  assert.equal(inputs.projectPath, projectPath);
  assert.equal(inputs.projectFile, "tsconfig.build.json");
  assert.deepEqual(inputs.externalRoots, []);
  // Written out by hand: sorted keys, no spaces, no absolute path.
  const effective = `{"configFilePath":"${name("tsconfig.build.json")}","outDir":"${name("out")}",`
    + `"paths":{"@m/*":["./lib/*"]},"pathsBasePath":"${projectPath}"}`;
  assert.equal(inputs.effectiveConfigDigest, sha256(effective));
  const depFiles = ["index.d.ts", "package.json"].map((file) => name(`node_modules/dep/${file}`));
  assert.deepEqual(inputs.dependencyDigests.map((found) => found.path), depFiles);
  assert.equal(inputs.dependencyDigests[0]!.sha256, sha256(dep));
  const lines = source.files.map((file) => `${file.sha256} ${file.path}\n`)
    .sort((a, b) => Buffer.compare(Buffer.from(a.slice(65)), Buffer.from(b.slice(65))));
  assert.equal(inputs.snapshotDigest, sha256(lines.join("")));
  assert.ok(source.files.some((file) => file.path === name("a.ts")));
});

test("an error from openProject keeps what was read, unless a path has a line feed", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", "a.ts": "export const s: bigint = true;\n" });
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    assert.equal(error.reasonCode, "TYPE_ERROR");
    const { source, inputs } = error.record!;
    assert.ok(source.files.some((file) => file.path === join(source.projectPath, "a.ts")));
    assert.match(inputs.effectiveConfigDigest!, /^[0-9a-f]{64}$/);
    return true;
  });
  const bad = folder(t, { "tsconfig.json": "{}", "a\nb.ts": "export {};\n" });
  await assert.rejects(open(t, bad.at("tsconfig.json")), (error: ProjectError) => {
    assert.equal(error.reasonCode, "INVALID_PROJECT", error.message);
    assert.equal(error.record, undefined);
    return true;
  });
});

test("diagnostics list the paths that the compiler was refused, also with an error", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", "a.ts": 'import { o } from "../other.js";\nexport const a = o;\n' });
  writeFileSync(join(p.at(".."), "other.ts"), "export const o = 1n;\n");
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    assert.equal(error.reasonCode, "TYPE_ERROR");
    assert.ok(error.diagnostics.some((d) => d.span === null && d.message.startsWith("Not read: ") && d.message.endsWith("other.ts")));
    return true;
  });
});

test("watched: a client of another step gets the same watch, and is closed afterwards", LIMIT, async (t) => {
  const p = folder(t, {});
  const before = new Set(children());
  const started: number[] = [];
  const api = new API({ cwd: p.at("."), runExternalCode: false });
  const result = await watched(api, async () => {
    await api.createSnapshot();
    started.push(...children().filter((child) => !before.has(child)));
    return 7;
  });
  assert.equal(result, 7);
  assert.equal(started.length, 1);
  await gone(t, started[0]!);

  const hangs = standIn(t, p, "exec sleep 1000");
  const stuck = new API({ cwd: p.at("."), tsserverPath: hangs.script });
  await pastLimit(t, hangs, () => watched(stuck, () => stuck.createSnapshot()));

  // A refusal of the step itself is not a failure of the compiler.
  const own = Object.assign(new Error("a bad clause"), { reasonCode: "INVALID_CONTRACT" });
  const other = new API({ cwd: p.at("."), runExternalCode: false });
  await assert.rejects(watched(other, async () => { throw own; }), (error) => error === own);
});

test("a client that is stopped while it starts its compiler leaves none", LIMIT, async (t) => {
  const p = folder(t, {});
  // Ignores the signal with which the client ends its compiler, and never reads its input.
  const hangs = standIn(t, p, "trap '' TERM\nexec sleep 1000");
  const before = new Set(children());
  const api = new API({ cwd: p.at("."), tsserverPath: hangs.script });
  // The work ends while the client is still about to start the process.
  await watched(api, async () => {
    void (api as unknown as { client: { connect(): Promise<void> } }).client.connect().catch(() => {});
  });
  const left = children().filter((child) => !before.has(child));
  t.after(() => left.forEach(kill));
  for (const pid of left) await gone(t, pid);
});

test("analysisLeftMs: the time that the compiler was asked is taken off the limit of the run", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", ...OK });
  const project = await open(t, p.at("tsconfig.json"));
  const before = project.analysisLeftMs();
  assert.ok(before > 0 && before < 10 * 60_000, String(before));
  await project.analyze(() => sleep(100));
  // A timer can fire a millisecond early.
  assert.ok(project.analysisLeftMs() <= before - 90, `${before} then ${project.analysisLeftMs()}`);
  const later = project.analysisLeftMs();
  await sleep(100);
  assert.equal(project.analysisLeftMs(), later);
});

test("a signal while a request fails: the caller gets no answer", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", ...OK });
  const script = fileURLToPath(new URL("./fixtures/project/failing.ts", import.meta.url));
  const child = spawn(process.execPath, [script, p.at("tsconfig.json")], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  let output = "";
  const exit = new Promise<[number | null, string | null]>((done) => child.on("close", (...end) => done(end)));
  child.stdout.on("data", (data) => {
    output += data;
    if (output === "ready\n") child.kill("SIGTERM");
  });
  assert.deepEqual(await exit, [143, null], output);
  assert.equal(output, "ready\n");
});

test("a change that the compiler meets while it writes the JavaScript ends the target", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", "a.ts": f("a") });
  const project = await open(t, p.at("tsconfig.json"));
  // The second check of a target is the one after the JavaScript.
  let calls = 0;
  const check = project.snapshot.check.bind(project.snapshot);
  t.mock.method(project.snapshot, "check", () => {
    if (++calls === 2) throw new SnapshotError("SOURCE_CHANGED", "changed during the run");
    check();
  });
  await assert.rejects(project.target("a.ts", "a"), rejected("SOURCE_CHANGED"));
});

// The type of the first parameter, as the target's own checker has it.
async function parameterType(project: OpenProject, { checker, node }: ProjectTarget) {
  return project.analyze(async () => checker.typeToString(await checker.getTypeAtLocation(node.parameters[0]!)));
}

const referencingLib = config({ module: "esnext" }, { references: [{ path: "./lib" }], files: ["main.ts"] });

test("a referenced project that lists a file under two names: the target's own name gives the types", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": referencingLib,
    "main.ts": 'import { l } from "./lib/z/deep/l.js";\nexport const m = l;\n',
    // Both names are listed, the link first, and "../t.js" means another file from each.
    "lib/tsconfig.json": config({ composite: true }, { files: ["a/l.ts", "z/deep/l.ts", "t.ts", "z/t.ts"] }),
    "lib/z/deep/l.ts": 'import type { T } from "../t.js";\nexport function l(x: T): T { return x; }\n',
    "lib/z/t.ts": "export type T = boolean;\n",
    "lib/t.ts": "export type T = bigint;\n",
  });
  p.link("lib/a", "z/deep");
  const project = await open(t, p.at("tsconfig.json"));
  const target = await project.target("lib/z/deep/l.ts", "l");
  assert.equal(await parameterType(project, target), "boolean");
  assert.equal(target.node.getSourceFile().fileName, p.at("lib/z/deep/l.ts"));
});

test("a referenced project that lists a file under two names with different extensions is refused", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": referencingLib,
    "main.ts": 'import { f } from "./lib/b.js";\nexport const m = f;\n',
    "package.json": "{}",
    "lib/tsconfig.json": config({ composite: true, module: "nodenext" }, { files: ["a.mts", "b.ts"] }),
    "lib/b.ts": f("f"),
  });
  p.link("lib/a.mts", "b.ts");
  // A listed source file that is a link to another extension is not read, so nothing is judged.
  await assert.rejects(open(t, p.at("tsconfig.json")), notRead("lib/a.mts"));
});

test("several names of the same file and none is the target's: refused", LIMIT, async (t) => {
  const refusedAsSeveral = rejected("UNSUPPORTED_COMPILER_OPTIONS", /several names/);
  const p = folder(t, {
    "tsconfig.json": referencingLib,
    "main.ts": 'import { f } from "./lib/b.js";\nexport const m = f;\n',
    "lib/tsconfig.json": config({ composite: true }, { files: ["c.ts", "d.ts"] }),
    "lib/b.ts": f("f"),
  });
  p.link("lib/c.ts", "b.ts");
  p.link("lib/d.ts", "b.ts");
  const project = await open(t, p.at("tsconfig.json"));
  await assert.rejects(project.target("lib/b.ts", "f"), rejected("UNSUPPORTED_COMPILER_OPTIONS", /another name/));

  const main = folder(t, { "tsconfig.json": '{"files":["c.ts","d.ts"]}', "b.ts": f("f") });
  main.link("c.ts", "b.ts");
  main.link("d.ts", "b.ts");
  const own = await open(t, main.at("tsconfig.json"));
  await assert.rejects(own.target("b.ts", "f"), refusedAsSeveral);
  assert.equal((await own.target("c.ts", "f")).node.getSourceFile().fileName, main.at("c.ts"));
});

test("a referenced project that lists the target's file only under another name is refused", LIMIT, async (t) => {
  const otherName = rejected("UNSUPPORTED_COMPILER_OPTIONS", /another name/);
  // The default include lists only the name through the linked folder, where "../t.js" is another file.
  const p = folder(t, {
    "tsconfig.json": referencingLib,
    "main.ts": 'import { l } from "./lib/z/deep/l.js";\nexport const m = l;\n',
    "lib/tsconfig.json": config({ composite: true }),
    "lib/z/deep/l.ts": 'import type { T } from "../t.js";\nexport function l(x: T): T { return x; }\n',
    "lib/z/t.ts": "export type T = boolean;\n",
    "lib/t.ts": "export type T = bigint;\n",
  });
  p.link("lib/a", "z/deep");
  const project = await open(t, p.at("tsconfig.json"));
  await assert.rejects(project.target("lib/z/deep/l.ts", "l"), otherName);

  // The main project knows the file only through a link: that is the name which counts.
  for (const [listed, accepted] of [["../linked/l.ts", true], ["../src/l.ts", false]] as const) {
    const q = folder(t, {
      "tsconfig.json": config({}, { references: [{ path: "./lib" }], files: ["main.ts", "linked/l.ts"] }),
      "main.ts": "export {};\n",
      "src/l.ts": f("l"),
      "lib/tsconfig.json": config({ composite: true, rootDir: ".." }, { files: [listed] }),
    });
    q.link("linked", "src");
    const own = await open(t, q.at("tsconfig.json"));
    if (accepted) assert.match((await own.target("src/l.ts", "l")).javascript!, /function l/);
    else await assert.rejects(own.target("src/l.ts", "l"), otherName);
  }
});

test("a project folder that is opened through a link keeps its references", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": referencingLib,
    "main.ts": 'import { f } from "./lib/b.js";\nexport const m = f;\n',
    "lib/tsconfig.json": config({ composite: true }),
    "lib/b.ts": f("f"),
  });
  p.link("../opened", "app");
  const project = await open(t, p.at("../opened/tsconfig.json"));
  assert.match((await project.target("lib/b.ts", "f")).javascript!, /function f/);
});

test("the commonjs rule holds for every name and the real path, with the package.json next to the real file", LIMIT, async (t) => {
  for (const module of ["preserve", "esnext"]) {
    const imported = folder(t, {
      "tsconfig.json": config({ module }, { files: ["main.ts"] }),
      "main.ts": 'import { p } from "p";\nexport const m = p;\n',
      "s/p/i.ts": f("p"),
      "s/p/package.json": '{"name":"p","type":"commonjs","exports":"./i.ts"}',
    });
    imported.link("node_modules/p", "../s/p");
    const other = await open(t, imported.at("tsconfig.json"));
    await assert.rejects(other.target("node_modules/p/i.ts", "p"), rejected("UNSUPPORTED_COMPILER_OPTIONS", /commonjs/), module);
    const p = folder(t, {
      // The default include holds s/p/i.ts as a file of the project's own.
      "tsconfig.json": config({ module }),
      "package.json": "{}",
      "main.ts": 'import { p } from "p";\nimport { q } from "q";\nexport const m = [p, q];\n',
      "s/p/i.ts": f("p"),
      "s/p/package.json": '{"name":"p","type":"commonjs","exports":"./i.ts"}',
      "s/q/i.ts": f("q"),
      "s/q/package.json": '{"name":"q","type":"module","exports":"./i.ts"}',
      "s/r/i.ts": f("r"),
      "s/r/package.json": "not JSON",
    });
    p.link("node_modules/r", "../s/r");
    p.link("node_modules/p", "../s/p");
    p.link("node_modules/q", "../s/q");
    const project = await open(t, p.at("tsconfig.json"));
    await assert.rejects(project.target("node_modules/p/i.ts", "p"), rejected("UNSUPPORTED_COMPILER_OPTIONS", /commonjs/), module);
    // Outside every node_modules folder the compiler writes an ES module.
    await project.target("s/p/i.ts", "p");
    await assert.rejects(project.target("node_modules/r/i.ts", "r"), rejected("UNSUPPORTED_COMPILER_OPTIONS", /commonjs/), module);
    assert.match((await project.target("node_modules/q/i.ts", "q")).javascript!, /export function q/);
  }
});

const bigintT = "export type T = bigint;\n";

test("more than 1000 references in all, counted with repetitions, are refused", LIMIT, async (t) => {
  const references = (count: number, path: string) => Array.from({ length: count }, () => ({ path }));
  const files = (own: number, further: number) => ({
    "tsconfig.json": config({}, { references: references(own, "./lib"), files: ["main.ts"] }),
    "main.ts": "export {};\n",
    "lib/tsconfig.json": config({ composite: true }, { references: references(further, "../other"), files: ["a.ts"] }),
    "lib/a.ts": "export {};\n",
    "other/tsconfig.json": config({ composite: true }, { files: ["b.ts"] }),
    "other/b.ts": "export {};\n",
  });
  for (const [own, further] of [[1000, 0], [999, 1]] as const) await open(t, folder(t, files(own, further)).at("tsconfig.json"));
  const tooMany = rejected("INVALID_PROJECT", /more than 1000 project references/);
  for (const [own, further] of [[1001, 0], [999, 2]] as const) {
    await assert.rejects(open(t, folder(t, files(own, further)).at("tsconfig.json")), tooMany, `${own} ${further}`);
  }
});

test("over the limit for references, none of them is looked up", LIMIT, async (t) => {
  let looked = 0;
  t.mock.method(Program.prototype, "getProjectReferences", () => Array.from({ length: 1001 }, () => ({
    get path() {
      looked++;
      return "/nonexistent";
    },
  })));
  await assert.rejects(open(t, folder(t, { "tsconfig.json": "{}", "a.ts": "" }).at("tsconfig.json")), rejected("INVALID_PROJECT", /1000/));
  assert.equal(looked, 0);
});

test("at most 100 compiler errors are listed, and the rest are counted", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", "a.ts": "" });
  for (const [call, reasonCode] of [["getSemanticDiagnostics", "TYPE_ERROR"], ["getProgramDiagnostics", "INVALID_PROJECT"]] as const) {
    for (const count of [100, 101, 200_000]) {
      const mock = t.mock.method(Program.prototype, call, async () => Array.from({ length: count },
        (_, i) => ({ category: DiagnosticCategory.Error, pos: 0, end: 0, code: 1, text: `wrong ${i}` })));
      await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
        assert.equal(error.reasonCode, reasonCode);
        const messages = error.diagnostics.map((d) => d.message);
        assert.equal(messages[99], "TS1: wrong 99");
        assert.deepEqual(messages.slice(100), count === 100 ? [] : [`${count - 100} more errors`]);
        return true;
      });
      mock.mock.restore();
    }
  }
});

test("no message names the folders above the project", LIMIT, async (t) => {
  const messages: [string, string][] = [];
  const keep = (dir: string, error: { reasonCode?: string; message: string; diagnostics?: { message: string }[] }) => {
    for (const text of [error.message, ...(error.diagnostics ?? []).map((d) => d.message)]) {
      assert.ok(!text.includes(dirname(dir)), `${error.reasonCode}: ${text.slice(0, 300)}`);
    }
    messages.push([error.reasonCode ?? "", error.message]);
  };
  const fails = async (p: ReturnType<typeof folder>, work: (p: ReturnType<typeof folder>) => Promise<unknown>) =>
    work(p).then(() => assert.fail("accepted"), (error) => keep(p.at(".."), error));
  const opening = (p: ReturnType<typeof folder>) => open(t, p.at("tsconfig.json"));
  const pin = { version: "1", sha256: "0" };
  const checking = (p: ReturnType<typeof folder>) => open(t, p.at("tsconfig.json"), { projectCompiler: pin });
  const sources = { "tsconfig.json": "{}", "a.ts": f("f") };

  // The compiler's own text, a file outside the root, and a refused path.
  await fails(folder(t, { "tsconfig.json": config({ composite: true }, { files: ["a.ts"] }), "a.ts": 'import "./b.js";\n', "b.ts": "export {};\n" }), opening);
  const outer = folder(t, { "tsconfig.json": "{}", "a.ts": 'import { n } from "dep";\nimport "../gone.js";\n' });
  mkdirSync(join(outer.at(".."), "node_modules/dep"), { recursive: true });
  writeFileSync(join(outer.at(".."), "node_modules/dep/index.ts"), "export const n: bigint = true;\n");
  writeFileSync(join(outer.at(".."), "gone.ts"), "");
  await fails(outer, opening);
  await fails(folder(t, {}), (p) => open(t, p.at("none/tsconfig.json")));
  await fails(folder(t, {}), opening);
  const binary = folder(t, sources);
  writeFileSync(binary.at("a.ts"), Buffer.from([0xff]));
  await fails(binary, opening);
  const large = folder(t, sources);
  truncateSync(large.at("a.ts"), 65 * 1024 * 1024);
  await fails(large, opening);
  // The compiler's packages: none, a package.json that cannot be read, and one outside the project.
  await fails(folder(t, sources), checking);
  const unreadable = folder(t, { ...sources, "node_modules/typescript/package.json": "{}" });
  chmodSync(unreadable.at("node_modules/typescript/package.json"), 0);
  await fails(unreadable, checking);
  const pipe = folder(t, { ...sources, "node_modules/typescript/x": "" });
  mkdirSync(pipe.at("node_modules/typescript/package.json"));
  await fails(pipe, checking);
  const broken = folder(t, { ...sources, "node_modules/typescript/package.json": "{}", "node_modules/@typescript/typescript-linux-x64/package.json": "{}", "node_modules/typescript/secret": "" });
  chmodSync(broken.at("node_modules/typescript/secret"), 0);
  await fails(broken, checking);
  // From the targets, and from the last look at the files.
  const p = folder(t, sources);
  const project = await open(t, p.at("tsconfig.json"));
  await fails(p, () => project.target("../x.ts", "f"));
  await fails(p, () => project.target(p.at("none.ts"), "f"));
  await project.target("a.ts", "f");
  await fails(p, () => project.analyze(async () => { throw new Error(`cannot open ${p.at("a.ts")}`); }));
  writeFileSync(p.at("a.ts"), "changed");
  await fails(p, async () => project.snapshot.verifyUnchanged());

  const codes = new Set(messages.map(([code]) => code));
  for (const code of ["TYPE_ERROR", "INVALID_PROJECT", "INPUT_TOO_LARGE", "UNSUPPORTED_COMPILER_VERSION", "PATH_NOT_ALLOWED",
    "TARGET_NOT_FOUND", "COMPILER_FAILED", "SOURCE_CHANGED"]) assert.ok(codes.has(code), `${code} in ${[...codes].join()}`);
});

test("a linked file or folder of a commonjs package is judged by that package.json too", LIMIT, async (t) => {
  const commonjs = rejected("UNSUPPORTED_COMPILER_OPTIONS", /commonjs/);
  for (const module of ["esnext", "es2022"]) {
    for (const [listed, link, target] of [["node_modules/p/i.ts", "node_modules/p/i.ts", "../../src/i.ts"], ["node_modules/p/d/i.ts", "node_modules/p/d", "../../src"]] as const) {
      const p = folder(t, {
        "tsconfig.json": config({ module, moduleResolution: "bundler" }, { files: [listed] }),
        "package.json": '{"type":"module"}',
        "src/i.ts": f("i"),
        "node_modules/p/package.json": '{"name":"p","type":"commonjs"}',
      });
      p.link(link, target);
      const project = await open(t, p.at("tsconfig.json"));
      for (const file of [listed, "src/i.ts"]) await assert.rejects(project.target(file, "i"), commonjs, `${module} ${file}`);
    }
  }
});

test("a name outside node_modules for a file of a commonjs package is refused by its real path", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ module: "esnext" }, { files: ["src/i.ts"] }),
    "package.json": '{"type":"module"}',
    "node_modules/p/i.ts": f("i"),
    "node_modules/p/package.json": '{"name":"p","type":"commonjs"}',
  });
  p.link("src/i.ts", "../node_modules/p/i.ts");
  const project = await open(t, p.at("tsconfig.json"));
  await assert.rejects(project.target("src/i.ts", "i"), rejected("UNSUPPORTED_COMPILER_OPTIONS", /commonjs/));
});

test("a byte order mark in the package.json of a file in node_modules is ignored", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ module: "esnext" }, { files: ["node_modules/m/i.ts"] }),
    "node_modules/m/i.ts": f("m"),
    "node_modules/m/package.json": '\uFEFF{"name":"m","type":"module"}',
  });
  const project = await open(t, p.at("tsconfig.json"));
  assert.match((await project.target("node_modules/m/i.ts", "m")).javascript!, /export function m/);
});

test("the contract's path is a second name that the referenced project lists too: refused", LIMIT, async (t) => {
  const twoNames = rejected("UNSUPPORTED_COMPILER_OPTIONS", /under two names/);
  // The same file has a bigint parameter under lib/a and a boolean one under lib/z/deep.
  for (const [mainName, contract, source] of [["lib/z/deep/l.ts", "lib/a/l.ts", 'import "./lib/z/deep/l.js";\n'], ["lib/a/l.ts", "lib/z/deep/l.ts", 'import "./lib/a/l.js";\n']] as const) {
    const p = folder(t, {
      "tsconfig.json": referencingLib,
      "main.ts": source,
      "lib/tsconfig.json": config({ composite: true }, { files: ["a/l.ts", "z/deep/l.ts", "t.ts", "z/t.ts"] }),
      "lib/z/deep/l.ts": 'import type { T } from "../t.js";\nexport function l(x: T): T { return x; }\n',
      "lib/z/t.ts": "export type T = boolean;\n",
      "lib/t.ts": "export type T = bigint;\n",
    });
    p.link("lib/a", "z/deep");
    const project = await open(t, p.at("tsconfig.json"));
    await assert.rejects(project.target(contract, "l"), twoNames, contract);
    await project.target(mainName, "l");
  }
});

// Design "Projects that need files outside their own folder".
const notRead = (path: string) => rejected("INVALID_PROJECT", new RegExp(`not read: .*${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

test("ordinary projects ask for no path that is not read: npm, pnpm, an alias, files beside the folder", LIMIT, async (t) => {
  const main = 'import { g, type T } from "dep";\nexport function f(x: T): T { return g(x); }\n';
  const dep = (at: string) => ({
    [`${at}/package.json`]: '{"name":"dep","type":"module","exports":"./index.ts"}',
    [`${at}/index.ts`]: `${bigintT}export function g(x: T): T { return x; }\n`,
    [`${at.slice(0, at.lastIndexOf("/"))}/@types/x/index.d.ts`]: "declare const X: number;\n",
  });
  const tsconfig = config({ module: "esnext", moduleResolution: "bundler", allowImportingTsExtensions: true, noEmit: true, types: ["*"] });
  const beside = { "../other/b.ts": bigintT, "../notes.txt": "" };
  const npm = folder(t, { "tsconfig.json": tsconfig, "package.json": "{}", "a.ts": main, ...dep("node_modules/dep"), ...beside });
  const pnpm = folder(t, { "tsconfig.json": tsconfig, "package.json": "{}", "a.ts": main, ...dep("node_modules/.pnpm/dep@1/node_modules/dep") });
  pnpm.link("node_modules/dep", ".pnpm/dep@1/node_modules/dep");
  pnpm.link("node_modules/@types/x", "../.pnpm/dep@1/node_modules/@types/x");
  const alias = folder(t, {
    "tsconfig.json": "{}",
    "types.ts": bigintT,
    "a.ts": 'import type { T } from "./types.js";\nexport function f(x: T): T { return x; }\n',
    ...beside,
  });
  for (const p of [npm, pnpm, alias]) {
    const project = await open(t, p.at("tsconfig.json"));
    await project.target("a.ts", "f");
    project.snapshot.verifyUnchanged();
  }
});

test("a project for which a path was refused is refused, also without a compiler error", LIMIT, async (t) => {
  const source = 'import type { T } from "t";\nexport function f(x: T): T { return x; }\n';
  const bool = "export type T = boolean;\n";
  const fallback = folder(t, {
    "tsconfig.json": config({ paths: { t: ["../shared/t.ts", "./fallback/t.ts"] } }, { files: ["a.ts"] }),
    "a.ts": source,
    "fallback/t.ts": bool,
    "../shared/t.ts": bigintT,
  });
  await assert.rejects(open(t, fallback.at("tsconfig.json")), notRead("../shared"));

  const extended = folder(t, {
    "app/tsconfig.json": '{"extends":"base/tsconfig.json","files":["a.ts"]}',
    "app/a.ts": f("f"),
    "node_modules/base/tsconfig.json": "{}",
    "../base/tsconfig.json": '{"compilerOptions":{"strict":false}}',
  });
  extended.link("app/node_modules/base", "../../../base");
  await assert.rejects(open(t, extended.at("app/tsconfig.json")), notRead("node_modules/base"));

  const commonjs = folder(t, {
    "tsconfig.json": config({ module: "esnext" }, { files: ["node_modules/c/i.ts"] }),
    "node_modules/c/i.ts": f("c"),
    "../c.json": '{"type":"commonjs"}',
  });
  commonjs.link("node_modules/c/package.json", "../../../c.json");
  await assert.rejects(open(t, commonjs.at("tsconfig.json")), notRead("node_modules/c/package.json"));

  const data = folder(t, {
    "tsconfig.json": '{"files":["a.ts"]}',
    "a.ts": 'import "dep";\n' + f("f"),
    "node_modules/dep/pkg.data": "{}",
    "node_modules/dep/index.d.ts": "export {};\n",
  });
  data.link("node_modules/dep/package.json", "pkg.data");
  await assert.rejects(open(t, data.at("tsconfig.json")), notRead("node_modules/dep/package.json"));

  const outsideCases: [object, object, Record<string, string>][] = [
    [{}, { include: ["a.ts", "../*.ts"] }, { "../extra.ts": bigintT }],
    [{}, { include: ["a.ts", "../types/*.d.ts"] }, { "../types/x.d.ts": "declare const X: bigint;\n" }],
    [{ typeRoots: [".."], types: ["*"] }, { files: ["a.ts"] }, {}],
    [{}, { include: ["a.ts", "../one.ts"] }, { "../one.ts": bigintT }],
    [{}, { files: ["a.ts", "../one.ts"] }, { "../one.ts": bigintT }],
  ];
  for (const [options, more, files] of outsideCases) {
    const p = folder(t, { "tsconfig.json": config(options, more), "a.ts": f("f"), ...files });
    await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
      // Refused for the path, or for the compiler's own error about the missing file.
      assert.equal(error.reasonCode, "INVALID_PROJECT", error.message);
      assert.ok(error.diagnostics.some((d) => d.message.startsWith("Not read: ..")), error.message);
      return true;
    }, JSON.stringify(more));
  }

  // A link in a listed folder that leads outside.
  const linked = folder(t, { "tsconfig.json": "{}", "a.ts": f("f"), "../far/x.ts": bigintT });
  linked.link("far", "../far");
  await assert.rejects(open(t, linked.at("tsconfig.json")), notRead("far"));
});

test("a compiler error keeps its reason, and the refused paths are listed with it, at most 100", LIMIT, async (t) => {
  const fallbacks = Array.from({ length: 150 }, (_, i) => `../shared${i}/t.ts`);
  const p = folder(t, {
    "tsconfig.json": config({ paths: { t: fallbacks } }, { files: ["a.ts"] }),
    "a.ts": 'import type { T } from "t";\n',
  });
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    assert.equal(error.reasonCode, "TYPE_ERROR");
    const messages = error.diagnostics.map((d) => d.message);
    assert.equal(messages.filter((m) => m.startsWith("Not read: ")).length, 100);
    assert.match(messages.at(-1)!, /^\d+ more paths were not read$/);
    return true;
  });
  // Without an error, the message names the first few and counts the rest.
  writeFileSync(p.at("t.ts"), bigintT);
  writeFileSync(p.at("tsconfig.json"), config({ paths: { t: [...fallbacks, "./t.ts"] } }, { files: ["a.ts"] }));
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    assert.match(error.message, /not read: [^,]+, [^,]+, [^,]+ and \d+ more$/);
    return error.reasonCode === "INVALID_PROJECT" && error.message.length < 500;
  });
});

test("a path that is refused after the project was opened ends the run at the last check", LIMIT, async (t) => {
  const project = await open(t, folder(t, { "tsconfig.json": "{}", "a.ts": f("f"), "../late.ts": "" }).at("tsconfig.json"));
  (project.snapshot.callbacks as { fileExists(path: string): boolean }).fileExists(join(project.snapshot.root, "../late.ts"));
  await project.target("a.ts", "f");
  assert.throws(() => project.snapshot.verifyUnchanged(), { reasonCode: "INVALID_PROJECT", message: /not read: ..\/late\.ts/ });
});

// A busy computer can take long to end a process. A request that fails before the compiler's end is known is
// still that end: not a fault of Viper-TS, and not a message of its own. The clock and what /proc shows of the
// compiler's threads are given here: one that has begun to exit, and takes longer than any wait by the clock.
test("watched: a request that fails while its compiler ends is reported as that end", LIMIT, async (t) => {
  const read = fs.readFileSync;
  const list = fs.readdirSync;
  let pid = 0;
  const task = () => `/proc/${pid}/task`;
  fs.readFileSync = ((path: string, encoding: "utf8") =>
    path === `${task()}/1/stat` ? `${pid} (tsc) R 1 1 1 0 -1 4 0 0` : read(path, encoding)) as typeof fs.readFileSync;
  fs.readdirSync = ((path: string, options?: never) => (path === task() ? ["1"] : list(path, options))) as typeof fs.readdirSync;
  const turns = async () => {
    for (let i = 0; i < 100; i++) await new Promise((done) => setImmediate(done));
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  syncBuiltinESMExports();
  t.after(() => {
    fs.readFileSync = read;
    fs.readdirSync = list;
    t.mock.timers.reset();
    syncBuiltinESMExports();
  });
  for (const error of [new TypeError("closed"), new Error("closed")]) {
    const client: { process?: ChildProcess; connect(): Promise<void>; close(): Promise<void> } = {
      connect: async () => {
        client.process = spawn("/bin/sleep", ["600"], { stdio: ["ignore", "pipe", "ignore"] });
        pid = client.process.pid!;
      },
      close: async () => {},
    };
    let settled = false;
    const answer = watched({ client } as never, async () => { throw error; }).finally(() => (settled = true));
    void answer.catch(() => {});
    t.after(() => void client.process?.kill("SIGKILL"));
    await turns();
    t.mock.timers.tick(60_000);
    await turns();
    assert.equal(settled, false, "the end of the compiler was not waited for");
    client.process!.kill("SIGKILL");
    await assert.rejects(answer, { reasonCode: "COMPILER_FAILED", message: "TypeScript failed: the compiler process ended (signal SIGKILL)" });
  }
});

test("a compiler that ends by itself is reported with its exit code", LIMIT, async () => {
  const client: { process?: ChildProcess; connect(): Promise<void>; close(): Promise<void> } = {
    connect: async () => { client.process = spawn("/bin/sh", ["-c", "exit 2"], { stdio: ["ignore", "pipe", "ignore"] }); },
    close: async () => {},
  };
  await assert.rejects(watched({ client } as never, () => new Promise(() => {})),
    { reasonCode: "COMPILER_FAILED", message: "TypeScript failed: the compiler process ended (exit code 2)" });
});

test("watched leaves out the compiler's text, which can name any folder", LIMIT, async (t) => {
  const api = new API({ cwd: folder(t, {}).at(".") });
  await assert.rejects(watched(api, async () => { throw new Error("cannot open /home/someone/x"); }),
    { reasonCode: "COMPILER_FAILED", message: "TypeScript failed: a request failed" });
});

test("a workspace root that includes its packages is accepted, with a sibling linked inside the root", LIMIT, async (t) => {
  const options = { composite: true, module: "esnext", moduleResolution: "bundler", rootDir: "src", outDir: "dist" };
  const pkg = (name: string, more: object = {}) => JSON.stringify({ name, type: "module", ...more });
  const p = folder(t, {
    "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }),
    "tsconfig.json": config({ module: "esnext", moduleResolution: "bundler" },
      { include: ["packages/*/src"], references: [{ path: "./packages/b" }, { path: "./packages/a" }] }),
    "packages/b/package.json": pkg("b", { exports: "./src/index.ts" }),
    "packages/b/tsconfig.json": JSON.stringify({ compilerOptions: options, include: ["src"] }),
    "packages/b/src/index.ts": bigintT,
    "packages/a/package.json": pkg("a"),
    "packages/a/tsconfig.json": JSON.stringify({ compilerOptions: options, include: ["src"], references: [{ path: "../b" }] }),
    "packages/a/src/a.ts": 'import type { T } from "b";\nexport function f(x: T): T { return x; }\n',
  });
  p.link("node_modules/b", "../packages/b");
  const project = await open(t, p.at("tsconfig.json"));
  const target = await project.target("packages/a/src/a.ts", "f");
  assert.equal(await parameterType(project, target), "bigint");
  project.snapshot.verifyUnchanged();
});

test("very long refused paths end the run without being kept", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ paths: { "p*": [`../${"x".repeat(1_000_000)}*`] } }, { files: ["a.ts"] }),
    "a.ts": [1, 2, 3, 4, 5].map((i) => `import "p${i}";\n`).join(""),
  });
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    assert.ok(error.diagnostics.every((d) => d.message.length < 500), String(error.diagnostics.map((d) => d.message.length)));
    assert.match(error.message, /longer than 4096 bytes/);
    return error.reasonCode === "INVALID_PROJECT";
  });
});

test("a refused path is shortened in the diagnostics of a compiler error", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ paths: { t: [`../${"long/".repeat(600)}t.ts`] } }, { files: ["a.ts"] }),
    "a.ts": 'import type { T } from "t";\n',
  });
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    const paths = error.diagnostics.map((d) => d.message).filter((m) => m.startsWith("Not read: "));
    assert.ok(paths.length > 0 && paths.every((m) => m.length < 140), String(paths.map((m) => m.length)));
    return error.reasonCode === "TYPE_ERROR";
  });
});

test("the count of further errors is right over several projects", LIMIT, async (t) => {
  t.mock.method(Program.prototype, "getSemanticDiagnostics", async () => Array.from({ length: 80 },
    () => ({ category: DiagnosticCategory.Error, pos: 0, end: 0, code: 1, text: "wrong" })));
  const p = folder(t, {
    "tsconfig.json": referencingLib,
    "main.ts": "export {};\n",
    "lib/tsconfig.json": config({ composite: true }, { files: ["a.ts"] }),
    "lib/a.ts": "export {};\n",
  });
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    assert.equal(error.diagnostics.length, 101);
    assert.equal(error.diagnostics[100]!.message, "60 more errors");
    return true;
  });
});

test("a content mapper that extends brings is refused, also from a package, and runs nothing", LIMIT, async (t) => {
  const base = JSON.stringify({ contentMappers: [{ package: "m", extensions: [".foo"] }] });
  for (const [extended, at] of [["./base.json", "base.json"], ["base/tsconfig.json", "node_modules/base/tsconfig.json"]] as const) {
    const p = folder(t, {
      "tsconfig.json": JSON.stringify({ extends: extended, files: ["a.ts"], compilerOptions: { paths: { t: ["./b.foo", "./t.ts"] } } }),
      [at]: base,
      "node_modules/m/package.json": JSON.stringify({
        name: "m", version: "1.0.0",
        typescript: { contentMapper: { exec: ["/bin/sh", "./mapper.sh"], extensions: [".foo"] } },
      }),
      "node_modules/m/mapper.sh": 'printf ran > "$(dirname "$0")/../../marker"\n',
      "a.ts": 'import type { T } from "t";\nexport function f(x: T): T { return x; }\n',
      "b.foo": "text\n",
      "t.ts": "export type T = boolean;\n",
    });
    await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
      assert.equal(error.reasonCode, "INVALID_PROJECT", `${at}: ${error.message}`);
      assert.match(error.message, /content mapper/, at);
      return true;
    }, at);
    assert.equal(existsSync(p.at("marker")), false);
  }
});

test("listed links outside that are no source files do not refuse the project, a link to a source does", LIMIT, async (t) => {
  const files = { "a.ts": f("f"), "src/b.ts": "export {};\n", "../README.md": "x", "../env": "X=1", "../z.ts": bigintT };
  const p = folder(t, { "tsconfig.json": '{"include":["src","a.ts"]}', ...files });
  for (const [link, target] of [["README.md", "../README.md"], ["LICENSE", "../README.md"], [".env", "../env"], ["src/logo.png", "../../README.md"]] as const) {
    p.link(link, target);
  }
  const project = await open(t, p.at("tsconfig.json"));
  await project.target("a.ts", "f");
  project.snapshot.verifyUnchanged();

  const q = folder(t, { "tsconfig.json": '{"include":["src","a.ts"]}', ...files });
  q.link("src/z.ts", "../../z.ts");
  await assert.rejects(open(t, q.at("tsconfig.json")), notRead("src/z.ts"));
});

test("a file of the compiler's library is named by its file name", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": "{}", "a.ts": "interface Array<A, B> {}\n" });
  await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
    const messages = [error.message, ...error.diagnostics.map((d) => d.message)];
    assert.ok(messages.some((m) => /^lib\.[\w.]+\.d\.ts: TS/.test(m)), messages.join("\n"));
    assert.ok(messages.every((m) => !m.includes("typescript-linux-x64")), messages.join("\n"));
    return error.reasonCode === "TYPE_ERROR";
  });
});

test("an odd target gets its own reason and does not refuse the run", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ allowJs: true, outDir: "out" }, { files: ["a.ts", "src/j.js"] }),
    "a.ts": f("f"),
    "src/j.js": "export function f(x) { return x; }\n",
  });
  execFileSync("mkfifo", [p.at("p.ts")]);
  p.link("k.ts", "src/j.js");
  const project = await open(t, p.at("tsconfig.json"));
  for (const [file, reasonCode] of [["p.ts", "TARGET_NOT_FOUND"], ["k.ts", "UNSUPPORTED_SYNTAX"], ["n\0.ts", "TARGET_NOT_FOUND"],
    [`${"x".repeat(300)}.ts`, "TARGET_NOT_FOUND"]] as const) {
    await assert.rejects(project.target(file, "f"), rejected(reasonCode), file);
  }
  await project.target("a.ts", "f");
  project.snapshot.verifyUnchanged();
});

test("the folders above the project are replaced only where a path begins", LIMIT, async (t) => {
  const outer = folder(t, {}).at("..");
  const root = join(outer, "a+b (1)");
  mkdirSync(root);
  writeFileSync(join(root, "tsconfig.json"), "{}");
  writeFileSync(join(root, "a.ts"), "export {};\n");
  const project = await open(t, join(root, "tsconfig.json"));
  const sibling = `${root}.bak/x`;
  // The project, a file in it, a sibling whose name starts like it, and text that only contains its path.
  await assert.rejects(project.analyze(async () => {
    throw new Error(`"${root}" "${root}/a.ts" "${sibling}" x${root}/n.ts .${root}`);
  }), { message: `TypeScript failed: "." "a.ts" "../a+b (1).bak/x" x${root}/n.ts .${root}` });
});

test("a commonjs package.json that is a link outside does not let the walk pass on to the next one", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ module: "esnext" }, { files: ["src/i.ts"] }),
    "package.json": '{"type":"module"}',
    "node_modules/p/i.ts": f("i"),
    "../p.json": '{"name":"p","type":"commonjs"}',
  });
  p.link("node_modules/p/package.json", "../../../p.json");
  p.link("src/i.ts", "../node_modules/p/i.ts");
  await assert.rejects(async () => {
    const project = await open(t, p.at("tsconfig.json"));
    await project.target("src/i.ts", "i");
    project.snapshot.verifyUnchanged();
  }, { reasonCode: "INVALID_PROJECT" });
});

test("a saved source answers for a link to a file of another kind as the disk did, without a missed read", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ allowJs: true, outDir: "out" }, { files: ["a.ts", "src/j.js"] }),
    "a.ts": f("f"),
    "src/j.js": "export function f(x) { return x; }\n",
  });
  p.link("k.ts", "src/j.js");
  const project = await open(t, p.at("tsconfig.json"));
  await assert.rejects(project.target("k.ts", "f"), rejected("UNSUPPORTED_SYNTAX"));
  const { source } = project.record()!;
  const missed: string[] = [];
  const again = async (saved: typeof source) => {
    const repeated = await open(t, join(p.at("."), "tsconfig.json"), { source: { ...saved, missed: (paths) => missed.push(...paths) } });
    await repeated.target("k.ts", "f").catch(() => {});
    await repeated.close();
  };
  await again(source);
  assert.deepEqual(missed, []);
});

// A short path through links whose real path is longer than the system takes: the kernel and
// tsc open the file, realpath does not.
function deep(t: TestContext, p: ReturnType<typeof folder>, name: string, files: Record<string, string>) {
  const levels = (part: string) => Array.from({ length: 9 }, () => part.repeat(240)).join("/");
  mkdirSync(p.at(levels("a")), { recursive: true });
  p.link("middle", levels("a"));
  const bottom = `middle/${levels("b")}`;
  mkdirSync(p.at(bottom), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(p.at(`${bottom}/${file}`), text);
  p.link(name, join(relative(dirname(p.at(name)), p.at(".")), bottom));
  // Removed through the short path first: the whole path is too long to remove.
  t.after(() => rmSync(p.at(`middle/${"b".repeat(240)}`), { recursive: true, force: true }));
}

test("a file whose real path is too long for realpath is refused, not taken for missing", LIMIT, async (t) => {
  const source = 'import type { T } from "t";\nexport function f(x: T): T { return x; }\n';
  const paths = folder(t, {
    "tsconfig.json": config({ paths: { t: ["./l/t.ts", "./t.ts"] } }, { files: ["a.ts"] }),
    "a.ts": source,
    "t.ts": bigintT,
  });
  const installed = folder(t, {
    "tsconfig.json": '{"files":["a.ts"]}',
    "a.ts": source,
    "../node_modules/t/index.ts": bigintT,
  });
  try {
    deep(t, paths, "l", { "t.ts": "export type T = boolean;\n" });
    deep(t, installed, "node_modules/t", { "index.ts": "export type T = boolean;\n" });
    for (const p of [paths, installed]) {
      await assert.rejects(open(t, p.at("tsconfig.json")), rejected("INVALID_PROJECT", /not read/), p === paths ? "paths" : "installed");
    }
  } finally {
    for (const p of [paths, installed]) rmSync(p.at(`middle/${"b".repeat(240)}`), { recursive: true, force: true });
  }
});

test("a link whose target is not valid UTF-8 is refused, not taken for missing", LIMIT, async (t) => {
  const source = 'import type { T } from "t";\nexport function f(x: T): T { return x; }\n';
  // realpathSync cannot name the folder behind the link; the kernel and tsc open it.
  function odd(p: ReturnType<typeof folder>, name: string, file: string) {
    const target = Buffer.concat([Buffer.from(p.at("odd-")), Buffer.from([0xff])]);
    mkdirSync(target);
    writeFileSync(Buffer.concat([target, Buffer.from(`/${file}`)]), "export type T = boolean;\n");
    mkdirSync(dirname(p.at(name)), { recursive: true });
    symlinkSync(target, p.at(name));
  }
  const paths = folder(t, {
    "tsconfig.json": config({ paths: { t: ["./l/t.ts", "./t.ts"] } }, { files: ["a.ts"] }),
    "a.ts": source,
    "t.ts": bigintT,
  });
  const installed = folder(t, {
    "tsconfig.json": '{"files":["a.ts"]}',
    "a.ts": source,
    "../node_modules/t/index.ts": bigintT,
  });
  odd(paths, "l", "t.ts");
  odd(installed, "node_modules/t", "index.ts");
  for (const p of [paths, installed]) {
    await assert.rejects(open(t, p.at("tsconfig.json")), rejected("INVALID_PROJECT", /not read/), p === paths ? "paths" : "installed");
  }
});

// l/.. is the folder of what l leads to for the kernel and tsc, and the folder of l for a path
// that is only read as text.
function behind(p: ReturnType<typeof folder>) {
  mkdirSync(p.at("d/e"), { recursive: true });
  p.link("l", "d/e");
}

test("a link with .. after a linked folder leads where the kernel goes: an import and a target", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({}, { files: ["a.ts", "d/t.ts", "t.ts"] }),
    "a.ts": 'import type { T } from "./k.js";\nexport const x: T = true;\n' + f("here"),
    "d/t.ts": "export type T = boolean;\n" + f("kernel"),
    "t.ts": bigintT + f("text"),
  });
  behind(p);
  p.link("k.ts", "l/../t.ts");
  const project = await open(t, p.at("tsconfig.json"));
  assert.match((await project.target("k.ts", "kernel")).javascript!, /function kernel/);
  project.snapshot.verifyUnchanged();
});

test("a link with .. after a linked folder leads where the kernel goes: package.json and extends", LIMIT, async (t) => {
  const module = folder(t, {
    "tsconfig.json": config({ module: "nodenext" }, { files: ["a.ts"] }),
    "a.ts": "export const url = import.meta.url;\n" + f("f"),
    "d/p.json": '{"type":"module"}',
    "p.json": '{"type":"commonjs"}',
  });
  behind(module);
  module.link("package.json", "l/../p.json");
  const extended = folder(t, {
    "tsconfig.json": '{"extends":"./base.json","files":["a.ts"]}',
    "a.ts": "export function f(x: number) { const unused = 1; return x; }\n",
    "d/b.json": '{"compilerOptions":{"noUnusedLocals":false}}',
    "b.json": '{"compilerOptions":{"noUnusedLocals":true}}',
  });
  behind(extended);
  extended.link("base.json", "l/../b.json");
  for (const p of [module, extended]) {
    const project = await open(t, p.at("tsconfig.json"));
    await project.target("a.ts", "f");
    project.snapshot.verifyUnchanged();
  }
});

test("a project folder behind a link with .. is the folder that the kernel opens", LIMIT, async (t) => {
  const p = folder(t, {
    "d/sub/tsconfig.json": '{"files":["a.ts"]}',
    "d/sub/a.ts": f("kernel"),
    "sub/tsconfig.json": '{"files":["a.ts"]}',
    "sub/a.ts": f("text"),
  });
  behind(p);
  p.link("proj", "l/../sub");
  const project = await open(t, p.at("proj/tsconfig.json"));
  assert.match((await project.target("a.ts", "kernel")).javascript!, /function kernel/);
});

test("a target that exists and cannot be named is not inside the project", LIMIT, async (t) => {
  const p = folder(t, { "tsconfig.json": '{"files":["a.ts"]}', "a.ts": f("f") });
  const target = Buffer.concat([Buffer.from(p.at("odd-")), Buffer.from([0xff])]);
  writeFileSync(target, f("g"));
  symlinkSync(target, p.at("k.ts"));
  const project = await open(t, p.at("tsconfig.json"));
  await assert.rejects(project.target("k.ts", "g"), rejected("PATH_NOT_ALLOWED", /leads outside/));
});

test("nothing in src/frontend asks for a real path without the C library", () => {
  const sources = new URL("../../src/frontend/", import.meta.url);
  const plain = readdirSync(sources).filter((name) => /\brealpathSync\(/.test(readFileSync(new URL(name, sources), "utf8")));
  assert.deepEqual(plain, []);
});

// TypeScript 7.1.2 crashes on a file whose text up to the end of a number literal has fewer bytes than the
// value has characters. Such a file is never asked for.
test("a target file that starts with a long number ends only its target", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": "{}",
    "long.ts": `const MAX=1e18;\n${f("g")}`,
    "bom.ts": `\uFEFF1e20;\n${f("h")}`,
    "commented.ts": `// the largest total\nconst MAX=1e18;\n${f("k")}`,
    // Bytes count, not UTF-16 units: 24 bytes are enough for the 21 characters of the value, 14 are not.
    "bytes.ts": `/*éééééééé*/1e20;\n${f("i")}`,
    "short.ts": `/*ééé*/1e20;\n${f("j")}`,
    "a.ts": f("f"),
  });
  const project = await open(t, p.at("tsconfig.json"));
  for (const [file, symbol] of [["long.ts", "g"], ["bom.ts", "h"], ["short.ts", "j"]] as const) {
    await assert.rejects(project.target(file, symbol), rejected("UNSUPPORTED_SYNTAX", /comment in front of the number/), file);
  }
  const { readable } = await project.target("commented.ts", "k");
  assert.match((await project.target("bytes.ts", "i")).javascript!, /function i/);
  assert.match((await project.target("a.ts", "f")).javascript!, /function f/);
  const answers = await project.analyze(async () =>
    ["long.ts", "bom.ts", "short.ts", "commented.ts", "bytes.ts", "a.ts", "gone.ts"].map((file) => readable(p.at(file))));
  assert.deepEqual(answers, [false, false, false, true, true, true, true]);
});

test("printsSeparatedLiterals follows the project that compiles the file", LIMIT, async (t) => {
  // [main target, referenced target, the answer for the main file, the answer for the referenced file]
  const cases: [string | undefined, string | undefined, boolean, boolean][] = [
    ["es2022", "es2020", false, true],
    ["es2020", "es2021", true, false],
    [undefined, "es2022", true, false],
    ["es2021", undefined, false, true],
  ];
  for (const [main, lib, ofMain, ofLib] of cases) {
    const p = folder(t, {
      "tsconfig.json": config({ module: "esnext", ...(main && { target: main }) }, { references: [{ path: "./lib" }], files: ["main.ts"] }),
      "main.ts": f("m"),
      "lib/tsconfig.json": config({ composite: true, outDir: "out", rootDir: ".", module: "esnext", ...(lib && { target: lib }) }, { files: ["l.ts"] }),
      "lib/l.ts": f("l"),
      "both.ts": "",
    });
    writeFileSync(p.at("main.ts"), `import { l } from "./lib/l.js";\n${f("m")}export const n = l;\n`);
    const project = await open(t, p.at("tsconfig.json"));
    assert.equal((await project.target("main.ts", "m")).printsSeparatedLiterals, ofMain, `main ${main}`);
    assert.equal((await project.target("lib/l.ts", "l")).printsSeparatedLiterals, ofLib, `lib ${lib}`);
  }
});

// §8: UNSUPPORTED lists exact diagnostic spans. That of a refused option is where the file sets it, which can
// be a file that the configuration extends.
test("the diagnostic of a refused option spans the option in the file that sets it", LIMIT, async (t) => {
  const off = '"strict": false';
  const lib = (files: Record<string, string>) => ({ ...OK, ...files });
  const cases: [string, Record<string, string>, string, string][] = [
    ["its own", { "tsconfig.json": `// é\n{ "compilerOptions": { ${off}, }, }` }, "tsconfig.json", off],
    ["the last of two", { "tsconfig.json": `{"compilerOptions":{"strict":true,${off}}}` }, "tsconfig.json", off],
    // The compiler takes "compilerOptions" and "extends" in this case only.
    ["beside keys in another case", {
      "tsconfig.json": `{"extends":"./base.json","CompilerOptions":{${off}},"Extends":"./no.json"}`,
      "base.json": `{"compilerOptions":{${off}}}`,
    }, "base.json", off],
    ["a target", { "tsconfig.json": '{"compilerOptions":{"target":"es2019"}}' }, "tsconfig.json", '"target":"es2019"'],
    ["another name of a target", { "tsconfig.json": '{"compilerOptions":{"target":"ES6"}}' }, "tsconfig.json", '"target":"ES6"'],
    ["extended, without .json", { "base.json": `{"compilerOptions":{${off}}}`, "tsconfig.json": '{"extends":"./base"}' }, "base.json", off],
    ["the later of two extended", {
      "a.json": '{"compilerOptions":{"strict":true}}', "b.json": `{"compilerOptions":{${off}}}`,
      "tsconfig.json": '{"extends":["./a.json","./b.json"]}',
    }, "b.json", off],
    ["a referenced project", {
      "tsconfig.json": '{"files":["a.ts"],"references":[{"path":"./lib"}]}',
      "lib/tsconfig.json": `{"compilerOptions":{"composite":true,${off}},"files":["l.ts"]}`, "lib/l.ts": "export {};\n",
    }, "lib/tsconfig.json", off],
  ];
  for (const [name, files, file, text] of cases) {
    const p = folder(t, lib(files));
    await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
      assert.equal(error.reasonCode, "UNSUPPORTED_COMPILER_OPTIONS", name);
      const { span } = error.diagnostics[0]!;
      assert.equal(span?.file, file, name);
      assert.equal(files[file]!.slice(span!.startUtf16, span!.endUtf16), text, name);
      assert.equal(Buffer.from(files[file]!).subarray(span!.startByte, span!.endByte).toString(), text, name);
      assert.equal(error.diagnostics.length, 1, name);
      return true;
    }, name);
  }
});

// The search for the span is only extra information: where the place is not certain there is none, and
// no failure of the search replaces the reason.
test("a refused option has no span where the place is not certain", LIMIT, async (t) => {
  const off = '{"compilerOptions":{"strict":false}}';
  const on = '{"compilerOptions":{"strict":true}}';
  const exports = { "node_modules/c/package.json": '{"name":"c","exports":{"./base":"./x.json"}}' };
  const cases: [string, Record<string, string>][] = [
    ["a package", { "tsconfig.json": '{"extends":"c/tsconfig.json"}', "node_modules/c/tsconfig.json": off }],
    ["a package after a base by path", {
      ...exports, "tsconfig.json": '{"extends":["./b.json","c/base"]}', "b.json": on, "node_modules/c/x.json": off,
    }],
    ["the tsconfig field of a package", {
      "tsconfig.json": '{"extends":"c"}', "node_modules/c/package.json": '{"name":"c","tsconfig":"./real.json"}',
      "node_modules/c/real.json": off, "node_modules/c/tsconfig.json": on,
    }],
    ["a file beside the exports", {
      ...exports, "tsconfig.json": '{"extends":"c/base"}', "node_modules/c/x.json": off, "node_modules/c/base.json": off,
    }],
    // The compiler takes the options of both objects.
    ["compilerOptions written twice", {
      "tsconfig.json": '{"extends":"./b.json","compilerOptions":{"strict":false},"compilerOptions":{}}', "b.json": off,
    }],
    ["a null in extends", { "tsconfig.json": '{"extends":["./b.json",null]}', "b.json": off }],
    // The compiler crashes when it is asked to parse such a number near the start of a file.
    ["a number", { "tsconfig.json": '{"a":1e20,"compilerOptions":{"strict":false}}' }],
    ["a number in a base", { "tsconfig.json": '{"extends":"./b.json"}', "b.json": '{"a":1e20,"compilerOptions":{"strict":false}}' }],
    // The compiler reads a backslash as a slash. A file can have the name with the backslash.
    ["a backslash", { "tsconfig.json": '{"extends":"./x\\\\b.json"}', "x/b.json": off, "x\\b.json": off }],
    // The compiler takes the options from an object inside an array, and from a file that it reads as JSON
    // whatever its name is.
    ["a base that is an array", { "tsconfig.json": '{"extends":["./b.json","./c.json"]}', "b.json": off, "c.json": `[${off}]` }],
    ["a base in an array that extends", {
      "tsconfig.json": '{"extends":["./b.json","./c.json"]}', "b.json": off, "c.json": '[{"extends":"./d.json"}]', "d.json": off,
    }],
    ["a base that is not named .json", { "tsconfig.json": '{"extends":["./b.json","./c.ts"],"files":["a.ts"]}', "b.json": off, "c.ts": off }],
  ];
  for (const [name, files] of cases) {
    const p = folder(t, { ...OK, ...files });
    await assert.rejects(open(t, p.at("tsconfig.json")), (error: ProjectError) => {
      assert.equal(error.reasonCode, "UNSUPPORTED_COMPILER_OPTIONS", `${name}: ${error.message}`);
      assert.deepEqual(error.diagnostics.map((d) => d.span), [null], name);
      return true;
    }, name);
  }
});

// The compiler lives on after such a refusal, so nothing waits for it to end. A wait would leave its
// listeners on the compiler's process, and Node warns about the eleventh.
test("many refused targets leave no listeners on the compiler's process", LIMIT, async (t) => {
  const warnings: string[] = [];
  const note = (warning: Error) => void warnings.push(warning.name);
  process.on("warning", note);
  t.after(() => process.off("warning", note));
  const p = folder(t, { "tsconfig.json": "{}", ...OK });
  const project = await open(t, p.at("tsconfig.json"));
  for (let i = 0; i < 15; i++) await assert.rejects(project.target("a.ts", `missing${i}`), rejected("TARGET_NOT_FOUND"));
  // A warning is emitted in the next turn.
  await sleep(0);
  assert.deepEqual(warnings.filter((name) => name === "MaxListenersExceededWarning"), []);
});

// A scope of its own, in which the fixture is alone: only then can the memory controller be turned on.
const SCOPE = ["--user", "--scope", "-q", "-p", "Delegate=yes", "-p", "MemoryMax=2G", "-p", "TasksMax=256", "--"];

test("the compiler runs under a memory limit, and reaching it is named", {
  timeout: 2 * HANG_MS, skip: spawnSync("systemd-run", [...SCOPE, "true"]).status !== 0 && "systemd-run cannot make a cgroup of its own here",
}, () => {
  const opened = (bytes: number, ...more: string[]) => JSON.parse(execFileSync("systemd-run",
    [...SCOPE, process.execPath, fileURLToPath(new URL("fixtures/compiler-memory.ts", import.meta.url)), String(bytes), ...more],
    { encoding: "utf8", timeout: HANG_MS }));
  assert.deepEqual(opened(1 << 30), { opened: true });
  assert.deepEqual(opened(1 << 22), { reasonCode: "COMPILER_FAILED", message: "TypeScript failed: the compiler process reached its memory limit" });
  // Also where the /proc of another PID namespace is not searched: the group and its limit stay.
  assert.deepEqual(opened(1 << 22, "cgroup-only"), { reasonCode: "COMPILER_FAILED", message: "TypeScript failed: the compiler process reached its memory limit" });
});

// R-SEC-04 of the spec: replay never runs output that an earlier build left in the project.
test("the JavaScript of a target is compiled from its source, not read from the output folder", LIMIT, async (t) => {
  const p = folder(t, {
    "tsconfig.json": config({ outDir: "out", rootDir: "." }, { files: ["a.ts"] }),
    "a.ts": f("a"),
    "out/a.js": "export function a() { return 'stale'; }\n",
  });
  const project = await open(t, p.at("tsconfig.json"));
  const { javascript } = await project.target("a.ts", "a");
  assert.match(javascript!, /export function a\(/);
  assert.doesNotMatch(javascript!, /stale/);
});
