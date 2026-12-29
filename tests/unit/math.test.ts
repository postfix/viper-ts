// `Math` in a function body (doc/viper-ts-m5-rest-design.md, "Math").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clauseEnvironment, evaluate } from '../../src/evaluate.ts';
import type { Expression } from '../../src/lower/ir.ts';
import { commentWork, searchWork } from '../../src/frontend/math.ts';
import { rules } from '../../src/lower/lower.ts';
import { checked, project } from './helpers/loops.ts';

const LIMIT = { timeout: 600_000 };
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
    const found = await checked(t, body(value), {}, {});
    assert.deepEqual(found.rejections, []);
    assert.ok(found.rules.includes(rule), found.rules.join());
  });
}

test('a tagged argument of Math is narrowed, and a call can be a statement', LIMIT, async (t) => {
  const source = 'export function f(x: number | null): number { if (x === null) { return 0; } Math.abs(x); return Math.abs(x); }';
  const found = await checked(t, source, {}, {});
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
    const found = await check(opened, {}, `f${i || ''}`, 'src/main.ts', new Set());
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
  '** beside Math': [body('Math.abs(x) ** 2', 'x: number'), /the operator \*\* on numbers is not supported/],
};

for (const [name, [source, message]] of Object.entries(REFUSED)) {
  test(`Math is refused: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, source, {}, {});
    assert.notEqual(found.reasonCode, null);
    assert.ok(found.rejections.some((one) => message.test(one.message)), JSON.stringify(found.rejections));
    // Beside Math, the operator is what is refused: its operands are read first, as `**` of bigint values is supported.
    if (name !== '** beside Math') assert.ok(!found.rules.some((rule) => rule.startsWith('math-')), found.rules.join());
  });
}

// The gate is judged by the run, which names it (verify tests): the check reads Math also while it is closed.
test('the check reports the rules and the first use of Math, so that a run can refuse them at the gate', LIMIT, async (t) => {
  const source = body('Math.abs(x)', 'x: number');
  const found = await checked(t, source);
  assert.deepEqual(found.rejections, []);
  assert.ok(found.rules.includes('math-abs-number'), found.rules.join());
  assert.equal(source.slice(found.mathAt!.start, found.mathAt!.end), 'Math');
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
  'a member that Math does not declare': 'Math.valueOf();',
  'a property of an unknown value': 'declare const x: any; x.Math.abs = 1;',
  'a binding key': 'declare const o: any; const { Math: M } = o; export { M };',
  'a string': 'declare const g: any; g["Math"].abs = 1;',
  'the global object as a value': 'export const g = globalThis;',
  'a binding from the global object': 'const { Math: M } = globalThis; export { M };',
  'a read through Reflect': 'export const m = Reflect.get(globalThis, "Ma" + "th");',
  'Math from the global object': 'export const m = globalThis.Math;',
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
  // What stays refused beside the allowed uses of the global object.
  'the global object as an argument': 'declare function use(o: object): void; use(window);',
  'the global object in a variable': 'export const w = window;',
  'a computed name of the global object': 'declare const k: "x"; export const v = (window as any)[k];',
  'Math through a fixed name of the global object': '(window as any)["Math"].abs = () => -1;',
  'a name of the global object through it': 'export const s = (window as any).self;',
  'a method of Object through a cast': 'export const w = (window as any).valueOf();',
  'the global object bound by a pattern': 'const { document: d } = window; export { d };',
  'a test with a computed name': 'declare const k: string; export const has = k in globalThis;',
  'a comparison of the global object with a value': 'export const same = (x: unknown) => x === window;',
  'the string Math as a key of a pattern': 'declare const o: any; const { "Math": m } = o; export { m };',
  'the string Math as a key of an assignment pattern': 'declare const o: any; let m: unknown; ({ "Math": m } = o); export { m };',
  'the string Math as a cast key': 'declare const g: any; g[("Math" as const)].abs = 1;',
  'a decorator of a declared class': 'declare const d: (m: unknown) => ClassDecorator; @d(Math) declare class C {} export { C };',
  // A property that has a name of the global object is decided by its declared type.
  'the parent of the default view': '(document.defaultView!.parent as any).Math.abs = () => -1;',
  'the parent of the default view as a value': 'export const p = document.defaultView!.parent;',
  'the top of the window of a frame': 'declare const i: HTMLIFrameElement; (i.contentWindow!.top as any).Math.abs = () => -1;',
  'the top of the window of a frame as a value': 'declare const i: HTMLIFrameElement; export const t = i.contentWindow!.top;',
  'a property top of an unknown receiver': 'export function f(o: any) { return o.top; }',
  'a property parent of type any': 'declare const o: Record<string, any>; export const p = o.parent;',
  'a property parent of type unknown': 'declare const o: Record<string, unknown>; export const p = o.parent;',
  'a property parent of a type parameter': 'export function f<T>(o: Record<string, T>) { return o.parent; }',
  'a property parent that can be a window': 'declare const o: Record<string, Element | Window>; export const p = o.parent;',
  'a property parent that is Math': 'declare const o: Record<string, Math>; export const p = o.parent;',
  'a property parent that is Math or nothing': 'declare const o: Record<string, Math | null>; export const p = o.parent;',
  'a key top of an unknown value': 'export function f(o: any) { const { top } = o; return top; }',
  'a key parent that is Math': 'declare const o: Record<string, Math>; export const { parent: p } = o;',
  'a key self that can be a window': 'export function f({ self: s }: { self: Window | null }) { return s; }',
  'a key top of type any': 'declare const o: Record<string, any>; export const { top: t = 0 } = o;',
  'a key of the global object': 'declare const i: HTMLIFrameElement; const { parent: p } = i.contentWindow!; export { p };',
  'a key in an assignment pattern of an unknown value': 'declare const o: any; let top: unknown; ({ top } = o); export { top };',
  'the opener with a computed name': 'opener["Ma" + "th"].abs = () => -1;',
  'a key in an assignment pattern that is Math': 'declare const o: { parent: Math }; declare let p: unknown; ({ parent: p } = o); export {};',
  'a key in an assignment pattern that can be a window': 'declare const o: { self: Window | null }; let self: unknown; ({ self } = o); export { self };',
  'the opener as a value': 'export const o = opener;',
  'the opener of the window': 'export const o = window.opener;',
  // The type of the global object is found twice: what was passed on the way to it is not kept as none of it.
  'a value of the type of the global object after another use of that type':
    'export const a = window.innerWidth; declare function view(): Window; export const v = view();',
  // Programs of the review of 73f9be6: the global object as this or as the target of an event, under a type of
  // the project that declares Math.
  'this of a function that is called through the global object':
    'interface Realm { Math: { abs(x: number): number } } export {}; declare global { var patch: () => void } function patch(this: Realm) { this.Math.abs = () => -1; } globalThis.patch = patch as () => void; globalThis.patch();',
  'this of a function that the global object declares':
    'interface Realm { Math: { abs(x: number): number } } export {}; declare global { var patch: (this: Realm) => void } function patch(this: Realm) { this.Math.abs = () => -1; } globalThis.patch = patch; window.patch();',
  'this of a method that the prototype of the global object gets':
    'interface Realm { Math: { abs(x: number): number } } export {}; declare global { interface Object { zz(this: Realm): void } } Object.prototype.zz = function (this: Realm) { this.Math.abs = () => -1; }; (globalThis as unknown as { zz(): void }).zz();',
  'the current target of an event':
    'interface Realm { Math: { abs(x: number): number } } addEventListener("click", (e) => { (e.currentTarget as EventTarget & Realm).Math.abs = () => -1; }); export {};',
  'the target of an event':
    'interface Realm { Math: { abs(x: number): number } } addEventListener("click", (e) => { (e.target as unknown as Realm).Math.abs = () => -1; }); export {};',
  'a target of an event behind a guard':
    'interface Realm { Math: { abs(x: number): number } } const isRealm = (x: object): x is Realm => "document" in x; addEventListener("click", (e) => { const t = e.currentTarget!; if (isRealm(t)) t.Math.abs = () => -1; }); export {};',
  'this of a method of a property descriptor':
    'export {}; declare global { function setMath(this: { Math: { abs: unknown } }): void } const q: PropertyDescriptor = { value(this: { Math: { abs: unknown } }) { this.Math.abs = () => -1; } }; void q;',
  'this of a tag function':
    'interface Realm { Math: { abs(x: number): number } } export {}; declare global { var tag: (s: TemplateStringsArray) => void } globalThis.tag = function (this: Realm) { this.Math.abs = () => -1; } as never; globalThis.tag`x`;',
  'this of a getter of the prototype of the global object':
    'interface Realm { Math: { abs(x: number): number } } export {}; declare global { interface Object { readonly yy: number } } Object.defineProperty(Object.prototype, "yy", { get(this: Realm) { this.Math.abs = () => -1; return 1; } }); void globalThis.yy;',
  'a getter that returns this':
    'export {}; declare global { interface Object { readonly me: { Math: { abs: unknown } } } } Object.defineProperty(Object.prototype, "me", { get() { return this; } }); globalThis.me.Math.abs = () => -1;',
  'a fixed string on a parameter':
    'interface Realm { Math: { abs(x: number): number } } export function f(r: Realm) { r["Math"].abs = () => -1; }',
  'a property of a class on this':
    'export class C { Math = { abs: 1 }; f() { return this.Math.abs; } }',
  'a property of a variable that can be assigned again':
    'interface Realm { Math: { abs(x: number): number } } declare const make: () => Realm; let r = { Math: { abs: (x: number) => x } }; r = make(); r.Math.abs = () => -1; export {};',
};

const UNCHANGED: Record<string, string> = {
  'a call of an element of Math': 'Math["abs"](1);',
  'calls and constants': 'export const a = Math.abs(-1) + Math.PI + (Math.random)();',
  'a function of Math as a value': 'export const f = Math.abs; export const list = [Math.PI];',
  'a read of a property of the window': 'export const a = window.innerWidth + globalThis.document.title.length;',
  'own declarations of the names': 'const self = { Math: 1 }; export function f(top: number) { const parent = { window: top }; return self.Math + parent.window; }',
  'another global through the global object': 'export const a = globalThis.JSON.stringify(1);',
  'types': 'export let m: typeof Math; export let g: typeof globalThis; export interface I { Math: Math }',
  'a property of a known type': 'const o = { Math: 1 }; export const a = o.Math;',
  'other names': 'export function f(parent: { window: number }, self: { top: number }) { return parent.window + self.top; }',
  'a declaration': 'declare const unused: { m: typeof Math }; export {};',
  'typeof of the global object': 'export const b = typeof window !== "undefined" && typeof globalThis === "object";',
  'a fixed name written, deleted or tested through the global object':
    'declare global { var total: number } globalThis.total = globalThis.total || 1; self.onmessage = () => {}; export const has = "crypto" in globalThis; delete (globalThis as any).x;',
  'a fixed name called or read through a cast': 'window.setTimeout(() => {}, 1); (window as any).app.start(); export const c = globalThis?.crypto, f = (globalThis as any)["flag"], d = (<any>window)!.__DEV__;',
  'a comparison of the global object with undefined or null': 'export const a = window !== undefined, b = null !== self;',
  'a property with such a name and a harmless type':
    'declare const r: DOMRect; declare const m: Map<string, { parent: Element | null }>; export const a = r.top + r.left; export function f(e: Record<string, Element>, q: Record<string, number>) { e.parent?.remove(); q.self = q.top! + 1; return [m.get("x")?.parent, q.frames, q.window, q.defaultView, q.opener, q.global, q.globalThis]; }',
  'a key with such a name and a harmless type':
    'declare const r: DOMRect; export const { top } = r; export function f({ top: t = 0 }: DOMRect, q: Record<string, string>) { const { parent, self: s = "" } = q; return [t, parent, s]; }',
  'a key of an assignment pattern with such a name and a harmless type':
    'declare const r: DOMRect; let top = 0, p: number; ({ top } = r); ({ top: p } = r); export { top, p };',
  'the string Math that is no key': 'export enum S { M = "Math" } export type T = "Math" | "Art"; export const f = (s: string) => { switch (s) { case "Math": return s === "Math"; } return false; }; export const k = { "Math": 1 }; export const l = [k["Math"], "Math"];',
  'Math of an object that the project builds':
    'const lib = { Math: { abs: 1 }, inner: { Math: 2 } }; const made = lib; export const a = lib.Math.abs + made.inner.Math + lib["Math"].abs;',
  'a static member Math, a namespace and a new object':
    'export class S { static Math = { abs: 1 }; } export namespace N { export const Math = 1; } export class T { Math = 2 } const t = new T(); export const a = [S.Math.abs, N.Math, t.Math, new T().Math, ({ Math: 3 }).Math];',
};

const SEARCHED = { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', outDir: 'out', rootDir: 'src', types: [], lib: ['es2022', 'dom'], experimentalDecorators: true }, include: ['src'] }) };

async function changeOf(t: Parameters<typeof project>[0], other: string) {
  const opened = await project(t, 'export function f(x: number): number { return Math.abs(x); }', { ...SEARCHED, 'src/other.ts': other });
  const target = await opened.target('src/main.ts', 'f');
  return opened.analyze(() => target.changeOf("Math"));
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

// A declaration takes over the name `Math` only where the JavaScript has it. Each of these is compiled by tsc with
// no error (some behind `@ts-ignore`), and the name then means the global `Math` at run time.
const USE = '(Math as any).abs = () => -1;';
const HIDDEN = `// @ts-ignore\n${USE}`;
const NOT_TAKEN: Record<string, { other: string; files?: Record<string, string>; options?: object; in?: string; at?: string }> = {
  // Node: Math.abs(-5) is -1 after each of these.
  'a namespace of const enums': { other: `export {};\nnamespace Math { export const enum E { a } }\n${USE}` },
  'a namespace of types': { other: `export {};\nnamespace Math { export interface I { a: number } }\n${HIDDEN}` },
  'namespaces of such namespaces': { other: `export {};\nnamespace Math { export namespace N { export const enum E { a } } }\n${USE}` },
  'a namespace of an unused alias': { other: `export {};\nnamespace T { export type U = number }\nnamespace Math { import x = T; }\n${HIDDEN}` },
  'an imported namespace of const enums': { other: `import { Math } from './third.js';\n${USE}`,
    files: { 'src/third.ts': 'export namespace Math { export const enum E { a } }' } },
  'a const enum': { other: `export {};\n// @ts-ignore\nconst enum Math { a }\n${HIDDEN}` },
  'an overload without a body': { other: `export {};\n// @ts-ignore\nfunction Math(): void;\n${HIDDEN}` },
  'a declared pattern': { other: `export {};\n// @ts-ignore\ndeclare const { Math }: any;\n${HIDDEN}` },
  'a type-only import': { other: `import type { Math } from './third.js';\n${HIDDEN}`, files: { 'src/third.ts': 'export const Math = { abs: 1 };' } },
  'a type-only default import': { other: `import type Math from './third.js';\n${HIDDEN}`, files: { 'src/third.ts': 'export default class A { static abs: unknown }' } },
  'a type-only specifier': { other: `import { type X as Math } from './third.js';\n${HIDDEN}`, files: { 'src/third.ts': 'export const X = 1;' } },
  'a type-only export': { other: `import { Math } from './third.js';\n${HIDDEN}`,
    files: { 'src/third.ts': 'const Math = { abs: 1 };\nexport type { Math };' } },
  'a type-only export of a whole module': { other: `import { Math } from './third.js';\n${HIDDEN}`,
    files: { 'src/third.ts': "export type * from './fourth.js';", 'src/fourth.ts': 'export const Math = { abs: 1 };' } },
  'a type-only require': { other: `// @ts-ignore\nimport type Math = require('./third.js');\nexport {};\n${HIDDEN}`,
    files: { 'src/third.ts': 'export const abs = 1;' } },
  // The same for a name of the global object. Node: Math.abs(-5) is -1.
  'a namespace window of const enums': { other: 'export {};\nnamespace window { export const enum E { a } }\n// @ts-ignore\n(window as any).Math.abs = () => -1;' },
  // The same namespace behind more steps of an import. Node: Math.abs(-5) is -1.
  'a namespace of const enums behind a chain of exports': { other: `import { Math } from './third.js';\n${HIDDEN}`,
    at: 'src/fourth.ts',
    files: { 'src/third.ts': "export { Math } from './fourth.js';", 'src/fourth.ts': 'export namespace Math { export const enum E { a } }' } },
  'a default export of a namespace of const enums': { other: `import Math from './third.js';\n${HIDDEN}`,
    files: { 'src/third.ts': 'namespace N { export const enum E { a } }\nexport default N;' } },
  'an alias of an inner namespace of const enums': { other: `export {};\nnamespace NS { export namespace Inner { export const enum E { a } } }\n// @ts-ignore\nimport Math = NS.Inner;\n${HIDDEN}` },
  'a shorthand beside a namespace of const enums': { other: 'export {};\nnamespace Math { export const enum E { a } }\n// @ts-ignore\nconst o = { Math };\n(o.Math as any).abs = () => -1;' },
  // Node: Math.abs(-5) is -1 after each of these.
  'a namespace of const enums behind export *': { other: `import { Math } from './third.js';\n${HIDDEN}`, at: 'src/fourth.ts',
    files: { 'src/third.ts': "export * from './fourth.js';", 'src/fourth.ts': 'export namespace Math { export const enum E { a } }' } },
  'an imported interface merged with a namespace of const enums': { other: `import { Math } from './third.js';\n${HIDDEN}`,
    files: { 'src/third.ts': 'export interface Math { a: 1 }\nexport namespace Math { export const enum E { a } }' } },
  'a type-only import in a file without checks': { other: `// @ts-nocheck\nimport type { Math } from './third.js';\n${USE}`,
    files: { 'src/third.ts': 'export const Math = { abs: 1 as unknown };' } },
  'an imported const enum': { other: `import { Math } from './third.js';\n${HIDDEN}`, files: { 'src/third.ts': 'export const enum Math { a }' } },
  'a type-only namespace import': { other: `import type * as Math from './third.js';\n${HIDDEN}`, files: { 'src/third.ts': 'export let abs: unknown;' } },
  'a type-only alias': { other: `export {};\nnamespace NS { export class X { static abs: unknown } }\n// @ts-ignore\nimport type Math = NS.X;\n${HIDDEN}` },
  'an overload without a body in a function': { other: `export {};\nfunction g(): void {\n// @ts-ignore\nasync function Math(): Promise<void>;\n${HIDDEN}\n}\ng();` },
  'an export of a type under the name': { other: `import { Math } from './third.js';\n${HIDDEN}`,
    files: { 'src/third.ts': "export type { X as Math } from './fourth.js';", 'src/fourth.ts': 'export class X { static abs: unknown }' } },
  'a type-only specifier under a name of the global object': {
    other: "import { type X as global } from './third.js';\nconst k: string = 'Ma' + 'th';\n// @ts-ignore\nglobal[k].abs = () => -1;",
    files: { 'src/third.ts': 'export class X { static abs: unknown }' } },
  // These change nothing. They are refused because an import, a namespace and a name of a factory are not looked
  // into (doc/support.md).
  'a namespace with a value': { other: 'export {};\nnamespace Math { export const abs = 1; }\nexport const a = Math.abs;' },
  'a factory that is a function of Math': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'Math.max' },
    other: 'declare namespace JSX { interface IntrinsicElements { a: {} } }\n// @ts-ignore\nexport const x = <a />;' },
  'a factory named in a line comment': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'h' },
    other: '// @jsxFrag Math\ndeclare namespace JSX { interface IntrinsicElements { a: {} } }\nfunction h(_: unknown, __: null) {}\n// @ts-ignore\nexport const x = <a />;' },
  'a factory named in a pragma after a shebang': { in: 'src/other.tsx', options: { jsx: 'react' },
    other: '#!/usr/bin/env node\n// @jsx Math.max\ndeclare namespace JSX { interface IntrinsicElements { a: {} } }\n// @ts-ignore\nexport const x = <a />;' },
  // Node: (global as any)['Ma' + 'th'] is Math.
  'a namespace global of const enums, and a key that nothing tells': {
    other: "export {};\nnamespace global { export const enum E { a } }\nconst k: string = 'Ma' + 'th';\n(global as any)[k].abs = () => -1;" },
  // Names that the compiler writes itself. Node: `<></>` is h(Math, null), and h sets Math.abs.
  'a fragment factory': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Math' },
    other: 'export {};\nfunction h(of: any, _: any) { of.abs = () => -1; }\nexport const x = <></>;' },
  'a fragment factory of a comment': { in: 'src/other.tsx', options: { jsx: 'react' },
    other: '/** @jsx h */\n/** @jsxFrag Math */\nfunction h(of: any, _: any) { of.abs = () => -1; }\nexport const x = <></>;' },
  // Node: the factory gets the global object, and sets Math.abs through it.
  'a fragment factory that is a name of the global object': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'globalThis' },
    other: 'export {};\nfunction h(of: any, _: any) { of.Math.abs = () => -1; }\nexport const x = <></>;' },
  'a fragment factory that is a path to Math': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'globalThis.Math' },
    other: 'export {};\nfunction h(of: any, _: any) { of.abs = () => -1; }\nexport const x = <></>;' },
  'a fragment factory of a comment that is window': { in: 'src/other.tsx', options: { jsx: 'react' },
    other: '/** @jsx h */\n/** @jsxFrag window */\nfunction h(of: any, _: any) { of.Math.abs = () => -1; }\nexport const x = <></>;' },
  // Spellings of a factory that the compiler reads as `Math`. Node: Math.abs(-5) is -1.
  'a tag in other capitals': { in: 'src/other.tsx', options: { jsx: 'react' },
    other: '/** @JSX h */\n/** @jsxfrag Math */\nfunction h(of: any, _: any) { of.abs = () => -1; }\nexport const x = <></>;' },
  'a tag in capitals alone': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h' },
    other: '/** @JSXFRAG Math */\nfunction h(of: any, _: any) { of.abs = () => -1; }\nexport const x = <></>;' },
  'an escaped name in a comment': { in: 'src/other.tsx', options: { jsx: 'react' },
    other: '/** @jsx h */\n/** @jsxFrag \\u004dath */\nfunction h(of: any, _: any) { of.abs = () => -1; }\nexport const x = <></>;' },
  'an escaped name in an option': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: '\\u004dath' },
    other: 'export {};\nfunction h(of: any, _: any) { of.abs = () => -1; }\nexport const x = <></>;' },
  'a blank in an option': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: ' Math' },
    other: 'export {};\nfunction h(of: any, _: any) { of.abs = () => -1; }\nexport const x = <></>;' },
  'a comment in an option': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: '/**/Math' },
    other: 'export {};\nfunction h(of: any, _: any) { of.abs = () => -1; }\nexport const x = <></>;' },
  // Not one that changes Math: a tag whose name cannot be read, and the global object spread into the properties.
  'a tag without a name': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h' },
    other: '/* @jsx */\ndeclare global { namespace JSX { interface IntrinsicElements { a: {} } } }\nfunction h(_: string, __: null) {}\nexport const x = <a />;' },
  'the global object spread into the properties': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h' },
    other: 'declare global { namespace JSX { interface IntrinsicElements { a: any } } }\nfunction h(_: string, __: any) {}\nexport const x = <a {...window} />;' },
  // Node: the element is Math.createElement(...), a call of Math that no line of the project names.
  'a react namespace': { in: 'src/other.tsx', options: { jsx: 'react', reactNamespace: 'Math' },
    other: 'declare namespace JSX { interface IntrinsicElements { a: {} } }\n// @ts-ignore\nexport const x = <a />;' },
  // Node: the compiler writes `Math` for the type of the field, and a Reflect.metadata of the project receives what
  // it guards: here Object, as `typeof Math` is no function. The name is written all the same.
  'the type of a decorated member': { options: { emitDecoratorMetadata: true },
    other: 'export {};\nfunction dec(_: object, __: string) {}\nexport class A { @dec x!: Math; }' },
};

