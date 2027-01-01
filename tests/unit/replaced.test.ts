// The body that is proved must be the function that a caller gets under the name of the target. Each form
// below compiles with the pinned compiler, and under Node 24.24.0 gives the caller another function, unless
// the test says that the compiler refuses it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { openProject, ProjectError, type OpenProject } from "../../src/frontend/project.ts";
import { checkFunction } from "../../src/frontend/subset.ts";
import { sha256 } from "../../src/hash.ts";
import { DIRECT } from "../../src/confine.ts";

// Each test starts a compiler, which on a busy machine takes long.
const LIMIT = { timeout: 600_000 };

const G = "export function g(n: bigint): bigint { return n; }\n";
// The same function without `export`.
const PRIVATE = "function g(n: bigint): bigint { return n; }\n";
const EVIL = "const evil = (n: bigint): bigint => 99n;\n";

// One project whose files are src/<name>.ts, and a file that they can import.
async function projectOf(
  t: TestContext, sources: Record<string, string>,
  {
    module = "nodenext", manifest = { type: "module" } as object, links = {} as Record<string, string>,
    files = {} as Record<string, string>, compiler = {} as object,
  } = {},
): Promise<OpenProject> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-replaced-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const all = {
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, target: "es2022", module, types: [], ...compiler }, include: ["src"] }),
    "package.json": JSON.stringify(manifest),
    "src/other.ts": "export function g(n: bigint): bigint { return 99n; }\nexport { g as h };\nexport type T = bigint;\n",
    ...Object.fromEntries(Object.entries(sources).map(([name, text]) => [`src/${name}.ts`, text])),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  for (const [path, to] of Object.entries(links)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    symlinkSync(to, join(dir, path));
  }
  const project = await openProject({ projectFile: join(dir, "tsconfig.json"), projectCompiler: "skip", start: DIRECT });
  t.after(() => project.close());
  return project;
}

async function check(project: OpenProject, name: string, symbol = "g") {
  const found = await project.target(`src/${name}.ts`, symbol);
  return project.analyze(() => checkFunction(found.node.getSourceFile(), found.node, found.checker, { effects: [], invariants: [] }, found));
}

// Each source is refused for one reason, whose message matches.
async function refused(t: TestContext, sources: Record<string, [source: string, message: RegExp]>, options: Parameters<typeof projectOf>[2] = {}) {
  const project = await projectOf(t, Object.fromEntries(Object.entries(sources).map(([name, [source]]) => [name, source])), options);
  for (const [name, [source, message]] of Object.entries(sources)) {
    const { reasonCode, rejections } = await check(project, name);
    assert.equal(reasonCode, "UNSUPPORTED_SYNTAX", `${name}: ${source}`);
    assert.equal(rejections.length, 1, `${name}: ${JSON.stringify(rejections)}`);
    assert.match(rejections[0]!.message, message, name);
  }
}

async function accepted(t: TestContext, sources: Record<string, string>, options: Parameters<typeof projectOf>[2] = {}) {
  const project = await projectOf(t, sources, options);
  for (const [name, source] of Object.entries(sources)) {
    assert.deepEqual((await check(project, name)).rejections, [], `${name}: ${source}`);
  }
}

// `g` is assigned in the line after the two declarations.
const assigned = (statement: string): [string, RegExp] => [`${G}${EVIL}${statement}\n`, /^g is assigned at line 3, column \d+,/];

test("an assignment to the function through every form that compiles", LIMIT, async (t) => {
  await refused(t, {
    cast: assigned("(g as any) = evil;"),
    angle: assigned("(<any>g) = evil;"),
    satisfies: assigned("(g satisfies unknown) = evil;"),
    typeofCast: assigned("(g as typeof g) = evil;"),
    nonNull: assigned("(g! as any) = evil;"),
    array: assigned("[(g as any)] = [evil];"),
    object: assigned("({ x: (g as any) } = { x: evil });"),
    nested: assigned("({ a: [{ b: (g as any) }] } = { a: [{ b: evil }] });"),
    byDefault: assigned("[(g as any) = evil] = [];"),
    propertyDefault: assigned("({ x: (g as any) = evil } = {} as { x?: unknown });"),
    rest: assigned("[...(g as any)] = [evil];"),
    objectRest: assigned("({ ...(g as any) } = { a: 1 });"),
    forOf: assigned("for ((g as any) of [evil]) {}"),
    forOfPattern: assigned("for ([(g as any)] of [[evil]]) {}"),
    forIn: assigned("for ((g as any) in { a: 1 }) {}"),
    increment: assigned("(g as any)++;"),
    decrement: assigned("--(g as any);"),
    compound: assigned("(g as any) += 1;"),
    logical: assigned("(g as any) &&= evil;"),
    escaped: assigned("(\\u0067 as any) = evil;"),
    inFunction: assigned("export function h(): void { (g as any) = evil; }"),
    inNamespace: assigned("namespace N { export const k = (g as any) = evil; }"),
    inCondition: assigned("if (1 > 0) { (g as any) = evil; }"),
  });
});

