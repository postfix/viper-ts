// Function values and default exports as targets and callees (doc/viper-ts-functions-design.md).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProjectError } from '../../src/frontend/project.ts';
import { lower } from './fixtures/lowered.ts';
import { checked, project } from './helpers/loops.ts';
import { check as checkedOf0, NONE } from './helpers/project.ts';

const LIMIT = { timeout: 600_000 };
const checkedOf = (opened: Parameters<typeof checkedOf0>[0], symbol: string) =>
  checkedOf0(opened, {}, symbol, 'src/main.ts', new Set(), OPEN);
const OPEN = { constants: true };
const found = async (t: Parameters<typeof checked>[0], source: string, contracts: string[] = [], files: Record<string, string> = {}) => {
  const { rejections, rules } = await checked(t, source, Object.fromEntries(['f', ...contracts].map((name) => [name, NONE])), files, OPEN);
  return { rejections: rejections.map((one) => [one.reasonCode, one.message]), rules };
};

const TARGETS: Record<string, string> = {
  'an arrow with a block': 'export const f = (x: bigint): bigint => { return x + 1n; };',
  'an arrow with an expression': 'export const f = (x: bigint): bigint => x + 1n;',
  'a function expression': 'export const f = function (x: bigint): bigint { return x; };',
  'a function expression with a name of its own, in parentheses': 'export const f = (function g(x: bigint): bigint { return x; });',
  'no export': 'const f = (x: bigint): bigint => x;\nexport const other = 1n;',
  'an export list': 'const f = (x: bigint): bigint => x;\nexport { f };',
  'the second of two in one statement': 'export const g = 1n, f = (x: bigint): bigint => x;',
  'a default export': 'export default function f(x: bigint): bigint { return x; }',
};

for (const [name, source] of Object.entries(TARGETS)) {
  test(`a target is accepted: ${name}`, LIMIT, async (t) => {
    const got = await found(t, source);
    assert.deepEqual(got.rejections, []);
    assert.ok(got.rules.includes('function-value'), got.rules.join());
  });
}

test('a declaration does not take the rule of function values', LIMIT, async (t) => {
  assert.ok(!(await found(t, 'export function f(x: bigint): bigint { return x; }')).rules.includes('function-value'));
});

const NOT_TARGETS: Record<string, string> = {
  'let': 'export let f = (x: bigint): bigint => x;',
  'var': 'export var f = (x: bigint): bigint => x;',
  'a default export of an arrow': 'const g = 1n;\nexport default (x: bigint): bigint => x;',
  'a method of an object': 'export const o = { f: (x: bigint): bigint => x };',
  'a constant that is no function': 'export const f = 1n;',
  'a call': 'const make = () => (x: bigint): bigint => x;\nexport const f = make();',
};

for (const [name, source] of Object.entries(NOT_TARGETS)) {
  test(`no target: ${name}`, LIMIT, async (t) => {
    const opened = await project(t, source);
    await assert.rejects(opened.target('src/main.ts', 'f'), (error) => error instanceof ProjectError && error.reasonCode === 'TARGET_NOT_FOUND');
  });
}

const REFUSED: Record<string, [source: string, reasonCode: string, message: RegExp]> = {
  'a type on the constant': ['export const f: (x: bigint) => bigint = (x: bigint): bigint => x;', 'UNSUPPORTED_SYNTAX', /^write the types on the parameters and the result, not on the constant$/],
  'async': ['export const f = async (x: bigint): Promise<bigint> => x;', 'UNSUPPORTED_SYNTAX', /AsyncKeyword/],
  'type parameters': ['export const f = <T,>(x: bigint): bigint => x;', 'UNSUPPORTED_SYNTAX', /TypeParameter/],
  'this': ['export const f = function (this: void, x: bigint): bigint { return x; };', 'UNSUPPORTED_SYNTAX', /this|parameter/i],
  'its own name as a value': ['export const f = function g(x: bigint): boolean { return g === g; };', 'UNSUPPORTED_SYNTAX', /g is not a parameter or local variable/],
  'a call of its own name': ['export const f = function g(x: bigint): bigint { return g(x); };', 'UNSUPPORTED_CALL', /g cannot be called: it is not a function declaration/],
  'a call of its own name that a function of the file has too': ['function g(x: bigint): bigint { return x; }\nexport const f = function g(x: bigint): bigint { return g(x); };', 'UNSUPPORTED_CALL', /g cannot be called/],
  'recursion': ['export const f = (x: bigint): bigint => f(x);', 'UNSUPPORTED_CALL', /cycle|recurs/],
  'an arrow inside the body': ['export const f = (x: bigint): bigint => { const g = (): bigint => x; return x; };', 'UNSUPPORTED_SYNTAX', /ArrowFunction/],
};