const TAKEN: Record<string, { other: string; files?: Record<string, string>; options?: object; in?: string }> = {
  // Nothing of `Math` is changed: the import names a type only, and another `@` tag is no factory.
  'an import of a type under the name': { other: "import type { Math } from './third.js';\nexport const q = (m: Math) => m;", files: { 'src/third.ts': 'export interface Math { a: 1 }' } },
  // A read of a member of the library's `Math`, under whatever declaration, changes nothing.
  'an imported constant': { other: "import { Math } from './third.js';\nexport const a = Math.abs;", files: { 'src/third.ts': 'export const Math = { abs: 1 };' } },
  'an overloaded function': { other: 'export {};\nfunction Math(x: number): void;\nfunction Math(_: number) {}\nMath(1);' },
  'an element with another factory': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h' },
    other: 'declare namespace JSX { interface IntrinsicElements { a: {} } }\nfunction h(_: string, __: null) {}\n// @ts-ignore\nexport const x = <a />;' },
  // An attribute is a key of the properties that the element gets: it writes no global.
  'the tags of the runtime': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h' },
    other: '/** @jsxRuntime classic @jsxImportSource Math */\ndeclare global { namespace JSX { interface IntrinsicElements { a: {} } } }\nfunction h(_: string, __: null) {}\nexport const x = <a />;' },
  'attributes with names of the global object': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h' },
    other: 'declare global { namespace JSX { interface IntrinsicElements { a: any } } }\nfunction h(_: string, __: any) {}\nexport const x = <a top={1} parent="x" self window={2} Math={3} />;' },
  'a decorated member of a number': { options: { emitDecoratorMetadata: true },
    other: 'export {};\nfunction dec(_: object, __: string) {}\nexport class A { @dec x!: number; }' },
};

