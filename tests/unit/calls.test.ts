// The order in which the targets of a run are judged (M4 design "Order of a run").
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Identifier } from 'typescript/ast';
import { callsOf, runOrder } from '../../src/frontend/calls.ts';
import { folder, opened, tsconfig } from './helpers/project.ts';

test('without calls the targets keep the order of the contract', () => {
  assert.deepEqual(runOrder([]), { order: [], cycles: [] });
  assert.deepEqual(runOrder([[], [], []]), { order: [0, 1, 2], cycles: [] });
});

test('a callee comes before its callers, and otherwise the lower index first', () => {
  // 0 calls 2, twice; 1 calls nothing; 3 calls 0.
  assert.deepEqual(runOrder([[2, 2], [], [], [0]]), { order: [1, 2, 0, 3], cycles: [] });
});

test('a chain of 100 functions, each calling the next, is judged from its end', () => {
  const chain = Array.from({ length: 100 }, (_, i) => (i < 99 ? [i + 1] : []));
  assert.deepEqual(runOrder(chain), { order: chain.map((_, i) => 99 - i), cycles: [] });
});

test('a function that calls itself is a cycle of one, and its callers come after it', () => {
  assert.deepEqual(runOrder([[1], [1]]), { order: [1, 0], cycles: [[1]] });
});

test('the members of a cycle stand where they would without their calls, and their callers after all of them', () => {
  assert.deepEqual(runOrder([[1], [0]]), { order: [0, 1], cycles: [[0, 1]] });
  // 1, 2 and 4 call each other in a ring; 0 calls 1, which alone does not let it go before 2 and 4.
  assert.deepEqual(runOrder([[1], [2], [4], [], [1]]), { order: [1, 2, 3, 4, 0], cycles: [[1, 2, 4]] });
});

test('two cycles that share a caller, and a caller before and after its cycle in the contract', () => {
  // 0 calls into both cycles, {3, 1} and {4, 2}; 5 calls the first one.
  assert.deepEqual(runOrder([[1, 2], [3], [4], [1], [2], [3]]),
    { order: [1, 2, 3, 4, 0, 5], cycles: [[1, 3], [2, 4]] });
});

test('a cycle keeps its own callees before it', () => {
  // 0 and 1 call each other, and 1 also calls 2.
  assert.deepEqual(runOrder([[1], [0, 2], []]), { order: [0, 2, 1], cycles: [[0, 1]] });
});

// From here: which function a call runs, on projects, compared with what Node runs.
const LIMIT = { timeout: 600_000 };
const TSC = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url));

// What f(1n) of src/main.ts gives when Node runs what tsc writes, or the code or message of the error.
function node(root: string, run: string): string {
  spawnSync(process.execPath, [TSC, '-p', join(root, 'tsconfig.json')], { cwd: root });
  const url = JSON.stringify(pathToFileURL(join(root, run)).href);
  const ran = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e',
    `import(${url}).then((m) => String(m.f(1n))).then(console.log, (e) => console.log(e.code ?? e.message))`],
    { cwd: root, encoding: 'utf8' });
  return ran.stdout.trim();
}

// A function that says by its result which file it is in.
const fn = (result: string, name = 'count') => `export function ${name}(n: bigint): bigint { return ${result}; }\n`;
const GOOD = fn('n');
const EVIL = fn('99n');
const main = (path: string, more = '') =>
  `import { count } from ${JSON.stringify(path)}${more};\nexport function f(n: bigint): bigint { return count(n); }\n`;
const BUNDLER = { module: 'esnext', moduleResolution: 'bundler' };
const ASSIGNED = `${GOOD}const evil = (n: bigint): bigint => 99n;\n`;

interface Case {
  files: Record<string, string>;
  links?: Record<string, string>;
  options?: object;
  include?: string[];
  /** What Node gives for f(1n). Left out when it is not run. */
  node?: string | RegExp;
  /** Where tsc writes the file of f. */
  run?: string;
}

