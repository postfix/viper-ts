// The Viper text of a program with strings (doc/viper-ts-strings-design.md, "Strings").
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { emitPrecondition, emitProgram, stringLiteral } from '../../src/silver/emit.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };
const vpr = (name: string) => readFileSync(new URL(`../../semantics/${name}.vpr`, import.meta.url), 'utf8');

test('a literal is a balanced concatenation of its code units', () => {
  const unit = (code: number) => `js_str_one(js_unit(${code}))`;
  assert.equal(stringLiteral(''), 'js_str_empty()');
  assert.equal(stringLiteral('a'), unit(97));
  assert.equal(stringLiteral('\ud800\u0000'), `js_str_cat(${unit(55296)}, ${unit(0)})`);
  assert.equal(stringLiteral('abc'), `js_str_cat(${unit(97)}, js_str_cat(${unit(98)}, ${unit(99)}))`);
  assert.equal(stringLiteral('abcd'),
    `js_str_cat(js_str_cat(${unit(97)}, ${unit(98)}), js_str_cat(${unit(99)}, ${unit(100)}))`);
});

test('a program with a string has the domains of semantics/string.vpr in front, unchanged', LIMIT, async () => {
  const source = `interface C { s: string }
export function plain(x: string): string { return x === "a" ? x : "b"; }
export function mixed(n: number, c: C): boolean { return c.s !== "" && n < 1; }
export function other(x: bigint): bigint { return x; }`;
  const [plain, mixed, other] = await lower(source, [
    { symbol: 'plain', requires: ['x !== "z"'], ensures: ['result !== "c"'] },
    { symbol: 'mixed', effects: ['r c.s'] },
    { symbol: 'other' },
  ]);
  const unit = (code: number) => `js_str_one(js_unit(${code}))`;
  const { text } = emitProgram(plain!);
  assert.ok(text.startsWith(`${vpr('string')}\nmethod m_plain(v0_x: JSString) returns (r_result: JSString)\n`), text);
  assert.match(text, /\n {2}requires \(v0_x != js_str_one\(js_unit\(122\)\)\)\n/);
  assert.ok(text.includes(`(v0_x == ${unit(97)})`), text);
  assert.ok(emitPrecondition(plain!).text.startsWith(vpr('string')), 'the precondition program');
  const both = emitProgram(mixed!).text;
  assert.ok(both.startsWith(`${vpr('number')}\n${vpr('string')}\nfield `), both);
  assert.match(both, /^field \w+: JSString$/m);
  assert.doesNotMatch(emitProgram(other!).text, /JSString|JSUnit/);
  // No other domain, and no function, axiom or assumption.
  for (const program of [text, both]) {
    const rest = program.replace(`${vpr('number')}\n`, '').replace(`${vpr('string')}\n`, '');
    assert.doesNotMatch(rest, /\b(assume|inhale|exhale|domain|axiom|predicate|while)\b/);
  }
});