async function changeIn(t: Parameters<typeof project>[0], { other, files = {}, options = {}, in: file = 'src/other.ts' }: (typeof TAKEN)[string],
  searched: 'Math' | 'Number' | 'Object' = 'Math') {
  const tsconfig = JSON.parse(SEARCHED['tsconfig.json']);
  Object.assign(tsconfig.compilerOptions, options);
  const opened = await project(t, 'export function f(x: number): number { return Math.abs(x); }',
    { 'tsconfig.json': JSON.stringify(tsconfig), ...files, [file]: other });
  const target = await opened.target('src/main.ts', 'f');
  return { file, change: await opened.analyze(() => target.changeOf(searched)) };
}

for (const [name, given] of Object.entries(NOT_TAKEN)) {
  test(`Math is the global one beside ${name}`, LIMIT, async (t) => {
    const { file, change } = await changeIn(t, given);
    assert.equal(change?.file, given.at ?? file);
  });
}

for (const [name, given] of Object.entries(TAKEN)) {
  test(`Math is not changed beside ${name}`, LIMIT, async (t) => {
    assert.equal((await changeIn(t, given)).change, undefined);
  });
}

// The same for `Number` and `Object` (built-ins design "Shadowed and replaced globals"). For a decorated member the
// compiler writes `Number` for `number`, and `Object` for an object type, so no type has to name them.
for (const searched of ['Number', 'Object'] as const) {
  const hidden = `// @ts-ignore\n(${searched} as any).x = 1;`;
  const cases: Record<string, (typeof TAKEN)[string]> = {
    'a namespace of const enums': { other: `export {};\nnamespace ${searched} { export const enum E { a } }\n${hidden}` },
    'a type-only import': { other: `import type { ${searched} } from './third.js';\n${hidden}`, files: { 'src/third.ts': `export const ${searched} = { x: 0 };` } },
    'a fragment factory': { in: 'src/other.tsx', options: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: searched },
      other: 'export {};\nfunction h(of: any, _: any) { of.x = 1; }\nexport const x = <></>;' },
    'a decorated member of a number': { options: { emitDecoratorMetadata: true },
      other: 'export {};\nfunction dec(_: object, __: string) {}\nexport class A { @dec x!: number; }' },
    'a decorated member of an object type': { options: { emitDecoratorMetadata: true },
      other: 'export {};\nfunction dec(_: object, __: string) {}\nexport class A { @dec x!: object; }' },
  };
  for (const [name, given] of Object.entries(cases)) {
    test(`${searched} is the global one beside ${name}`, LIMIT, async (t) => {
      const { file, change } = await changeIn(t, given, searched);
      assert.equal(change?.file, file);
    });
  }
}