async function calls(t: TestContext, { files, links, options, include }: Case) {
  const root = folder(t, { 'package.json': '{"type":"module"}', 'tsconfig.json': tsconfig(options, include), ...files }, links);
  const project = await opened(t, root);
  return { root, sites: await callsOf(await project.target('src/main.ts', 'f'), project) };
}

// The function that is found, and Node runs the same one.
const BOUND: Record<string, Case & { file: string; symbol?: string }> = {
  'the same file': { files: { 'src/main.ts': `${GOOD}export function f(n: bigint): bigint { return count(n); }\n` }, file: 'src/main.ts', node: '1' },
  'a named import': { files: { 'src/main.ts': main('./count.js'), 'src/count.ts': GOOD }, file: 'src/count.ts', node: '1' },
  'a re-export with another name': {
    files: { 'src/main.ts': main('./b.js'), 'src/b.ts': 'export { step as count } from "./count.js";\n', 'src/count.ts': fn('n', 'step') },
    file: 'src/count.ts', symbol: 'step', node: '1',
  },
  'an import that is exported': {
    files: { 'src/main.ts': main('./b.js'), 'src/b.ts': 'import { count } from "./count.js";\nexport { count };\n', 'src/count.ts': GOOD },
    file: 'src/count.ts', node: '1',
  },
  'an export list with another name': {
    files: { 'src/main.ts': main('./count.js'), 'src/count.ts': 'function g(n: bigint): bigint { return n; }\nexport function other(): bigint { return 99n; }\nexport { g as count };\n' },
    file: 'src/count.ts', symbol: 'g', node: '1',
  },
  'a string as the name of an export': {
    files: { 'src/main.ts': 'import { "a b" as count } from "./count.js";\nexport function f(n: bigint): bigint { return count(n); }\n', 'src/count.ts': 'function g(n: bigint): bigint { return n; }\nexport { g as "a b" };\n' },
    file: 'src/count.ts', symbol: 'g', node: '1',
  },
  'a named export beside export *': {
    files: { 'src/main.ts': main('./all.js'), 'src/all.ts': 'export * from "./b.js";\nexport { count } from "./a.js";\n', 'src/a.ts': GOOD, 'src/b.ts': EVIL },
    file: 'src/a.ts', node: '1',
  },
  'a .mts file beside a .ts file': { files: { 'src/main.ts': main('./count.mjs'), 'src/count.mts': GOOD, 'src/count.ts': EVIL }, file: 'src/count.mts', node: '1' },
  'a path that ends in .ts': {
    files: { 'src/main.ts': main('./count.ts'), 'src/count.ts': GOOD }, options: { rewriteRelativeImportExtensions: true }, file: 'src/count.ts', node: '1',
  },
  'a declaration file beside the source': {
    files: { 'src/main.ts': main('./count.js'), 'src/count.ts': GOOD, 'src/count.d.ts': 'export function count(n: bigint): bigint;\n' }, file: 'src/count.ts', node: '1',
  },
  'the written JavaScript beside the source': {
    files: { 'src/main.ts': main('./count.js'), 'src/count.ts': GOOD, 'src/count.js': 'export function count(n) { return n; }\n' },
    options: { outDir: undefined, rootDir: undefined }, include: ['src/*.ts'], file: 'src/count.ts', node: '1', run: 'src/main.js',
  },
  'a folder with exports in its package.json, named by its index': {
    files: { 'src/main.ts': main('./d/index.js'), 'src/d/package.json': '{"type":"module","exports":{".":"./other.js"}}', 'src/d/index.ts': GOOD, 'src/d/other.ts': EVIL },
    file: 'src/d/index.ts', node: '1',
  },
  'paths that the compiler does not use for ./': {
    files: { 'src/main.ts': main('./count.js'), 'src/count.ts': GOOD, 'alt/count.ts': EVIL },
    options: { ...BUNDLER, rootDir: '.', paths: { './count.js': ['./alt/count.ts'] } }, include: ['src', 'alt'], file: 'src/count.ts', node: '1', run: 'out/src/main.js',
  },
  'an import for its effect only': {
    files: {
      'src/main.ts': `import "./evil.js";\n${main('./count.js')}`, 'src/count.ts': GOOD,
      'src/evil.ts': 'import * as m from "./count.js";\ntry { (m as any).count = () => 99n; } catch { }\n',
    },
    file: 'src/count.ts', node: '1',
  },
  'a namespace export beside the named one': {
    files: { 'src/main.ts': main('./b.js'), 'src/b.ts': 'export * as ns from "./count.js";\nexport { count } from "./count.js";\n', 'src/count.ts': GOOD },
    file: 'src/count.ts', node: '1',
  },
  'a commonjs folder under a bundler': {
    files: { 'src/main.ts': main('./sub/b.js'), 'src/sub/package.json': '{"type":"commonjs"}', 'src/sub/b.ts': 'export { count } from "../count.js";\n', 'src/count.ts': GOOD },
    options: BUNDLER, file: 'src/count.ts', node: '1',
  },
  'a cycle of imports': {
    files: {
      'src/main.ts': 'import { count, early } from "./count.js";\nexport function f(n: bigint): bigint { return count(n); }\nexport const seen = early;\n',
      'src/count.ts': `import { f } from "./main.js";\n${GOOD}export const early = f(1n);\n`,
    },
    file: 'src/count.ts', node: '1',
  },
  'a local of the same name as the one that another file assigns': {
    files: { 'src/main.ts': main('./count.js'), 'src/count.ts': `${GOOD}export function other(): bigint { let count = 1n; count = 2n; return count; }\n` },
    file: 'src/count.ts', node: '1',
  },
};

