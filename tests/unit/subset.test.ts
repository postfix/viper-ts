import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { API } from 'typescript/async';
import { SyntaxKind, type FunctionDeclaration } from 'typescript/ast';
import { checkFunction } from '../../src/frontend/subset.ts';
import { crashesCompiler } from '../../src/frontend/precheck.ts';
import { loadSchema, parseJson } from '../../src/json.ts';
import type { ValueType } from '../../src/values.ts';

// The table under "Rule coverage": rule ID, syntax, true case, false case.
const COVERAGE: [string, string | null, string, string][] = [
  ['literal-bigint', null, 'true-sign', 'false-remainder-sign'],
  ['literal-boolean', null, 'true-boolean-literal', 'false-boolean-literal'],
  ['not', '!', 'true-negated-and', 'false-negated-and'],
  ['and', '&&', 'true-clamp', 'false-negated-and'],
  ['or', '||', 'true-clamp', 'false-or-as-and'],
  ['conditional', null, 'true-abs', 'false-abs-positive'],
  ['negate', '-', 'true-abs', 'false-one-branch'],
  ['add', '+', 'true-assigned-parameter', 'false-assigned-parameter'],
  ['subtract', '-', 'true-negative-divisor', 'false-subtract'],
  ['multiply', '*', 'true-division-signs', 'false-division-floor'],
  ['divide', '/', 'true-negative-divisor', 'false-division-floor'],
  ['remainder', '%', 'true-remainder-signs', 'false-remainder-sign'],
  ['less', '<', 'true-min', 'false-min-swapped'],
  ['less-equal', '<=', 'true-min', 'false-min-swapped'],
  ['greater', '>', 'true-sign', 'false-abs-positive'],
  ['greater-equal', '>=', 'true-abs', 'false-subtract'],
  ['equal', '===', 'true-shadow', 'false-assigned-parameter'],
  ['not-equal', '!==', 'true-short-circuit', 'false-not-equal'],
  ['declare', null, 'true-shadow', 'false-dropped-assignment'],
  ['assign', null, 'true-assigned-parameter', 'false-dropped-assignment'],
  ['block', null, 'true-shadow', 'false-inner-variable'],
  ['if', null, 'true-clamp', 'false-clamp-unordered'],
  ['return', null, 'true-sign', 'false-early-return'],
  ['literal-number', null, 'true-number-literals', 'false-number-decimal-sum'],
  ['conditional-number', null, 'true-number-abs', 'false-number-abs-nan'],
  ['negate-number', '-', 'true-number-negative-zero', 'false-number-negate-zero'],
  ['add-number', '+', 'true-number-decimal-sum', 'false-number-increment'],
  ['subtract-number', '-', 'true-number-subnormal', 'false-number-subtract-self'],
  ['multiply-number', '*', 'true-number-square', 'false-number-overflow'],
  ['divide-number', '/', 'true-number-zero-sign', 'false-number-underflow'],
  ['less-number', '<', 'true-number-nan', 'false-number-not-less'],
  ['less-equal-number', '<=', 'true-number-clamp', 'false-number-less-equal'],
  ['greater-number', '>', 'true-number-max', 'false-number-max-swapped'],
  ['greater-equal-number', '>=', 'true-number-infinity', 'false-number-not-less'],
  ['equal-number', '===', 'true-number-nan-value', 'false-number-self-equal'],
  ['not-equal-number', '!==', 'true-number-nan', 'false-number-not-equal'],
  ['read-field', null, 'true-heap-update', 'false-heap-undeclared-read'],
  ['equal-record', '===', 'true-heap-guarded-read', 'false-heap-allocate-same'],
  ['not-equal-record', '!==', 'true-heap-fresh-identity', 'false-heap-distinct'],
  ['conditional-record', null, 'true-heap-conditional', 'false-heap-conditional'],
  ['write-field', null, 'true-heap-swap', 'false-heap-write-reader'],
  ['allocate-record', null, 'true-heap-allocate', 'false-heap-allocate-same'],
  ['while', null, 'true-loop-while', 'false-loop-off-by-one'],
  ['for', null, 'true-loop-for', 'false-loop-sum'],
  ['call', null, 'true-call-alias', 'false-call-alias'],
  ['import-function', null, 'true-call-import', 'false-call-import'],
];
const STATEMENT_RULES = ['declare', 'assign', 'block', 'if', 'return', 'write-field', 'allocate-record', 'while', 'for', 'call', 'import-function'];

interface Rule {
  id: string; syntax: string | null; ecmascript: string; viper: string | null; helper: string | null;
  signatures: { operands: string[]; result: string }[];
  cases: { true: string[]; false: string[] };
}

const rulesFile = () => parseJson<{ rules: Rule[] }>(
  readFileSync(new URL('../../semantics/rules.json', import.meta.url)),
  { maxBytes: 1 << 20, validate: loadSchema('rules') },
);

test('rules.json has the rules of the coverage table, with their cases and forms', () => {
  const { rules } = rulesFile();
  assert.deepEqual(rules.map((r) => r.id), COVERAGE.map(([id]) => id));
  for (const [id, syntax, yes, no] of COVERAGE) {
    const rule = rules.find((r) => r.id === id)!;
    assert.equal(rule.syntax, syntax, id);
    assert.ok(rule.cases.true.includes(yes), `${id} ${yes}`);
    assert.ok(rule.cases.false.includes(no), `${id} ${no}`);
    const statement = STATEMENT_RULES.includes(id);
    assert.equal(rule.viper === null, statement, id);
    assert.equal(rule.signatures.length === 0, statement, id);
    assert.equal(rule.helper, id === 'divide' ? 'js_bigint_div' : id === 'remainder' ? 'js_bigint_mod' : null, id);
  }
});

const api = new API({ cwd: tmpdir(), runExternalCode: false });
after(() => api.close());

const SYMBOL_QUESTIONS = ['getSymbolAtLocation', 'getAliasedSymbol', 'getShorthandAssignmentValueSymbol', 'getExportsOfModule'];

// Type errors are left in: project.ts stops on them, and the check must not rely on that.
async function check(
  source: string,
  contract: Parameters<typeof checkFunction>[3] = { effects: [], invariants: [] },
  { files = {}, wrap = (fn: FunctionDeclaration) => fn, asked = [], printsSeparatedLiterals = false }: {
    files?: Record<string, string>; wrap?: (fn: FunctionDeclaration) => FunctionDeclaration;
    asked?: string[]; printsSeparatedLiterals?: boolean;
  } = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viper-ts-subset-')));
  try {
    const config = join(dir, 'tsconfig.json');
    writeFileSync(config, '{"compilerOptions":{"strict":true,"target":"es2022","module":"es2022"},"files":["a.ts"]}');
    writeFileSync(join(dir, 'a.ts'), source);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const snapshot = await api.createSnapshot({ openProjects: [config] });
    const { program, checker } = snapshot.getConfiguredProject(config)!;
    const file = (await program.getSourceFile(join(dir, 'a.ts')))!;
    const fn = file.statements.find((s) => s.kind === SyntaxKind.FunctionDeclaration) as FunctionDeclaration;
    // A stand-in that notes each question. A question about a type would make the client convert
    // literal types, so only symbols may be asked for.
    const spy = new Proxy(checker, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          asked.push(String(property));
          return value.apply(target, args);
        };
      },
    });
    const readable = (path: string) => !crashesCompiler(readFileSync(path, 'utf8'));
    const found = await checkFunction(file, wrap(fn), spy, contract, { readable, printsSeparatedLiterals, runsAsScript: false, runsAsCommonJs: async () => false, packageOf: () => undefined });
    assert.deepEqual(asked.filter((name) => !SYMBOL_QUESTIONS.includes(name)), [], source.slice(0, 200));
    return found;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const LIMIT = { timeout: 600_000 };
