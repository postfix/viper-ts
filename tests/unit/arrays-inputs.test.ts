// Inputs that hold arrays: their form and its check, the clauses on them, the candidates of the witness search
// and a counterexample (M6 design "Inputs").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { argumentsOf, clauseValue, satisfies, Work } from '../../src/evaluate.ts';
import { loadSchema } from '../../src/json.ts';
import { checkInput, inputText, isTooLarge, type Input } from '../../src/evidence/input.ts';
import { readCounterexample } from '../../src/evidence/model.ts';
import { traceFunction, traceTarget } from '../../src/evidence/trace.ts';
import { aliasCases, candidates } from '../../src/evidence/witness.ts';
import { emitProgram, modelParameters } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { numberText, type Value } from '../../src/values.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };
const big = (value: number | bigint): Value => ({ type: 'bigint', value: String(value) });
const ref = (name: string) => ({ type: 'record' as const, ref: name });
const array = (id: string, ...values: number[]) => ({ id, elements: values.map(big) });

const PARAMETERS = [
  { name: 'a', type: 'array' as const, element: 'bigint' as const },
  { name: 't', type: 'array' as const, element: 'bigint' as const, length: 2 },
];

test('an input gives each array its elements, of the element type and a tuple\'s length', () => {
  const good: Input = { arguments: [ref('o0'), ref('o1')], objects: [array('o0'), array('o1', 1, 2)] };
  assert.equal(checkInput(good, PARAMETERS), null);
  assert.equal(checkInput({ arguments: [ref('o0'), ref('o0')], objects: [array('o0', 1, 2)] }, PARAMETERS), null);
  const bad = (objects: Input['objects'], args = [ref('o0'), ref('o1')]) => checkInput({ arguments: args, objects }, PARAMETERS)!;
  assert.match(bad([array('o0'), array('o1', 1)]), /2 elements in o1/);
  assert.match(bad([array('o0', 1)], [ref('o0'), ref('o0')]), /2 elements in o0/);
  assert.match(bad([{ id: 'o0', elements: [{ type: 'boolean', value: true }] }, array('o1', 1, 2)]), /bigint for element 0 of o0/);
  assert.match(bad([{ id: 'o0', fields: {} }, array('o1', 1, 2)]), /elements in o0/);
  assert.match(checkInput({ arguments: [ref('o0'), ref('o0')], objects: [array('o0')] },
    [PARAMETERS[0]!, { name: 'b', type: 'array', element: 'number' }])!, /another representation/);
  assert.match(checkInput({ arguments: [ref('o0'), ref('o0')], objects: [array('o0')] },
    [PARAMETERS[0]!, { name: 'r', type: 'record', fields: [] }])!, /another representation/);
  assert.equal(checkInput({ arguments: [ref('o0')], objects: [array('o0')] },
    [{ name: 'r', type: 'record', fields: [] }])!, 'needs the fields of o0');
});

test('tagged array inputs require the declared nullish values and literal domain for every shared element', () => {
  const parameter = { name: 'a', type: 'array' as const, element: 'string' as const, literals: ['0078'], nullable: ['null'] as const };
  const input = (value: Value): Input => ({
    arguments: [ref('o0'), ref('o0')],
    objects: [{ id: 'o0', elements: [{ type: 'null' }, value] }],
  });
  const accepted = { type: 'string', value: '0078' } as const;
  const same = [parameter, { ...parameter, name: 'b', length: 2 }];
  assert.equal(checkInput(input(accepted), same), null);
  assert.match(checkInput({ arguments: [{ type: 'null' }], objects: [] }, [parameter])!, /needs a array/);
  assert.match(checkInput(input({ type: 'string', value: '0079' }), same)!, /strings of its type for element 1 of o0/);
  assert.match(checkInput(input({ type: 'undefined' }), same)!, /string for element 1 of o0/);
  assert.match(checkInput(input(accepted), [parameter, { ...parameter, name: 'b', literals: ['0078', '0079'] }])!, /another representation/);
});

test('an element of an input counts as its value and 100', () => {
  assert.equal(inputText({ arguments: [ref('o0')], objects: [array('o0', 10, 1)] }), 100 + 100 + 102 + 101);
});

