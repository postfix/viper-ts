// The exact built-ins of number (doc/viper-ts-builtins-design.md).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { clauseEnvironment, evaluate } from '../../src/evaluate.ts';
import type { Expression } from '../../src/lower/ir.ts';
import { rules } from '../../src/lower/lower.ts';
import { lower } from './fixtures/lowered.ts';
import { undefinedNames } from './helpers/defined.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { at, checked, project } from './helpers/loops.ts';
import { check, NONE } from './helpers/project.ts';
import { DIRECT } from '../../src/confine.ts';
import { checkClauses, parseClauses } from '../../src/frontend/contracts.ts';

const LIMIT = { timeout: 600_000 };
const found = async (t: Parameters<typeof checked>[0], source: string) => {
  const { rejections, rules } = await checked(t, source, { f: NONE }, {}, { constants: true });
  return { rejections: rejections.map((one) => one.message), rules };
};
// The values of the number literals of a lowered function.
function literalsOf(fn: unknown): number[] {
  const found: number[] = [];
  const todo: unknown[] = [fn];
  while (todo.length > 0) {
    const value = todo.pop() as Record<string, unknown> | null;
    if (typeof value !== 'object' || value === null) continue;
    if (value['kind'] === 'literal' && typeof value['value'] === 'number') found.push(value['value']);
    todo.push(...Object.values(value));
  }
  return found;
}
const f = (body: string, parameters = 'x: number') => `export function f(${parameters}): number { return ${body}; }`;

const GLOBALS: Record<string, [string, string]> = { NaN: ['NaN', 'global-nan'], Infinity: ['Infinity', 'global-infinity'], '-Infinity': ['-Infinity', 'global-infinity'] };
for (const [name, [value, rule]] of Object.entries(GLOBALS)) {
  test(`the global is read: ${name}`, LIMIT, async (t) => {
    const got = await found(t, f(value));
    assert.deepEqual(got.rejections, []);
    assert.ok(got.rules.includes(rule) && got.rules.includes('literal-number'), got.rules.join());
  });
}

test('NaN and Infinity are lowered as number literals, in a body and in a clause', async () => {
  const [fn] = await lower(f('x < 0 ? NaN : Infinity'), [{ symbol: 'f', requires: ['x !== Infinity'], ensures: ['result !== result || result === Infinity'] }]);
  const literals: unknown[] = [];
  JSON.stringify(fn, (_, v) => {
    if (v?.kind === 'literal') literals.push(Object.is(v.value, NaN) ? 'NaN' : v.value === Infinity ? 'Infinity' : v.value);
    return typeof v === 'bigint' ? `${v}` : v;
  });
  assert.ok(literals.includes('NaN') && literals.filter((v) => v === 'Infinity').length === 3, literals.join());
});

const SHADOWED: Record<string, string> = {
  'a constant of the file': `const NaN = 1;\n${f('NaN')}`,
  'declare global': `export {};\ndeclare global { var NaN: number; }\n${f('NaN')}`,
};
for (const [name, source] of Object.entries(SHADOWED)) {
  test(`a shadowed NaN is not the global one: ${name}`, LIMIT, async (t) => {
    assert.ok(!(await found(t, source)).rules.includes('global-nan'));
  });
}

test('a parameter named Infinity is the parameter', LIMIT, async (t) => {
  const got = await found(t, f('Infinity', 'Infinity: number'));
  assert.deepEqual(got.rejections, []);
  assert.ok(!got.rules.includes('global-infinity'), got.rules.join());
});

const PREDICATES: Record<string, string> = {
  isNaN: 'number-is-nan', isFinite: 'number-is-finite', isInteger: 'number-is-integer', isSafeInteger: 'number-is-safe-integer',
};
const g = (body: string, parameters = 'x: number') => `export function f(${parameters}): boolean { return ${body}; }`;