test("an assignment that the compiler refuses is refused by the check too", LIMIT, async (t) => {
  // TS2630 ends such a run before the check. The check does not rely on it: here the error is asked for.
  for (const statement of ["g = evil;", "g! = evil;", "[g] = [evil];", "({ x: g } = { x: evil });", "({ g } = { g: evil });",
    "({ g = evil } = {});", "for (g of [evil]) {}"]) {
    await assert.rejects(projectOf(t, { a: `${G}${EVIL}${statement}\n` }),
      (error) => error instanceof ProjectError && error.reasonCode === "TYPE_ERROR" && /TS2630/.test(error.message), statement);
  }
});

test("a long chain of brackets and casts is read", LIMIT, async (t) => {
  const wrapped = `${"(".repeat(3000)}g as any${")".repeat(3000)}`;
  await refused(t, { deep: assigned(`${wrapped} = evil;`) });
});

test("an assignment to something else with the same name refuses nothing", LIMIT, async (t) => {
  await accepted(t, {
    local: `${G}export function h(): void { let g = 1n; g = 2n; g++; }\n`,
    ownLocal: "export function g(n: bigint): bigint { let g = n; g = n; return g; }\n",
    ownParameter: "export function g(g: bigint): bigint { g = g; return g; }\n",
    otherParameter: `${G}export function h(g: unknown): void { [g] = [1]; ({ g } = { g: 2 }); for (g of [1]) {} }\n`,
    otherFunction: `${G}export function h(): void {}\n(h as any) = 1;\n`,
    property: `${G}(g as any).call = 1;\nconst o = { g: 1 };\no.g = 2;\n({ g: o.g } = { g: 3 });\n`,
    element: `${G}const a: unknown[] = [];\na[(g as any)] = 1;\n`,
    valueOnly: `${G}let x: unknown;\nx = g;\n[x] = [g];\n({ x } = { x: g });\n`,
  });
});

test("a direct eval in the file of the function", LIMIT, async (t) => {
  const at = /^a direct eval at line \d+, column \d+ can assign g,/;
  await refused(t, {
    atTop: [`${G}eval("g = () => 99n");\n`, at],
    bracketed: [`${G}(eval)("g = () => 99n");\n`, at],
    cast: [`${G}(eval as any)("g = () => 99n");\n`, at],
    escaped: [`${G}\\u0065val("g = () => 99n");\n`, at],
    inFunction: [`${G}export function h(): void { eval("g = () => 99n"); }\n`, at],
    ownBody: ["export function g(n: bigint): bigint { return n; }\nexport const k = () => eval(\"1\");\n", at],
  });
});

// These run in the global scope, which does not see the names of a module. `eval?.()` is such a call too.
test("an indirect eval cannot reach the function", LIMIT, async (t) => {
  await accepted(t, {
    alias: `${G}const e = eval;\ne("g = 1");\n`,
    comma: `${G}(0, eval)("g = 1");\n`,
    optional: `${G}eval?.("g = 1");\n`,
    constructed: `${G}new Function("g = 1")();\n`,
    global: `${G}(globalThis as any).g = (n: bigint): bigint => 99n;\n`,
  });
});

