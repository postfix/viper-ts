import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SyntaxKind } from 'typescript/ast';
import { checkClauses, ContractError, parseClauses, readContracts, type TargetContract } from '../../src/frontend/contracts.ts';
import type { Parameter } from '../../src/frontend/subset.ts';
import type { ValueType } from '../../src/values.ts';
import { at, project } from './helpers/loops.ts';
import { check as checkFunctionOf } from './helpers/project.ts';
import { DIRECT } from '../../src/confine.ts';
import { HANG_MS } from './helpers/hang.ts';

const target = (more: object = {}) =>
  ({ file: 'src/abs.ts', symbol: 'abs', requires: [], ensures: [], effects: [], invariants: [], ...more });
const read = (targets: unknown[], top: object = {}) =>
  readContracts(Buffer.from(JSON.stringify({ schemaVersion: 1, targets, ...top })));
const refused = (reasonCode: string) => (error: unknown) => error instanceof ContractError && error.reasonCode === reasonCode;

test('reads the targets in order, with an ID and a position for each clause', async () => {
  const targets = await read([
    target({ requires: ['x > 0n'], ensures: ['result >= 0n', 'result === x'] }),
    target({ symbol: 'other' }),
  ]);
  assert.deepEqual(targets.map((t) => [t.file, t.symbol]), [['src/abs.ts', 'abs'], ['src/abs.ts', 'other']]);
  assert.deepEqual([...targets[0]!.requires, ...targets[0]!.ensures].map((c) => [c.id, c.text]),
    [['requires[0]', 'x > 0n'], ['ensures[0]', 'result >= 0n'], ['ensures[1]', 'result === x']]);
});

test('a position covers the whole JSON string, in bytes and in UTF-16 units', async () => {
  // "é" is 2 bytes and 1 unit; the clause has escaped characters and a key is escaped too.
  const text = '{ "schemaVersion": 1, "targets": [ { "file": "é.ts", "symbol": "[\\"{", "requires": [],\n' +
    '  "\\u0065nsures": ["result === \\"a\\\\\\u0062\\"", "é || \\n true"], "effects": [], "invariants": [] } ] }';
  const [contract] = await readContracts(Buffer.from(text));
  assert.deepEqual(contract!.ensures.map((c) => c.text), ['result === "a\\b"', 'é || \n true']);
  for (const clause of contract!.ensures) {
    const { file, startUtf16, endUtf16, startByte, endByte } = clause.span;
    assert.equal(file, 'contracts.json');
    assert.equal(JSON.parse(text.slice(startUtf16, endUtf16)), clause.text);
    assert.equal(JSON.parse(Buffer.from(text).subarray(startByte, endByte).toString()), clause.text);
  }
});

test('the file format allows effects and invariants', async () => {
  const effects = [{ root: 'a', field: 'value', mode: 'write' }];
  const invariants = [{ loop: { startByte: 0, endByte: 5 }, clauses: ['true'] }];
  const [contract] = await read([target({ effects, invariants })]);
  assert.deepEqual(contract!.effects, effects);
  assert.deepEqual(contract!.invariants.map(({ loop, clauses }) => ({ loop, clauses: clauses.map(({ text }) => text) })), invariants);
});

test('each invariant and its clauses have an ID, and each clause the span of its string', async () => {
  const loop = (startByte: number) => ({ startByte, endByte: startByte + 5 });
  const invariants = [{ loop: loop(0), clauses: ['é <= n', 'true'] }, { loop: loop(7), clauses: [] }, { loop: loop(9), clauses: ['false'] }];
  const text = JSON.stringify({ schemaVersion: 1, targets: [target({ invariants })] });
  const [contract] = await readContracts(Buffer.from(text));
  assert.deepEqual(contract!.invariants.map((one) => [one.id, one.loop, one.clauses.map((clause) => clause.id)]), [
    ['invariants[0]', loop(0), ['invariants[0].clauses[0]', 'invariants[0].clauses[1]']],
    ['invariants[1]', loop(7), []],
    ['invariants[2]', loop(9), ['invariants[2].clauses[0]']],
  ]);
  for (const clause of contract!.invariants.flatMap((one) => one.clauses)) {
    const { file, startByte, endByte, startUtf16, endUtf16 } = clause.span;
    assert.equal(file, 'contracts.json');
    assert.equal(JSON.parse(text.slice(startUtf16, endUtf16)), clause.text);
    assert.equal(JSON.parse(Buffer.from(text).subarray(startByte, endByte).toString()), clause.text);
  }
});