for (const [name, rule] of Object.entries(PREDICATES)) {
  for (const parameters of ['x: number', 'x: number | undefined']) {
    test(`Number.${name} is read on ${parameters}, without a narrowing`, LIMIT, async (t) => {
      const got = await found(t, g(`Number.${name}(x)`, parameters));
      assert.deepEqual(got.rejections, []);
      assert.ok(got.rules.includes(rule) && !got.rules.includes('narrow'), got.rules.join());
    });
  }
}

test('Number.MAX_SAFE_INTEGER is read', LIMIT, async (t) => {
  const got = await found(t, f('Number.MAX_SAFE_INTEGER'));
  assert.deepEqual(got.rejections, []);
  assert.ok(got.rules.includes('number-max-safe-integer'), got.rules.join());
});

const REFUSED: Record<string, [string, RegExp]> = {
  'two arguments': [g('Number.isNaN(x, x)'), /only with 1 argument|Expected 1 argument/],
  'a predicate as a value': [`export function f(x: number): boolean { const p = Number.isNaN; return p(x); }`, /./],
  'a string key': [g('Number["isNaN"](x)'), /./],
  '?.': [g('Number?.isNaN(x)'), /./],
  'a bigint argument': [g('Number.isNaN(x)', 'x: bigint'), /number-is-nan does not accept bigint/],
  'another member': [f('Number.EPSILON'), /./],
  'an augmented member': [`export {};\ndeclare global { interface NumberConstructor { isNaN(n: number): boolean } }\n${g('Number.isNaN(x)')}`, /./],
  'a declared Number': [`export {};\ndeclare global { var Number: NumberConstructor; }\n${g('Number.isNaN(x)')}`, /./],
  'a parameter named Number': [g('Number.isNaN(1)', 'Number: { isNaN: number }'), /./],
};
for (const [name, [source, message]] of Object.entries(REFUSED)) {
  test(`refused: ${name}`, LIMIT, async (t) => {
    const got = await checked(t, source, { f: NONE }, {}, { constants: true }).catch(() => undefined);
    if (!got) return;
    assert.ok(got.rejections.some((one) => message.test(one.message)), JSON.stringify(got.rejections));
    assert.ok(!got.rules.some((rule) => rule.startsWith('number-is')), got.rules.join());
  });
}

const SAME: Record<string, [type: string, rule: string]> = {
  numbers: ['number', 'object-is-number'], bigints: ['bigint', 'object-is-bigint'], booleans: ['boolean', 'object-is-boolean'],
  strings: ['string', 'object-is-string'], 'tagged numbers': ['number | undefined', 'object-is-tagged'],
};
for (const [name, [type, rule]] of Object.entries(SAME)) {
  test(`Object.is is read on ${name}`, LIMIT, async (t) => {
    const got = await found(t, g('Object.is(x, y)', `x: ${type}, y: ${type}`));
    assert.deepEqual(got.rejections, []);
    assert.ok(got.rules.includes(rule) && !got.rules.includes('narrow'), got.rules.join());
  });
}

const NOT_SAME: Record<string, [string, RegExp]> = {
  'two base types': [g('Object.is(x, y)', 'x: number, y: bigint'), /does not accept number and bigint/],
  'one argument': [g('Object.is(x)'), /only with 2 arguments|Expected 2 arguments/],
  'another member': [g('Object.keys(x).length === 0', 'x: number'), /./],
  'as a value': [`export function f(x: number): boolean { const p = Object.is; return p(x, x); }`, /./],
  'an augmented member': [`export {};\ndeclare global { interface ObjectConstructor { is(a: number, b: number): boolean } }\n${g('Object.is(x, x)')}`, /./],
};
for (const [name, [source, message]] of Object.entries(NOT_SAME)) {
  test(`Object.is is refused: ${name}`, LIMIT, async (t) => {
    const got = await checked(t, source, { f: NONE }, {}, { constants: true }).catch(() => undefined);
    if (!got) return;
    assert.ok(got.rejections.some((one) => message.test(one.message)), JSON.stringify(got.rejections));
    assert.ok(!got.rules.some((rule) => rule.startsWith('object-is')), got.rules.join());
  });
}