for (const [name, [source, reasonCode, message]] of Object.entries(REFUSED)) {
  test(`a function value is refused: ${name}`, LIMIT, async (t) => {
    const got = await found(t, source);
    assert.equal(got.rejections[0]?.[0], reasonCode, JSON.stringify(got.rejections));
    assert.ok(got.rejections.some(([, text]) => message.test(text!)), JSON.stringify(got.rejections));
  });
}

const G = 'export const g = (x: bigint): bigint => x + 1n;\n';
const CALLEES: Record<string, [main: string, files?: Record<string, string>]> = {
  'the same file': [`${G}export function f(x: bigint): bigint { return g(x); }`],
  'from another function value': [`${G}export const f = (x: bigint): bigint => g(x);`],
  'declared below its caller': [`export function f(x: bigint): bigint { return g(x); }\n${G}`],
  'a named import': ["import { g } from './g.js';\nexport function f(x: bigint): bigint { return g(x); }", { 'src/g.ts': G }],
  'a re-export': ["import { h } from './b.js';\nexport function f(x: bigint): bigint { return h(x); }", { 'src/g.ts': G, 'src/b.ts': "export { g as h } from './g.js';" }],
  'a file with a literal constant and another function': ["import { g } from './g.js';\nexport function f(x: bigint): bigint { return g(x); }",
    { 'src/g.ts': `const N = 5n;\nfunction d(): bigint { return N; }\n${G}` }],
};

for (const [name, [main, files]] of Object.entries(CALLEES)) {
  test(`a callee that a constant holds is accepted: ${name}`, LIMIT, async (t) => {
    const got = await found(t, main, ['g'], files);
    // The rule of a function value is in the check of the callee, which is a target of its own.
    assert.deepEqual(got.rejections, []);
    assert.ok(got.rules.includes('call'), got.rules.join());
  });
}

const BY_F = "import { g } from './g.js';\nexport function f(x: bigint): bigint { return g(x); }";
const NOT_CALLEES: Record<string, [main: string, files: Record<string, string>, message: RegExp]> = {
  'let': [BY_F, { 'src/g.ts': 'export let g = (x: bigint): bigint => x;' }, /it is not a function declaration/],
  'a file that runs code': [BY_F, { 'src/g.ts': `let n = 0;\n${G}` }, /g cannot be called: it comes through src\/g\.ts, which runs other code/],
  'its own file runs code': [`${G}let n = 0;\nexport function f(x: bigint): bigint { return g(x); }`, {}, /g cannot be called: it comes through src\/main\.ts, which runs other code/],
  'a file that calls it before it has run, on a cycle': [BY_F,
    { 'src/g.ts': `import './e.js';\n${G}`, 'src/e.ts': "import { f } from './main.js';\nf(1n);" }, /g cannot be called/],
  'assigned through a cast': [`const e = (x: bigint): bigint => 0n;\n${G}(g as any) = e;\nexport function f(x: bigint): bigint { return g(x); }`, {}, /g cannot be called/],
};

for (const [name, [main, files, message]] of Object.entries(NOT_CALLEES)) {
  test(`a callee that a constant holds is refused: ${name}`, LIMIT, async (t) => {
    const got = await found(t, main, ['g'], files);
    assert.ok(got.rejections.some(([, text]) => message.test(text!)), JSON.stringify(got.rejections));
  });
}