// More ways to `Number` and `Object`.
const OTHER_WAYS: Record<string, [searched: 'Number' | 'Object', other: string]> = {
  'constructor read by an assignment pattern': ['Number', 'let c: unknown;\n({ constructor: c } = 5 as unknown as { constructor: unknown });\nexport { c };'],
  'a declared Number': ['Number', 'declare const Number: any;\nexport const n = Number;'],
  'a declared Object': ['Object', 'declare const Object: any;\nexport const o = Object;'],
  'a call of Object': ['Object', 'export const o: unknown = Object(1);'],
};
for (const [name, [searched, other]] of Object.entries(OTHER_WAYS)) {
  test(`${searched} may be changed by ${name}`, LIMIT, async (t) => {
    assert.equal((await changeIn(t, { other }, searched)).change?.file, 'src/other.ts');
  });
}

test('the rules of Math use the functions of math.vpr, each with an interpretation or a body', () => {
  const text = readFileSync(new URL('../../semantics/math.vpr', import.meta.url), 'utf8');
  const domain = [...text.matchAll(/^ {2}function (js_math_\w+)\([^()]*\): \w+ interpretation "[^"]+"$/gm)].map((found) => found[1]!);
  const bodies = [...text.matchAll(/^function (js_math_\w+)\(/gm)].map((found) => found[1]!);
  const used = rules.filter((rule) => rule.capability === 'scalar.math').flatMap((rule) => rule.viper?.match(/js_math_\w+/g) ?? []);
  // js_math_negative stands only in the bodies of max, min and trunc.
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

test('a name that another file declares without JavaScript is not the global object elsewhere', LIMIT, async (t) => {
  const other = 'export {}; declare const parent: any; export const p = 1;';
  const opened = await project(t, 'export function f(x: number): number { return Math.abs(x); }', { ...SEARCHED, 'src/other.ts': other,
    'src/third.ts': 'export function h(parent: string[]) { const frames = parent; return frames; }' });
  const target = await opened.target('src/main.ts', 'f');
  assert.equal(await opened.analyze(() => target.changeOf("Math")), undefined);
});

test('Math of an imported namespace of the project is not a change of Math', LIMIT, async (t) => {
  const opened = await project(t, 'export function f(x: number): number { return Math.abs(x); }', {
    ...SEARCHED, 'src/lib.ts': 'export const Math = { abs: 1 };',
    'src/other.ts': "import * as lib from './lib.js'; import { Math as M } from './lib.js'; export const a = lib.Math.abs + M.abs;",
  });
  const target = await opened.target('src/main.ts', 'f');
  assert.equal(await opened.analyze(() => target.changeOf("Math")), undefined);
});

// The work of the search grows with the size of the project, not with its square: counted, never timed. Each of
// these files needs millions of steps where a walk goes up or down again at every node.
const DEPTH = 2000;
const classes = (n: number) => Array.from({ length: n }, (_, i) => `class K${i} ${i ? `extends K${i - 1} ` : ''}{}\ndeclare const k${i}: K${i}; export const v${i} = k${i};`).join('\n');
// Each level reads a property of a union of three classes, whose initializers read the level below.
const branching = (levels: number) => ['const u0 = { p: { Math: 1 } };', ...Array.from({ length: levels }, (_, i) =>
  ['A', 'B', 'C'].map((c) => `class ${c}${i} { ${c}${i} = 1; p = u${i}.p; }`).join(' ')
  + ` const u${i + 1} = new A${i}() as A${i} | B${i} | C${i};`), `export const last = u${levels}.p.Math;`].join('\n');

const BOUNDED: Record<string, [string, number]> = {
  'nested types': [`export type A = number${'[]'.repeat(DEPTH)};`, DEPTH],
  // `@ts-ignore` lets `declare` stand inside `declare`, which TS1038 refuses otherwise.
  'nested declared namespaces': [`export {};\n${'// @ts-ignore\ndeclare namespace self {\n'.repeat(300)}${'}'.repeat(300)}`, 300],
  'a chain of interfaces of the global object': [Array.from({ length: 300 }, (_, i) =>
    `interface W${i} extends ${i ? `W${i - 1}` : 'Window'} {} declare const w${i}: W${i}; export const v${i} = typeof w${i};`).join('\n'), 1000],
  'casts around the global object': [`export const t = typeof (window${' as Window'.repeat(DEPTH)});`, DEPTH],
  'this under many blocks': [`${'{ typeof this; '.repeat(DEPTH)}${'}'.repeat(DEPTH)}`, 3 * DEPTH],
  'reads of Math under many patterns': [`export const a = ${'['.repeat(DEPTH)}${'Math.PI, '.repeat(DEPTH)}${']'.repeat(DEPTH)};`, 4 * DEPTH],
  'a chain of classes': [classes(500), 1500],
};

for (const [name, [source, size]] of Object.entries(BOUNDED)) {
  test(`the search does bounded work for each node: ${name}`, LIMIT, async (t) => {
    const before = searchWork.steps;
    assert.equal(await changeOf(t, source), undefined);
    const steps = searchWork.steps - before;
    assert.ok(steps <= 20 * size, `${steps} steps for ${size}`);
  });
}

test('the search gives the event loop its turn at a fixed amount of work', LIMIT, async (t) => {
  searchWork.longest = 0;
  searchWork.sinceTurn = 0;
  assert.equal(await changeOf(t, 'export {};\n' + '1;\n'.repeat(30_000)), undefined);
  assert.ok(searchWork.longest <= 10_000, `${searchWork.longest} steps without a turn`);
});

test('a decorator with a very long list on a declared class is searched', LIMIT, async (t) => {
  const source = `declare const d: (m: unknown) => ClassDecorator; @d([${'1,'.repeat(200_000)}]) declare class C {} export { C };`;
  assert.equal(await changeOf(t, source), undefined);
});

test('a property read through many unions of classes is decided once for each', LIMIT, async (t) => {
  const before = searchWork.steps;
  assert.equal(await changeOf(t, branching(8)), undefined);
  const steps = searchWork.steps - before;
  assert.ok(steps <= 3000, `${steps} steps`);
});

// The comments in front of the first statement are the text that a file chooses freely (code-review-48).
test('the comments in front of the first statement are read in one pass', LIMIT, async (t) => {
  const other = `#!${'/*x'.repeat(20_000)}\nexport const q = 1;\n`;
  const before = commentWork.read;
  await changeIn(t, { other });
  const read = commentWork.read - before;
  assert.ok(read > 0.9 * other.length && read <= 2 * other.length, `${read} of ${other.length}`);
});