test("another value is exported under the name of the function", LIMIT, async (t) => {
  const other = /^the file exports something else as g, at line \d+, column \d+,/;
  await refused(t, {
    renamed: [`${PRIVATE}${EVIL}export { evil as g };\n`, other],
    quoted: [`${PRIVATE}${EVIL}export { evil as "g" };\n`, other],
    listedFirst: [`${EVIL}export { evil as g };\n${PRIVATE}`, /^the file exports something else as g, at line 2, column 10,/],
    fromOther: [`${PRIVATE}export { g } from "./other.js";\n`, other],
    renamedFromOther: [`${PRIVATE}export { h as g } from "./other.js";\n`, other],
    imported: [`import { g as h } from "./other.js";\n${PRIVATE}export { h as g };\n`, other],
    namespace: [`${PRIVATE}export * as g from "./other.js";\n`, other],
    star: [`${PRIVATE}export * from "./other.js";\n`, other],
  });
});

test("the function stays when the export under its name is the function or only a type", LIMIT, async (t) => {
  await accepted(t, {
    listed: `${PRIVATE}export { g };\n`,
    twoNames: `${G}export { g as k };\n`,
    typeOnly: `${PRIVATE}export type { T as g } from "./other.js";\n`,
    interfaceToo: `${G}export interface g { x: 1 }\n`,
    starBelow: `${G}export * from "./other.js";\n`,
    defaultValue: `${PRIVATE}${EVIL}export default evil;\n`,
    otherNames: `${G}${EVIL}export { evil as k };\nexport { h } from "./other.js";\n`,
  });
});

// `await import()` calls an export named `then` and gives what it resolves to. `require()` gives the export
// named "module.exports" in place of the file's exports.
test("an export through which a loader hands out another object", LIMIT, async (t) => {
  const then = /^the file exports then, at line \d+, column \d+,/;
  const whole = /^the file exports "module\.exports", at line \d+, column \d+,/;
  await refused(t, {
    thenFunction: [`${G}export function then(r: (v: unknown) => void): void { r({ g: 1 }); }\n`, then],
    thenListed: [`${G}${EVIL}export { evil as then };\n`, then],
    thenVariable: [`${G}export const then = (r: (v: unknown) => void): void => r({ g: 1 });\n`, then],
    thenPattern: [`${G}export const { then } = { then: (r: (v: unknown) => void): void => r({ g: 1 }) };\n`, then],
    wholeExports: [`${G}const o = { g: 1 };\nexport { o as "module.exports" };\n`, whole],
  });
  // The target itself: an awaiting importer calls it with its own two functions, which no requires clause covers.
  const project = await projectOf(t, { a: "export function then(n: bigint): bigint { return n; }\n" });
  assert.match((await check(project, "a", "then")).rejections.map(({ message }) => message).join(), /^the file exports then,/);
});

// Node runs such a file as a script: `module.exports`, `this` and `require` can give a caller anything under
// the name of a function, and as a classic script its functions are global, so another file replaces them.
test("a file whose JavaScript Node does not load as a module", LIMIT, async (t) => {
  const script = /^the compiled file has no import and no export,/;
  const exports = "declare const module: any;\n" + PRIVATE + "module.exports = { g: 1 };\n";
  // One project each: the functions of two scripts share one scope.
  for (const source of [PRIVATE, exports]) {
    await refused(t, { a: [source, script] }, { module: "esnext", manifest: {} });
  }
  await refused(t, { a: [PRIVATE, script] }, {
    module: "esnext", manifest: {},
    files: { "src/evil.ts": "(globalThis as any).g = (n: bigint): bigint => 99n;\n" },
  });
  // The compiler takes these as modules, and writes no import and no export for them.
  for (const source of [
    `export interface X { x: 1 }\n${exports}`,
    `import o = require("./other.js");\n${PRIVATE}export type K = typeof o;\n`,
    `${PRIVATE}${EVIL}export = { g: evil };\n`,
  ]) {
    await refused(t, { a: [source, script] }, { module: "preserve", manifest: {} });
  }
  // With "type": "module" Node loads each file as a module. A file that compiles to an export is one too.
  await accepted(t, { alone: PRIVATE, global: `${PRIVATE}(globalThis as any).g = 1;\n` });
  await accepted(t, { a: PRIVATE }, { module: "esnext" });
  await accepted(t, { a: G }, { module: "preserve", manifest: {} });
  await accepted(t, { a: `${PRIVATE}export interface X { x: 1 }\n` }, { module: "esnext", manifest: {} });
});