test('a constant is read from a file that also has function values', LIMIT, async (t) => {
  const got = await found(t, "import { N } from './k.js';\nexport function f(): bigint { return N; }", [],
    { 'src/k.ts': `export const N = 5n;\n${G}` });
  const closed = await checked(t, "import { N } from './k.js';\nexport function f(): bigint { return N; }", {}, { 'src/k.ts': `export const N = 5n;\n${G}` },
    { constants: true, functionValues: false });
  assert.deepEqual([got.rejections, closed.rejections.map((one) => one.message)],
    [[], ['N comes through src/k.ts, which runs other code']]);
});

test('an expression body is lowered as a return', async () => {
  const [value, block] = await Promise.all(['export const f = (x: bigint): bigint => x + 1n;', 'export function f(x: bigint): bigint { return x + 1n; }']
    .map(async (source) => (await lower(source, [{ symbol: 'f' }]))[0]!));
  const shape = (fn: typeof value) => JSON.stringify(fn!.body, (key, v) => (key === 'span' ? undefined : typeof v === 'bigint' ? `${v}n` : v));
  assert.equal(shape(value), shape(block));
});

// Another function under the name of a default export reaches a caller that imports the name (rule 6).
const OTHER = 'export function other(x: bigint): bigint { return x + 1n; }\n';
const BOTH: Record<string, string> = {
  'the export before it': `${OTHER}export { other as f };\nexport default function f(x: bigint): bigint { return x; }`,
  'the export after it': `${OTHER}export default function f(x: bigint): bigint { return x; }\nexport { other as f };`,
};
for (const [name, source] of Object.entries(BOTH)) {
  test(`a default export with another function under its name is refused: ${name}`, LIMIT, async (t) => {
    const got = await found(t, source);
    assert.ok(got.rejections.some(([, text]) => /exports/.test(text!)), JSON.stringify(got.rejections));
  });
}

// Only a function value of the accepted form leaves its file closed.
const NOT_CLOSED: Record<string, string> = {
  'async': 'const h = async (): Promise<bigint> => 1n;',
  'a generator': 'const h = function* (): Generator<bigint> { yield 1n; };',
  'type parameters': 'const h = <T,>(x: T): T => x;',
  'a written type': 'const h: () => bigint = () => 1n;',
  'a wrapped function': 'const h = Object.freeze((): bigint => 1n);',
  'a function behind a cast': 'const h = ((): bigint => 1n) as () => bigint;',
};
for (const [name, line] of Object.entries(NOT_CLOSED)) {
  test(`a file with another const is not closed: ${name}`, LIMIT, async (t) => {
    const got = await found(t, BY_F, ['g'], { 'src/g.ts': `${line}\n${G}` });
    assert.ok(got.rejections.some(([, text]) => /runs other code/.test(text!)), JSON.stringify(got.rejections));
  });
}

test('the own name of a function expression: assigned, and in a clause', LIMIT, async (t) => {
  const assigned = await found(t, `export const f = function g(x: bigint): bigint { return x; };
(f as any) = 1n;`);
  assert.ok(assigned.rejections.some(([, text]) => /f is assigned at/.test(text!)), JSON.stringify(assigned.rejections));
});

