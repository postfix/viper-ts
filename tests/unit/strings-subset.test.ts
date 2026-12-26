// Strings from the source to the typed form (doc/viper-ts-strings-design.md, "Accepted forms", "Refused
// forms" and "Literal values").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { capabilitiesOf, capabilityOf, isType, openCapabilities } from '../../src/frontend/capabilities.ts';
import { loadSchema, parseJson } from '../../src/json.ts';
import { ruleFor, rules } from '../../src/lower/lower.ts';
import type { Expression, FunctionIr } from '../../src/lower/ir.ts';
import { lower } from './fixtures/lowered.ts';
import { checked, clause } from './helpers/loops.ts';
import { NONE } from './helpers/project.ts';

const LIMIT = { timeout: 600_000 };
const G = 'export function g(x: string): string { return x; }\n';

const ACCEPTED: Record<string, [string, string[]]> = {
  'a parameter and a result': ['export function f(x: string): string { return x; }', ['return-string']],
  'literals in both quotes': ["export function f(b: boolean): string { return b ? \"a\" : '\\u{1F600}\\uD800'; }",
    ['conditional-string', 'literal-string', 'return-string']],
  'comparisons': ['export function f(x: string, y: string): boolean { return x === y !== (x !== ""); }',
    ['equal-string', 'literal-string', 'not-equal-boolean', 'not-equal-string', 'return-boolean']],
  'a declaration and an assignment': ['export function f(x: string): string { const a: string = x; let b = a; b = "z"; return b; }',
    ['assign-string', 'declare-string', 'literal-string', 'return-string']],
  'an alias': ['type Name = string;\nexport function f(x: Name): Name { return x; }', ['return-string']],
  'fields': ['interface C { s: string }\nexport function f(x: string): string { const c: C = { s: "a" }; c.s = x; return c.s; }',
    ['allocate-record', 'declare-record', 'literal-string', 'read-field-string', 'return-string', 'write-field-string']],
  'a call': [`${G}export function f(x: string): string { return g(x); }`, ['call-string', 'return-string']],
};

for (const [name, [source, expected]] of Object.entries(ACCEPTED)) {
  test(`strings: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, `${source}\n`);
    assert.deepEqual(found.rejections, [], source);
    // The rules of this design. Passing an argument and setting an initial field have theirs on another branch.
    assert.deepEqual(found.rules.filter((id) => !/^(argument|initial-field)/.test(id)).sort(), expected, source);
    assert.ok(capabilitiesOf(found.rules, [...found.places.keys()].filter(isType)).capabilities.includes('scalar.string'), source);
  });
}

const fn = (body: string, result = 'boolean') => `export function f(x: string, y: string): ${result} {\n${body}\n}\n`;
const REFUSED: Record<string, [string, string, string]> = {
  'order': [fn('return x < y;'), 'UNSUPPORTED_TYPE', 'less does not accept string and string'],
  'another property': [fn('const v = x.constructor; return x === y;'), 'UNSUPPORTED_TYPE', 'a string has no fields'],
  'a method': [fn('return x.charAt(0) === y;'), 'UNSUPPORTED_SYNTAX', 'only a call name(...) of a function is supported'],
  'a template': [fn('return x === `a`;'), 'UNSUPPORTED_SYNTAX', 'FirstTemplateToken is not supported'],
  'a unit by its place': [fn('return x[0] === y;'), 'UNSUPPORTED_SYNTAX', 'ElementAccessExpression is not supported'],
  'loose equality': [fn('return x == y;'), 'UNSUPPORTED_SYNTAX', 'this operator is not supported'],
  'a string as a condition': [fn('if (x) { return true; } return false;'), 'UNSUPPORTED_TYPE', 'expected boolean, not string'],
  'a long literal': [fn(`return x === "${'a'.repeat(1001)}";`), 'UNSUPPORTED_SYNTAX', 'a string literal longer than 1000 UTF-16 code units'],
};

for (const [name, [source, reasonCode, message]] of Object.entries(REFUSED)) {
  test(`strings, refused: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, source);
    assert.equal(found.reasonCode, reasonCode, JSON.stringify(found.rejections));
    assert.ok(found.rejections.some((rejection) => rejection.message === message), JSON.stringify(found.rejections));
  });
}