// A function of two bigint parameters.
const fn = (body: string, result = 'bigint') => `export function f(x: bigint, y: bigint): ${result} {\n${body}\n}\n`;

async function accepted(source: string) {
  const found = await check(source);
  assert.deepEqual(found.rejections, [], source);
  assert.equal(found.reasonCode, null);
  return found;
}

async function rejected(source: string, reasonCode: string) {
  const found = await check(source);
  assert.equal(found.reasonCode, reasonCode, `${source}: ${JSON.stringify(found.rejections)}`);
  return found;
}

const ACCEPTED: Record<string, string> = {
  abs: 'export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\n',
  'without export': 'function f(x: boolean): boolean { return x; }',
  'no parameters': 'function f(): bigint { return 0n; }',
  literals: fn('const a = 1_000n, b = 0x1Fn, c = 0o7n, d = 0b1n; return a + b + c + d;'),
  'boolean literals': fn('return true || false;', 'boolean'),
  'not, and, or': fn('return !(x < y) && (x > y || x <= y || x >= y);', 'boolean'),
  arithmetic: fn('return -(x + y - x * y / x % y);'),
  equality: fn('return (x === y) !== (x !== y) && true === false;', 'boolean'),
  'const and let': fn('const a = x; let b = y, c = a; b = c; return b;'),
  'two declarators': fn('const a = 1n, b = a; return b;'),
  'written types': fn('const a: bigint = x; let b: boolean = true; return b ? a : y;'),
  'assigned parameter': fn('x = x + 1n; return x;'),
  'blocks and shadowing': fn('const a = x; { const a = true; if (a) {} } { let b = a; b = y; } return a;'),
  'if and early return': fn('if (x > y) { return x; } else if (x === y) return y; else { return 0n; }'),
  'if without else': fn('if (x > y) return x; return y;'),
  'parentheses': fn('return (((x)) + (y));'),
  'comments': '// before\n/** doc */\nexport function f(x: bigint /* c */): bigint /* d */ { /* e */ return x; // g\n}\n',
  'type alias': 'type Big = bigint; type Bit = boolean;\nexport function f(x: Big, p: Bit): Big { const q: Bit = p; return q ? x : -x; }',
  'narrowed variable': fn('let v: boolean = true; if (v) { v = false; } return v;', 'boolean'),
};

for (const [name, source] of Object.entries(ACCEPTED)) {
  test(`accepted: ${name}`, LIMIT, async () => { await accepted(source); });
}

test('gives the rules that the function uses, sorted, and its signature', LIMIT, async () => {
  const found = await accepted('export function abs(x: bigint): bigint { return x < 0n ? -x : x; }');
  assert.deepEqual(found.rules, ['conditional', 'less', 'literal-bigint', 'negate', 'return']);
  assert.deepEqual(found.parameters, [{ name: 'x', type: 'bigint' }]);
  assert.equal(found.returnType, 'bigint');
  const all = await accepted(fn('let a = x; { a = y; } if (a > 0n) { return a; } else { return -a; }'));
  assert.deepEqual(all.rules, ['assign', 'block', 'declare', 'greater', 'if', 'literal-bigint', 'negate', 'return']);
});

// Each one is UNSUPPORTED_SYNTAX.
const SYNTAX: Record<string, string> = {
  'export default': 'export default function f(x: bigint): bigint { return x; }',
  declare: 'declare function f(x: bigint): bigint;',
  async: 'async function f(x: bigint): bigint { return x; }',
  generator: 'function* f(x: bigint): bigint { return x; }',
  'type parameters': 'function f<T>(x: bigint): bigint { return x; }',
  'no body': 'export function f(x: bigint): bigint;',
  'default parameter': 'function f(x: bigint = 1n): bigint { return x; }',
  'rest parameter': 'function f(...x: bigint[]): bigint { return 0n; }',
  'this parameter': 'function f(this: bigint, x: bigint): bigint { return x; }',
  'binding pattern': 'function f({ x }: { x: bigint }): bigint { return 0n; }',
  'parameter property': 'function f(public x: bigint): bigint { return x; }',
  'parameter decorator': 'function f(@dec x: bigint): bigint { return x; }',
  'a parameter named arguments': 'function f(arguments: bigint): bigint { return arguments; }',
  'a variable named arguments': fn('const arguments = x; return x;'),
  var: fn('var a = x; return a;'),
  using: fn('using a = x; return x;'),
  'a parameter named await': 'export function f(await: bigint): bigint { return await; }',
  'a variable named await': fn('const await = x; return await;'),
  'await using': fn('await using a = null; return x;'),
  'declare variable': fn('declare const a: bigint; return x;'),
  'export variable': fn('export const a = x; return x;'),
  'destructured variable': fn('const [a] = [x]; return x;'),
  'definite assignment': fn('let a!: bigint = x; return x;'),
  'declaration as if branch': fn('if (true) const a = x; return x;'),
  'declaration twice': fn('const a = x; const a = y; return a;'),
  'parameter declared again': fn('const x = y; return y;'),
  'empty statement': fn('; return x;'),
  'expression statement': fn('x + y; return x;'),
  'directive': fn('"use strict"; return x;'),
  'call': fn('return f(x, y);'),
  'call statement': fn('f(x, y); return x;'),
  old: fn('return old(x);'),
  'parenthesized assignment': fn('(x = y); return x;'),
  'parenthesized target': fn('(x) = y; return x;'),
  'assignment in expression': fn('return x = y;'),
  'assignment in condition': fn('if (x = y) return x; return y;'),
  'comma': fn('return (x, y);'),
  'unary plus': fn('return +x;'),
  increment: fn('++x; return x;'),
  typeof: fn('return typeof x;'),
  'nullish coalescing': fn('return x ?? y;'),
  'bitwise and': fn('return x & y;'),
  shift: fn('return x << y;'),
  'type assertion': fn('return x as bigint;'),
  'angle assertion': fn('return <bigint>x;'),
  satisfies: fn('return x satisfies bigint;'),
  'non-null': fn('return x!;'),
  'element access': fn('return x[0n];'),
  object: fn('return { x };'),
  array: fn('return [x];'),
  arrow: fn('return () => x;'),
  'function expression': fn('return function () { return x; };'),
  'nested function': fn('function g() {} return x;'),
  class: fn('class C {} return x;'),
  'type alias in body': fn('type T = bigint; return x;'),
  'interface in body': fn('interface T {} return x;'),
  enum: fn('enum E {} return x;'),
  string: fn('return "a";'),
  template: fn('return `a`;'),
  regex: fn('return /a/;'),
  this: fn('return this;'),
  new: fn('return new f();'),
  await: fn('return await x;'),
  while: fn('while (true) {} return x;'),
  for: fn('for (;;) {} return x;'),
  'for of': fn('for (const a of []) {} return x;'),
  'do': fn('do {} while (true); return x;'),
  throw: fn('throw x;'),
  try: fn('try { return x; } finally {}'),
  break: fn('break; return x;'),
  continue: fn('continue; return x;'),
  debugger: fn('debugger; return x;'),
  with: fn('with (x) {} return x;'),
  'import meta': fn('return import.meta;'),
  'dynamic import': fn('return import("x");'),
};