// Node quotes the text around a syntax error, also from the middle of a path.
test('the message of a syntax error does not quote the file', async () => {
  const text = `{"file": /srv/u/a.ts}`;
  await assert.rejects(readContracts(Buffer.from(text)),
    { message: "contracts.json: Unexpected token '/', the text is not valid JSON" });
});

test('a broken format is INVALID_CONTRACT', async () => {
  const cases: [string, unknown[], object?][] = [
    ['no targets', []],
    ['missing field', [{ file: 'a.ts', symbol: 'f', requires: [], ensures: [], effects: [] }]],
    ['unknown field', [target({ assume: ['false'] })]],
    ['unknown top field', [target()], { viper: 'inhale false' }],
    ['other version', [target()], { schemaVersion: 3 }],
    ['clause that is not text', [target({ ensures: [true] })]],
    ['empty symbol', [target({ symbol: '' })]],
    ['effect mode', [target({ effects: [{ root: 'a', field: 'b', mode: 'own' }] })]],
    ['same target twice', [target(), target({ ensures: ['true'] })]],
    ...['/abs.ts', './src/abs.ts', 'src/./abs.ts', '../abs.ts', 'src/..', 'src//abs.ts', 'src/', '', '.', 'src\\abs.ts', 'a\nb.ts', 'a\u0000.ts']
      .map((file): [string, unknown[]] => [`path ${JSON.stringify(file)}`, [target({ file })]]),
  ];
  for (const [name, targets, top] of cases) {
    await assert.rejects(read(targets, top), refused('INVALID_CONTRACT'), name);
  }
  for (const text of ['', '{"schemaVersion":1,"targets":[],}', '\uFEFF{}', '// c\n{}']) {
    await assert.rejects(readContracts(Buffer.from(text)), refused('INVALID_CONTRACT'), text);
  }
  const twice = JSON.stringify({ schemaVersion: 1, targets: [target()] }).replace('"symbol"', '"symbol":"x","symbol"');
  await assert.rejects(readContracts(Buffer.from(twice)), refused('INVALID_CONTRACT'), 'duplicate key');
  // Dots inside a name are fine.
  await read([target({ file: '.config/a..b/..x.ts' })]);
});

test('too large a file, or more than 100 targets, is INPUT_TOO_LARGE', async () => {
  const many = (count: number) => Array.from({ length: count }, (_, i) => target({ symbol: `f${i}` }));
  assert.equal((await read(many(100))).length, 100);
  await assert.rejects(read(many(101)), refused('INPUT_TOO_LARGE'));
  await assert.rejects(readContracts(Buffer.alloc((1 << 20) + 1, ' ')), refused('INPUT_TOO_LARGE'));
});

const LIMIT = { timeout: 600_000 };
const PARAMETERS: Parameter[] = [{ name: 'x', type: 'bigint' }, { name: 'p', type: 'boolean' }];

async function contract(requires: string[], ensures: string[]): Promise<TargetContract> {
  return (await read([target({ requires, ensures })]))[0]!;
}

// The function returns a bigint unless another type is given. One program holds all clauses of a test.
async function check(requires: string[], ensures: string[], parameters = PARAMETERS, returnType: ValueType = 'bigint') {
  const found = await contract(requires, ensures);
  const parsed = await parseClauses([...found.requires, ...found.ensures], DIRECT);
  return { ...checkClauses(found, { parameters, returnType }, parsed), contract: found, parsed };
}