test('the built-in rules name only functions of their preludes', () => {
  const read = (file: string) => readFileSync(new URL(`../../semantics/${file}`, import.meta.url), 'utf8');
  const declared = new Set([...`${read('number.vpr')}${read('builtins.vpr')}`.matchAll(/function (js_\w+)/g)].map((found) => found[1]!));
  const named = rules.filter((rule) => rule.capability === 'scalar.builtins').flatMap((rule) => rule.viper?.match(/js_\w+/g) ?? []);
  assert.ok(named.includes('js_object_is_number'), named.join());
  assert.deepEqual(named.filter((name) => !declared.has(name)), []);
});

test('a shorthand of a global value reads the value, also after lowering', LIMIT, async (t) => {
  for (const [name, value] of [['NaN', NaN], ['Infinity', Infinity]] as const) {
    const source = `interface Cell { ${name}: number }\nexport function f(): number { const d: Cell = { ${name} }; return d.${name}; }`;
    const got = await found(t, source);
    assert.deepEqual(got.rejections, []);
    const [fn] = await lower(source, [{ symbol: 'f', ensures: ['true'] }]);
    assert.ok(literalsOf(fn).some((literal) => Object.is(literal, value)), name);
  }
  // A local of that name is read as itself.
  const own = `interface Cell { NaN: number }\nexport function f(): number { const NaN = 1; const d: Cell = { NaN }; return d.NaN; }`;
  const [fn] = await lower(own, [{ symbol: 'f', ensures: ['true'] }]);
  assert.ok(!literalsOf(fn).some((literal) => Number.isNaN(literal)));
});

test('Number.MAX_SAFE_INTEGER is lowered as its value', async () => {
  const [fn] = await lower(f('Number.MAX_SAFE_INTEGER'), [{ symbol: 'f', ensures: ['result === Number.MAX_SAFE_INTEGER'] }]);
  assert.deepEqual(literalsOf(fn), [9007199254740991, 9007199254740991]);
});

// The values at which a translation of a predicate can differ from Node.
const VALUES = [0, -0, 1, -1, 0.5, -0.5, 5e-324, -5e-324, 2 ** 31, 2 ** 32, 2 ** 53 - 1, 2 ** 53, 2 ** 53 + 2, -(2 ** 53 - 1), -(2 ** 53),
  3.4028235677973366e38, Number.MAX_VALUE, Infinity, -Infinity, NaN];

// The functions of builtins.vpr, run in Node: their bodies are conditionals that JavaScript reads as Viper does,
// and each function of its domain has here what its SMT-LIB name does. The prover has the same in tests/backend.
function prelude(): Record<string, (...args: unknown[]) => unknown> {
  const smt: Record<string, (a: number) => unknown> = {
    'fp.isNaN': (a) => Number.isNaN(a), 'fp.isInfinite': (a) => a === Infinity || a === -Infinity,
    'fp.isNegative': (a) => a < 0 || Object.is(a, -0), 'fp.abs': Math.abs, 'fp.roundToIntegral RTN': Math.floor,
  };
  const text = readFileSync(new URL('../../semantics/builtins.vpr', import.meta.url), 'utf8');
  const given: Record<string, unknown> = {
    js_num_eq: (a: number, b: number) => a === b, js_num_leq: (a: number, b: number) => a <= b, js_num: (a: number) => a,
    js_bits64: (bits: bigint) => new Float64Array(new BigUint64Array([bits]).buffer)[0],
  };
  for (const [, name, meaning] of text.matchAll(/function (js_\w+)\([^()]*\): \w+ interpretation "([^"]+)"/g)) {
    assert.ok(smt[meaning!], meaning);
    given[name!] = smt[meaning!];
  }
  const defined = [...text.matchAll(/^function (js_\w+)\(([^()]*)\): \w+\n\{\n([^\n]+)\n\}$/gm)];
  const source = defined.map(([, name, parameters, body]) =>
    `function ${name}(${parameters!.replace(/:\s*\w+/g, '')}) { return ${body!.replace(/js_bits64\((\d+)\)/g, 'js_bits64($1n)')}; }`);
  const names = defined.map((one) => one[1]!);
  return new Function(...Object.keys(given), `${source.join('\n')}\nreturn { ${names.join(', ')} };`)(...Object.values(given)) as ReturnType<typeof prelude>;
}