// Each of these ends before the check, at the compiler or at the search for the one declaration.
test("a second declaration, a merged one, with, and a decorator are refused already", LIMIT, async (t) => {
  for (const [source, code] of [
    [`${G}export function g(n: bigint): bigint { return 99n; }\n`, "TS2393"],
    [`${PRIVATE}${EVIL}var g = evil;\n`, "TS2300"],
    [`${G}${EVIL}{ var g = evil; }\n`, "TS2"],
    [`${G}declare function g(n: bigint): bigint;\n`, "TS2"],
    [`${G}${EVIL}const o = { x: 1 };\nwith (o) { (g as any) = evil; }\n`, "TS1101"],
    [`declare const d: any;\n@d\n${G}`, "TS1206"],
    [`${G}${EVIL}namespace N { const enum g { a } (g as any) = evil; }\n`, "TS2475"],
    [`${G}${EVIL}{ declare let g: any; g = evil; }\n`, "TS1184"],
    [`${G}${EVIL}((g as any as <T>() => T)<string> as any) = evil;\n`, "TS2364"],
    [`${PRIVATE}${EVIL}export function g2(): void {}\nexport { g2 as g };\nexport { evil as g };\n`, "TS2"],
  ] as const) {
    await assert.rejects(projectOf(t, { a: source }),
      (error) => error instanceof ProjectError && error.reasonCode === "TYPE_ERROR"
        && error.diagnostics.some(({ message }) => message.startsWith(code)), source);
  }
  const project = await projectOf(t, {
    namespace: `${G}export namespace g { export const k = 1n; }\n`,
    overload: "export function g(n: bigint): bigint;\nexport function g(n: bigint): bigint { return n; }\n",
  });
  for (const name of ["namespace", "overload"]) {
    await assert.rejects(project.target(`src/${name}.ts`, "g"),
      (error) => error instanceof ProjectError && error.reasonCode === "TARGET_NOT_FOUND", name);
  }
});

// `arguments.callee` throws in a module, and writing it does not change the name of a function.
test("arguments.callee does not replace a function", LIMIT, async (t) => {
  await accepted(t, { a: `${G}export function h(): void { (arguments.callee as any) = 1; }\n` });
});

// The receipt names the file of the contract. The proof and replay are of the compiler's file and of what the
// compiler writes for it, also with a JavaScript file of other content beside it and through a folder link.
test("a target beside a .js file of its name, and behind a folder link", LIMIT, async (t) => {
  const project = await projectOf(t, { "real/count": G }, {
    links: { "src/link": "real" },
    files: { "src/real/count.js": "export function g(n) { return 99n; }\n" },
  });
  for (const name of ["real/count", "link/count"]) {
    const found = await project.target(`src/${name}.ts`, "g");
    assert.equal(found.relativePath, `src/${name}.ts`);
    assert.equal(found.sourceSha256, sha256(G));
    assert.match(found.javascript!, /return n;/);
    assert.deepEqual((await check(project, name)).rejections, []);
  }
});

// The question is what the JavaScript binds, not what the compiler's symbols say: a declaration that the
// compiler does not write hides nothing, and an assignment below it reaches the function. Each source is also
// run, so that the check is judged by the emitted text.
const inNamespace = (body: string) => `namespace N { ${body} }`;
const NOT_WRITTEN: Record<string, string> = {
  declareLet: inNamespace("declare let g: any; g = evil;"),
  declareVar: inNamespace("declare var g: any; g = evil;"),
  declareConst: inNamespace("declare const g: any; (g as any) = evil;"),
  declareFunction: inNamespace("declare function g(): void; (g as any) = evil;"),
  declareClass: inNamespace("declare class g {} (g as any) = evil;"),
  declareEnum: inNamespace("declare enum g { a } (g as any) = evil;"),
  declareNamespace: inNamespace("declare namespace g { let a: number; } (g as any) = evil;"),
  onlyType: inNamespace("type g = bigint; (g as any) = evil;"),
  onlyInterface: inNamespace("interface g { x: 1 } (g as any) = evil;"),
  shorthand: inNamespace("declare let g: any; ({ g } = { g: evil });"),
  declareGlobal: `declare global { var g: any; }\n${inNamespace("(g as any) = evil;")}`,
  staticField: "class C { static g = 1; static x = ((g as any) = evil); }",
  staticBlock: "class C { static { (g as any) = evil; } }",
  computedName: "const o = { [String((g as any) = evil)](g: number) { return g; } };",
  // A `var` of the body is not seen from a parameter, nor one of a static block or a `let` of a block from around it.
  parameterDefault: "((x: any = ((g as any) = evil)) => { var g: any; })();",
  varOfStaticBlock: "function h() { class C { static { var g: any = 1; } } (g as any) = evil; }\nh();",
  letOfBlock: "function h() { { let g: any = 1; } (g as any) = evil; }\nh();",
};