test('the files hold arrays in the form of the design', () => {
  const validate = loadSchema('witnesses');
  const file = (objects: unknown) =>
    ({ schemaVersion: 1, targets: [{ file: 'a.ts', symbol: 'f', inputs: [{ arguments: [ref('o0')], objects }] }] });
  assert.equal(validate(file([array('o0', 1)])), null);
  assert.notEqual(validate(file([{ id: 'o0', elements: [1] }])), null);
  assert.notEqual(validate(file([{ id: 'o0', fields: {}, elements: [] }])), null);
});

test('a clause reads the elements and the length of an array, and has no value outside it', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[], b: bigint[], i: number): boolean { return true; }', [{
    symbol: 'f', effects: ['r a.[]', 'w b.[]'],
    requires: ['a[0] > 0n', 'a[i] > 0n', 'a.length === 1', 'a === b', 'i < 0 || a[i] > 0n'],
  }]);
  const values = (input: Input) => fn!.requires.map((clause) => clauseValue(clause, argumentsOf(input), new Work()));
  const i = (bits: string): Value => ({ type: 'number', value: bits });
  const shared = { arguments: [ref('o0'), ref('o0'), i('8000000000000000')], objects: [array('o0', 7)] };
  assert.deepEqual(values(shared), [true, true, true, true, true]);
  // 0.5, 1 and -1 are in no array of one element, and two arrays are not one.
  for (const bits of ['3fe0000000000000', '3ff0000000000000']) {
    assert.deepEqual(values({ arguments: [ref('o0'), ref('o1'), i(bits)], objects: [array('o0', 7), array('o1', 7)] }),
      [true, undefined, true, false, undefined], bits);
  }
  assert.deepEqual(values({ arguments: [ref('o0'), ref('o0'), i('bff0000000000000')], objects: [array('o0', 7)] }),
    [true, undefined, true, true, true]);
  assert.equal(satisfies(fn!.requires, shared), true);
});

test('old reads the elements and the length at entry, and the present ones are those of the heap', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[]): boolean { return true; }', [{
    symbol: 'f', effects: ['w a.[]'], requires: ['a.length === 1'],
    ensures: ['a[0] === old(a[0])', 'a.length === old(a.length)', 'a[1] === 2n'],
  }]);
  const input = { arguments: [ref('o0')], objects: [array('o0', 1)] };
  const heap = [{ id: 'o0', length: 2, elements: { 0: big(5), 1: big(2) } }];
  assert.deepEqual(fn!.ensures.map((clause) => clauseValue(clause, argumentsOf(input, heap), new Work(), true)), [false, false, true]);
  // A hole has no value.
  const hole = [{ id: 'o0', length: 2, elements: { 1: big(2) } }];
  assert.deepEqual(fn!.ensures.map((clause) => clauseValue(clause, argumentsOf(input, hole), new Work(), true)), [undefined, false, true]);
});

test('the candidates have arrays of up to three elements, and one array for two parameters', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[], b: bigint[], t: [boolean, boolean]): boolean { return true; }',
    [{ symbol: 'f' }]);
  const all = [...candidates(fn!)];
  assert.equal(all.length, 1000);
  const parameters = [
    { name: 'a', type: 'array' as const, element: 'bigint' as const },
    { name: 'b', type: 'array' as const, element: 'bigint' as const },
    { name: 't', type: 'array' as const, element: 'boolean' as const, length: 2 },
  ];
  for (const input of all) assert.equal(checkInput(input, parameters), null, JSON.stringify(input));
  assert.equal(new Set(all.map((input) => JSON.stringify(input))).size, 1000);
  const lengths = new Set(all.map(({ objects }) => objects[0]!.elements!.length));
  assert.deepEqual([...lengths].sort(), [0, 1, 2, 3]);
  assert.ok(all.some(({ objects }) => objects.length === 2), 'one array for a and b');
  assert.ok(all.some(({ objects }) => objects.length === 3), 'two arrays for a and b');
});

test('a tuple that shares the array of another parameter has its length', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[], t: [bigint, bigint]): boolean { return true; }', [{ symbol: 'f' }]);
  const all = [...candidates(fn!)];
  for (const input of all) assert.equal(checkInput(input, PARAMETERS), null, JSON.stringify(input));
  assert.ok(all.some(({ objects }) => objects.length === 1), 'one array for both');
});