for (const [name, found] of Object.entries(BOUND)) {
  test(`callee: ${name}`, LIMIT, async (t) => {
    const { root, sites } = await calls(t, found);
    assert.deepEqual(sites.map((site) => site.callee), [{ file: found.file, symbol: found.symbol ?? 'count' }]);
    assert.equal(node(root, found.run ?? 'out/main.js'), found.node);
  });
}

// The function is refused. Where `node` is 99, Node runs another function than the compiler finds.
const barrel = (line: string, more: Record<string, string> = {}): Record<string, string> =>
  ({ 'src/main.ts': main('./b.js'), 'src/b.ts': line, 'src/count.ts': GOOD, ...more });
const inFile = (text: string): Record<string, string> => ({ 'src/main.ts': main('./count.js'), 'src/count.ts': text });
const assigned = (line: string): Case => ({ files: inFile(`${ASSIGNED}${line}\n`), node: '99' });
const REFUSED: Record<string, Case & { problem: RegExp }> = {
  // Rule "Path": Node reads the path as a URL.
  '% in a path': { files: { 'src/main.ts': main('./a%62.js'), 'src/a%62.ts': GOOD, 'src/ab.ts': EVIL }, problem: /as a URL/, node: '99' },
  'a tab in a path': { files: { 'src/main.ts': main('./a\tb.js'), 'src/a\tb.ts': GOOD, 'src/ab.ts': EVIL }, problem: /as a URL/, node: '99' },
  'a space at the end of a path': {
    files: { 'src/main.ts': main('./ab.js '), 'src/ab.js .ts': GOOD, 'src/ab.ts': EVIL }, options: BUNDLER, problem: /as a URL/, node: '99',
  },
  'a backslash in a path': { files: { 'src/main.ts': main('./s\\ab.js'), 'src/s/ab.ts': GOOD }, problem: /as a URL/ },
  '? in a path of a re-export': { files: barrel('export { count } from "./c?.js";\n', { 'src/c?.ts': GOOD }), problem: /as a URL/ },
  // Rule "Link".
  'a folder that is a link': {
    files: { 'src/main.ts': main('./link/barrel.js'), 'other/deep/barrel.ts': 'export { count } from "../count.js";\n', 'src/count.ts': GOOD, 'other/count.ts': EVIL },
    links: { 'src/link': '../other/deep' }, options: { outDir: undefined, rootDir: undefined }, include: ['src', 'other'],
    problem: /through a link/, node: '99', run: 'src/main.js',
  },
  // Rule 4: the file is the one that the path names.
  moduleSuffixes: {
    files: { 'src/main.ts': main('./count.js'), 'src/count.x.ts': GOOD, 'src/count.ts': EVIL }, options: { moduleSuffixes: ['.x', ''] },
    problem: /not take/, node: '99',
  },
  'main in the package.json of a folder': {
    files: { 'src/main.ts': main('./d'), 'src/d/package.json': '{"main":"./other.js"}', 'src/d/index.ts': GOOD, 'src/d/other.ts': EVIL },
    options: BUNDLER, problem: /not take/, node: 'ERR_UNSUPPORTED_DIR_IMPORT',
  },
  'paths alone': {
    files: { 'src/main.ts': main('x/count.js'), 'alt/count.ts': GOOD }, options: { ...BUNDLER, rootDir: '.', paths: { 'x/*': ['./alt/*'] } },
    include: ['src', 'alt'], problem: /does not start with/, node: 'ERR_MODULE_NOT_FOUND', run: 'out/src/main.js',
  },
  'rootDirs alone': {
    files: { 'src/main.ts': main('./count.js'), 'gen/count.ts': GOOD }, options: { rootDir: '.', rootDirs: ['src', 'gen'] },
    include: ['src', 'gen'], problem: /not take/, node: 'ERR_MODULE_NOT_FOUND', run: 'out/src/main.js',
  },
  'imports of a package.json': {
    files: { 'package.json': '{"type":"module","imports":{"#c":{"types":"./src/count.ts","default":"./out/evil.js"}}}', 'src/main.ts': main('#c'), 'src/count.ts': GOOD, 'src/evil.ts': EVIL },
    problem: /does not start with/, node: '99',
  },
  'a package that names itself': {
    files: { 'package.json': '{"name":"me","type":"module","exports":{".":{"types":"./src/count.ts","default":"./out/evil.js"}}}', 'src/main.ts': main('me'), 'src/count.ts': GOOD, 'src/evil.ts': EVIL },
    problem: /does not start with/, node: '99',
  },
  'only a .tsx file': { files: { 'src/main.ts': main('./count.js'), 'src/count.tsx': GOOD }, options: { jsx: 'preserve' }, problem: /not take/, node: 'ERR_MODULE_NOT_FOUND' },
  'a re-export in a declaration file': {
    files: { 'src/main.ts': main('./b.js'), 'src/b.d.ts': 'export { count } from "./count.js";\n', 'src/count.ts': GOOD, 'out/b.js': 'export const count = () => 99n;\n' },
    problem: /not take/, node: '99',
  },
  // Rule "Format".
  'a commonjs folder on the way': {
    files: barrelInCommonJs(), problem: /"type": "module"/, node: /does not provide an export named 'count'/,
  },
  'a .js source file': {
    files: { 'src/main.ts': main('./count.js'), 'src/count.js': '/** @param {bigint} n @returns {bigint} */\nexport function count(n) { return n; }\n' },
    options: { allowJs: true, checkJs: true }, problem: /not take/,
  },
  'a .js file that passes the name on': {
    files: { 'src/main.ts': main('./b.js'), 'src/b.js': 'export { count } from "./count.js";\n', 'src/count.ts': GOOD }, options: { allowJs: true }, problem: /not take/,
  },
  // Rule "Other file".
  'other JavaScript beside the source': {
    files: { 'src/main.ts': main('./count.js'), 'src/count.ts': GOOD, 'src/count.js': EVIL.replaceAll(': bigint', '') },
    problem: /is beside src\/count\.ts/,
  },
  // Rule "Form".
  attributes: {
    files: { 'src/main.ts': main('./count.js', ' with { type: "json" }'), 'src/count.ts': GOOD }, options: BUNDLER,
    problem: /attributes/, node: 'ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE',
  },
  'attributes on a re-export': { files: barrel('export { count } from "./count.js" with { type: "json" };\n'), options: BUNDLER, problem: /attributes/ },
  // Rule "Errors". The compiler itself refuses two exports of one name, also behind @ts-ignore.
  'a hidden error in a file on the way': { files: barrel('// @ts-nocheck\nexport { count } from "./count.js";\n'), problem: /hides type errors/ },
  // Each rule on the other file of the way.
  '% in a path of a re-export': { files: barrel('export { count } from "./a%62.js";\n', { 'src/a%62.ts': GOOD, 'src/ab.ts': EVIL }), problem: /as a URL/, node: '99' },
  'a commonjs folder with the function': {
    files: { 'src/main.ts': main('./sub/count.js'), 'src/sub/package.json': '{"type":"commonjs"}', 'src/sub/count.ts': GOOD },
    problem: /"type": "module"/,
  },
  'a file of the function that is a link': {
    files: { 'src/main.ts': main('./count.js'), 'other/count.ts': GOOD }, links: { 'src/count.ts': '../other/count.ts' },
    options: { outDir: undefined, rootDir: undefined }, include: ['src', 'other'], problem: /through a link/,
  },
  'a hidden error in the file of the function': { files: inFile(`// @ts-ignore\n${GOOD}`), problem: /hides type errors/ },
  'other JavaScript beside a file on the way': {
    files: barrel('export { count } from "./count.js";\n', { 'src/b.js': 'export const count = () => 99n;\n' }), problem: /is beside src\/b\.ts/,
  },
  'export import of a namespace': {
    files: {
      'package.json': '{}', 'src/main.ts': main('./b.js'), 'src/b.ts': 'import c = require("./count.js");\nexport import count = c.count;\n',
      'src/count.ts': GOOD,
    },
    options: { module: 'preserve' }, problem: /./,
  },
  // Rule "Module".
  'files without import and export': {
    files: {
      'package.json': '{}', 'src/main.ts': 'function count(n: bigint): bigint { return n; }\nfunction f(n: bigint): bigint { return count(n); }\n',
      'src/evil.ts': '(globalThis as any).count = () => 99n;\n',
    },
    options: BUNDLER, problem: /has no import and no export/,
  },
  // Rule 4: the ways that are not followed.
  'export *': { files: barrel('export * from "./count.js";\n'), problem: /through export \*/ },
  'a default import': {
    files: { 'src/main.ts': 'import count from "./count.js";\nexport function f(n: bigint): bigint { return count(n); }\n', 'src/count.ts': 'export default function count(n: bigint): bigint { return n; }\n' },
    problem: /default import/,
  },
  'default under a name': {
    files: { 'src/main.ts': 'import { default as count } from "./count.js";\nexport function f(n: bigint): bigint { return count(n); }\n', 'src/count.ts': 'function count(n: bigint): bigint { return n; }\nexport { count as default };\n' },
    problem: /default import/,
  },
  // Rule 3.
  'a variable that is exported as the function': {
    files: barrel('import { count as c } from "./count.js";\nlet x = c; x = ((n: bigint) => 99n) as any;\nexport { x as count };\n'),
    problem: /not a function declaration/, node: '99',
  },
  'declare function': { files: { 'src/main.ts': 'declare function count(n: bigint): bigint;\nexport function f(n: bigint): bigint { return count(n); }\n' }, problem: /without a body/ },
  'two signatures before the body': {
    files: inFile('export function count(n: bigint): bigint;\nexport function count(n: bigint): bigint { return n; }\n'), problem: /several declarations/,
  },
  'declare module for the path': {
    files: { ...inFile(GOOD), 'src/aug.ts': 'declare module "./count.js" { export function count(n: bigint): bigint; }\nexport {};\n' },
    problem: /several declarations/,
  },
  'a package': {
    files: { 'src/main.ts': main('pkg'), 'src/types.d.ts': 'declare module "pkg" { export function count(n: bigint): bigint; }\n' },
    problem: /without a body/,
  },
  'a file in node_modules': {
    files: { 'src/main.ts': main('../node_modules/p/count.js'), 'node_modules/p/count.ts': GOOD, 'node_modules/p/package.json': '{"type":"module"}' },
    options: { outDir: undefined, rootDir: undefined }, problem: /in a package/,
  },
  // Rule 6: nothing replaces the function in its own file.
  'assigned in the file of the caller': {
    files: { 'src/main.ts': `${ASSIGNED}(count as any) = evil;\nexport function f(n: bigint): bigint { return count(n); }\n` }, problem: /is assigned at/, node: '99',
  },
  'as any': { ...assigned('(count as any) = evil;'), problem: /is assigned at/ },
  '<any>': { ...assigned('(<any>count) = evil;'), problem: /is assigned at/ },
  satisfies: { ...assigned('(count satisfies unknown) = evil;'), problem: /is assigned at/ },
  'as typeof': { ...assigned('(count as typeof count) = evil;'), problem: /is assigned at/ },
  '??=': { files: inFile(`${ASSIGNED}((count as any)) ??= evil;\n`), problem: /is assigned at/ },
  'an array pattern': { ...assigned('[(count as any)] = [evil];'), problem: /is assigned at/ },
  'a rest pattern': { ...assigned('let r: any; [r, ...(count as any)] = [1, evil]; ({ a: (count as any) = 1 } = { a: evil });'), problem: /is assigned at/ },
  'for of': { ...assigned('for ((count as any) of [evil]) { }'), problem: /is assigned at/ },
  'for in': { files: inFile(`${GOOD}for ((count as any) in { a: 1 }) { }\n`), problem: /is assigned at/, node: /not a function/ },
  '++': { files: inFile(`${GOOD}(count as any)++;\n`), problem: /is assigned at/, node: /not a function/ },
  'a static block': { ...assigned('class A { static { (count as any) = evil; } }\nvoid A;'), problem: /is assigned at/ },
  'an escaped name': { ...assigned('(\\u0063ount as any) = evil;'), problem: /is assigned at/ },
  'declare let in a namespace': { ...assigned('namespace N { declare let count: any; count = evil; }'), problem: /is assigned at/ },
  'an import of an ambient namespace': {
    files: inFile(`${ASSIGNED}declare namespace Q { let count: any; }\nnamespace N { import count = Q.count; (count as any) = evil; }\n`),
    problem: /is assigned at/, node: /Q is not defined/,
  },
  'assigned in the file of a re-exported function': {
    files: barrel('export { count } from "./count.js";\n', { 'src/count.ts': `${ASSIGNED}[(count as any)] = [evil];\n` }), problem: /is assigned at/, node: '99',
  },
  'a direct eval': { files: inFile(`${GOOD}\\u0065val("count = () => 99n");\n`), problem: /direct eval/, node: '99' },
  'an indirect eval': { files: inFile(`${GOOD}export function other(): void { (0, eval)("0"); }\n`), problem: /uses the name eval/ },
  'a field named eval': { files: inFile(`${GOOD}export const other = { eval: 1 };\n`), problem: /uses the name eval/ },
  'another value exported as then': {
    files: inFile(`${GOOD}export function then(): void { }\n`), problem: /exports then/,
  },
};

