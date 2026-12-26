// Module constants of the own file (doc/viper-ts-m5-rest-design.md, "Module constants").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Extensions } from '../../src/frontend/subset.ts';
import { lower } from './fixtures/lowered.ts';
import { checked } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
const OPEN: Extensions = { constants: true };
const reads = (declarations: string, value = 'N', type = 'bigint') =>
  `${declarations}\nexport function f(): ${type} { return ${value}; }`;
const found = async (t: Parameters<typeof checked>[0], source: string, files: Record<string, string> = {}) => {
  const { rejections, rules } = await checked(t, source, {}, files, OPEN);
  return { rejections: rejections.map((one) => [one.reasonCode, one.message]), rules };
};

// The declarations, what f returns, its result type and the rules beside return.
const ACCEPTED: Record<string, [string, string, string, string[]]> = {
  'a bigint': ['const N = 5n;', 'N', 'bigint', ['constant-bigint', 'literal-bigint']],
  'a number as const, in parentheses': ['const N = (1.5 as const);', 'N', 'number', ['constant-number', 'literal-number']],
  'a negated number': ['const N = -2;', 'N', 'number', ['constant-number', 'literal-number', 'negate-number']],
  'a boolean': ['const N = true;', 'N', 'boolean', ['constant-boolean', 'literal-boolean']],
  'a string': ["const N = 'a';", 'N', 'string', ['constant-string', 'literal-string']],
  'the length of a string': ["const N = 'ab';", 'N.length', 'number', ['constant-string', 'literal-string', 'length-string']],
  'two in one statement, with annotations': ['export const N: bigint = 1n, M: number = 2;', 'N', 'bigint', ['constant-bigint', 'literal-bigint']],
};

for (const [name, [declarations, value, type, rules]] of Object.entries(ACCEPTED)) {
  test(`a constant is accepted: ${name}`, LIMIT, async (t) => {
    const got = await found(t, reads(declarations, value, type));
    assert.deepEqual(got.rejections, []);
    assert.deepEqual(got.rules.filter((rule) => !rule.startsWith('return')), [...rules].sort());
  });
}

test('a null and an undefined constant are compared as the literals are', LIMIT, async (t) => {
  const source = `const N = null, U = undefined;
export function f(x: bigint | null | undefined): boolean { return x === N || x === U; }`;
  const got = await found(t, source);
  assert.deepEqual(got.rejections, []);
  assert.ok(['constant-null', 'constant-undefined', 'literal-null', 'literal-undefined'].every((rule) => got.rules.includes(rule)), got.rules.join());
});

test('a constant as a field of the same name, and a local that shadows one', LIMIT, async (t) => {
  const shorthand = await found(t, `interface Cell { N: bigint }
const N = 5n;
export function f(): bigint { const d: Cell = { N }; return d.N; }`);
  assert.deepEqual(shorthand.rejections, []);
  assert.ok(shorthand.rules.includes('constant-bigint'), shorthand.rules.join());
  const shadowed = await found(t, `const N = 5n;
export function f(x: bigint): bigint { const N = x; return N; }`);
  assert.deepEqual(shadowed.rejections, []);
  assert.ok(!shadowed.rules.includes('constant-bigint'), shadowed.rules.join());
});

const unsupported = (message: string) => [['UNSUPPORTED_SYNTAX', message]];

// The declarations, the message, and what f returns when a plain N would not type-check.
const REFUSED: Record<string, [string, string, string?, string?]> = {
  'let': ['let N = 5n;', 'N is not a constant'],
  'var': ['var N = 5n;', 'N is not a constant'],
  'an object': ['const N = { a: 1n };', 'N holds an object, whose fields can change', 'N.a'],
  'an array': ['const N = [1n];', 'N holds an object, whose fields can change', 'N.length', 'number'],
  'a frozen object': ['const N = Object.freeze({ a: 1n });', 'N holds an object, whose fields can change', 'N.a'],
  'a sum': ['const N = 1n + 4n;', 'N is not initialized with a literal'],
  'a conversion': ['const N = BigInt(5);', 'N is not initialized with a literal'],
  'another cast': ['const N = 5n as bigint;', 'N is not initialized with a literal'],
  'satisfies': ['const N = 5n satisfies bigint;', 'N is not initialized with a literal'],
  'another constant': ['const M = 5n;\nconst N = M;', 'N is not initialized with a literal'],
  'a merged interface': ['const N = 5n;\ninterface N { a: bigint }', 'N has several declarations'],
  'a merged type': ['const N = 5n;\ntype N = bigint;', 'N has several declarations'],
};