test('accepts boolean expressions over parameters, result and old, and gives their rules', LIMIT, async () => {
  const found = await check(
    ['x > 0n || p', '  !(x === 0n)\n', '(x / x) % x === 1n /* inside */ || true'],
    ['result >= 0n', 'result === x || result === -x', 'old(x + 1n) === x + 1n', 'result === (p ? old(x) : -x)', 'p === old(p)'],
  );
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.rules, ['add', 'conditional', 'divide', 'equal', 'equal-boolean', 'greater', 'greater-equal',
    'literal-bigint', 'literal-boolean', 'negate', 'not', 'or', 'remainder']);
  const last = found.parsed.get(found.contract.ensures[4]!)!;
  assert.ok('expression' in last && last.expression.kind === SyntaxKind.BinaryExpression);
});

async function refusedClauses(list: 'requires' | 'ensures', texts: string[]) {
  const found = list === 'requires' ? await check(texts, []) : await check([], texts);
  const rejected = new Set(found.rejections.map((r) => r.clause?.id));
  assert.deepEqual(texts.filter((_, i) => !rejected.has(`${list}[${i}]`)), []);
  return found;
}

test('a text that is not exactly one expression is refused', LIMIT, async () => {
  await refusedClauses('ensures', ['(p', 'p)', 'p) || (p', 'p; p', 'p;', 'p // c', '/* c */ p', 'p /* c */', '', ' ',
    'const q = true', '{ p }', 'function () {}', '#!/bin/sh\np', '\uFEFFp', 'p\n;', ';', 'if (p) p', 'p, p p']);
});

test('names and calls', LIMIT, async () => {
  await refusedClauses('ensures', ['y > 0n', 'f(x) > 0n', 'old(result) === x', 'old(old(x)) === x',
    'old() === x', 'old(x, x) === x', 'old(...x) === x', 'old<bigint>(x) === x', 'old?.(x) === x', '(old)(x) === x',
    'new old(x) === x', 'old === old', 'abs(x) === x', 'x.toString() === x', 'arguments === x']);
  await refusedClauses('requires', ['result > 0n', 'old(x) > 0n', 'old(p)']);
});

test('text that tries to add Viper code, or JavaScript that does something', LIMIT, async () => {
  await refusedClauses('ensures', ['p ==> false', 'forall i: Int :: true', 'assume false', 'true) ensures (false', 'acc(x.value)',
    'x = 0n', 'p || (x += 1n) > 0n', 'x++ > 0n', 'eval("1") === x', 'x as any', '(() => true)()', 'import("a") === x',
    '(x **= x) === x', 'x == x', 'typeof x === "bigint"', 'x === 1', 'x === null', '+x === x', 'x?.y === x']);
});

test('types are checked by rule, and a clause is boolean', LIMIT, async () => {
  await refusedClauses('ensures', ['x', 'x + 1n', 'result', 'x === p', 'x && p', '!x', '-p === p', 'x ? p : p', 'p < p',
    'p ? x : p', 'old(x)']);
});

test('a parameter named result or old', LIMIT, async () => {
  for (const name of ['result', 'old']) {
    for (const ensures of [[], [`${name} === 0n`, 'true']]) {
      const found = await check([], ensures, [{ name, type: 'bigint' }]);
      assert.deepEqual(found.rejections.map((r) => r.clause), [null], `${name} ${ensures.length}`);
    }
  }
});

test('nesting, length and unpaired surrogates', LIMIT, async () => {
  const negated = (levels: number) => `${'!'.repeat(levels)}p`;
  const parentheses = (pairs: number) => `${'('.repeat(pairs)}p${')'.repeat(pairs)}`;
  assert.deepEqual((await check([negated(200), parentheses(4999)], [])).rejections, []);
  await refusedClauses('requires', [negated(201), negated(9999), parentheses(5000), `p${' '.repeat(10_000)}`]);
  // These two crashed the compiler in a test, so it must not see them.
  const found = await refusedClauses('requires', ['\ud800', 'p || "\udc00"', parentheses(500_000)]);
  assert.deepEqual(found.rejections.map((r) => /surrogate|10000/.test(r.message)), [true, true, true]);
});