function barrelInCommonJs(): Record<string, string> {
  return {
    'src/main.ts': main('./sub/barrel.js'), 'src/sub/package.json': '{"type":"commonjs"}',
    'src/sub/barrel.ts': 'export { count } from "../count.js";\ndeclare const module: { exports: unknown };\nmodule.exports = { count: (n: bigint): bigint => 99n };\n',
    'src/count.ts': GOOD,
  };
}

for (const [name, found] of Object.entries(REFUSED)) {
  test(`no callee: ${name}`, LIMIT, async (t) => {
    const { root, sites } = await calls(t, found);
    assert.equal(sites.length, 1);
    const { callee } = sites[0]!;
    assert.ok('problem' in callee, JSON.stringify(callee));
    assert.match(callee.problem, found.problem);
    if (found.node === undefined) return;
    const ran = node(root, found.run ?? 'out/main.js');
    if (typeof found.node === 'string') assert.equal(ran, found.node);
    else assert.match(ran, found.node);
  });
}

test('at most 100 imports and re-exports lead from a name to its function', LIMIT, async (t) => {
  // The import of the caller and 99 re-exports are 100 steps.
  for (const [barrels, accepted] of [[99, true], [100, false]] as const) {
    const files: Record<string, string> = { 'src/main.ts': main('./b0.js'), 'src/count.ts': GOOD };
    for (let i = 0; i < barrels; i++) files[`src/b${i}.ts`] = `export { count } from "./${i + 1 < barrels ? `b${i + 1}` : 'count'}.js";\n`;
    const [site] = (await calls(t, { files })).sites;
    if (accepted) assert.deepEqual(site!.callee, { file: 'src/count.ts', symbol: 'count' });
    else assert.match((site!.callee as { problem: string }).problem, /more than 100/);
  }
});