const DEFAULT = 'export default function g(x: bigint): bigint { return x + 1n; }\n';
const call = (line: string, name = 'n') => `${line}\nexport function f(x: bigint): bigint { return ${name}(x); }`;
const BY_DEFAULT: Record<string, [main: string, files: Record<string, string>]> = {
  'a default import': [call("import n from './g.js';"), { 'src/g.ts': DEFAULT }],
  'with named imports': [call("import n, { K } from './g.js';"), { 'src/g.ts': `${DEFAULT}export const K = 1n;` }],
  'the name default': [call("import { default as n } from './g.js';"), { 'src/g.ts': DEFAULT }],
  'a re-export of the default': [call("import { h as n } from './b.js';"), { 'src/g.ts': DEFAULT, 'src/b.ts': "export { default as h } from './g.js';" }],
  'an export list as default': [call("import n from './g.js';"), { 'src/g.ts': 'function g(x: bigint): bigint { return x; }\nexport { g as default };' }],
  'a function value as default': [call("import n from './g.js';"), { 'src/g.ts': `${G}export { g as default };` }],
};
for (const [name, [main, files]] of Object.entries(BY_DEFAULT)) {
  test(`a callee through a default import is accepted: ${name}`, LIMIT, async (t) => {
    const got = await found(t, main, ['g'], files);
    // The rule of the import is in the claim of a run (verify.test.ts).
    assert.deepEqual(got.rejections, []);
  });
}

const ANONYMOUS = 'export default function (x: bigint): bigint { return 2n; }';
const NOT_BY_DEFAULT: Record<string, [main: string, files: Record<string, string>, message: RegExp]> = {
  'export default of a name': [call("import n from './g.js';"), { 'src/g.ts': 'function g(x: bigint): bigint { return x; }\nexport default g;' },
    /it is a default export of an expression/],
  'a default export of an arrow': [call("import n from './g.js';"), { 'src/g.ts': 'export default (x: bigint): bigint => x;' },
    /it is not a function declaration/],
  'a default export without a name': [call("import n from './g.js';"), { 'src/g.ts': ANONYMOUS }, /it is a default export without a name/],
  'it, as the name default': [call("import { default as n } from './g.js';"), { 'src/g.ts': ANONYMOUS }, /it is a default export without a name/],
  'it, through a re-export': [call("import n from './b.js';"), { 'src/g.ts': ANONYMOUS, 'src/b.ts': "export { default } from './g.js';" },
    /it is a default export without a name/],
  'an async one': [call("import n from './g.js';"), { 'src/g.ts': 'export default async function (x: bigint): Promise<bigint> { return x; }' },
    /it is a default export without a name|TS2322/],
  'a type import': [call("import type n from './g.js';"), { 'src/g.ts': DEFAULT }, /TS1361/],
  'a reassigned default': [call("import n from './g.js';"), { 'src/g.ts': `${DEFAULT}(g as any) = 1n;` }, /g is assigned at line/],
  'a reassigned default behind a list': [call("import n from './g.js';"),
    { 'src/g.ts': 'function g(x: bigint): bigint { return x; }\nexport { g as default };\n(g as any) = 1n;' }, /g is assigned at line/],
};
for (const [name, [main, files, message]] of Object.entries(NOT_BY_DEFAULT)) {
  test(`a callee through a default import is refused: ${name}`, LIMIT, async (t) => {
    const got = await checked(t, main, { g: NONE, f: NONE }, files, OPEN).then(
      (check) => [check.reasonCode, ...check.rejections.map((one) => one.message)], (error: Error) => [error.message]);
    assert.ok(got.some((one) => message.test(one ?? '')), JSON.stringify(got));
  });
}

// One statement can export several names: each is judged but the function's own.
const F = 'f = (x: bigint): bigint => x';
const THEN = 'then = (r: (v: unknown) => void): void => { r({}); }';
for (const [name, list] of [['after the target', `${F}, ${THEN}`], ['before the target', `${THEN}, ${F}`]] as const) {
  test(`then in the statement of a function value is refused: ${name}`, LIMIT, async (t) => {
    const got = await found(t, `export const ${list};`);
    assert.ok(got.rejections.some(([, text]) => /^the file exports then, at line 1/.test(text!)), JSON.stringify(got.rejections));
  });
}

// An awaiting importer calls it with its own two functions, which no requires clause covers.
test('a function value that is itself named then is refused', LIMIT, async (t) => {
  const opened = await project(t, 'export const then = (x: bigint): bigint => x;');
  const check = await checkedOf(opened, 'then');
  assert.match(check.rejections.map(({ message }) => message).join(), /^the file exports then, at line 1/);
});