for (const [name, source] of Object.entries(SYNTAX)) {
  test(`rejected syntax: ${name}`, LIMIT, async () => { await rejected(source, 'UNSUPPORTED_SYNTAX'); });
}

// A function of two number parameters.
const num = (body: string, result = 'number') => `export function f(x: number, y: number): ${result} {\n${body}\n}\n`;

// A function of two records.
const cell = (body: string, result = 'bigint') =>
  `interface Cell { value: bigint; open: boolean }\nexport function f(a: Cell, b: Cell): ${result} {\n${body}\n}\n`;

const NEIGHBORS: Record<string, string> = {
  'literal-bigint': fn('return 5;'),
  'literal-boolean': fn('return null;', 'boolean'),
  not: fn('return !x;', 'boolean'),
  and: fn('return x && y;'),
  or: fn('return x || y;'),
  conditional: fn('return x ? x : y;'),
  negate: fn('return ~x;'),
  add: fn('x += y; return x;'),
  subtract: fn('x--; return x;'),
  multiply: fn('return x ** y;'),
  divide: fn('x /= y; return x;'),
  remainder: fn('x %= y; return x;'),
  less: fn('return x < 5;', 'boolean'),
  'less-equal': fn('return x <= 5;', 'boolean'),
  greater: fn('return x > 5;', 'boolean'),
  'greater-equal': fn('return x >= 5;', 'boolean'),
  equal: fn('return x == y;', 'boolean'),
  'not-equal': fn('return x != y;', 'boolean'),
  declare: fn('let z: bigint; z = x; return z;'),
  assign: fn('let a = 0n, b = 0n; a = b = x; return a;'),
  block: fn('a: { return x; }'),
  if: fn('switch (x) { default: return x; }'),
  return: fn('return;'),
  'literal-number': num('return 9007199254740993.00001;'),
  'conditional-number': num('return x ? x : y;'),
  'negate-number': num('return +x;'),
  'add-number': num('return x + 1n;'),
  'subtract-number': num('x -= y; return x;'),
  'multiply-number': num('return x ** y;'),
  'divide-number': num('return x % y;'),
  'less-number': num('return x < 5n;', 'boolean'),
  'less-equal-number': num('return x <= 5n;', 'boolean'),
  'greater-number': num('return x > 5n;', 'boolean'),
  'greater-equal-number': num('return x >= 5n;', 'boolean'),
  'equal-number': num('return x == y;', 'boolean'),
  'not-equal-number': num('return x != y;', 'boolean'),
  'read-field': cell('return a["value"];'),
  'write-field': cell('a.value += 1n; return 0n;'),
  'allocate-record': cell('const c = { ...a }; return 0n;'),
  'equal-record': cell('return a == b;', 'boolean'),
  'not-equal-record': cell('return a != b;', 'boolean'),
  'conditional-record': cell('const c = a ? a : b; return 0n;'),
  while: fn('do { x = x - 1n; } while (x > 0n); return x;'),
  for: fn('for (let i = 0n; ; i = i + 1n) { } return 0n;'),
  // Refused as syntax as long as no call is accepted; a function that calls itself then has UNSUPPORTED_CALL.
  call: fn('return f(x);'),
  'import-function': `import * as m from './m.js';\n${fn('return m.count(x);')}`,
};
const TYPE_NEIGHBORS = ['not', 'and', 'or', 'conditional', 'literal-bigint', 'less', 'less-equal', 'greater', 'greater-equal',
  'conditional-record', 'conditional-number', 'add-number', 'divide-number', 'less-number', 'less-equal-number', 'greater-number', 'greater-equal-number'];

for (const { id } of rulesFile().rules) {
  test(`${id}-neighbor`, LIMIT, async () => {
    assert.ok(NEIGHBORS[id], `no neighbor for ${id}`);
    await rejected(NEIGHBORS[id], TYPE_NEIGHBORS.includes(id) ? 'UNSUPPORTED_TYPE' : 'UNSUPPORTED_SYNTAX');
  });
}

test('returns every rejected location, with its range', LIMIT, async () => {
  const source = fn('var a = 1n; while (true) {} return +x + 1;');
  const found = await rejected(source, 'UNSUPPORTED_SYNTAX');
  assert.deepEqual(found.rejections.map((r) => source.slice(r.range!.start, r.range!.end)),
    ['var a = 1n;', 'while (true) {}', '+x']);
});

// Names must be local, declared before use, and a const is not assigned. All are UNSUPPORTED_SYNTAX.
const NAMES: Record<string, string> = {
  global: fn('return undefined;'),
  'global NaN': fn('return NaN;'),
  'module constant': `const k = 1n;\n${fn('return k;')}`,
  'own name': fn('return f;'),
  arguments: fn('return arguments;'),
  'out of its block': fn('{ const a = x; } return a;'),
  'out of its branch': fn('if (true) { const a = x; } return a;'),
  'used before the declaration': fn('const a = b; const b = x; return a;'),
  'assigned before the declaration': fn('a = y; let a = x; return a;'),
  'in its own value': fn('const x1 = x1; return x;'),
  'x = x in an inner block': fn('{ const x = x; return x; }'),
  'the inner name hides the outer one from the start of its block': fn('const a = x; { const b = a; const a = y; return b; }'),
  'hidden parameter before its declaration': fn('{ const b = x; let x = y; return b; }'),
  'const assigned': fn('const a = x; a = y; return a;'),
  'assignment to a global': fn('z = x; return x;'),
  'assignment to the function': fn('f = x; return x;'),
};

for (const [name, source] of Object.entries(NAMES)) {
  test(`rejected name: ${name}`, LIMIT, async () => {
    assert.equal((await rejected(source, 'UNSUPPORTED_SYNTAX')).rejections.length, 1);
  });
}

// All UNSUPPORTED_TYPE.
const TYPES: Record<string, string> = {
  'number literal as bigint': fn('return 1;'),
  'number result': 'function f(x: bigint): number { return x; }',
  'literal parameter': 'function f(x: 0n): bigint { return x; }',
  'literal result': 'function f(x: bigint): 0n { return 0n; }',
  'union parameter': 'function f(x: 1n | 2n): bigint { return x; }',
  'alias of a union': 'type T = bigint | boolean;\nfunction f(x: T): bigint { return 0n; }',
  'optional parameter': 'function f(x?: bigint): bigint { return 0n; }',
  'optional parameter of an allowed type': 'function f(x?: boolean): boolean { return true; }',
  'no parameter type': 'function f(x): bigint { return 0n; }',
  'no result type': 'function f(x: bigint) { return x; }',
  'type predicate': 'function f(x: bigint): x is bigint { return true; }',
  'branded type': 'function f(x: bigint & { b: true }): bigint { return x; }',
  'any': 'function f(x: any): bigint { return x; }',
  'variable type': fn('const a: 0n = 0n; return a;'),
  'variable of another type than its value': fn('const a: boolean = x; return x;'),
  'assignment of another type': fn('let a = x; a = true; return a;'),
  'return of another type': fn('return true;'),
  'bigint condition': fn('if (x) { return x; } return y;'),
  'mixed equality': fn('return x === true;', 'boolean'),
  'ordered booleans': fn('return true < false;', 'boolean'),
  'added booleans': fn('return true + false;'),
  'mixed branches': fn('return true ? x : false;'),
  'negated boolean': fn('return -true;'),
  'a narrowed variable keeps its declared type': 'function f(x: bigint | boolean): bigint { x = 1n; return x; }',
};