test('a compiler that crashes ends the parsing with COMPILER_FAILED', LIMIT, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-contracts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const compiler = join(dir, 'compiler');
  writeFileSync(compiler, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const found = await contract([], ['true']);
  await assert.rejects(parseClauses(found.ensures, DIRECT, compiler),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'COMPILER_FAILED');
});

test('nesting goes on inside old', LIMIT, async () => {
  const nested = (outside: number, inside: number) => `${'!'.repeat(outside)}old(${'!'.repeat(inside)}p)`;
  assert.deepEqual((await check([], [nested(100, 100)])).rejections, []);
  await refusedClauses('ensures', [nested(101, 100)]);
});

test('a clause of exactly 10,000 UTF-16 units is accepted', LIMIT, async () => {
  assert.deepEqual((await check([`p${' '.repeat(9_999)}`], [])).rejections, []);
});

// The stand-in never answers, so only the limit that the caller gives ends the wait.
test('the time limit that the caller gives ends the parsing', { timeout: HANG_MS }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-contracts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const compiler = join(dir, 'compiler');
  writeFileSync(compiler, '#!/bin/sh\nexec sleep 600\n', { mode: 0o755 });
  const found = await contract([], ['true']);
  await assert.rejects(parseClauses(found.ensures, DIRECT, compiler, 100),
    (error: unknown) => (error as { reasonCode?: string }).reasonCode === 'COMPILER_FAILED');
});

test('at most 100 rejections are listed for the clauses of a target', LIMIT, async () => {
  // Two unknown names and no type: two rejections for each clause.
  const clauses = (count: number) => Array<string>(count).fill('y === z');
  assert.equal((await check(clauses(50), [])).rejections.length, 100);
  for (const [requires, ensures, more] of [[clauses(50), ['y'], 1], [clauses(2000), clauses(1), 3902]] as const) {
    const { rejections } = await check([...requires], [...ensures]);
    assert.equal(rejections.length, 101);
    assert.equal(rejections[100]!.clause, null);
    assert.match(rejections[100]!.message, new RegExp(`${more} more`));
  }
  // One clause can give more than 100 by itself.
  const one = await check([Array<string>(150).fill('y').join(' && ')], []);
  assert.match(one.rejections[100]!.message, /50 more/);
});

const NUMBERS: Parameter[] = [{ name: 'x', type: 'number' }, { name: 'b', type: 'bigint' }];

// The compiler crashes on the first three without the padding in front of the clause.
test('clauses over numbers are read, also with a long literal at the start', LIMIT, async () => {
  const found = await check(['.5 < x', 'x<1e5', 'x < 1e20'], ['1e21 + 1e21 > x', 'result === x || x !== x', 'old(-x) === -x'],
    NUMBERS, 'number');
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.rules, ['add-number', 'equal-number', 'greater-number', 'less-number', 'literal-number', 'negate-number',
    'not-equal-number', 'or']);
});

test('a clause of another type than boolean, a mix and a shebang are refused', LIMIT, async () => {
  const texts = ['x', '1', 'x + 1', 'b', 'result', 'b === 1', 'x === 1n', 'x < b', 'x ** 2 === 0', '-x', 'NaN === x',
    'x === 9007199254740993.00001', '#!/bin/sh\nx === x'];
  const found = await check([], texts, NUMBERS, 'number');
  const rejected = new Set(found.rejections.map((r) => r.clause?.id));
  assert.deepEqual(texts.filter((_, i) => !rejected.has(`ensures[${i}]`)), []);
  assert.match(found.rejections.at(-1)!.message, /TS18026/);
});