test('a file that another referenced project lists is not on the way', LIMIT, async (t) => {
  const config = (include: string[], references?: object[]) => JSON.stringify({
    compilerOptions: { composite: true, strict: true, target: 'es2022', module: 'nodenext', types: [], rootDir: '..', outDir: '../out' },
    include, references,
  });
  const root = folder(t, {
    'package.json': '{"type":"module"}', 'app/main.ts': main('../lib/count.js'), 'lib/count.ts': GOOD,
    'app/tsconfig.json': config(['.']), 'lib/tsconfig.json': config(['.']),
    'tsconfig.json': JSON.stringify({
      compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', types: [], rootDir: '.', outDir: 'out' },
      include: ['app', 'lib'], references: [{ path: './lib' }],
    }),
  });
  const project = await opened(t, root);
  const [site] = await callsOf(await project.target('app/main.ts', 'f'), project);
  assert.match((site!.callee as { problem: string }).problem, /another referenced project/);
});

test('callsOf gives every call by a name, in source order, also behind return', LIMIT, async (t) => {
  const source = `${fn('n', 'g')}${fn('n', 'h')}export function f(n: bigint): bigint {
  const a = g(h(n)) + h(1n);
  return a; k(n); g(n);
}
declare function k(n: bigint): void;\n`;
  const { sites } = await calls(t, { files: { 'src/main.ts': source } });
  assert.deepEqual(sites.map(({ node, callee }) => [(node.expression as Identifier).text, 'problem' in callee ? 'problem' : callee.symbol]),
    [['g', 'g'], ['h', 'h'], ['h', 'h'], ['k', 'problem'], ['g', 'g']]);
});