test('a literal of 1,000 code units is accepted, however long its source is', LIMIT, async (t) => {
  for (const literal of ['a'.repeat(1000), '\\u{0061}'.repeat(1000), '\\u{1F600}'.repeat(500)]) {
    assert.deepEqual((await checked(t, fn(`return x === "${literal}";`))).rejections, []);
  }
});

// The literals of the body and of the clauses, in the typed form.
function literals(expression: Expression): string[] {
  switch (expression.kind) {
    case 'literal': return [String(expression.value)];
    case 'binary': return [...literals(expression.left), ...literals(expression.right)];
    case 'conditional': return [expression.condition, expression.whenTrue, expression.whenFalse].flatMap(literals);
    default: return [];
  }
}

test('the typed form has the units that the source names, also lone surrogates', LIMIT, async () => {
  const source = 'export function f(b: boolean): string { return b ? "\\uD800\\x41" : \'\\uDC00\\n\'; }';
  const [found] = await lower(source, [{ symbol: 'f', requires: ['b === true'], ensures: ['result !== "\\uDC00\\n" && result === "\\ud800A"'] }]);
  const { body, ensures } = found as FunctionIr;
  const [last] = body;
  assert.ok(last?.kind === 'return');
  assert.deepEqual(literals(last.value).slice(-2), ['\ud800A', '\udc00\n']);
  assert.deepEqual(literals(ensures[0]!.expression), ['\udc00\n', '\ud800A']);
});

test('a clause compares strings and string fields, also their values at entry', LIMIT, async (t) => {
  const source = 'interface C { s: string }\nexport function f(c: C): string { return c.s; }\n';
  const found = await checked(t, source, { f: { ...NONE, effects: [{ root: 'c', field: 's', mode: 'read' }] } });
  assert.deepEqual(found.rejections, []);
  const [lowered] = await lower(source, [{ symbol: 'f', effects: ['r c.s'], requires: [clause('c.s === "a"').text], ensures: ['result === old(c.s)'] }]);
  assert.equal((lowered as FunctionIr).fields[0]?.type, 'string');
});

// The rules of strings stay apart from semantics/rules.json until the corpus has their cases and their gate
// opens (design "Order of work", step 10). A rule there needs cases that run, and these cannot run.
test('a rule outside semantics/rules.json is one of a closed type', () => {
  const read = (path: string) => readFileSync(new URL(`../../semantics/${path}`, import.meta.url));
  const open = parseJson<{ rules: { id: string }[] }>(read('rules.json'), { maxBytes: 1 << 20, validate: loadSchema('rules') }).rules.map(({ id }) => id);
  const staged = parseJson<{ rules: { id: string; representation: string | null }[] }>(
    read('rules-closed.json'), { maxBytes: 1 << 20, validate: loadSchema('rules-closed') }).rules;
  assert.deepEqual(rules.map(({ id }) => id), [...open, ...staged.map(({ id }) => id)]);
  assert.equal(new Set(rules.map(({ id }) => id)).size, rules.length);
  // A string value comes from a literal, a signature, a modeled field or a call, and each of these asks for the
  // capability of the type.
  // `null` and `undefined` are literals of no base type, so their IDs name the value.
  for (const { id, representation } of staged) {
    // `.length` and the elements of an array have the names that the M6 design gives them, and the two forms of
    // a clause those of the quantifier design.
    assert.ok(id === 'forall' || id === 'exists' || id.endsWith(`-${representation}`) || /^(literal|constant)-(null|undefined)$/.test(id) || id === 'narrow' || id === 'array-length' || /^(read|write|initial)-element(-boolean|-number|-string)?$/.test(id), id);
    // Closed by the type, or, for a form of an open type such as an inferred bigint result, by the rule itself.
    const byType = representation === null ? [] : [capabilityOf(representation === 'tagged' ? 'nullish' : representation === 'array' ? 'bigint[]' : representation)!];
    const gates = [...byType, capabilityOf(id)!];
    assert.ok(gates.some((gate) => !openCapabilities().has(gate)), id);
  }
  assert.equal(ruleFor('===', ['string', 'string'])?.rule.id, 'equal-string');
});