for (const [name, source] of Object.entries(TYPES)) {
  test(`rejected type: ${name}`, LIMIT, async () => { await rejected(source, 'UNSUPPORTED_TYPE'); });
}

test('one rejected value gives one rejection, not one for every use', LIMIT, async () => {
  const found = await rejected(fn('const a = x + true; const b = a + 1n; if (b > 0n) { return a; } return b;'), 'UNSUPPORTED_TYPE');
  assert.equal(found.rejections.length, 1);
});

test('the first check in the order gives the reason, and every location is returned', LIMIT, async () => {
  const source = 'function f(x: string): bigint { return z + +1n; }';
  const found = await rejected(source, 'UNSUPPORTED_SYNTAX');
  assert.deepEqual(found.rejections.map((r) => r.reasonCode), ['UNSUPPORTED_SYNTAX', 'UNSUPPORTED_SYNTAX', 'UNSUPPORTED_TYPE']);
});

const NO_RETURN: Record<string, string> = {
  'empty body': fn(''),
  'no return': fn('const a = x;'),
  'if without else': fn('if (x > y) { return x; }'),
  'a constant condition': fn('if (true) { return x; }'),
  'one branch': fn('if (x > y) { return x; } else { x = y; }'),
  'else if without else': fn('if (x > y) return x; else if (x < y) return y;'),
  'empty block': fn('{ }'),
  'only the else branch returns': fn('if (x > y) { x = y; } else { return x; }'),
};

for (const [name, source] of Object.entries(NO_RETURN)) {
  test(`missing return: ${name}`, LIMIT, async () => { await rejected(source, 'MISSING_RETURN'); });
}

// A branch and its braces are one level, so every one of these is within the limit.
test('the return check reads all the nesting that the limit allows', LIMIT, async () => {
  const around = (levels: number, open: string, inner: string, close: string) =>
    fn(`${open.repeat(levels)} ${inner} ${close.repeat(levels)}`);
  // [name, source for a number of outer levels]; `inner` is one more level.
  const returning: [string, (levels: number) => string][] = [
    ['then branches', (n) => around(n, 'if (true) {', 'if (true) { return x; } else { return y; }', '} else { return y; }')],
    ['else branches', (n) => around(n, 'if (x > y) { return x; } else {', 'if (true) return x; else return y;', '}')],
    ['without braces', (n) => around(n, 'if (true) ', 'if (true) return x; else return y;', ' else return y;')],
    ['else-if chain', (n) => around(n, 'if (x > y) return x; else ', 'if (true) return x; else return y;', '')],
    ['blocks', (n) => around(n, '{', '{ return x; }', '}')],
  ];
  const ending: [string, (levels: number) => string][] = [
    ['then branches', (n) => around(n, 'if (x > y) {', 'if (true) { x = y; } else { x = y; }', '} else { return x; }')],
    ['else branches', (n) => around(n, 'if (x > y) { return x; } else {', 'if (true) { return x; }', '}')],
    ['without braces', (n) => around(n, 'if (true) ', 'if (true) x = y; else return x;', ' else return y;')],
    ['else-if chain', (n) => around(n, 'if (x > y) return x; else ', 'if (true) return x;', '')],
    ['blocks', (n) => around(n, '{', '{ x = y; }', '}')],
  ];
  for (const levels of [99, 100, 101, 150, 199]) {
    for (const [name, source] of returning) assert.deepEqual((await check(source(levels))).rejections, [], `${name} ${levels}`);
    for (const [name, source] of ending) assert.equal((await check(source(levels))).reasonCode, 'MISSING_RETURN', `${name} ${levels}`);
  }
});

// Catches a stack overflow, from a list passed as arguments. A lookup that grows with the list only
// makes the test slower, so it goes unnoticed here. The lists are about as long as the limit on a
// function's length allows.
test('long lists of statements, declarators and parameters are no problem', LIMIT, async () => {
  const many = (count: number, item: (i: number) => string, join = '') => Array.from({ length: count }, (_, i) => item(i)).join(join);
  await accepted(fn(`${many(131_000, () => '{}')} return x;`));
  await accepted(fn(`${many(65_000, () => 'x=y;')} return x;`));
  await accepted(fn(`let ${many(25_000, (i) => `a${i}=x`, ',')}; return x;`));
  const parameters = (count: number) => `function f(${many(count, (i) => `p${i}:bigint`, ',')}): bigint { return p0; }`;
  assert.equal((await accepted(parameters(18_000))).parameters.length, 18_000);
  // Over the limit the answer is just as orderly.
  await rejected(fn(`${many(200_000, () => '{}')} return x;`), 'UNSUPPORTED_SYNTAX');
  await rejected(parameters(100_000), 'UNSUPPORTED_SYNTAX');
});

test('a condition is one level inside its if', LIMIT, async () => {
  const condition = (negations: number) => fn(`if (${'!'.repeat(negations)}true) { return x; } return y;`);
  await accepted(condition(199));
  await rejected(condition(200), 'UNSUPPORTED_SYNTAX');
});

test('booleans in both branches of a conditional', LIMIT, async () => {
  await accepted(fn('return x > y ? true : false;', 'boolean'));
});

test('a bigint literal has at most 10,000 UTF-16 units of source text', LIMIT, async () => {
  const literal = (text: string) => fn(`return /* ${'c'.repeat(10_000)} */ ${text};`);
  for (const [prefix, digits] of [['', '1'], ['0x', 'F'], ['0b', '1'], ['', '1_1']]) {
    const sized = (length: number) => `${prefix}${digits!.repeat(length).slice(0, length - prefix!.length - 1)}n`
      .replace(/_n$/, '1n');
    await accepted(literal(sized(10_000)));
    const found = await rejected(literal(sized(10_001)), 'UNSUPPORTED_SYNTAX');
    assert.equal(found.rejections.length, 1);
  }
});

const LONG = `0x${'F'.repeat(10_000)}n`;
const uses = (type: string) => `export function f(x: ${type}): ${type} { const y: ${type} = x; return y; }\n`;
// `count` aliases, each naming the next; the last one names the keyword.
const chain = (count: number) =>
  `${Array.from({ length: count }, (_, i) => `type A${i} = ${i + 1 < count ? `A${i + 1}` : 'bigint'};`).join('\n')}\n${uses('A0')}`;

const WRITTEN: Record<string, [string, Record<string, string>?]> = {
  keyword: [uses('bigint')],
  parentheses: [uses('((boolean))')],
  alias: [`type T = bigint;\n${uses('T')}`],
  'alias in parentheses': [`type T = (boolean);\n${uses('(T)')}`],
  'alias of an alias': [`type T = U; type U = bigint;\n${uses('T')}`],
  '100 aliases in a row': [chain(100)],
  imported: [`import { T } from './b';\n${uses('T')}`, { 'b.ts': 'export type T = bigint;' }],
  'import type': [`import type { T } from './b';\n${uses('T')}`, { 'b.ts': 'export type T = boolean;' }],
  'another name': [`import { T as U } from './b';\n${uses('U')}`, { 'b.ts': 'export type T = bigint;' }],
  're-exported': [`import { V } from './b';\n${uses('V')}`,
    { 'b.ts': "export type { U as V } from './c';", 'c.ts': 'type T = bigint; export { T as U };' }],
  'through export *': [`import { T } from './b';\n${uses('T')}`,
    { 'b.ts': "export * from './c';", 'c.ts': 'export type T = bigint;' }],
};