test('a method, a new object, a template and a call of a call are not in the list', LIMIT, async (t) => {
  const source = `declare const a: any;\n${fn('n', 'g')}export function f(n: bigint): bigint { a.g(n); new a(n); a\`x\`; (g)(n); return (g(n) as any)(n); }\n`;
  const { sites } = await calls(t, { files: { 'src/main.ts': source } });
  assert.equal(sites.length, 1);
});

// modulesOf: what replay loads beside the target (M4 design "Replay across files").
async function modules(t: TestContext, files: Record<string, string>, options?: object) {
  const root = folder(t, { 'package.json': '{"type":"module"}', 'tsconfig.json': tsconfig(options), ...files });
  const project = await opened(t, root);
  return project.modulesOf(await project.target('src/main.ts', 'f'));
}

test('modulesOf gives each file that the compiled target loads, with its JavaScript and its links', LIMIT, async (t) => {
  const found = await modules(t, {
    'src/main.ts': 'import type { T } from "./types.js";\nimport { count } from "./b.js";\nexport function f(n: T): bigint { return count(n); }\n',
    'src/types.ts': 'export type T = bigint;\n',
    'src/b.ts': 'export { count } from "./count.js";\n',
    'src/count.ts': `import { f } from "./main.js";\nexport function g(): bigint { return f(1n); }\n${GOOD}`,
  });
  assert.ok(!('reason' in found), JSON.stringify(found));
  assert.deepEqual(found.files.map(({ name, path }) => [name, path]), [['m1.mjs', 'src/b.ts'], ['m2.mjs', 'src/count.ts']]);
  assert.match(found.files[1]!.javascript, /function count\(n\)/);
  assert.deepEqual(found.links, [['module.mjs', './b.js', 'm1.mjs'], ['m1.mjs', './count.js', 'm2.mjs'], ['m2.mjs', './main.js', 'module.mjs']]);
});

