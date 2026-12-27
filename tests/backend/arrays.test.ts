// Arrays, the whole way: parser, typed form, Viper, Silicon (M6 design). Every true clause has a false twin,
// and a method whose end is to be reachable fails with `assert false` there, so no assumption is contradictory.
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lowerControl } from '../unit/fixtures/controlled.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

/** Runs the methods in one program and gives the clauses, or kinds, that Silicon rejected. */
async function rejected(
  name: string,
  programs: FunctionIr[],
  by: 'clause' | 'kind' = 'clause',
  edit?: (method: string, fn: FunctionIr) => string,
): Promise<string[]> {
  const { text, obligations } = together(programs, edit);
  const got = await run(folder, name, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', got.log.toString());
  const judged = judgeProof(obligations, got);
  assert.deepEqual(judged.unmatched, [], got.log.toString());
  return judged.obligations.flatMap((o, i) => (o.state === 'REJECTED' ? [`${obligations[i]!.member} ${by === 'kind' ? o.kind : o.clauseId ?? o.kind}`] : []));
}

const SOURCE = `
  export function length(a: number[]): number { return a.length; }
  export function lengthWrong(a: number[]): number { return a.length; }
  export function pair(t: [bigint, bigint]): number { return t.length; }
  export function pairWrong(t: [bigint, bigint]): number { return t.length; }
  export function same(a: string[], b: string[]): boolean { const c = a; return c === a && a === b; }
  export function sameWrong(a: string[], b: string[]): boolean { return a === b; }
  export function known(t: [bigint, bigint]): number { return t.length; }
  export function knownWrong(t: [bigint, bigint]): number { return t.length; }
  export function given(a: number[]): number { return a.length; }
  export function givenWrong(a: number[]): number { return a.length; }
  export function tested(a: number[]): number { if (a.length === 3) return a.length; return 3; }
  export function testedWrong(a: number[]): number { if (a.length === 3) return a.length; return 3; }
`;

test('lengths and identity of arrays: each true clause is proved, and its twin is rejected', LIMIT, async () => {
  const programs = await lower(SOURCE, [
    { symbol: 'length', ensures: ['result === a.length', 'result >= 0 && result <= 4294967295', 'a.length >= 0'] },
    { symbol: 'lengthWrong', ensures: ['result === a.length && a.length > 0'] },
    // A length that is read as a number is equal to no literal: only `.length` itself is compared on integers.
    { symbol: 'pair', ensures: ['result === t.length', 't.length === 2'] },
    { symbol: 'pairWrong', ensures: ['t.length === 3'] },
    { symbol: 'same', ensures: ['result === (a === b)'] },
    { symbol: 'sameWrong', ensures: ['result'] },
    // The source gives these lengths as constants, so the length that is returned is the number.
    { symbol: 'known', ensures: ['result === 2'] },
    { symbol: 'knownWrong', ensures: ['result === 3'] },
    { symbol: 'given', requires: ['a.length === 2'], ensures: ['result === 2'] },
    { symbol: 'givenWrong', requires: ['a.length === 2'], ensures: ['result === 3'] },
    { symbol: 'tested', ensures: ['result === 3'] },
    { symbol: 'testedWrong', ensures: ['result === 2'] },
  ]);
  assert.deepEqual(await rejected('lengths', programs),
    ['m_lengthWrong ensures[0]', 'm_pairWrong ensures[0]', 'm_sameWrong ensures[0]', 'm_knownWrong ensures[0]',
      'm_givenWrong ensures[0]', 'm_testedWrong ensures[0]']);
});

test('what an array parameter states is not contradictory', LIMIT, async () => {
  const programs = await lower(SOURCE, [{ symbol: 'length' }, { symbol: 'pair' }, { symbol: 'same' }, { symbol: 'known' },
    { symbol: 'given', requires: ['a.length === 2'] }, { symbol: 'tested' }]);
  const { text } = together(programs, (method) => method.replace(/^ {2}label l_end$/m, '  label l_end\n  assert false'));
  const got = await run(folder, 'vacuity', text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  assert.equal(got.result!.errors.length, programs.length, got.log.toString());
});

// What `a[i]` gives for an index of an array of two elements: an element, or `undefined`.
const INDEXES: Record<string, number> = { zero: 0, negativeZero: -0, one: 1, half: 0.5, minusOne: -1, nan: NaN, infinity: Infinity, length: 2 };
const given = (value: number) => (value !== value ? 'i !== i'
  : value === Infinity ? 'i > 1.7976931348623157e308' : `i === ${Object.is(value, -0) ? '-0' : value}`);

test('an element is read where Node gives one, and nowhere else', LIMIT, async () => {
  const names = Object.keys(INDEXES);
  const source = names.map((name) => `export function ${name}(a: number[], i: number): number { return a[i]!; }`).join('\n');
  const programs = await lower(source, names.map((symbol) =>
    ({ symbol, requires: ['a.length === 2', given(INDEXES[symbol]!)], effects: ['r a.[]'] })));
  const outside = names.filter((name) => [10, 11][INDEXES[name]!] === undefined);
  assert.deepEqual(outside, ['half', 'minusOne', 'nan', 'infinity', 'length']);
  assert.deepEqual(await rejected('indexes', programs), outside.map((name) => `m_${name} index_bounds`));
});

const READS = `
  export function get(a: bigint[], i: number): bigint { return a[i]!; }
  export function getAny(a: bigint[], i: number): bigint { return a[i]!; }
  export function first(a: string[]): string { return a[0]!; }
  export function firstOfAny(a: string[]): string { return a[0]!; }
  export function guarded(a: boolean[], i: number): boolean { return i < a.length && a[i]!; }
  export function guardedPast(a: boolean[], i: number): boolean { return i <= a.length && a[i]!; }
  export function through(a: number[], b: number[]): number { return b[0]!; }
  export function other(a: number[], b: number[]): number { return b[0]!; }
`;
const whole = 'Math.trunc(i) === i && i >= 0';

test('the bound and the effect of a read: each proved case has a rejected twin', LIMIT, async () => {
  const read = ['r a.[]'];
  const programs = await lower(READS, [
    { symbol: 'get', requires: [whole, 'i < a.length'], effects: read },
    { symbol: 'getAny', requires: ['i >= 0 && i < a.length'], effects: read },
    { symbol: 'first', requires: ['a.length >= 1'], effects: read },
    { symbol: 'firstOfAny', effects: read },
    { symbol: 'guarded', requires: [whole], effects: read },
    { symbol: 'guardedPast', requires: [whole], effects: read },
    { symbol: 'through', requires: ['a === b && b.length === 1'], effects: read },
    { symbol: 'other', requires: ['b.length === 1'], effects: read },
  ]);
  assert.deepEqual(await rejected('reads', programs),
    ['m_getAny index_bounds', 'm_firstOfAny index_bounds', 'm_guardedPast index_bounds', 'm_other read_effect']);
});

test('what a read assumes is not contradictory', LIMIT, async () => {
  const programs = await lower(READS, [
    { symbol: 'get', requires: [whole, 'i < a.length'], effects: ['r a.[]'] },
    { symbol: 'first', requires: ['a.length >= 1'], effects: ['r a.[]'] },
    { symbol: 'through', requires: ['a === b && b.length === 1'], effects: ['r a.[]'] },
  ]);
  const { text } = together(programs, (method) => method.replace(/^ {2}label l_end$/m, '  label l_end\n  assert false'));
  const got = await run(folder, 'reads-vacuity', text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  assert.equal(got.result!.errors.length, programs.length, got.log.toString());
});

// Every number that is no key of an array of two elements, and the three that are.
const CLAUSE_INDEXES: Record<string, string> = {
  zero: 'i === 0', negativeZero: 'i === -0', one: 'i === 1',
  half: 'i === 0.5', oneAndHalf: 'i === 1.5', minusHalf: 'i === -0.5', minusOne: 'i === -1', nan: 'i !== i',
  length: 'i === 2', last: 'i === 4294967295', past: 'i === 4294967296', huge: 'i === 9007199254740992',
  infinity: 'i > 1.7976931348623157e308', minusInfinity: 'i < -1.7976931348623157e308',
};
const KEYS = ['zero', 'negativeZero', 'one'];
const booleans = (names: string[], parameters = 'a: boolean[], i: number') =>
  names.map((name) => `export function ${name}(${parameters}): boolean { return true; }`).join('\n');

test('a clause reads an element only where Node gives one: in ensures, in old and in requires', LIMIT, async () => {
  const names = Object.keys(CLAUSE_INDEXES);
  const outside = names.filter((name) => !KEYS.includes(name));
  for (const [place, clause] of Object.entries({ ensures: 'a[i] === a[i]', old: 'old(a[i]) === old(a[i])', requires: 'a[i] === a[i]' })) {
    const programs = await lower(booleans(names), names.map((symbol) => {
      const bounds = ['a.length === 2', CLAUSE_INDEXES[symbol]!];
      return { symbol, effects: ['r a.[]'], ...(place === 'requires' ? { requires: [...bounds, clause] } : { requires: bounds, ensures: [clause] }) };
    }));
    assert.deepEqual(await rejected(`clause-indexes-${place}`, programs, 'kind'), outside.map((name) => `m_${name} contract_index`), place);
  }
});

const CLAUSES: Record<string, { requires: string[]; ensures?: string[]; refused?: boolean }> = {};
const inside = 'i >= 0 && i < a.length && Math.trunc(i) === i';
const read = 'a[i] === a[i]';
const clause = (name: string, requires: string[], ensures: string[], refused?: boolean) => {
  CLAUSES[name] = { requires, ensures, ...(refused && { refused }) };
};
// A constant index.
for (const [name, constant, refused] of [['constantZero', '-0', false], ['constantOne', '1', false], ['constantHalf', '1.5', true],
  ['constantMinus', '-1', true], ['constantLength', '2', true], ['constantLast', '4294967295', true]] as const) {
  clause(name, ['a.length === 2'], [`a[${constant}] === a[${constant}]`], refused);
}
// A negated read is no weaker.
clause('negated', ['a.length === 2', 'i === 1.5'], ['!a[i]'], true);
clause('unequal', ['a.length === 2', 'i === 1.5'], ['a[i] !== a[i]'], true);
clause('negatedRequired', ['a.length === 2', 'i === 1.5', '!a[i]'], [], true);
// A guard in the same clause, and one that does not say that the index is whole.
clause('guardOr', ['a.length === 2'], ['i !== 0 || a[i] === a[0]']);
clause('guardNot', ['a.length === 2'], [`!(${inside}) || ${read}`]);
clause('guardThen', ['a.length === 2'], [`${inside} ? ${read} : true`]);
clause('guardAnd', ['a.length === 2', inside], [`${inside} && ${read}`]);
clause('guardFraction', ['a.length === 2'], [`!(i >= 0 && i < a.length) || ${read}`], true);
clause('guardEnd', ['a.length === 2'], [`!(i >= 0 && i <= a.length && Math.trunc(i) === i) || ${read}`], true);
// The clause that bounds the index comes first.
clause('bounded', [inside, read], []);
clause('unbounded', [read, inside], [], true);
clause('notWhole', ['i >= 0 && i < a.length'], [read], true);

test('a clause that reads an element is well-defined behind what puts the index inside, and only there', LIMIT, async () => {
  const names = Object.keys(CLAUSES);
  const programs = await lower(booleans(names), names.map((symbol) => {
    const { requires, ensures = [] } = CLAUSES[symbol]!;
    return { symbol, requires, ensures, effects: ['r a.[]'] };
  }));
  assert.deepEqual(await rejected('clauses', programs, 'kind'),
    names.filter((name) => CLAUSES[name]!.refused).map((name) => `m_${name} contract_index`));
});

test('what a clause on elements assumes is not contradictory', LIMIT, async () => {
  const names = Object.keys(CLAUSES).filter((name) => !CLAUSES[name]!.refused);
  const programs = await lower(booleans(names), names.map((symbol) => ({ symbol, ...CLAUSES[symbol]!, effects: ['r a.[]'] })));
  const { text } = together(programs, (method) => method.replace(/^ {2}label l_end$/m, '  label l_end\n  assert false'));
  const got = await run(folder, 'clauses-vacuity', text);
  assert.equal(got.outcome, 'verification_failure', got.log.toString());
  assert.equal(got.result!.errors.length, programs.length, got.log.toString());
});

const VALUES = `
  export function value(a: bigint[], i: number): bigint { return a[i]!; }
  export function otherValue(a: bigint[], i: number): bigint { return a[i]!; }
`;

test('what a clause reads is the element that the body reads', LIMIT, async () => {
  const effects = ['r a.[]'];
  const programs = await lower(VALUES, [
    { symbol: 'value', requires: [inside], ensures: ['result === a[i] && a[i] === old(a[i])'], effects },
    { symbol: 'otherValue', requires: [inside], ensures: ['result !== old(a[i])'], effects },
  ]);
  assert.deepEqual(await rejected('clause-values', programs, 'kind'), ['m_otherValue postcondition']);
});

// The wrong translation: a constant that is no index gets the key 0, as in a body, and the clause reads the
// location without the function. The clause is then proved, where Node reads `undefined`.
test('a clause that read the location itself would accept the index 1.5', LIMIT, async () => {
  const [fn] = await lower(booleans(['direct']), [{ symbol: 'direct', requires: ['a.length === 2'], ensures: ['a[1.5] === a[1.5]'], effects: ['r a.[]'] }]);
  const { text } = together([fn!], (method) => method.replaceAll('js_ix_get_boolean(v0_a, -1)', 'js_slot(v0_a, 0).js_el_boolean'));
  assert.ok(!text.includes('js_ix_get_boolean(v0_a'), text);
  const got = await run(folder, 'direct-read', text);
  assert.equal(got.outcome, 'success', got.log.toString());
});

test('array rules match Node and Silicon rejects each wrong emitted translation', LIMIT, async () => {
  const source: string[] = [];
  const examples: { symbol: string; requires?: string[]; ensures?: string[]; effects?: string[] }[] = [];
  const mutations = new Map<string, (method: string) => string>();
  const pair = (name: string, declaration: string, contract: Omit<(typeof examples)[number], 'symbol'>,
    mutate: (method: string) => string) => {
    for (const symbol of [name, `${name}Wrong`]) {
      source.push(declaration.replaceAll('$name', symbol));
      examples.push({ symbol, ...contract });
    }
    mutations.set(`${name}Wrong`, mutate);
  };
  const replace = (method: string, before: string, after: string) => {
    assert.ok(method.includes(before), before);
    return method.replace(before, after);
  };
  const all = (name: string, declaration: string, contract: Omit<(typeof examples)[number], 'symbol'>,
    mutate: (method: string) => string) => pair(name, declaration, contract, mutate);

  all('same', 'export function $name(a: bigint[], b: bigint[]): boolean { return a === b; }',
    { ensures: ['result === (a === b)'] }, (method) => replace(method, 'v0_a == v1_b', 'v0_a != v1_b'));
  all('different', 'export function $name(a: bigint[], b: bigint[]): boolean { return a !== b; }',
    { ensures: ['result === (a !== b)'] }, (method) => replace(method, 'v0_a != v1_b', 'v0_a == v1_b'));
  all('lengthValue', 'export function $name(a: bigint[]): number { return a.length; }',
    { ensures: ['result === a.length'] }, (method) => {
      const before = method.match(/(^\s*\w+ := )js_of_index\(js_length\(v0_a\)\)/m);
      assert.ok(before, 'body assignment of array length');
      return method.replace(before[0], `${before[1]}js_of_index(js_length(v0_a) + 1)`);
    });
  all('branch', 'export function $name(flag: boolean, a: bigint[], b: bigint[]): bigint { const c = flag ? a : b; return c[0]!; }',
    { requires: ['a.length === 1', 'b.length === 1', 'a[0] !== b[0]'],
      ensures: ['result === (flag ? a[0] : b[0])'], effects: ['r a.[]', 'r b.[]'] },
    (method) => {
      const before = method.match(/(^\s*\w+ := )\((v\d+_flag) \? (v\d+_a) : (v\d+_b)\)/m);
      assert.ok(before, 'array-valued conditional assignment');
      return method.replace(before[0], `${before[1]}(${before[2]} ? ${before[4]} : ${before[3]})`);
    });

  source.push(
    'export function pick(a: bigint[]): bigint { return a[0]!; }',
    'export function declareAlias(a: bigint[], b: bigint[]): bigint { const c = a; return c[0]!; }',
    'export function declareAliasWrong(a: bigint[], b: bigint[]): bigint { const c = a; return c[0]!; }',
    'export function assignAlias(a: bigint[], b: bigint[]): bigint { let c = a; c = b; return pick(c); }',
    'export function assignAliasWrong(a: bigint[], b: bigint[]): bigint { let c = a; c = b; return pick(c); }',
    'export function callAliasWrong(a: bigint[], b: bigint[]): bigint { let c = a; c = b; return pick(c); }',
  );
  examples.push({ symbol: 'pick', requires: ['a.length === 1'], ensures: ['result === a[0]'], effects: ['r a.[]'] });
  const declareContract = { requires: ['a.length === 1', 'b.length === 1', 'a[0] !== b[0]'],
    ensures: ['result === a[0]'], effects: ['r a.[]', 'r b.[]'] };
  examples.push({ symbol: 'declareAlias', ...declareContract }, { symbol: 'declareAliasWrong', ...declareContract });
  const aliasContract = { requires: ['a.length === 1', 'b.length === 1', 'a[0] !== b[0]'],
    ensures: ['result === b[0]'], effects: ['r a.[]', 'r b.[]'] };
  examples.push({ symbol: 'assignAlias', ...aliasContract }, { symbol: 'assignAliasWrong', ...aliasContract },
    { symbol: 'callAliasWrong', ...aliasContract });
  mutations.set('declareAliasWrong', (method) => {
    const before = method.match(/(\bv\d+_c := )v0_a/);
    assert.ok(before, 'declared array initializer from a');
    return method.replace(before[0], `${before[1]}v1_b`);
  });
  mutations.set('assignAliasWrong', (method) => {
    const before = method.match(/(\bv\d+_c := )v1_b/);
    assert.ok(before, 'local array assignment from b');
    return method.replace(before[0], `${before[1]}v0_a`);
  });
  mutations.set('callAliasWrong', (method) => {
    const before = method.match(/(\bm\d+_pick\()(\w+)(,)/);
    assert.ok(before, 'array argument to the emitted pick callee');
    return method.replace(before[0], `${before[1]}v0_a${before[3]}`);
  });

  const types = [
    { name: 'Bigint', type: 'bigint', a: 3n, b: 7n, value: 11n, literals: ['3n', '7n'] },
    { name: 'Boolean', type: 'boolean', a: false, b: true, value: true, literals: ['false', 'true'] },
    { name: 'Number', type: 'number', a: 3, b: 7, value: 11, literals: ['3', '7'] },
    { name: 'String', type: 'string', a: 'left', b: 'right', value: 'written', literals: ['"left"', '"right"'] },
  ] as const;
  for (const { name, type, literals } of types) {
    all(`read${name}`, `export function $name(a: ${type}[]): ${type} { return a[1]!; }`,
      { requires: ['a.length === 2', 'a[0] !== a[1]', ...(type === 'number' ? ['a[1] === a[1]'] : [])],
        ensures: ['result === a[1]'], effects: ['r a.[]'] },
      (method) => {
        const before = method.match(new RegExp(`(^\\s*\\w+ := )js_slot\\(v0_a, 1\\)\\.js_el_${type}`, 'm'));
        assert.ok(before, `${type} body read assignment`);
        return method.replace(before[0], `${before[1]}js_slot(v0_a, 0).js_el_${type}`);
      });
    all(`write${name}`, `export function $name(a: ${type}[], value: ${type}): ${type} { a[0] = value; return a[0]!; }`,
      { requires: ['a.length === 2', 'a[0] !== value', ...(type === 'number' ? ['value === value'] : [])],
        ensures: ['result === value', 'a[0] === value'], effects: ['r a.[]', 'w a.[]'] },
      (method) => replace(method, `js_slot(v0_a, 0).js_el_${type} :=`, `js_slot(v0_a, 1).js_el_${type} :=`));
    const [first, second] = literals;
    const expected = type === 'string' ? '"right"' : second;
    all(`initial${name}`, `export function $name(): ${type} { const c: ${type}[] = [${first}, ${second}]; return c[1]!; }`,
      { ensures: [`result === ${expected}`] },
      (method) => {
        const before = method.match(new RegExp(`js_slot\\((\\w+), 1\\)\\.js_el_${type} :=`));
        assert.ok(before, `${type} initial element assignment`);
        return method.replace(before[0], `js_slot(${before[1]}, 0).js_el_${type} :=`);
      });
  }
  all('allocate', 'export function $name(): boolean { const a = [3n]; const b = [7n]; return a === b; }',
    { ensures: ['result === false'] }, (method) => {
      const allocations = [...method.matchAll(/^\s*(t\d+) := new\(\)$/gm)];
      assert.equal(allocations.length, 2, 'two emitted fresh array allocations');
      const first = method.match(new RegExp(`^\\s*(v\\d+_a) := ${allocations[0]![1]}$`, 'm'));
      const second = method.match(new RegExp(`^\\s*(v\\d+_b) := ${allocations[1]![1]}$`, 'm'));
      assert.ok(first && second, 'local references assigned from both allocated arrays');
      return method.replace(second[0], `${second[1]} := ${first[1]}`);
    });

  const program = source.join('\n');
  const inNode = (symbol: string, ...arguments_: unknown[]): unknown => {
    const javascript = stripTypeScriptTypes(program.replaceAll('export function', 'function'));
    const fn = new Function(`${javascript}\nreturn ${symbol};`) as () => (...values: unknown[]) => unknown;
    return fn()(...arguments_);
  };
  const identical = [types[0].a];
  assert.equal(inNode('same', identical, identical), true);
  assert.equal(inNode('different', [types[0].a], [types[0].b]), true);
  assert.equal(inNode('lengthValue', [types[0].a, types[0].b]), 2);
  assert.equal(inNode('branch', true, [types[0].a], [types[0].b]), types[0].a);
  assert.equal(inNode('branch', false, [types[0].a], [types[0].b]), types[0].b);
  assert.equal(inNode('declareAlias', [types[0].a], [types[0].b]), types[0].a);
  assert.equal(inNode('assignAlias', [types[0].a], [types[0].b]), types[0].b);
  assert.equal(inNode('pick', [types[0].b]), types[0].b);
  for (const { name, a, b, value } of types) {
    const values = [a, b];
    assert.equal(inNode(`read${name}`, values, 1), b, `${name} read`);
    const target = [a, b];
    assert.equal(inNode(`write${name}`, target, value), value, `${name} write`);
    assert.equal(target[0], value, `${name} write side effect`);
    assert.equal(inNode(`initial${name}`), b, `${name} initial element`);
  }
  assert.equal(inNode('allocate'), false);

  const programs = await lowerControl(program, examples);
  const edit = (method: string, fn: FunctionIr) => mutations.get(fn.name)?.(method) ?? method;
  const rejectedMembers = await rejected('array-rule-mutations', programs, 'kind', edit);
  assert.deepEqual(rejectedMembers.sort(), [...mutations.keys()].map((name) =>
    `m_${name} postcondition`).sort());
});

test('a string array element proof is bounded by its declared literal domain', LIMIT, async () => {
  const examples = [
    { symbol: 'choice', ensures: ['result === "x" || result === "y"'] },
    { symbol: 'wrong', ensures: ['result === "x"'] },
  ];
  const programs = await lower(examples.map(({ symbol }) =>
    `export function ${symbol}(a: ["x" | "y"]): string { return a[0]; }`).join('\n'),
  examples.map((example) => ({ ...example, effects: ['r a.[]'] })), { taggedArrays: true });
  assert.deepEqual(await rejected('literal-domain', programs), ['m_wrong ensures[0]']);
});

test('an array write must preserve its declared literal domain', LIMIT, async () => {
  const programs = await lower(`
export function good(a: [string]): string { a[0] = "y"; return a[0]; }
export function bad(a: [string]): string { a[0] = "z"; return a[0]; }
`, [
    { symbol: 'good', effects: ['w a.[]'] },
    { symbol: 'bad', effects: ['w a.[]'] },
  ]);
  for (const fn of programs) fn.parameters[0]!.literals = ['0078', '0079'];
  assert.deepEqual(await rejected('literal-domain-write', programs, 'kind'), ['m_bad declared_type']);
});

test('a loop preserves an array element domain on every iteration', LIMIT, async () => {
  const programs = await lowerControl(`
export function good(a: [string], once: boolean): string {
  let go = once;
  while (go) { a[0] = "y"; go = false; }
  return a[0];
}
export function bad(a: [string], once: boolean): string {
  let go = once;
  while (go) { a[0] = "z"; go = false; }
  return a[0];
}
`, [
    { symbol: 'good', effects: ['w a.[]'], invariants: [['true']] },
    { symbol: 'bad', effects: ['w a.[]'], invariants: [['true']] },
  ]);
  for (const fn of programs) fn.parameters[0]!.literals = ['0078', '0079'];
  assert.deepEqual(await rejected('literal-domain-loop', programs, 'kind'), ['m_bad declared_type_kept']);
});

test('an array literal proves each value belongs to its declared element domain', LIMIT, async () => {
  const programs = await lower(`
export function good(): string { const a: string[] = ["x", "y"]; return a[0]!; }
export function bad(): string { const a: string[] = ["x", "z"]; return a[0]!; }
`, [{ symbol: 'good' }, { symbol: 'bad' }]);
  for (const fn of programs) {
    const statement = fn.body.find((statement) => statement.kind === 'assign' && statement.value.kind === 'array-literal');
    assert.ok(statement?.kind === 'assign');
    statement.variable.literals = ['0078', '0079'];
  }
  assert.deepEqual(await rejected('literal-domain-allocation', programs, 'kind'), ['m_bad declared_type']);
});

test('a call proves the callee’s literal array element domain before transferring permissions', LIMIT, async () => {
  const programs = await lowerControl(`
export function step(a: [string]): string { return a[0]; }
export function good(a: [string]): string { return step(a); }
export function bad(a: [string]): string { return step(a); }
`, [
    { symbol: 'step', effects: ['r a.[]'], ensures: ['result === "x"'] },
    { symbol: 'good', effects: ['r a.[]'], ensures: ['result === "x"'] },
    { symbol: 'bad', effects: ['r a.[]'] },
  ]);
  const [step, good, bad] = programs;
  step!.parameters[0]!.literals = ['0078'];
  good!.parameters[0]!.literals = ['0078'];
  bad!.parameters[0]!.literals = ['0078', '0079'];
  assert.deepEqual(await rejected('literal-domain-call', programs, 'kind'), ['m_bad call_requires']);
});

test('a nullable element needs a proved tag before it is read as bigint', LIMIT, async () => {
  const programs = await lower(`
export function good(a: [bigint | null]): bigint {
  const x = a[0];
  return x === null ? 0n : x + 1n;
}
export function bad(a: [bigint | null]): bigint { return a[0]!; }
`, [
    { symbol: 'good', effects: ['r a.[]'] },
    { symbol: 'bad', effects: ['r a.[]'] },
  ], { taggedArrays: true });
  assert.deepEqual(await rejected('nullable-element-narrowing', programs, 'kind'), ['m_bad narrowing']);
});

test('a nullable array element in a clause proves its bound and reads the stored tag', LIMIT, async () => {
  const programs = await lower(`
export function good(a: [bigint | null]): bigint { return a[0]!; }
export function outside(a: [bigint | null]): bigint { return 0n; }
`, [
    { symbol: 'good', effects: ['r a.[]'], requires: ['a[0] !== null'] },
    { symbol: 'outside', effects: ['r a.[]'], ensures: ['a[1] === null'] },
  ], { taggedArrays: true });
  assert.deepEqual(await rejected('nullable-element-clause', programs, 'kind'), ['m_outside contract_index']);
});

test('a nullable numeric element update proves its input tag and writes the base value', LIMIT, async () => {
  const programs = await lower(`
export function good(a: [bigint | null]): bigint { a[0]! += 1n; return a[0]!; }
export function bad(a: [bigint | null]): bigint { a[0]! += 1n; return a[0]!; }
`, [
    { symbol: 'good', effects: ['w a.[]'], requires: ['a[0] !== null'], ensures: ['result === old(a[0]) + 1n'] },
    { symbol: 'bad', effects: ['w a.[]'] },
  ], { taggedArrays: true });
  assert.deepEqual(await rejected('nullable-element-update', programs, 'kind'), ['m_bad narrowing']);
});

test('tagged array rules agree with Node and reject a wrong element translation', LIMIT, async () => {
  const source = `
export function reads(a: [bigint | null]): bigint | null { return a[0]; }
export function writes(a: [bigint | null], x: bigint | null): bigint | null { a[0] = x; return a[0]; }
export function allocation(): bigint | null { const a: (bigint | null)[] = [null]; return a[0]!; }
export function literals(a: ["x" | "y"]): string { return a[0]; }
`;
  const names = ['reads', 'writes', 'allocation', 'literals'];
  const javascript = stripTypeScriptTypes(source).replace(/\bexport /g, '');
  const [reads, writes, allocation, literals] = new Function(`${javascript}\nreturn [${names.join(', ')}];`)() as
    ((...args: unknown[]) => unknown)[];
  assert.equal(reads!([null]), null);
  assert.equal(reads!([5n]), 5n);
  const written = [5n];
  assert.equal(writes!(written, null), null);
  assert.deepEqual(written, [null]);
  assert.equal(allocation!(), null);
  assert.equal(literals!(['x']), 'x');
  const programs = await lower(source, [
    { symbol: 'reads', requires: ['a[0] === null'], ensures: ['result === null'], effects: ['r a.[]'] },
    { symbol: 'writes', requires: ['x === null'], ensures: ['result === null'], effects: ['w a.[]'] },
    { symbol: 'allocation', ensures: ['result === null'] },
    { symbol: 'literals', requires: ['a[0] === "x"'], ensures: ['result === "x"'], effects: ['r a.[]'] },
  ], { taggedArrays: true });
  assert.deepEqual(await rejected('tagged-array-node', programs), []);
  const wrong = {
    reads: [/^(  t\d+_t := )js_slot\([^\n]+\.js_el_tag_bigint$/m, '0'],
    writes: [/^(  js_slot\([^\n]+\.js_el_tag_bigint := )v\d+_x_t$/m, '0'],
    allocation: [/^(  js_slot\([^\n]+\.js_el_tag_bigint := )1$/m, '0'],
    literals: [/^(  t\d+ := )js_slot\([^\n]+\.js_el_string$/m, 'js_str_empty()'],
  } as const;
  const edit = (method: string, fn: FunctionIr) => {
    const [pattern, replacement] = wrong[fn.name as keyof typeof wrong];
    const changed = method.replace(pattern, (_, prefix: string) => prefix + replacement);
    assert.notEqual(changed, method, fn.name);
    return changed;
  };
  assert.deepEqual((await rejected('tagged-array-changed', programs, 'kind', edit)).sort(),
    names.map((name) => `m_${name} postcondition`).sort());
});