for (const [name, [declarations, message, value, type]] of Object.entries(REFUSED)) {
  test(`a constant is refused: ${name}`, LIMIT, async (t) => {
    const got = await found(t, reads(declarations, value, type));
    assert.ok(got.rejections.some(([, m]) => m === message), JSON.stringify(got.rejections));
    assert.equal(got.rejections[0]![0], 'UNSUPPORTED_SYNTAX');
    assert.ok(!got.rules.some((rule) => rule.startsWith('constant-')), got.rules.join());
  });
}

test('literals that are no constants keep the message of an unknown name', LIMIT, async (t) => {
  const unknown = unsupported('N is not a parameter or local variable');
  for (const [declarations, value, type] of [['declare const N: bigint;'], ['enum N { a }', 'N.a', 'number'], ['const { N } = { N: 5n };']] as const) {
    const got = await found(t, reads(declarations!, value, type));
    assert.ok(got.rejections.some(([, m]) => m === unknown[0]![1]), JSON.stringify(got.rejections));
    assert.ok(!got.rejections.some(([, m]) => /literal|constant|object|runs/.test(m!)), JSON.stringify(got.rejections));
  }
  assert.deepEqual((await found(t, reads('', 'NaN', 'number'))).rejections, unsupported('NaN is not a parameter or local variable'));
});

test('while the gate is closed a constant is an unknown name', LIMIT, async (t) => {
  const got = await checked(t, reads('const N = 5n;'));
  assert.deepEqual(got.rejections.map((one) => one.message), ['N is not a parameter or local variable']);
});

test('the literal of a constant has the checks of a literal of the body', LIMIT, async (t) => {
  const long = await found(t, reads(`const N = '${'a'.repeat(1001)}';`, 'N', 'string'));
  assert.deepEqual(long.rejections, unsupported('N: a string literal longer than 1000 UTF-16 code units'));
  const digits = await found(t, reads('const N = 9007199254740993.00000000000000000001;', 'N', 'number'));
  assert.deepEqual(digits.rejections,
    unsupported('N: JavaScript engines may read this number in two ways; write it with at most 20 significant digits'));
});

// The own file of the reader has to be closed: it has no code that could run while modules load.
const closed = (more: string) => `const N = 5n;\n${more}\nexport function f(): bigint { return N; }`;
const open = (file = 'src/main.ts') => unsupported(`N comes through ${file}, which runs other code`);

const RUNS: Record<string, string> = {
  'a call': 'export function g(): void {}\ng();',
  'an early call of the reader': 'export const early = f();',
  'a computed constant': 'const M = 1n + 1n;',
  'a function held by a constant': 'const g = () => 1n;',
  'a let': 'let m = 1n;',
  'a class': 'class C {}',
  'an enum': 'enum E { a }',
  'a namespace': 'namespace S { export const a = 1n; }',
  'an assignment': 'export function g(): void {}\n(globalThis as any).x = g;',
  'a default export of a value': 'export default 5;',
};

for (const [name, more] of Object.entries(RUNS)) {
  test(`a constant is refused beside ${name}`, LIMIT, async (t) => {
    assert.deepEqual((await found(t, closed(more))).rejections.filter(([, m]) => m!.startsWith('N ')), open(), more);
  });
}

test('a constant is refused beside an import of a package', LIMIT, async (t) => {
  const got = await found(t, closed("import { p } from 'pkg';\nexport function g(): void { p(); }"), {
    'node_modules/pkg/package.json': '{"name":"pkg","type":"module","exports":{".":{"types":"./index.d.ts","default":"./index.js"}}}',
    'node_modules/pkg/index.js': 'export function p() {}',
    'node_modules/pkg/index.d.ts': 'export declare function p(): void;',
  });
  assert.deepEqual(got.rejections.filter(([, m]) => m!.startsWith('N ')), open());
});

test('a closed file can have types, declare statements, functions, export lists and imports of closed files', LIMIT, async (t) => {
  const source = closed(`import type { T } from './types.js';
import { g } from './g.js';
import './cycle.js';
export * from './other.js';
type A = T;
interface B { a: A }
declare const later: B;
declare global { interface Window { n: bigint } }
export { g };
export function h(): bigint { return g(); }`);
  const got = await found(t, source, {
    'src/types.ts': 'export type T = bigint;',
    'src/g.ts': "export { one as g } from './one.js';",
    'src/one.ts': 'export function one(): bigint { return 1n; }',
    'src/other.ts': 'export const ONE = 1n;',
    'src/cycle.ts': "import './main.js';\nexport const c = null;",
  });
  assert.deepEqual(got.rejections, []);
  assert.ok(got.rules.includes('constant-bigint'), got.rules.join());
});