test('each function of builtins.vpr has the value of Node', () => {
  const found = prelude();
  const predicates: Record<string, (x: unknown) => boolean> = {
    js_number_is_nan: Number.isNaN, js_number_is_finite: Number.isFinite, js_number_is_integer: Number.isInteger,
    js_number_is_safe_integer: Number.isSafeInteger,
  };
  assert.deepEqual(Object.keys(found).sort(), [...Object.keys(predicates), ...Object.keys(predicates).map((name) => `${name}_tagged`), 'js_object_is_number'].sort());
  for (const a of VALUES) {
    for (const [name, node] of Object.entries(predicates)) {
      assert.equal(found[name]!(a), node(a), `${name}(${a})`);
      // The tag 0 is a number; with another one the value is null or undefined.
      for (const tag of [0, 1, 2]) assert.equal(found[`${name}_tagged`]!(tag, a), tag === 0 && node(a), `${name}_tagged(${tag}, ${a})`);
    }
    for (const b of VALUES) assert.equal(found['js_object_is_number']!(a, b), Object.is(a, b), `js_object_is_number(${a}, ${b})`);
  }
});

test('a clause computes the predicates and Object.is as Node does', () => {
  const span = { file: 'contracts.json', startByte: 0, endByte: 0, startUtf16: 0, endUtf16: 0 };
  const literal = (value: number): Expression => ({ kind: 'literal', type: 'number', value, span });
  const value = (expression: Expression) => evaluate(expression, clauseEnvironment([]));
  for (const a of VALUES) {
    for (const name of ['isNaN', 'isFinite', 'isInteger', 'isSafeInteger'] as const) {
      assert.equal(value({ kind: 'unary', operator: `Number.${name}`, type: 'boolean', operand: literal(a), span }), Number[name](a), `${name}(${a})`);
    }
    for (const b of VALUES) {
      assert.equal(value({ kind: 'binary', operator: 'Object.is', type: 'boolean', left: literal(a), right: literal(b), span }), Object.is(a, b), `Object.is(${a}, ${b})`);
    }
  }
});

// Design "Nothing with an obligation stands below a tag": a check inside a tagged side would stand under its tag, where
// the program cannot state it. A predicate has the same refusal; no tagged argument of this version has a check.
const PARAMETERS = 'n: bigint | undefined, x: bigint, y: bigint';
const BELOW: Record<string, string> = {
  'Object.is of a division': '!Object.is(n, x / y)',
  'Object.is of a division, the other way round': '!Object.is(x / y, n)',
};
for (const [name, clause] of Object.entries(BELOW)) {
  test(`refused below a tag: ${name}`, LIMIT, async () => {
    const source = `export function f(${PARAMETERS}): boolean { return true; }`;
    await assert.rejects(() => lower(source, [{ symbol: 'f', requires: ['y !== 0n'], ensures: [clause] }]),
      /where a value can be null or undefined/);
  });
}

test('a Number predicate with an array read refuses below a tagged conditional', LIMIT, async () => {
  const source = 'export function f(a: number[]): boolean { return true; }';
  await assert.rejects(() => lower(source, [{ symbol: 'f', effects: ['r a.[]'], requires: ['a.length > 0'],
    ensures: ['(Number.isNaN(a[0]) ? true : null) === true'] }]), /where a value can be null or undefined/);
});