test('a counterexample gives each array its length', LIMIT, async () => {
  const [fn] = await lower('export function f(a: number[], b: number[], n: bigint): boolean { return true; }',
    [{ symbol: 'f', requires: ['a.length === 2'] }]);
  const parameters = modelParameters(fn!);
  const { text } = emitProgram(fn!);
  assert.ok(text.includes('\n  var e_len0: Int\n') && text.includes('\n  e_len0 := js_length(v0_a)\n'), text);
  assert.equal(textProblem(text, fn!), undefined);
  const model = (a: string, b: string, first: string, second: string) =>
    ({ v0_a: a, v1_b: b, v2_n: '4', e_len0: first, e_len1: second });
  const zero: Value = { type: 'number', value: '0000000000000000' };
  assert.deepEqual(readCounterexample(model('$Ref!val!0', '$Ref!val!1', '2', '0'), parameters), {
    arguments: [ref('o0'), ref('o1'), big(4)], objects: [{ id: 'o0', elements: [zero, zero] }, { id: 'o1', elements: [] }],
  });
  assert.equal(readCounterexample(model('$Ref!val!0', '$Ref!val!0', '2', '2'), parameters)!.objects.length, 1);
  // Too long for an input.
  assert.equal(readCounterexample(model('$Ref!val!0', '$Ref!val!1', '100000', '0'), parameters), null);
  assert.equal(readCounterexample(model('$Ref!val!0', '$Ref!val!1', '(- 1)', '0'), parameters), null);
});

test('a clause has no value at any number that is no key, also under ! and in old', LIMIT, async () => {
  const [fn] = await lower('export function f(a: boolean[], i: number): boolean { return true; }', [{
    symbol: 'f', effects: ['w a.[]'], ensures: ['a[i]', '!a[i]', 'old(a[i])', '!old(a[i])'],
  }]);
  const input = (i: number) => ({
    arguments: [ref('o0'), { type: 'number' as const, value: numberText(i) }],
    objects: [{ id: 'o0', elements: [{ type: 'boolean' as const, value: true }] }],
  });
  // A run that wrote at the end and behind it: old(a[i]) still has the length at entry.
  const heap = [{ id: 'o0', length: 3, elements: { 0: { type: 'boolean' as const, value: true }, 2: { type: 'boolean' as const, value: true } } }];
  const at = (i: number) => fn!.ensures.map((clause) => clauseValue(clause, argumentsOf(input(i), heap), new Work(), true));
  assert.deepEqual(at(-0), [true, false, true, false]);
  for (const i of [1.5, 0.5, -0.5, NaN, -1, 2 ** 32 - 1, 2 ** 32, 2 ** 53, Infinity, -Infinity]) {
    assert.deepEqual(at(i), [undefined, undefined, undefined, undefined], String(i));
  }
  assert.deepEqual(at(1), [undefined, undefined, undefined, undefined]);
  assert.deepEqual(at(2), [true, false, undefined, undefined]);
});

test('a trace that reads outside an array ends with no value and is no difference from Node', LIMIT, async () => {
  const [fn] = await lower('export function f(a: bigint[]): bigint { return a[1]!; }', [{ symbol: 'f', effects: ['r a.[]'] }]);
  const input = { arguments: [ref('o0')], objects: [array('o0', 5)] };
  assert.equal(traceFunction(fn!, input, new Work()).end, 'no-value');
  const node = { returned: { type: 'undefined' as const }, heap: [{ id: 'o0', length: 1, elements: { 0: big(5) } }], accesses: [], agree: true };
  assert.deepEqual(await traceTarget(fn!, [input], [node]), { status: 'not_finished' });
});

test('the candidates have the lengths that a clause names, and elements that fit their own parts', LIMIT, async () => {
  const SIX = '[bigint, bigint, bigint, bigint, bigint, bigint]';
  const cases: [string, string[]][] = [
    ['a: bigint[]', ['a.length >= 5']], ['a: bigint[]', ['a.length === 4']], ['a: bigint[]', ['6 < a.length && a[5] === 7n']],
    ['a: bigint[], b: bigint[]', ['a.length === 4 && b.length === 9 && a !== b']],
    [`t: ${SIX}`, [[0, 1, 2, 3, 4, 5].map((k) => `t[${k}] > 0n`).join(' && ')]],
  ];
  for (const [signature, requires] of cases) {
    const [fn] = await lower(`export function f(${signature}): boolean { return true; }`,
      [{ symbol: 'f', requires, effects: [...signature.matchAll(/(\w+):/g)].map((found) => `r ${found[1]}.[]`) }]);
    let found = false;
    for (const input of candidates(fn!)) found ||= satisfies(fn!.requires, input);
    assert.ok(found, requires.join());
  }
});