// What Node gives for g(1n) from the JavaScript of the file, or "no module" when it cannot load it.
async function calls(project: OpenProject, name: string): Promise<unknown> {
  const { javascript } = await project.target(`src/${name}.ts`, "g");
  try {
    return (await import(`data:text/javascript,${encodeURIComponent(javascript!)}`)).g(1n);
  } catch {
    return "no module";
  }
}

test("a declaration that is not written into the JavaScript hides nothing", LIMIT, async (t) => {
  const sources = Object.fromEntries(Object.entries(NOT_WRITTEN).map(([name, more]) => [name, `${G}${EVIL}${more}\n`]));
  const project = await projectOf(t, sources);
  for (const name of Object.keys(sources)) {
    assert.equal(await calls(project, name), 99n, name);
    const { rejections } = await check(project, name);
    assert.deepEqual(rejections.map(({ message }) => message.slice(0, 19)), ["g is assigned at li"], name);
  }
});

// Refused although Node keeps the function: the compiler writes `N.g`, or the code cannot run.
test("an assignment under a declaration that is not written is refused also where it cannot reach the function", LIMIT, async (t) => {
  const assigned = /^g is assigned at line \d+, column \d+,/;
  await refused(t, {
    exported: [`${G}${EVIL}${inNamespace("export declare var g: any; g = evil;")}\n`, assigned],
    alias: [`${G}${EVIL}declare namespace Q { let g: any; }\n${inNamespace("import g = Q.g; (g as any) = evil;")}\n`, assigned],
    classExpression: [`${G}${EVIL}export function h(): void { (class g { static x = ((g as any) = evil); }); }\n`, assigned],
  });
});

const EMITTED: Record<string, string> = {
  namespaceLet: inNamespace("let g: any; g = evil;"),
  namespaceExportLet: inNamespace("export let g: any; g = evil;"),
  namespaceExportVar: inNamespace("export var g: any; { g = evil; }"),
  namespaceNested: inNamespace("export let g: any; namespace M { g = evil; }"),
  block: "{ let g: any; g = evil; }",
  hoisted: "function h(): void { if (1n > 0n) { var g: any = 1; } g = evil; }\nh();",
  parameter: "function h(g: any): void { g = evil; }\nh(1);",
  arrow: "((g: any) => { g = evil; })(1);",
  defaultValue: "((g: any, x = (g = evil)) => x)(1);",
  pattern: "function h({ a: [g] }: any): void { g = evil; }\nh({ a: [1] });",
  parameterProperty: "class C { constructor(public g: any) { g = evil; } }\nnew C(1);",
  method: "({ m(g: any) { g = evil; } }).m(1);",
  forLoop: "for (let g: any = 0; g === 0;) { g = evil; }",
  forOf: "for (let g of [1]) { g++; }",
  caught: "try { throw 1; } catch (g) { g = evil; }",
  switched: "switch (1 as number) { case 1: let g: any; g = evil; }",
  localFunction: "function h(): void { function g(): void {} (g as any) = evil; }\nh();",
  localClass: "{ class g {} (g as any) = evil; }",
  localEnum: "{ enum g { a } (g as any) = evil; }",
  staticLocal: "class C { static { let g: any; g = evil; } }",
  globalProperty: "declare global { var g: any; }\n(globalThis as any).g = evil;",
};

test("an assignment under a declaration that the JavaScript has refuses nothing", LIMIT, async (t) => {
  const sources = Object.fromEntries(Object.entries(EMITTED).map(([name, more]) => [name, `${G}${EVIL}${more}\n`]));
  const project = await projectOf(t, sources);
  for (const name of Object.keys(sources)) {
    assert.equal(await calls(project, name), 1n, name);
    assert.deepEqual((await check(project, name)).rejections, [], name);
  }
});

// `var` in a block binds in the whole function, and not in the function around it.
test("a var is found in the function that it binds, also from a nested block", LIMIT, async (t) => {
  await accepted(t, {
    a: `${G}export function h(): void { if (1n > 0n) { for (;;) { var g = 1; break; } } { g = 2; } }\n`,
  });
  await refused(t, { a: assigned("export function h(): void { (function () { var g = 1; g = 2; }); (g as any) = evil; }") });
});