for (const [name, [source, files]] of Object.entries(WRITTEN)) {
  test(`written type: ${name}`, LIMIT, async () => {
    const found = await check(source, undefined, { files: files ?? {} });
    assert.deepEqual(found.rejections, [], source.slice(0, 200));
  });
}

const NOT_WRITTEN: Record<string, [string, Record<string, string>?]> = {
  'a long literal': [uses(LONG)],
  'alias of a long literal': [`type T = ${LONG};\n${uses('T')}`],
  'imported alias of a long literal': [`import { T } from './b';\n${uses('T')}`, { 'b.ts': `export type T = ${LONG};` }],
  typeof: [`const k: bigint = 1n;\n${uses('typeof k')}`],
  union: [uses('true | false')],
  'alias of a union': [`type T = true | false;\n${uses('T')}`],
  'computed type': [uses('NonNullable<bigint>')],
  'alias with type parameters': [`type T<U = bigint> = bigint;\n${uses('T')}`],
  'alias with a type argument': [`type T<U> = U;\n${uses('T<bigint>')}`],
  'alias of itself': [`type T = T;\n${uses('T')}`],
  'aliases of each other': [`type T = U; type U = T;\n${uses('T')}`],
  '101 aliases in a row': [chain(101)],
  'interface and class that merge': [`interface T {} class T {}\n${uses('T')}`],
  'interfaces that merge': [`interface T {} interface T {}\n${uses('T')}`],
  'namespace of the same name': [`type T = bigint; namespace T {}\n${uses('T')}`],
  'interface before the alias': [`interface T {} type T = bigint;\n${uses('T')}`],
  'value of the same name': [`type T = bigint; const T = 1n;\n${uses('T')}`],
  interface: [`interface T {}\n${uses('T')}`],
  'qualified name': [`import * as b from './b';\n${uses('b.T')}`, { 'b.ts': 'export type T = bigint;' }],
  'missing import': [`import { T } from './b';\n${uses('T')}`, { 'b.ts': 'export {};' }],
  'unknown name': [uses('Missing')],
  'a type parameter of the same name': [`type T = bigint;\nexport function f<T>(x: T): bigint { return 0n; }`],
  'a local type of the same name': [`type T = bigint;\nexport function f(x: bigint): bigint { type T = string; const a: T = x; return x; }`],
};

for (const [name, [source, files]] of Object.entries(NOT_WRITTEN)) {
  test(`written type refused: ${name}`, LIMIT, async () => {
    const found = await check(source, undefined, { files: files ?? {} });
    assert.ok(found.rejections.some((r) => r.reasonCode === 'UNSUPPORTED_TYPE'), JSON.stringify(found.rejections).slice(0, 300));
  });
}

// `uses` parameters of type T, where T is imported and reaches the keyword through `chain` aliases.
const manyUses = (uses: number, last = 'bigint', chain = 50) => ({
  source: `import { T } from './b';\nexport function f(${Array.from({ length: uses }, (_, i) => `p${i}: T`).join(', ')}): T { return p0; }`,
  files: { 'b.ts': `export ${Array.from({ length: chain }, (_, i) => `type ${i ? `A${i}` : 'T'} = ${i + 1 < chain ? `A${i + 1}` : last};`).join('\n')}` },
});

test('an alias is followed once, however often it is used', LIMIT, async () => {
  // One question for each use, one for each further alias of the chain, and one for the import.
  for (const [last, reasonCode] of [['bigint', null], ['string', 'UNSUPPORTED_TYPE']] as const) {
    const { source, files } = manyUses(200, last);
    const asked: string[] = [];
    const found = await check(source, undefined, { files, asked });
    assert.equal(found.reasonCode, reasonCode);
    assert.deepEqual([asked.filter((name) => name === 'getSymbolAtLocation').length,
      asked.filter((name) => name === 'getAliasedSymbol').length], [201 + 49, 1]);
  }
});

test('a kept answer still counts the aliases before it', LIMIT, async () => {
  const chained = (count: number) => Array.from({ length: count }, (_, i) => `type A${i} = ${i + 1 < count ? `A${i + 1}` : 'bigint'};`).join('\n');
  // A1 is read first, with 100 aliases, and then A0, with 101.
  const source = `${chained(101)}\nexport function f(x: A1, y: A0, z: A1): bigint { return x; }`;
  const found = await rejected(source, 'UNSUPPORTED_TYPE');
  assert.deepEqual(found.rejections.map((r) => source.slice(r.range!.start, r.range!.end)), ['A0']);
  // The other order: the failure of A0 says nothing about the aliases behind it.
  const reversed = `${chained(101)}\nexport function f(y: A0, x: A1): bigint { return x; }`;
  assert.equal((await rejected(reversed, 'UNSUPPORTED_TYPE')).rejections.length, 1);
});

// The count kept for a name inside a chain decides whether a later chain that joins it is too long.
test('a chain that joins an earlier one in the middle counts the aliases from there on', LIMIT, async () => {
  const chain = (prefix: string, count: number, last: string) =>
    Array.from({ length: count }, (_, i) => `type ${prefix}${i} = ${i + 1 < count ? `${prefix}${i + 1}` : last};`).join('\n');
  // A0 is 100 aliases long, so A50 is 50. B0 adds 50 to them and C0 adds 51.
  const types = `${chain('A', 100, 'bigint')}\n${chain('B', 50, 'A50')}\n${chain('C', 51, 'A50')}`;
  // The kept count of A50 comes from the walk that started at A0, or from one that started at A50.
  for (const first of ['A0', 'A50']) {
    const source = `${types}\nexport function f(x: ${first}, y: B0, z: C0): bigint { return x; }`;
    const found = await rejected(source, 'UNSUPPORTED_TYPE');
    assert.deepEqual(found.rejections.map((r) => source.slice(r.range!.start, r.range!.end)), ['C0'], first);
  }
});

test('at most 100 rejections are listed, and a last one counts the others', LIMIT, async () => {
  // Each unary plus is one rejection of the syntax check.
  const source = (count: number) => fn(`${'x = +x; '.repeat(count)}return x;`);
  assert.equal((await rejected(source(100), 'UNSUPPORTED_SYNTAX')).rejections.length, 100);
  for (const count of [101, 20_000]) {
    const text = source(count);
    const { rejections } = await rejected(text, 'UNSUPPORTED_SYNTAX');
    assert.equal(rejections.length, 101);
    assert.match(rejections[100]!.message, new RegExp(`${count - 100} more`));
    assert.deepEqual(rejections[100]!.range, { start: text.indexOf('export'), end: text.lastIndexOf('}') + 1 });
    assert.equal(rejections[99]!.range!.start, text.indexOf('+x') + 99 * 'x = +x; '.length);
  }
});