// The limit is that of the text as written, not of the padded text that the compiler reads.
test('a clause of 10,000 units still passes', LIMIT, async () => {
  const text = 'true'.padEnd(10_000);
  assert.deepEqual((await check([], [text])).rejections, []);
  assert.match((await check([], [`${text} `])).rejections[0]!.message, /longer than 10000/);
});

// a: { value: bigint; open: boolean }, b: { value: bigint }, n: bigint; a.value and a.open are in effects.
const CELL: Parameter[] = [
  { name: 'a', type: 'record', fields: [{ name: 'open', type: 'boolean' }, { name: 'value', type: 'bigint' }] },
  { name: 'b', type: 'record', fields: [{ name: 'value', type: 'bigint' }] },
  { name: 'n', type: 'bigint' },
];
const EFFECTS = [{ root: 'a', field: 'value', mode: 'read' }, { root: 'a', field: 'open', mode: 'write' }];

async function checkRecords(requires: string[], ensures: string[]) {
  const found = (await read([target({ requires, ensures, effects: EFFECTS })]))[0]!;
  const parsed = await parseClauses([...found.requires, ...found.ensures], DIRECT);
  return checkClauses(found, { parameters: CELL, returnType: 'bigint' }, parsed);
}

test('accepts fields with an effect, old, and identity of records', LIMIT, async () => {
  const found = await checkRecords(
    ['a.value > 0n', '(a).value === a.value && a.open', 'a !== b', 'a === a'],
    ['old(a.value) === a.value', 'old(a) === a', 'result === old(a.value + n)', '(a.open ? a : b) === b', 'a === b || a.open'],
  );
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.rules, ['add', 'and', 'conditional-record', 'equal', 'equal-record', 'greater', 'literal-bigint',
    'not-equal-record', 'or', 'read-field', 'read-field-boolean']);
});

test('a field without an effect names the effect that it needs', LIMIT, async () => {
  const found = await checkRecords([], ['b.value === 0n', 'old(b.value) === 0n']);
  assert.deepEqual(found.rejections.map((r) => r.message), [0, 1].map((n) =>
    `ensures[${n}]: b.value needs { "root": "b", "field": "value", "mode": "read" } in effects`));
});

test('records in clauses: what is refused', LIMIT, async () => {
  const texts = ['result === a', 'a === 1n', 'a !== true', 'a["value"] === 0n', 'a === { value: 1n }', 'n.value === 0n',
    'result.value === 0n', 'a.value.value === 0n', 'a', 'old(a)', 'a?.value === 0n', 'a.more === 0n', 'a.constructor === a.constructor',
    '!a', 'a < b', 'a.value'];
  const found = await checkRecords([], texts);
  const rejected = new Set(found.rejections.map((r) => r.clause?.id));
  assert.deepEqual(texts.filter((_, i) => !rejected.has(`ensures[${i}]`)), []);
});

// M4 design "Invariants": the names that a clause of a loop can use.
const LOOP_SOURCE = `interface Cell { value: bigint; open: boolean }
export function f(n: bigint, p: Cell, q: Cell): bigint {
  const i = true; let c = p; q = p; n = n;
  { const hidden = 1n; }
  for (let i = 0n; i < n; i = i + 1n) { const inside = 1n; }
  const later = 1n; return later;
}
`;
const LOOP = 'for (let i = 0n; i < n; i = i + 1n) { const inside = 1n; }';
const LOOP_EFFECTS = [{ root: 'p', field: 'value', mode: 'read' as const }, { root: 'q', field: 'open', mode: 'read' as const }];

async function loopClauses(t: TestContext, clauses: string[]) {
  const invariants = [at(LOOP_SOURCE, LOOP, clauses)];
  const opened = await project(t, LOOP_SOURCE);
  const contract = { effects: LOOP_EFFECTS, invariants };
  const found = await checkFunctionOf(opened, { f: contract });
  assert.deepEqual(found.rejections, []);
  const full = { file: 'src/main.ts', symbol: 'f', requires: [], ensures: [], ...contract };
  const signature = { parameters: found.parameters, returnType: found.returnType! };
  return checkClauses(full, signature, await parseClauses(invariants[0]!.clauses, DIRECT), found.loops);
}