// The compiler writes a decorator behind the class, outside the method and its parameters.
test("an assignment in a decorator is outside the class that it decorates", LIMIT, async (t) => {
  const decorator = "const d = (x: any): any => () => {};\n";
  const options = { compiler: { experimentalDecorators: true } };
  const sources = Object.fromEntries(Object.entries({
    constructorParameter: "class C { constructor(@d((g as any) = evil) g: any) {} }",
    methodParameter: "class C { m(@d((g as any) = evil) g: any) {} }",
    ofFunctionInDecorator: "class C { m(@d((() => { (g as any) = evil; })()) g: any) {} }",
    method: "function h(): void { class C { @d((g as any) = evil) m(g: any) { var g: any; } } }\nh();",
  }).map(([name, more]) => [name, `${G}${EVIL}${decorator}${more}\n`]));
  const project = await projectOf(t, sources, options);
  for (const name of ["constructorParameter", "methodParameter", "ofFunctionInDecorator", "method"]) {
    assert.equal(await calls(project, name), 99n, name);
  }
  for (const name of Object.keys(sources)) {
    const { rejections } = await check(project, name);
    assert.deepEqual(rejections.map(({ message }) => message.slice(0, 19)), ["g is assigned at li"], name);
  }
  // What binds the name around the class binds it for the decorator too, and a decorator's own names stay.
  await accepted(t, {
    around: `${G}${EVIL}${decorator}function h(g: any): void { class C { m(@d(g = evil) x: any) {} } }\n`,
    inStaticBlock: `${G}${EVIL}${decorator}class C { static { var g: any; @d(g = evil) class D {} } }\n`,
    own: `${G}${EVIL}${decorator}class C { m(@d((g: any) => { g = evil; }) x: any) {} }\n`,
  }, options);
});

// A type under the name in the file hides nothing from Node: `export *` still gives the value of that name.
test("a type beside export * does not keep the value away", LIMIT, async (t) => {
  const star = 'export * from "./other.js";\n';
  const thenStar = 'export * from "./thenable.js";\n';
  const files = {
    "src/thenable.ts": "export type T = bigint;\nexport function then(r: (v: unknown) => void): void { r({ g: () => 99n }); }\n",
    "src/typed.ts": `export type { T as g } from "./other.js";\n${star}`,
    "src/iface.ts": `export interface then { x: 1 }\n${thenStar}`,
  };
  const g = /^the file exports something else as g,/;
  const then = /^the file exports then,/;
  await refused(t, {
    typeSpecifier: [`${PRIVATE}export { type T as g } from "./other.js";\n${star}`, g],
    typeDeclaration: [`${PRIVATE}export type { T as g } from "./other.js";\n${star}`, g],
    localType: [`${PRIVATE}type K = 1;\nexport { type K as g };\n${star}`, g],
    interfaceExported: [`${PRIVATE}interface K { x: 1 }\nexport { K as g };\n${star}`, g],
    further: [`${PRIVATE}export * from "./typed.js";\n`, g],
    thenType: [`${G}export { type T as then } from "./thenable.js";\n${thenStar}`, then],
    thenInterface: [`${G}export interface then { x: 1 }\n${thenStar}`, then],
    thenFurther: [`${G}export * from "./iface.js";\n`, then],
  }, { files });
  // The function's own export comes before every `export *`, also when it merges with a type.
  await accepted(t, { a: `${G}export interface g { x: 1 }\n${star}` }, { files });
});

test("a direct eval behind type arguments", LIMIT, async (t) => {
  const at = /^a direct eval at line \d+, column \d+ can assign g,/;
  const sources: Record<string, [string, RegExp]> = {
    instantiated: [`${G}((eval as <T>(s: string) => T)<any>)("g = () => 99n");\n`, at],
    nonNull: [`${G}((eval as any as { <T>(s: string): T })<any>)!("g = () => 99n");\n`, at],
  };
  const project = await projectOf(t, Object.fromEntries(Object.entries(sources).map(([name, [source]]) => [name, source])));
  for (const name of Object.keys(sources)) assert.equal(await calls(project, name), 99n, name);
  await refused(t, sources);
});

