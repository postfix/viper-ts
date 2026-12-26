// The files that can load one another before a constant's file has run (M5 design "Value at the time of the call"):
// which imports load no code, and the work of comparing them, which the project's size sets.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { searchWork } from '../../src/frontend/math.ts';
import { project } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
const F = 'export function f(): bigint { return 1n; }';

/** Why the file of `f`, with these imports before it, is refused, or nothing. */
async function early(t: TestContext, imports: string, files: Record<string, string> = {}): Promise<string | undefined> {
  const opened = await project(t, `${imports}\n${F}`, { ...ESM, ...files });
  const target = await opened.target('src/main.ts', 'f');
  return opened.analyze(() => target.calledEarly([target.node.getSourceFile().fileName]));
}

// The compiler must take a side-effect import of a name that it finds nothing for.
const ESM = {
  'tsconfig.json': '{"compilerOptions":{"strict":true,"target":"es2022","module":"nodenext","rootDir":"src","outDir":"out",'
    + '"noUncheckedSideEffectImports":false,"types":[]},"include":["src"]}',
  'package.json': '{"type":"module"}',
};
// A file beside `f` that is compiled to CommonJS, so that its imports are calls of require().
const commonJs = (specifier: string) => ({ 'src/c.cts': `import ${JSON.stringify(specifier)};\nexport {};\n` });

// Node runs code for each of these, whatever the name ends in: it is not an asset.
const RUNS: Record<string, [specifier: string, required?: boolean]> = {
  'a data: name': ['data:text/javascript,export%20{}//.json'],
  'a data: name in capitals': ['DATA:text/javascript,export%20{}//.json'],
  'a data: name after a space': [' data:text/javascript,export%20{}//.json'],
  'a data: name after a control character': ['\u0001data:text/javascript,export%20{}//.json'],
  'a data: name with a tab in the scheme': ['da\tta:text/javascript,export%20{}//.json'],
  'a data: name with a line feed in the scheme': ['da\nta:text/javascript,export%20{}//.css'],
  'JavaScript with a query that ends like an asset': ['./x.js?a.json'],
  'JavaScript with a fragment that ends like an asset': ['./x.js#.json'],
  'a style sheet that require() runs as JavaScript': ['./a.css', true],
  'a text file that require() runs as JavaScript': ['./a.txt', true],
  'a file of which require() takes the query as a part of its name': ['./q.json?x', true],
};

const imported = async (t: TestContext, specifier: string, required?: boolean) => (required
  ? early(t, "import './c.cjs';", commonJs(specifier)) : early(t, `import ${JSON.stringify(specifier)};`));

for (const [name, [specifier, required]] of Object.entries(RUNS)) {
  test(`an import that can run code is no asset: ${name}`, LIMIT, async (t) => {
    const said = await imported(t, specifier, required);
    assert.ok(said?.includes(`imports ${JSON.stringify(specifier)}, which Viper-TS cannot follow`), said ?? 'accepted');
  });
}

const LOADS_NOTHING: Record<string, [specifier: string, required?: boolean]> = {
  'a JSON file': ['./data.json'],
  'a JSON file with a query': ['./data.json?x'],
  'a style sheet of an ES module': ['./a.css'],
  'a JSON file that require() reads': ['./data.json', true],
  'a module of Node': ['node:fs'],
};

for (const [name, [specifier, required]] of Object.entries(LOADS_NOTHING)) {
  test(`an import that loads no code of the project: ${name}`, LIMIT, async (t) => {
    assert.equal(await imported(t, specifier, required), undefined);
  });
}

const many = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join('\n');

test('each comparison of an import with a pattern is counted, and the event loop gets its turns between them', LIMIT, async (t) => {
  const amb = many(2000, (i) => `declare module 'p${i}/*';`);
  const before = searchWork.steps;
  searchWork.longest = 0;
  searchWork.sinceTurn = 0;
  assert.equal(await early(t, many(2000, (i) => `import 'q${i}';`), { 'src/amb.d.ts': amb }), undefined);
  assert.ok(searchWork.steps - before >= 4_000_000, `${searchWork.steps - before} steps`);
  assert.ok(searchWork.longest <= 10_000, `${searchWork.longest} steps without a turn`);
});

test('a name of declare module without a star is looked up, not compared with every one', LIMIT, async (t) => {
  const amb = many(2000, (i) => `declare module 'p${i}';`);
  const before = searchWork.steps;
  assert.equal(await early(t, many(2000, (i) => `import 'q${i}';`), { 'src/amb.d.ts': amb }), undefined);
  assert.ok(searchWork.steps - before <= 100_000, `${searchWork.steps - before} steps`);
});