// A clause is not compiled, so what a name means in it is asked for: a name of the project is not the library's.
const HIDDEN_IN_CLAUSE: Record<string, [string, string, RegExp]> = {
  'a parameter named Number': [`export interface Cell { isNaN: number }\nexport function f(Number: Cell, x: number): number { return x; }`, 'Number.isNaN(x)', /./],
  'a declared NaN': [`export {};\ndeclare global { var NaN: number; }\nexport function f(x: number): number { return x; }`, 'x === NaN', /NaN/],
  'a declared Number': [`export {};\ndeclare global { var Number: NumberConstructor; }\nexport function f(x: number): number { return x; }`, 'Number.isNaN(x)', /./],
  'an added member of Number': [`export {};\ndeclare global { interface NumberConstructor { isNaN(n: unknown): boolean } }\nexport function f(x: number): number { return x; }`, 'Number.isNaN(x)', /./],
};
for (const [name, [source, clause, message]] of Object.entries(HIDDEN_IN_CLAUSE)) {
  test(`a clause does not take for the library's: ${name}`, LIMIT, async () => {
    await assert.rejects(() => lower(source, [{ symbol: 'f', ensures: [clause] }]), message);
  });
}

test('an invariant does not take a local named Number for the library\'s', LIMIT, async (t) => {
  const loop = 'while (i < Number) { i += 1n; }';
  // The local of an inner block is none at the function itself, where the compiler is asked what `Number` means.
  const source = `export function f(x: number): number { let i = 0n; { const Number = 1n; ${loop} } return x; }`;
  const invariants = [at(source, loop, ['Number.isNaN(x)'])];
  const found = await check(await project(t, source), { f: { effects: [], invariants } }, 'f', 'src/main.ts', new Set(), { constants: true });
  assert.deepEqual(found.rejections, []);
  const full = { file: 'src/main.ts', symbol: 'f', requires: [], ensures: [], effects: [], invariants };
  const signature = { parameters: found.parameters, returnType: found.returnType!, ...(found.globals && { globals: found.globals }) };
  const { rejections, rules: used } = await checkClauses(full, signature, await parseClauses(invariants[0]!.clauses, DIRECT), found.loops);
  assert.ok(rejections.length > 0 && !used.includes('number-is-nan'), JSON.stringify(rejections));
});

// A member of the library that has no rule is named as for `Math`, however it is used.
const REFUSED_MEMBERS: Record<string, [expression: string, message: string]> = {
  'a constant': ['Number.NaN', 'Number.NaN is not supported'],
  'a call': ['Number.parseFloat("1")', 'Number.parseFloat is not supported'],
  'a member of Object': ['Object.keys({ a: 1 }).length', 'Object.keys is not supported'],
};
for (const [name, [expression, message]] of Object.entries(REFUSED_MEMBERS)) {
  test(`a member without a rule is refused by its name: ${name}`, LIMIT, async (t) => {
    const source = `export function f(x: number): unknown { return ${expression}; }`;
    const found = await check(await project(t, source), { f: { ...NONE } }, 'f', 'src/main.ts', new Set(), { constants: true });
    assert.deepEqual(found.rejections.map((one) => one.message).filter((one) => /^(Number|Object)/.test(one)), [message], JSON.stringify(found.rejections));
  });
}

// A helper can call another. The corpus has no predicate of Number on a tagged value but `isNaN`.
test('a program defines each helper that it calls, also of a tagged operand', LIMIT, async () => {
  const calls = ['isNaN', 'isFinite', 'isInteger', 'isSafeInteger'].flatMap((predicate) =>
    ['number', 'number | undefined'].map((type) => [type, `Number.${predicate}(x)`]));
  const source = calls.map(([type, call], i) => `export function f${i}(x: ${type}): boolean { return ${call}; }`).join('\n');
  for (const fn of await lower(source, calls.map((_, i) => ({ symbol: `f${i}` })))) {
    assert.deepEqual(undefinedNames(emitProgram(fn).text), [], calls[Number(fn.name.slice(1))]!.join(' '));
  }
});