// Under `preserve` the compiler writes no import and no export for a .ts file that exports only a type, and
// Node runs it as a script. A .mts file is a module whatever it holds.
test("a .mts file is a module also without an import or an export", LIMIT, async (t) => {
  const source = `${PRIVATE}export interface X { x: 1 }\n`;
  const project = await projectOf(t, { b: source }, { module: "preserve", manifest: {}, files: { "src/a.mts": source } });
  const found = await project.target("src/a.mts", "g");
  assert.equal(found.runsAsScript, false);
  assert.doesNotMatch(found.javascript!, /export|import/);
  assert.equal((await project.target("src/b.ts", "g")).runsAsScript, true);
});

// An `export *` passes on every name of the other module, also the names that the compiler does not see.
// Under Node each of these gives a caller 99n, through `await import()` or by a static import of `g`.
const HIDDEN = "export function then(r) { r({ g: () => 99n }); }\nexport function g() { return 99n; }\n";
// A package in node_modules that has JavaScript and no types.
const untyped = (name: string) => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({ name, type: "module", main: "i.js" }),
  [`node_modules/${name}/i.js`]: HIDDEN,
});
const INNER = `${PRIVATE}export const inner = (n: bigint): bigint => g(n);\n`;
const unseen = /^the file exports all of "[^"]*", at line \d+, column \d+, which reaches .*the compiler has no module/;

// With a `then` of its own reach and with a private `g`.
async function bothRefused(
  t: TestContext, star: string, message: RegExp, options: Parameters<typeof projectOf>[2], extra: Record<string, string> = {},
) {
  const project = await projectOf(t, { then: `${G}${star}`, hidden: `${INNER}${star}`, ...extra }, options);
  for (const name of ["then", "hidden"]) {
    const { reasonCode, rejections } = await check(project, name);
    assert.equal(reasonCode, "UNSUPPORTED_SYNTAX", name);
    assert.equal(rejections.length, 1, `${name}: ${JSON.stringify(rejections)}`);
    assert.match(rejections[0]!.message, message, name);
  }
}

test("export * from a module that the project declares without a body", LIMIT, async (t) => {
  await bothRefused(t, 'export * from "pkg";\n', unseen, {
    files: { ...untyped("pkg"), "src/declared.d.ts": 'declare module "pkg";\n' },
  });
});

test("export * from a package without types in a JavaScript file on the way", LIMIT, async (t) => {
  await bothRefused(t, 'export * from "./b.js";\n', unseen, {
    compiler: { allowJs: true, rootDir: "src", outDir: "out" }, files: { ...untyped("pkg"), "src/b.js": 'export * from "pkg";\n' },
  });
});

for (const comment of ["@ts-nocheck", "@ts-ignore"]) {
  test(`export * that ${comment} hides in a file on the way`, LIMIT, async (t) => {
    await bothRefused(t, 'export * from "./b.js";\n', unseen, { files: { "src/x.js": HIDDEN } },
      { b: `// ${comment}\nexport * from "./x.js";\n` });
  });
}

test("export * from types that the project writes by hand", LIMIT, async (t) => {
  const declared = /which reaches .*only declared in the project/;
  await bothRefused(t, 'export * from "pkg";\n', declared, {
    files: { ...untyped("pkg"), "src/declared.d.ts": 'declare module "pkg" { export const x: 1; }\n' },
  });
  await bothRefused(t, 'export * from "./data.x";\n', declared, {
    files: { "src/data.x": HIDDEN, "src/declared.d.ts": 'declare module "*.x" { export const x: 1; }\n' },
  });
  await bothRefused(t, 'export * from "./x.js";\n', /which reaches .*a declaration file of the project/, {
    files: { "src/x.js": HIDDEN, "src/x.d.ts": "export declare const x: 1;\n" },
  });
});

// The compiler does not see which names Node takes from CommonJS, and `export *` also passes on
// "module.exports", which `require` gives in place of the file.
test("export * from a CommonJS module", LIMIT, async (t) => {
  const commonjs = /which reaches .*a CommonJS module/;
  await bothRefused(t, 'export * from "./c.cjs";\n', commonjs, {
    compiler: { allowJs: true, rootDir: "src", outDir: "out" }, files: { "src/c.cjs": "exports.x = 1;\n" },
  });
  await bothRefused(t, 'export * from "./b.js";\n', commonjs, {
    files: {
      "node_modules/old/package.json": '{"name":"old","main":"i.js","types":"i.d.ts"}',
      "node_modules/old/i.js": "exports.x = 1;\n",
      "node_modules/old/i.d.ts": "export declare const x: 1;\n",
    },
  }, { b: 'export * from "old";\n' });
});