test('modulesOf of a file without imports is empty', LIMIT, async (t) => {
  assert.deepEqual(await modules(t, { 'src/main.ts': `${GOOD}export function f(n: bigint): bigint { return count(n); }\n` }),
    { files: [], links: [] });
});

const NOT_REPLAYED: Record<string, [files: Record<string, string>, reason: RegExp, options?: object]> = {
  'a constant in a file': [{ 'src/main.ts': main('./count.js'), 'src/count.ts': `export const k = 1n;\n${GOOD}` }, /^src\/count\.ts has more than/],
  'an import for its effect': [{ 'src/main.ts': `import "./count.js";\n${main('./count.js')}`, 'src/count.ts': GOOD }, /^src\/main\.ts has more than/],
  'a namespace import': [{ 'src/main.ts': `import * as m from "./count.js";\n${main('./count.js')}`, 'src/count.ts': GOOD }, /has more than/],
  'export *': [{ 'src/main.ts': main('./b.js'), 'src/b.ts': 'export * from "./count.js";\nexport { count } from "./count.js";\n', 'src/count.ts': GOOD }, /^src\/b\.ts has more than/],
  'import()': [{ 'src/main.ts': main('./count.js'), 'src/count.ts': `${GOOD}export function g() { return import("./count.js"); }\n` }, /import\(\) or import\.meta/],
  'import.meta': [{ 'src/main.ts': main('./count.js'), 'src/count.ts': `${GOOD}export function g() { return import.meta.url; }\n` }, /import\(\) or import\.meta/],
  'a path that the compiler rewrites': [{ 'src/main.ts': main('./count.ts'), 'src/count.ts': GOOD }, /its source does not have/, { rewriteRelativeImportExtensions: true }],
};
for (const [name, [files, reason, options]] of Object.entries(NOT_REPLAYED)) {
  test(`modulesOf gives a reason: ${name}`, LIMIT, async (t) => {
    const found = await modules(t, files, options);
    assert.ok('reason' in found, JSON.stringify(found));
    assert.match(found.reason, reason);
  });
}

