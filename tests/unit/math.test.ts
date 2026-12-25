// `Math` in a function body (doc/viper-ts-m5-rest-design.md, "Math").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clauseEnvironment, evaluate } from '../../src/evaluate.ts';
import type { Expression } from '../../src/lower/ir.ts';
import { rules } from '../../src/lower/lower.ts';
import { checked, project } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
const OPEN = { math: true };
const body = (value: string, parameters = 'x: number, y: number') => `export function f(${parameters}): number { return ${value}; }`;

const ACCEPTED: Record<string, [string, string]> = {
  abs: ['Math.abs(x)', 'math-abs-number'],
  sqrt: ['Math.sqrt(x)', 'math-sqrt-number'],
  floor: ['Math.floor(x)', 'math-floor-number'],
  ceil: ['Math.ceil(x)', 'math-ceil-number'],
  trunc: ['Math.trunc(x)', 'math-trunc-number'],
  round: ['Math.round(x)', 'math-round-number'],
  sign: ['Math.sign(x)', 'math-sign-number'],
  max: ['Math.max(x, y, 1)', 'math-max-number'],
  min: ['Math.min(x, y)', 'math-min-number'],
  'max of nothing': ['Math.max()', 'math-max-number'],
  'min of one': ['Math.min(x)', 'math-min-number'],
  'max of sixteen': [`Math.max(${'x, '.repeat(15)}y)`, 'math-max-number'],
  'a constant': ['Math.PI + Math.E + Math.LN2 + Math.LN10 + Math.LOG2E + Math.LOG10E + Math.SQRT2 + Math.SQRT1_2', 'math-constant-number'],
};

for (const [name, [value, rule]] of Object.entries(ACCEPTED)) {
  test(`Math is accepted: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, body(value), {}, {}, OPEN);
    assert.deepEqual(found.rejections, []);
    assert.ok(found.rules.includes(rule), found.rules.join());
  });
}

test('a tagged argument of Math is narrowed, and a call can be a statement', LIMIT, async (t) => {
  const source = 'export function f(x: number | null): number { if (x === null) { return 0; } Math.abs(x); return Math.abs(x); }';
  const found = await checked(t, source, {}, {}, OPEN);
  assert.deepEqual(found.rejections, []);
  assert.ok(found.rules.includes('narrow') && found.rules.includes('math-abs-number'), found.rules.join());
});

const approximated = 'acos acosh asin asinh atan atanh atan2 cbrt cos cosh exp expm1 hypot log log1p log2 log10 pow sin sinh tan tanh'.split(' ');
const inexact = (name: string) => `Math.${name} has no exact meaning in ECMAScript`;

test('the functions with no exact meaning, random and the other functions are refused by name', LIMIT, async (t) => {
  const lib = { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', outDir: 'out', rootDir: 'src', types: [], lib: ['es2022'] }, include: ['src'] }) };
  const refused: [string, string][] = [
    ...approximated.map((name): [string, string] => [`Math.${name}(${name === 'atan2' || name === 'pow' ? 'x, y' : 'x'})`, inexact(name)]),
    ['Math.random()', 'Math.random is not supported'],
    ...['clz32', 'imul', 'fround'].map((name): [string, string] => [`Math.${name}(${name === 'imul' ? 'x, y' : 'x'})`, `Math.${name} is not supported`]),
  ];
  const source = refused.map(([call], i) => `export function f${i || ''}(x: number, y: number): number { return ${call}; }`).join('\n');
  // Each function is its own target of one project.
  const { check } = await import('./helpers/project.ts');
  const opened = await project(t, source, lib);
  for (const [i, [call, message]] of refused.entries()) {
    const found = await check(opened, {}, `f${i || ''}`, 'src/main.ts', new Set(), OPEN);
    assert.deepEqual(found.rejections.map((one) => [one.reasonCode, one.message]), [['UNSUPPORTED_SYNTAX', message]], call);
  }
});

const REFUSED: Record<string, [string, RegExp]> = {
  'an element access': [body('Math["abs"](x)'), /only a call name\(\.\.\.\)|not supported/],
  'an optional access': [body('Math?.abs(x)'), /Math\?\. is not supported/],
  'the function as a value': ['export function f(x: number): number { const g = Math.abs; return x; }', /Math\.abs is supported only as a call/],
  'a cast of Math': [body('(Math as any).abs(x)'), /./],
  'a spread': [body('Math.max(...[x])'), /SpreadElement|not supported/],
  'two arguments of abs': [body('(Math.abs as any)(x, y)'), /./],
  'Math as a value': ['export function f(x: number): number { const m = Math; return x; }', /./],
  'a parameter named Math': [body('Math.abs(1)', 'Math: Math'), /./],
  'a local named Math': ['export function f(x: number): number { const Math = globalThis.Math; return Math.abs(x); }', /./],
  'a constant of the module named Math': [`const Math = { abs: (x: number) => x };\n${body('Math.abs(x)', 'x: number')}`, /./],
  'an augmentation of Math': [`export {};\ndeclare global { interface Math { twice(x: number): number } }\n${body('Math.abs(x)', 'x: number')}`, /./],
  'a declared global Math': [`export {};\ndeclare global { var Math: Math }\n${body('Math.abs(x)', 'x: number')}`, /./],
  'a constant of an augmented Math': [`export {};\ndeclare global { interface Math { readonly tau: number } }\n${body('Math.PI', 'x: number')}`, /./],
  '** beside Math': [body('Math.abs(x) ** 2', 'x: number'), /this operator is not supported|\*\*/],
};

for (const [name, [source, message]] of Object.entries(REFUSED)) {
  test(`Math is refused: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, source, {}, {}, OPEN);
    assert.notEqual(found.reasonCode, null);
    assert.ok(found.rejections.some((one) => message.test(one.message)), JSON.stringify(found.rejections));
    assert.ok(!found.rules.some((rule) => rule.startsWith('math-')), found.rules.join());
  });
}