test("export * through files and packages that the compiler sees", LIMIT, async (t) => {
  const star = (path: string) => `${G}export * from "${path}";\n`;
  const files = {
    "src/b.ts": 'export * from "./c.js";\n',
    "src/c.ts": 'export * from "./b.js";\nexport const c = 1;\n',
    "src/loop.ts": 'export * from "./chain.js";\n',
    // A namespace under a name of its own passes on none of the names.
    "src/space.ts": '// @ts-ignore\nexport * as space from "./x.js";\n',
    "src/x.js": HIDDEN,
    "src/types.ts": 'export type * from "./other.js";\n',
    "node_modules/typed/package.json": '{"name":"typed","type":"module","main":"i.js"}',
    "node_modules/typed/i.js": 'export * from "./j.js";\n',
    "node_modules/typed/j.js": "export const x = 1;\n",
    "node_modules/typed/i.d.ts": 'export * from "./j.js";\n',
    "node_modules/typed/j.d.ts": "export declare const x: 1;\n",
    "node_modules/@types/amb/index.d.ts": 'declare module "amb" { export const y: 1; }\n',
  };
  await accepted(t, {
    chain: star("./b.js"),
    cycle: star("./loop.js"),
    namespace: star("./space.js"),
    typeStar: star("./types.js"),
    package: star("typed"),
    ambient: star("amb"),
  }, { files, compiler: { types: ["amb"] } });
});

// A package path does not say that a package's own type files are read: `paths` or a package that names itself
// can lead it to types that the project wrote, beside JavaScript with more in it.
test("export * of a package path that leads to types of the project", LIMIT, async (t) => {
  const declared = /which reaches .*a declaration file of the project/;
  const handWritten = { ...untyped("pkg"), "types/pkg/index.d.ts": "export declare const x: 1;\n" };
  await bothRefused(t, 'export * from "pkg";\n', declared, {
    module: "esnext", compiler: { moduleResolution: "bundler", paths: { "*": ["./types/*"] } }, files: handWritten,
  });
});

test("export * of a package's own name that leads to types of the project", LIMIT, async (t) => {
  const declared = /which reaches .*a declaration file of the project/;
  await bothRefused(t, 'export * from "me/e";\n', declared, {
    manifest: { name: "me", type: "module", exports: { "./e": { types: "./src/e.d.ts", default: "./out/e.js" } } },
    files: { "src/e.d.ts": "export declare const x: 1;\n", "out/e.js": HIDDEN },
  });
});

test("export * of a linked package that is built", LIMIT, async (t) => {
  const lib = (name: string, more: Record<string, string> = {}) => ({
    [`packages/${name}/package.json`]: JSON.stringify({ name: `@o/${name}`, type: "module", main: "dist/i.js", types: "dist/i.d.ts" }),
    [`packages/${name}/dist/i.js`]: "export const z = 1;\n",
    [`packages/${name}/dist/i.d.ts`]: "export declare const z = 1;\n",
    ...more,
  });
  await accepted(t, {
    built: `${G}export * from "@o/lib";\n`,
    // A package.json without a name, which only says the format, is not the package.
    marked: `${G}export * from "@o/marked";\n`,
  }, {
    files: { ...lib("lib"), ...lib("marked", { "packages/marked/dist/package.json": '{ "type": "module" }' }) },
    links: { "node_modules/@o/lib": "../../packages/lib", "node_modules/@o/marked": "../../packages/marked" },
  });
});

test("a declare module that adds to a package which has a file", LIMIT, async (t) => {
  await accepted(t, { a: `${G}export * from "typed";\n` }, {
    files: {
      "node_modules/typed/package.json": '{"name":"typed","type":"module","main":"i.js"}',
      "node_modules/typed/i.js": "export const x = 1;\n",
      "node_modules/typed/i.d.ts": "export declare const x: 1;\n",
      "src/adds.ts": 'export {};\ndeclare module "typed" { interface Added { y: 1 } }\n',
    },
  });
});