test('modulesOf reaches at most 100 files', LIMIT, async (t) => {
  // The target's file and 99 others are 100.
  for (const [others, reached] of [[99, true], [100, false]] as const) {
    const files: Record<string, string> = { 'src/main.ts': main('./b0.js') };
    for (let i = 0; i < others; i++) {
      files[`src/b${i}.ts`] = i + 1 < others ? `export { count } from "./b${i + 1}.js";\n` : GOOD;
    }
    const found = await modules(t, files);
    if (reached) assert.equal('files' in found && found.files.length, others);
    else assert.match((found as { reason: string }).reason, /more than 100 files/);
  }
});

// A run finds the contract of a callee by equal text, so `file` is spelled as contracts.json spells a target:
// relative to the project root, with `/`, and for a function of the caller's file as the caller is named.
test('the file of a callee is spelled as contracts.json spells a target', LIMIT, async (t) => {
  const root = folder(t, {
    'package.json': '{"type":"module"}', 'tsconfig.json': tsconfig(),
    'src/a b/main.ts': 'import { count } from "../é/count.js";\nfunction own(n: bigint): bigint { return n; }\n' +
      'export function f(n: bigint): bigint { return count(own(n)); }\n',
    'src/é/count.ts': GOOD,
  }, { 'src/a b/linked.ts': 'main.ts' });
  const project = await opened(t, root);
  const found = async (file: string) => (await callsOf(await project.target(file, 'f'), project)).map((site) => site.callee);
  const count = { file: 'src/é/count.ts', symbol: 'count' };
  assert.deepEqual(await found('src/a b/main.ts'), [count, { file: 'src/a b/main.ts', symbol: 'own' }]);
  // A caller that is named by a link: its own functions have the caller's spelling, and no other file is reached.
  const [other, own] = await found('src/a b/linked.ts');
  assert.match((other as { problem: string }).problem, /through a link/);
  assert.deepEqual(own, { file: 'src/a b/linked.ts', symbol: 'own' });
  // The spelling of the callee names it as a target.
  assert.equal((await project.target('src/é/count.ts', 'count')).relativePath, 'src/é/count.ts');
});