test('the alias cases join only parameters that can be one array', () => {
  const joined = (shapes: Parameters<typeof aliasCases>[0]) => {
    let made = 0;
    for (const cases of aliasCases(shapes)) {
      assert.ok(++made <= 100, 'more alias cases than there are');
      for (const [i, object] of cases.entries()) {
        const first = shapes[cases.indexOf(object)]!;
        assert.deepEqual([shapes[i]!.type, shapes[i]!.length], [first.type, first.length], cases.join());
      }
    }
    return made;
  };
  // Twelve tuples of as many lengths are twelve arrays.
  assert.equal(joined(Array.from({ length: 12 }, (_, i) => ({ type: 'number[]', length: i + 1 }))), 1);
  // Two types of two parameters each: each pair is one object or two.
  assert.equal(joined(['bigint[]', 'number[]', 'bigint[]', 'number[]'].map((type) => ({ type }))), 4);
});

test('a tuple longer than an input can hold has no candidates', LIMIT, async () => {
  const [fn] = await lower(`export function f(t: [${Array(1311).fill('boolean').join(', ')}]): boolean { return true; }`,
    [{ symbol: 'f' }]);
  assert.equal(candidates(fn!).next().done, true);
});

// The list of an array with a written index far behind its others: the length alone must not cost 8 bytes each.
test('a heap with a very long array takes memory for its elements, not for its length', () => {
  const input: Input = { arguments: [ref('o0')], objects: [array('o0')] };
  const length = 33_554_431;
  const before = process.memoryUsage().heapUsed;
  const [made] = argumentsOf(input, [{ id: 'o0', length, elements: { [length - 1]: big(1) } }]);
  const taken = process.memoryUsage().heapUsed - before;
  assert.equal((made as unknown as { current: unknown[] }).current.length, length);
  assert.ok(taken < 50_000_000, `${taken} bytes`);
});

test('two tuples that can be one array are counted once against the size limit', LIMIT, async () => {
  const T = `[${Array(700).fill('boolean').join(', ')}]`;
  const [fn] = await lower(`export function f(t: ${T}, u: ${T}): boolean { return true; }`, [{ symbol: 'f', requires: ['t === u'] }]);
  for (const { objects } of candidates(fn!)) {
    if (objects!.length === 1 && !isTooLarge({ arguments: [], objects })) return;
  }
  assert.fail('no candidate with one array for both');
});

test('tagged array candidates use each declared domain and share only equal domains', LIMIT, async () => {
  const [fn] = await lower('export function f(a: [string], b: [string], c: [string]): boolean { return true; }', [{ symbol: 'f' }]);
  const parameters = [
    { name: 'a', type: 'array' as const, element: 'string' as const, literals: ['0078'], nullable: ['null'] as const, length: 1 },
    { name: 'b', type: 'array' as const, element: 'string' as const, literals: ['0079'], length: 1 },
    { name: 'c', type: 'array' as const, element: 'string' as const, literals: ['0078'], nullable: ['null'] as const, length: 1 },
  ];
  parameters.forEach(({ literals, nullable }, i) => {
    Object.assign(fn!.parameters[i]!, { literals, nullable });
  });
  const all = [...candidates(fn!)];
  assert.ok(all.length > 0);
  assert.ok(all.every((input) => checkInput(input, parameters) === null));
  assert.ok(all.some(({ arguments: [a, , c] }) => a?.type === 'record' && c?.type === 'record' && a.ref === c.ref));
  assert.ok(all.some(({ objects }) => objects.some(({ elements }) => elements?.[0]?.type === 'null')));
});

test('a model fills a literal-domain array only with admitted values and refuses incompatible reference views', () => {
  const first = { name: 'a', type: 'string:0078[]', length: 'len_a' } as const;
  const same = { name: 'b', type: 'string:0078[]', length: 'len_b' } as const;
  const model = { a: '$Ref!val!0', b: '$Ref!val!0', len_a: '1', len_b: '1' };
  assert.deepEqual(readCounterexample(model, [first, same]), {
    arguments: [ref('o0'), ref('o0')], objects: [{ id: 'o0', elements: [{ type: 'string', value: '0078' }] }],
  });
  assert.equal(readCounterexample(model, [first, { ...same, type: 'string:0079[]' }]), null);
  assert.equal(readCounterexample(model, [{ ...first, tupleLength: 2 }, same]), null);
  assert.equal(readCounterexample(model, [
    { ...first, type: 'bigint|null[]' }, { ...same, type: 'bigint|undefined[]' },
  ]), null);
});