test('while the gate is closed, a call of Math is refused as before', LIMIT, async (t) => {
  const found = await checked(t, body('Math.abs(x)', 'x: number'));
  assert.deepEqual(found.rejections.map(({ reasonCode, message }) => [reasonCode, message]),
    [['UNSUPPORTED_SYNTAX', 'only a call name(...) of a function is supported']]);
});

// Design "A changed Math". The text is that of src/other.ts, a file that the target does not import.
const CHANGES: Record<string, string> = {
  'an assignment': 'Math.abs = (x) => x;',
  'an assignment behind a cast': '(Math.abs as unknown) = 1;',
  'a compound assignment': 'Math.floor ??= Math.ceil;',
  'a delete': 'delete (Math as any).abs;',
  'a pattern of an object': 'declare const o: any; ({ a: Math.abs } = o);',
  'a pattern of an array': 'declare const h: any; [Math.ceil] = [h];',
  'the head of a loop': 'declare const h: any; for (Math.floor of [h]) {}',
  'Math as a value': 'export const m = Math;',
  'Math in a shorthand': 'export const o = { Math };',
  'an export of Math': '// @ts-ignore\nexport { Math as other };',
  'a cast of Math': '(Math as any).abs = 1;',
  'a non-null Math': 'Math!.abs(1);',
  'an element of Math': 'Math["abs"](1);',
  'a member that Math does not declare': 'Math.valueOf();',
  'a property of an unknown value': 'declare const x: any; x.Math.abs = 1;',
  'a binding key': 'declare const o: any; const { Math: M } = o; export { M };',
  'a string': 'declare const g: any; g["Math"].abs = 1;',
  'the global object with a cast': '(globalThis as any).x = 1;',
  'the global object as a value': 'export const g = globalThis;',
  'a binding from the global object': 'const { Math: M } = globalThis; export { M };',
  'a read through Reflect': 'export const m = Reflect.get(globalThis, "Ma" + "th");',
  'Math from the global object': 'export const m = globalThis.Math;',
  'a write of a global': 'declare global { var total: number } globalThis.total = 1; export {};',
  'a method of Object on the global object': 'export const has = globalThis.hasOwnProperty("x");',
  'this in a script': 'const g = this;',
  // Programs of the review of 079b391: each type-checks and changes what Math.abs does in Node.
  'a global that the project declares as the global object':
    'export {}; declare global { var global: typeof globalThis } global.Math.abs = () => -1;',
  'a decorator of a declared field':
    'function d(m: Math) { return (_: object, __: string) => { m.abs = () => -1; }; } export class C { @d(Math) declare x: number; }',
  'the default view of the document': 'document.defaultView!.Math.abs = () => -1;',
  'a pattern from the default view': 'let m: unknown; ({ Math: m } = document.defaultView!); export { m };',
  'the global object bound from the default view': 'const { globalThis: g } = document.defaultView!; export { g };',
  'the window of a class': 'export class C { window = window; f(): void { this.window.Math.abs = () => -1; } }',
  // And more of the same kinds.
  'Math through the global object': 'export const a = globalThis.Math.floor(1);',
  'a value of an enum': 'export enum E { a = (Math.abs = () => -1, 1) }',
  'a statement of a namespace': 'export namespace N { Math.abs = () => -1; }',
  'a computed key': 'export class C { [(Math.abs = () => -1, "k") as "k"](): void {} }',
  'a declared Math of the module, which the JavaScript does not have':
    'export {}; declare const Math: { abs: (x: number) => number }; Math.abs = () => -1;',
  'a window that a function returns': 'declare function view(): Window; export const v = view();',
  'a window in a list': 'declare const e: UIEvent; export const all = [e.view];',
  'a computed key of a pattern': 'declare const e: UIEvent; declare const k: "Ma"; const { view: { [`${k}th` as "Math"]: m } } = e as UIEvent & { view: typeof globalThis }; export { m };',
  'a call of a member of Math that changes it': 'Math.valueOf();',
  'a name of the global object read from a value of unknown type': 'export function f(self: any) { return self.top; }',
};

