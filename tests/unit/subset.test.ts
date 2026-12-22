import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { API } from 'typescript/async';
import { SyntaxKind, type FunctionDeclaration } from 'typescript/ast';
import { checkFunction } from '../../src/frontend/subset.ts';
import { loadSchema, parseJson } from '../../src/json.ts';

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
];
const STATEMENT_RULES = ['declare', 'assign', 'block', 'if', 'return'];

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

// Type errors are left in: project.ts stops on them, and the check must not rely on that.
async function check(
  source: string,
  contract: { effects: unknown[]; invariants: unknown[] } = { effects: [], invariants: [] },
  { files = {}, wrap = (fn: FunctionDeclaration) => fn, refusedPaths = [], asked = [] }: {
    files?: Record<string, string>; wrap?: (fn: FunctionDeclaration) => FunctionDeclaration;
    refusedPaths?: string[]; asked?: string[];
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
    const found = await checkFunction(file, wrap(fn), spy, contract, refusedPaths);
    assert.deepEqual(asked.filter((name) => name !== 'getSymbolAtLocation' && name !== 'getAliasedSymbol'), [], source.slice(0, 200));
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
  'property access': fn('return x.y;'),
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
  number: fn('return 1;'),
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
};
const TYPE_NEIGHBORS = ['not', 'and', 'or', 'conditional'];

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
    ['var a = 1n;', 'while (true) {}', '+x', '1']);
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
  'number parameter': 'function f(x: number): bigint { return 0n; }',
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
  const source = 'function f(x: number): bigint { return z + +1n; }';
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

// A path that the compiler was not let read may have made it take another file for an alias's name.
test('an alias is refused when any path was refused, and a keyword is not', LIMIT, async () => {
  const refusedPaths = ['/shared/t.ts'];
  const imported = { 'b.ts': 'export type T = bigint;' };
  for (const [source, files] of [
    [`type T = bigint;\n${uses('T')}`, {}],
    [`type T = bigint;\n${uses('(T)')}`, {}],
    [`import type { T } from './b';\n${uses('T')}`, imported],
    [`type T = bigint;\nexport function f(x: bigint): bigint { const y: T = x; return y; }`, {}],
    [`type T = bigint;\nexport function f(x: bigint): T { return x; }`, {}],
  ] as const) {
    assert.deepEqual((await check(source, undefined, { files })).rejections, [], source);
    const found = await check(source, undefined, { files, refusedPaths });
    assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE', source);
    assert.ok(found.rejections.every((r) => r.message.includes('/shared/t.ts')), source);
  }
  for (const type of ['bigint', '((boolean))']) {
    assert.deepEqual((await check(uses(type), undefined, { refusedPaths })).rejections, [], type);
  }
});

test('the message names the first refused paths and counts the others', LIMIT, async () => {
  const refusedPaths = Array.from({ length: 1000 }, (_, i) => `/outside/${i}.ts`);
  const source = 'type T = bigint;\nexport function f(x: T): bigint { return x; }';
  const { rejections } = await check(source, undefined, { refusedPaths });
  assert.equal(rejections.length, 1);
  assert.match(rejections[0]!.message, /\/outside\/0\.ts, \/outside\/1\.ts, \/outside\/2\.ts and 997 more$/);
});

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
  const found = await check(source, { effects: [{}], invariants: [] }, { wrap });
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

test('effects and invariants are not supported', LIMIT, async () => {
  const source = fn('return x;');
  for (const contract of [{ effects: [{}], invariants: [] }, { effects: [], invariants: [{}] }]) {
    const found = await check(source, contract);
    assert.equal(found.reasonCode, 'UNSUPPORTED_SYNTAX');
    assert.deepEqual(found.rejections.map((r) => r.range), [null]);
  }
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