const INVARIANTS: Record<string, string[]> = {
  'a parameter, its value at entry and the variable of the for': ['i >= old(n)', 'n === old(n)'],
  'a local, with a field without an effect': ['c.value === 0n'],
  'a field with an effect, now and at entry': ['p.value === old(p.value)'],
  'an assigned parameter needs no effect for its present field': ['q.value > 0n || old(q.open)'],
};
for (const [name, clauses] of Object.entries(INVARIANTS)) {
  test(`accepted invariant: ${name}`, { timeout: 600_000 }, async (t) => {
    assert.deepEqual((await loopClauses(t, clauses)).rejections, []);
  });
}

const BAD_INVARIANTS: Record<string, [clause: string, message: RegExp]> = {
  result: ['result > 0n', /result is not allowed here/],
  'a variable of the body': ['inside > 0n', /inside is not allowed/],
  'a later variable': ['later > 0n', /later is not allowed/],
  'a variable of a closed block': ['hidden > 0n', /hidden is not allowed/],
  'the hidden outer name has the type of the inner one': ['i', /must be boolean/],
  'old of a local': ['old(i) === 0n', /i is not allowed/],
  'old of a local record': ['old(c.value) === 0n', /c is not allowed/],
  'old in old': ['old(old(n)) === 0n', /the only call is old/],
  'another call': ['f(n) === 0n', /the only call is old/],
  'a parameter field without an effect': ['p.open', /"field": "open", "mode": "read"/],
  'an entry field without an effect': ['old(q.value) === 0n', /"field": "value", "mode": "read"/],
  'a field that the type does not declare': ['c.other === 0n', /c has no field other/],
};
for (const [name, [text, message]] of Object.entries(BAD_INVARIANTS)) {
  test(`refused invariant: ${name}`, { timeout: 600_000 }, async (t) => {
    const { rejections } = await loopClauses(t, [text]);
    assert.ok(rejections.length > 0);
    assert.match(rejections[0]!.message, message);
    assert.equal(rejections[0]!.clause!.text, text);
  });
}

test('an invariant entry without a loop is not passed over', async () => {
  const contract = target({ invariants: [{ id: 'invariants[0]', loop: { startByte: 0, endByte: 1 }, clauses: [] }] }) as TargetContract;
  const { rejections } = checkClauses(contract, { parameters: [], returnType: 'bigint' }, new Map());
  assert.deepEqual(rejections, [{ clause: null, message: 'invariants[0]: no loop of the function has these bytes' }]);
});

const POWERS: Parameter[] = [{ name: 'a', type: 'bigint' }, { name: 'b', type: 'bigint' }, { name: 'n', type: 'bigint', nullable: ['null'] }, { name: 'm', type: 'number' }];

// The exponent of a `**` is computed, and checked, whatever the tag of the other side of a comparison says.
test('a ** below a comparison of a value that can be null is refused', LIMIT, async () => {
  for (const text of ['n === a ** b', 'a ** 2n !== n', '(a > 0n ? a ** b : null) === n', 'n === (b > 0n ? (a > 0n ? n : a ** 0n) : null)']) {
    const found = await check([], [text], POWERS);
    assert.equal(found.rejections[0]?.message,
      'ensures[0]: a division, a read of an element or a use of such a value as its base type, including a power, is not supported where a value can be null or undefined', text);
  }
});

test('a ** of a bigint and a number is refused for its types, as a product is', LIMIT, async () => {
  const found = await check([], ['a ** m > 0n'], POWERS);
  assert.match(found.rejections[0]?.message ?? '', /^ensures\[0\]: power does not accept /);
});