test('the first check still gives the reason when its rejection comes late in the source', LIMIT, async () => {
  const found = await rejected(fn(`${'x = true; '.repeat(300)}return +x;`), 'UNSUPPORTED_SYNTAX');
  assert.equal(found.rejections.length, 101);
  assert.equal(found.rejections[0]!.reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.equal(found.rejections[100]!.reasonCode, 'UNSUPPORTED_SYNTAX');
});

const MAX_FUNCTION = 262_144;
// A function of exactly this many UTF-16 units from `export` to the closing brace.
function sized(units: number): string {
  const [head, tail] = ['export function f(x: bigint): bigint { /*', '*/ return x; }'];
  return `// before\n${head}${'c'.repeat(units - head.length - tail.length)}${tail}\n// after\n`;
}

test('a function has at most 262,144 UTF-16 units, and a longer one is not read', LIMIT, async () => {
  await accepted(sized(MAX_FUNCTION));
  let reads = 0;
  const wrap = (fn: FunctionDeclaration) => new Proxy(fn, {
    get(target, property) {
      if (property === 'end') return target.end;
      if (property === 'getStart') return target.getStart.bind(target);
      reads++;
      return Reflect.get(target, property, target);
    },
  });
  const source = sized(MAX_FUNCTION + 1);
  const found = await check(source, { effects: [], invariants: [{}] }, { wrap });
  assert.equal(found.reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.equal(found.rejections.length, 1);
  assert.deepEqual(found.rejections[0]!.range, { start: source.indexOf('export'), end: source.lastIndexOf('}') + 1 });
  assert.equal(reads, 0);
});

test('a block, or an if with two returning branches, returns', LIMIT, async () => {
  await accepted(fn('{ { return x; } }'));
  await accepted(fn('if (x > y) { { return x; } } else if (x < y) { return y; } else return x; x = y;'));
});

test('type errors that the file hides', LIMIT, async () => {
  for (const comment of ['// @ts-ignore', '/* @ts-expect-error */', '// @ts-nocheck', '// @TS-NOCHECK']) {
    // The directive check comes before the syntax check.
    const found = await rejected(`${comment}\n${fn('var a = x; return a;')}`, 'UNSUPPORTED_SYNTAX');
    assert.match(found.rejections[0]!.message, /@ts-/i, comment);
  }
});

test('invariants are not supported', LIMIT, async () => {
  const found = await check(fn('return x;'), { effects: [], invariants: [{}] });
  assert.equal(found.reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.deepEqual(found.rejections.map((r) => r.range), [null]);
});

const RECORD_FORMS: Record<string, [body: string, rules: string[], result?: string]> = {
  'a read': ['return a.value;', ['read-field', 'return']],
  'an escaped name of a field': ['return a.v\\u0061lue;', ['read-field', 'return']],
  'a read behind parentheses': ['return ((a)).value;', ['read-field', 'return']],
  'a write': ['a.value = 1n; return 0n;', ['literal-bigint', 'return', 'write-field']],
  identity: ['return a === b && a !== b;', ['and', 'equal-record', 'not-equal-record', 'return'], 'boolean'],
  'a second name': ['const c = a; let d = c; d = b; d.open = true; return c.value;',
    ['assign', 'declare', 'literal-boolean', 'read-field', 'return', 'write-field']],
  'a choice of records': ['const c = a.open ? a : b; return c.value;', ['conditional-record', 'declare', 'read-field', 'return']],
  'a literal': ['const c = { value: a.value, open: true }; return c.value;', ['allocate-record', 'declare', 'literal-boolean', 'read-field', 'return']],
  'a literal in parentheses': ['const c: Cell = ({ value: 1n, open: false }); return c.value;', ['allocate-record', 'declare', 'literal-bigint', 'literal-boolean', 'read-field', 'return']],
  'an assigned literal': ['let c = a; c = { value: 1n, open: true }; return c.value;', ['allocate-record', 'assign', 'declare', 'literal-bigint', 'literal-boolean', 'read-field', 'return']],
  'a shorthand': ['const value = 1n; const c = { value }; return c.value;', ['allocate-record', 'declare', 'literal-bigint', 'read-field', 'return']],
};
for (const [name, [body, rules, result]] of Object.entries(RECORD_FORMS)) {
  test(`accepted record form: ${name}`, LIMIT, async () => {
    const found = await accepted(cell(body, result));
    assert.deepEqual(found.rules, rules);
  });
}

// The expected text is that of the span.
const RECORD_REFUSALS: Record<string, [body: string, reasonCode: string, span: string, result?: string]> = {
  'element access': ['return a["value"];', 'UNSUPPORTED_SYNTAX', 'a["value"]'],
  'optional chain': ['return a?.value;', 'UNSUPPORTED_SYNTAX', '?.'],
  'non-null assertion': ['return a!.value;', 'UNSUPPORTED_SYNTAX', 'a!.value'],
  as: ['return (a as Cell).value;', 'UNSUPPORTED_SYNTAX', '(a as Cell).value'],
  satisfies: ['const c = a satisfies Cell; return 0n;', 'UNSUPPORTED_SYNTAX', 'a satisfies Cell'],
  'type assertion': ['const c = <Cell>a; return 0n;', 'UNSUPPORTED_SYNTAX', '<Cell>a'],
  destructuring: ['const { value } = a; return value;', 'UNSUPPORTED_SYNTAX', '{ value }'],
  delete: ['return delete a.value;', 'UNSUPPORTED_SYNTAX', 'delete a.value', 'boolean'],
  in: ["return 'value' in a;", 'UNSUPPORTED_SYNTAX', "'value' in a", 'boolean'],
  new: ['const c = new Cell(); return 0n;', 'UNSUPPORTED_SYNTAX', 'new Cell()'],
  compound: ['a.value += 1n; return 0n;', 'UNSUPPORTED_SYNTAX', 'a.value += 1n;'],
  increment: ['a.value++; return 0n;', 'UNSUPPORTED_SYNTAX', 'a.value++;'],
  'chained write': ['a.value = b.value = 1n; return 0n;', 'UNSUPPORTED_SYNTAX', 'b.value = 1n'],
  'optional write': ['a?.value = 1n; return 0n;', 'UNSUPPORTED_SYNTAX', '?.'],
  'field of a choice': ['return (a.open ? a : b).value;', 'UNSUPPORTED_SYNTAX', '(a.open ? a : b).value'],
  'field of a literal': ['return { value: 1n }.value;', 'UNSUPPORTED_SYNTAX', '{ value: 1n }.value'],
  'field of a field': ['return a.value.value;', 'UNSUPPORTED_SYNTAX', 'a.value.value'],
  spread: ['const c = { ...a }; return 0n;', 'UNSUPPORTED_SYNTAX', '...a'],
  method: ['const c = { value() { return 1n; } }; return 0n;', 'UNSUPPORTED_SYNTAX', 'value() { return 1n; }'],
  getter: ['const c = { get value() { return 1n; } }; return 0n;', 'UNSUPPORTED_SYNTAX', 'get value() { return 1n; }'],
  setter: ['const c = { set value(v: bigint) {} }; return 0n;', 'UNSUPPORTED_SYNTAX', 'set value(v: bigint) {}'],
  'computed name': ['const c = { ["value"]: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '["value"]: 1n'],
  'quoted name': ['const c = { "value": 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '"value": 1n'],
  'numeric name': ['const c = { 1: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '1: 1n'],
  'the same name twice': ['const c = { value: 1n, value: 2n }; return 0n;', 'UNSUPPORTED_SYNTAX', 'value: 2n'],
  'the same name twice, one escaped': ['const c = { value: 1n, v\\u0061lue: 2n }; return 0n;', 'UNSUPPORTED_SYNTAX', 'v\\u0061lue: 2n'],
  'a literal field __proto__': ['const c = { __proto__: a, value: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '__proto__: a'],
  'quoted __proto__': ['const c = { "__proto__": a, value: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '"__proto__": a'],
  'shorthand __proto__': ['const __proto__ = 1n; const c = { __proto__ }; return 0n;', 'UNSUPPORTED_SYNTAX', '__proto__'],
  'computed __proto__': ['const c = { ["__proto__"]: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '["__proto__"]: 1n'],
  'literal in a comparison': ['return a === { value: 1n, open: true };', 'UNSUPPORTED_SYNTAX', '{ value: 1n, open: true }', 'boolean'],
  'literal in a choice': ['const c = a.open ? { value: 1n } : b; return 0n;', 'UNSUPPORTED_SYNTAX', '{ value: 1n }'],
  'literal in a write': ['a.value = { value: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '{ value: 1n }'],
  'literal in a literal': ['const c = { value: { value: 1n } }; return 0n;', 'UNSUPPORTED_SYNTAX', '{ value: 1n }'],
  'empty literal': ['const c = {}; return 0n;', 'UNSUPPORTED_TYPE', '{}'],
  'a record in a literal': ['const c = { value: a }; return 0n;', 'UNSUPPORTED_TYPE', 'a'],
  'a record as a condition': ['if (a) {} return 0n;', 'UNSUPPORTED_TYPE', 'a'],
  'a record as an operand': ['return a.value + b;', 'UNSUPPORTED_TYPE', 'a.value + b'],
  'a record under not': ['return !a;', 'UNSUPPORTED_TYPE', '!a', 'boolean'],
  'a record compared with a value': ['return a === 1n;', 'UNSUPPORTED_TYPE', 'a === 1n', 'boolean'],
  'a returned record': ['return a;', 'UNSUPPORTED_TYPE', 'a'],
  'a written value of another type': ['a.value = true; return 0n;', 'UNSUPPORTED_TYPE', 'true'],
  'a literal value of another type': ['const c: Cell = { value: true, open: true }; return 0n;', 'UNSUPPORTED_TYPE', 'true'],
  'a literal field that the type lacks': ['let c = a; c = { value: 1n, open: true, more: 2n }; return 0n;', 'UNSUPPORTED_TYPE', '2n'],
  'a record for a value': ['let n = 1n; n = a; return n;', 'UNSUPPORTED_TYPE', 'a'],
  'a value for a record': ['let c = a; c = 1n; return 0n;', 'UNSUPPORTED_TYPE', '1n'],
  'a field of a value': ['const n = 1n; return n.value;', 'UNSUPPORTED_TYPE', 'value'],
  'a.constructor': ['const c = a.constructor; return 0n;', 'UNSUPPORTED_TYPE', 'constructor'],
};
for (const [name, [body, reasonCode, span, result]] of Object.entries(RECORD_REFUSALS)) {
  test(`refused record form: ${name}`, LIMIT, async () => {
    const source = cell(body, result);
    const found = await rejected(source, reasonCode);
    const { start, end } = found.rejections[0]!.range!;
    assert.equal(source.slice(start, end), span);
  });
}

// What the user has to write instead is in the message.
test('a refused compound write or a misplaced literal says what is supported', LIMIT, async () => {
  const statement = 'the only supported expression statements assign with = to a variable or a field';
  const literal = 'an object literal may only be the whole value of a variable or of an assignment to a variable';
  for (const [body, message] of [
    ['a.value += 1n; return 0n;', statement], ['a.value++; return 0n;', statement],
    ['return { value: 1n };', literal], ['a.value = { value: 1n }; return 0n;', literal],
  ] as const) {
    const found = await rejected(cell(body), 'UNSUPPORTED_SYNTAX');
    assert.equal(found.rejections[0]!.message, message, body);
  }
});

test('a write to a const record is a write, not an assignment of the const', LIMIT, async () => {
  await accepted(cell('const c = a; c.value = 1n; return 0n;'));
});

test('a shorthand reads the variable where a variable and a field have one name', LIMIT, async () => {
  const found = await accepted(cell('const value = true; if (value) { const value = a.value; const c = { value }; return c.value; } return 0n;'));
  assert.deepEqual(found.fields, [{ name: 'value', type: 'bigint' }]);
});

test('two record types of a target that disagree about a modeled field are refused at the second', LIMIT, async () => {
  for (const [second, body] of [
    ['{ value: number }', 'return a.value;'], ['{ value?: bigint }', 'return a.value;'], ['{ value: string }', 'return a.value;'],
    ['{ x: bigint; value(): bigint }', 'return a.value;'],
  ] as const) {
    const source = `export function f(a: { value: bigint }, b: ${second}): bigint { ${body} }`;
    const found = await rejected(source, 'UNSUPPORTED_TYPE');
    assert.equal(found.rejections.length, 1, second);
    const { start, end } = found.rejections[0]!.range!;
    assert.equal(source.slice(start, end), second);
  }
  // The field is not used, so the types may differ.
  await accepted('export function f(a: { value: bigint; x: bigint }, b: { value: number; x: bigint }): bigint { return a.x + b.x; }');
  // A literal without a written type, at its value.
  const source = cell('const c = { value: true }; return a.value;');
  const found = await rejected(source, 'UNSUPPORTED_TYPE');
  assert.equal(source.slice(found.rejections[0]!.range!.start, found.rejections[0]!.range!.end), '{ value: true }');
});

test('a literal field that its written type does not declare as a plain value is refused once', LIMIT, async () => {
  const local = (type: string, literal: string, result = 'return c.w;') =>
    `export function f(): bigint { const c: ${type} = ${literal}; ${result} }`;
  for (const source of [
    local('{ v: 1n }', '{ v: 1n }', 'return 2n;'),
    local('{ v?: bigint; w: bigint }', '{ v: 1n, w: 2n }'),
    local('{ v: bigint | boolean; w: bigint }', '{ v: 1n, w: 2n }'),
    'export function f(a: { v: true; w: bigint }): bigint { a = { v: true, w: 2n }; return a.w; }',
    // Another record type has the field as a value: still one rejection.
    'export function f(b: { v: bigint }): bigint { const c: { v: 1n } = { v: 1n }; return b.v; }',
  ]) {
    const found = await rejected(source, 'UNSUPPORTED_TYPE');
    assert.equal(found.rejections.length, 1, source);
    const { start, end } = found.rejections[0]!.range!;
    assert.equal(source.slice(start, end), /v: (1n|true)(?=,| \};)/.exec(source.slice(source.indexOf('= {')))![1], source);
  }
});

test('the two sides of ? : need the same record type', LIMIT, async () => {
  const two = (b: string, body = 'const c = p ? a : b; return 0n;') =>
    `type A = { value: bigint; name: string }; export function f(a: A, b: ${b}, p: boolean): bigint { ${body} }`;
  await accepted(two('A'));
  await accepted(two('{ name: string; value: bigint }'));
  await accepted(two('{ readonly value: bigint; name: string }'));
  for (const other of ['{ value: bigint }', '{ value: number; name: string }', '{ value: bigint; name: boolean }',
    '{ value: bigint; name: string; more: string }']) {
    const source = two(other);
    const found = await rejected(source, 'UNSUPPORTED_TYPE');
    assert.equal(source.slice(found.rejections[0]!.range!.start, found.rejections[0]!.range!.end), 'p ? a : b', other);
  }
});

test('a field read and a literal each count as one level of nesting', LIMIT, async () => {
  const nested = (levels: number, inner: string) => cell(`return ${'-'.repeat(1)}${'(-'.repeat(levels - 1)}${inner}${')'.repeat(levels - 1)};`);
  await accepted(nested(199, 'a.value'));
  await rejected(nested(200, 'a.value'), 'UNSUPPORTED_SYNTAX');
  const literal = (levels: number) => cell(`const c = { value: ${'(-'.repeat(levels)}1n${')'.repeat(levels)} }; return 0n;`);
  await accepted(literal(199));
  await rejected(literal(200), 'UNSUPPORTED_SYNTAX');
});

test('200 nested levels are accepted and 201 are not', LIMIT, async () => {
  const negated = (levels: number) => fn(`return ${'- '.repeat(levels)}x;`);
  const blocks = (levels: number) => fn(`${'{'.repeat(levels)} return x; ${'}'.repeat(levels)}`);
  const elseIfs = (levels: number) => fn(`${'if (true) return x; else '.repeat(levels)}return y;`);
  const mixed = (levels: number) => fn(`if (true) { return ${'- '.repeat(levels - 1)}x; } return y;`);
  for (const source of [negated, blocks, elseIfs, mixed]) {
    await accepted(source(200));
    const found = await rejected(source(201), 'UNSUPPORTED_SYNTAX');
    assert.equal(found.rejections.length, 1);
  }
  // Parentheses do not count, and a long text of them is no problem.
  await accepted(fn(`return ${'('.repeat(2000)}x${')'.repeat(2000)};`));
  await rejected(negated(5000), 'UNSUPPORTED_SYNTAX');
  // No check may recurse over the whole depth of a long function.
  const chained = await rejected(elseIfs(10_000), 'UNSUPPORTED_SYNTAX');
  assert.match(chained.rejections[0]!.message, /nested/);
});

const NUMBERS: Record<string, string> = {
  arithmetic: num('return -(x + y - x * y / x);'),
  comparisons: num('return x < y === x <= y && x > y !== x >= y || x === y || x !== 0;', 'boolean'),
  conditional: num('return x < 0 ? -x : x;'),
  literals: num('const a = 1_000, b = 0x1F, c = 0o7, d = 0b1, e = .5, g = 5., h = 1e400, i: number = -0; return a + b + c + d + e + g + h + i;'),
  statements: num('let r = x; { let r = 5; r = r + 1; } x = 7; if (r === x) { return r; } return y;'),
  'all three types': 'export function f(n: bigint, p: boolean, r: number): number { if (p && n > 0n) { return r * 0.5; } return r + 1; }',
  alias: 'type Price = number;\nexport function f(x: Price): Price { const y: Price = x; return y; }',
  'parameters named NaN and Infinity': 'export function f(NaN: number, Infinity: number): number { return NaN + Infinity; }',
};

for (const [name, source] of Object.entries(NUMBERS)) {
  test(`accepted number: ${name}`, LIMIT, async () => { await accepted(source); });
}

test('gives the number rules and types', LIMIT, async () => {
  const found = await accepted('export function abs(x: number): number { return x < 0 ? -x : x; }');
  assert.deepEqual(found.rules, ['conditional-number', 'less-number', 'literal-number', 'negate-number', 'return']);
  assert.deepEqual(found.parameters, [{ name: 'x', type: 'number' }]);
  assert.equal(found.returnType, 'number');
});

// Everything under "Still refused" of the M2 design.
const REFUSED: [string, 'UNSUPPORTED_SYNTAX' | 'UNSUPPORTED_TYPE', string][] = [
  ...['x % y', 'x + 1n', 'x - 1n', 'x * true', 'x / 1n', 'x === 1n', 'x !== false', 'x < true', '1n < x', 'x ? 1 : 2']
    .map((e): [string, 'UNSUPPORTED_TYPE', string] => [e, 'UNSUPPORTED_TYPE', num(`const a = ${e}; return x;`)]),
  ...['!x', 'x && y', 'x || y']
    .map((e): [string, 'UNSUPPORTED_TYPE', string] => [e, 'UNSUPPORTED_TYPE', num(`const a = ${e}; return x;`)]),
  ['a number condition', 'UNSUPPORTED_TYPE', num('if (x) { return x; } return y;')],
  ...['x ** y', '+x', '++x', '--x', 'x++', 'x--', 'x == y', 'x != y', 'x & y', 'x | y', 'x ^ y', '~x', 'x << y', 'x >> y', 'x >>> y',
    'Object.is(x, y)', 'Number.isNaN(x)', 'Number.MAX_VALUE', 'Math.abs(x)', 'parseFloat("1")', 'NaN', 'Infinity']
    .map((e): [string, 'UNSUPPORTED_SYNTAX', string] => [e, 'UNSUPPORTED_SYNTAX', num(`const a = ${e}; return x;`)]),
  ...['+=', '-=', '*=', '/=', '%=', '**=']
    .map((o): [string, 'UNSUPPORTED_SYNTAX', string] => [o, 'UNSUPPORTED_SYNTAX', num(`x ${o} y; return x;`)]),
  ['a literal type', 'UNSUPPORTED_TYPE', 'export function f(x: 0 | 1): number { return x; }'],
  ['a union', 'UNSUPPORTED_TYPE', 'export function f(x: number | bigint): number { return 0; }'],
  ['an optional parameter', 'UNSUPPORTED_TYPE', 'export function f(x?: number): number { return 0; }'],
  ['a long literal', 'UNSUPPORTED_SYNTAX', num(`return ${'1'.padEnd(10_001, '0')};`)],
];

for (const [name, reasonCode, source] of REFUSED) {
  test(`refused number form: ${name}`, LIMIT, async () => { await rejected(source, reasonCode); });
}

test('a mix gives the ID of the first rule with the syntax and the number of operands', LIMIT, async () => {
  for (const [body, message] of [['return x < 5n;', 'less does not accept number and bigint'],
    ['return 5n - x < 1;', 'subtract does not accept bigint and number']] as const) {
    const found = await rejected(num(body, 'boolean'), 'UNSUPPORTED_TYPE');
    assert.deepEqual(found.rejections.map((r) => r.message), [message]);
  }
});

test('a separated literal that is Infinity is refused only where the compiler would print its name', LIMIT, async () => {
  const source = num('return 1_0e400;');
  assert.equal((await check(source, undefined, { printsSeparatedLiterals: true })).reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.equal((await check(source)).reasonCode, null);
});

// The compiler would crash on the alias's file, so its declaration is never asked for.
test('an alias from a file that starts with a long literal is refused at its use', LIMIT, async () => {
  const source = "import type { T } from './b';\nexport function f(x: T): number { return 0; }";
  const found = await check(source, undefined, { files: { 'b.ts': 'const MAX=1e18;\nexport type T = number;\n' } });
  assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE');
  assert.deepEqual(found.rejections.map((r) => source.slice(r.range!.start, r.range!.end)), ['T']);
  // The type is an alias of number, so the message names the real cause and the alias's file.
  const cause = 'the compiler crashes on a long number at the start of ./b.ts, which declares the type; put a comment in front of the number';
  assert.deepEqual(found.rejections.map((r) => r.message), [cause]);
  // Each use has the message, also through an alias that is not in that file.
  const passed = "import type { T } from './b';\ntype U = T;\nexport function f(x: U, y: T): number { return 0; }";
  const twice = await check(passed, undefined, { files: { 'b.ts': 'const MAX=1e18;\nexport type T = number;\n' } });
  assert.deepEqual(twice.rejections.map((r) => r.message), [cause, cause]);
  const commented = await check(source, undefined, { files: { 'b.ts': '// the limit\nconst MAX=1e18;\nexport type T = number;\n' } });
  assert.equal(commented.reasonCode, null);
});