const UNCHANGED: Record<string, string> = {
  'calls and constants': 'export const a = Math.abs(-1) + Math.PI + (Math.random)();',
  'a function of Math as a value': 'export const f = Math.abs; export const list = [Math.PI];',
  'a read of a property of the window': 'export const a = window.innerWidth + globalThis.document.title.length;',
  'own declarations of the names': 'const self = { Math: 1 }; export function f(top: number) { const parent = { window: top }; return self.Math + parent.window; }',
  'another global through the global object': 'export const a = globalThis.JSON.stringify(1);',
  'types': 'export let m: typeof Math; export let g: typeof globalThis; export interface I { Math: Math }',
  'a property of a known type': 'const o = { Math: 1 }; export const a = o.Math;',
  'other names': 'export function f(parent: { window: number }, self: { top: number }) { return parent.window + self.top; }',
  'a declaration': 'declare const unused: { m: typeof Math }; export {};',
};

const SEARCHED = { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', outDir: 'out', rootDir: 'src', types: [], lib: ['es2022', 'dom'], experimentalDecorators: true }, include: ['src'] }) };

async function changeOf(t: Parameters<typeof project>[0], other: string) {
  const opened = await project(t, 'export function f(x: number): number { return Math.abs(x); }', { ...SEARCHED, 'src/other.ts': other });
  const target = await opened.target('src/main.ts', 'f');
  return opened.analyze(() => target.mathChange());
}

for (const [name, source] of Object.entries(CHANGES)) {
  test(`Math may be changed by ${name}`, LIMIT, async (t) => {
    assert.deepEqual(await changeOf(t, `\n${source}`), { file: 'src/other.ts', line: source.startsWith('//') ? 3 : 2 });
  });
}

for (const [name, source] of Object.entries(UNCHANGED)) {
  test(`Math is not changed by ${name}`, LIMIT, async (t) => {
    assert.equal(await changeOf(t, source), undefined);
  });
}

test('a declared name of the global object is searched as the global object', LIMIT, async (t) => {
  assert.deepEqual(await changeOf(t, 'declare const window: any;\nexport const w = window;'), { file: 'src/other.ts', line: 2 });
});

test('the rules of Math use the functions of math.vpr, each with an interpretation or a body', () => {
  const text = readFileSync(new URL('../../semantics/math.vpr', import.meta.url), 'utf8');
  const domain = [...text.matchAll(/^ {2}function (js_math_\w+)\([^()]*\): \w+ interpretation "[^"]+"$/gm)].map((found) => found[1]!);
  const bodies = [...text.matchAll(/^function (js_math_\w+)\(/gm)].map((found) => found[1]!);
  const used = rules.filter((rule) => rule.capability === 'scalar.math').flatMap((rule) => rule.viper?.match(/js_math_\w+/g) ?? []);
  // js_math_negative stands only in the bodies of max and min.
  assert.deepEqual([...used, 'js_math_negative'].sort(), [...domain, ...bodies].sort());
  assert.deepEqual(rules.filter((rule) => rule.helper?.startsWith('js_math_')).map((rule) => rule.helper).sort(), bodies.sort());
});

// ECMA-262, "The Math Object", against Node: clauses are evaluated by the functions of Node.
test('a clause computes the functions of Math as Node does', () => {
  const span = { file: 'contracts.json', startByte: 0, endByte: 0, startUtf16: 0, endUtf16: 0 };
  const literal = (value: number): Expression => ({ kind: 'literal', type: 'number', value, span });
  const values = [0, -0, 0.5, -0.5, 0.49999999999999994, -0.49999999999999994, 2.5, -2.5, 2 ** 52 + 1, -(2 ** 52 + 1), 2, 4, -4, 5e-324, Number.MAX_VALUE, Infinity, -Infinity, NaN];
  for (const x of values) {
    for (const name of ['abs', 'sqrt', 'floor', 'ceil', 'trunc', 'round', 'sign'] as const) {
      const found = evaluate({ kind: 'unary', operator: `Math.${name}`, type: 'number', operand: literal(x), span }, clauseEnvironment([]));
      assert.ok(Object.is(found, Math[name](x)), `${name}(${x}) is ${String(found)}`);
    }
    for (const y of values) {
      for (const name of ['max', 'min'] as const) {
        const found = evaluate({ kind: 'binary', operator: `Math.${name}`, type: 'number', left: literal(x), right: literal(y), span }, clauseEnvironment([]));
        assert.ok(Object.is(found, Math[name](x, y)), `${name}(${x}, ${y}) is ${String(found)}`);
      }
    }
  }
});