const LOADS: Record<string, [string, Record<string, string>, string]> = {
  'a file that calls': ["import './g.js';", { 'src/g.ts': 'export {};\nconsole.log(1);' }, 'src/g.ts'],
  'a file that loads one that calls': ["import './g.js';", { 'src/g.ts': "import './h.js';\nexport {};", 'src/h.ts': 'export let x = 1;' }, 'src/h.ts'],
  'a cycle with a file that calls the reader early': ["import './g.js';",
    { 'src/g.ts': "import { f } from './main.js';\nexport const early = f();" }, 'src/g.ts'],
  'a re-export of a file that calls': ["export { g } from './g.js';", { 'src/g.ts': 'export function g(): void {}\ng();' }, 'src/g.ts'],
};

for (const [name, [statement, files, file]] of Object.entries(LOADS)) {
  test(`a constant is refused when its file loads ${name}`, LIMIT, async (t) => {
    assert.deepEqual((await found(t, closed(statement), files)).rejections, open(file));
  });
}

test('a constant is refused when its file loads a declaration file, also beside JavaScript of the name', LIMIT, async (t) => {
  const got = await found(t, closed("import './k.js';"), { 'src/k.d.ts': 'export const K = 5;', 'src/k.js': 'globalThis.x = 1;' });
  assert.equal(got.rejections.length, 1);
  assert.match(got.rejections[0]![1]!, /^N is not a qualified constant: /);
});

test('a constant is refused when a loaded file is not what the compiler writes for it', LIMIT, async (t) => {
  const got = await found(t, closed("import './k.js';"), { 'src/k.ts': 'export {};', 'src/k.js': 'globalThis.x = 1;' });
  assert.equal(got.rejections.length, 1);
  assert.match(got.rejections[0]![1]!, /^N is not a qualified constant: src\/k\.js is beside src\/k\.ts /);
});

// The typed form without the places and the marks.
const plain = (value: unknown): unknown => (Array.isArray(value) ? value.map(plain)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)
    .flatMap(([key, one]) => (key === 'span' || key === 'constant' ? [] : [[key, plain(one)]]))) : value);

test('the typed form of a constant is its literal, marked with the name', LIMIT, async () => {
  const body = (n: string, s: string, z: string) => `interface Cell { v: bigint }
export function f(x: bigint, y: number, t: string | null): number {
  const c: Cell = { v: ${n} };
  if (t === ${z} || x < c.v) { return -y; }
  return ${s}.length + y + ${n === 'N' ? 'M' : '-2'};
}`;
  const [constant] = await lower(`const N = 5n, M = -2, S = 'ab', Z = null;\n${body('N', 'S', 'Z')}`, [{ symbol: 'f' }]);
  const [literal] = await lower(body('5n', "'ab'", 'null'), [{ symbol: 'f' }]);
  assert.deepEqual(plain(constant!.body), plain(literal!.body));
  const marked = [...JSON.stringify(constant!.body, (_, value) => (typeof value === 'bigint' ? String(value) : value))
    .matchAll(/"constant":"(\w+)"/g)].map((found) => found[1]);
  assert.deepEqual(marked.sort(), ['M', 'N', 'S', 'Z']);
});

test('a constant of the same name as its field is lowered as the value', LIMIT, async () => {
  const source = (literal: string) => `interface Cell { N: bigint }
export function f(): bigint { const d: Cell = ${literal}; return d.N; }`;
  const [constant] = await lower(`const N = 5n;\n${source('{ N }')}`, [{ symbol: 'f' }]);
  const [written] = await lower(source('{ N: 5n }'), [{ symbol: 'f' }]);
  assert.deepEqual(plain(constant!.body), plain(written!.body));
});

test('a constant is read in a project that writes no JavaScript', LIMIT, async (t) => {
  const got = await found(t, `import './g.js';\nconst N = 5n;\nexport function f(): bigint { return N; }`, {
    'src/g.ts': 'export {};',
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', noEmit: true, rootDir: 'src', types: [] }, include: ['src'] }),
  });
  assert.deepEqual(got.rejections, []);
});

// The name is not the value: a file can give `undefined` to a constant that holds null.
test('a constant named undefined has the value of its literal, not that of the global', LIMIT, async () => {
  const source = (name: string) => `const ${name} = null;\nexport function f(x: bigint | null | undefined): boolean { return x === ${name}; }`;
  const [named] = await lower(source('undefined'), [{ symbol: 'f' }]);
  const [other] = await lower(source('N'), [{ symbol: 'f' }]);
  const [written] = await lower('export function f(x: bigint | null | undefined): boolean { return x === null; }', [{ symbol: 'f' }]);
  assert.deepEqual(plain(named!.body), plain(written!.body));
  assert.deepEqual(plain(other!.body), plain(written!.body));
});
