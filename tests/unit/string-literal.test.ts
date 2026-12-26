// The value of a string literal, decoded from its source text (doc/viper-ts-strings-design.md, "Literal
// values"). Node is the oracle.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stringLiteralValue } from '../../src/frontend/string-literal.ts';
import { stringText } from '../../src/values.ts';

const node = (source: string): string => new Function(`"use strict"; return ${source};`)() as string;

const BODIES = [
  '', 'a', 'abc def', '\\b\\t\\n\\v\\f\\r', '\\0', 'a\\0b', '\\x41\\xff\\x00', '\\u0041\\uD800', '\\udc00', '\\uD83D\\uDE00',
  '\\u{41}', '\\u{000041}', '\\u{1F600}', '\\u{10FFFF}', '\\u{D800}', '\\\\', '\\"', "\\'", '\\q\\z\\$\\ ', '\\\n', 'a\\\r\nb', '\\\r',
  'a\\\u2028b', 'a\\\u2029b', 'a\u2028b\u2029c', '\u00e9 e\u0301 \u{1F600}', '\\\u{1F600}', '\ud800', '\t\u0000',
];

test('a literal has the units that Node reads from the same source', () => {
  for (const body of BODIES) {
    for (const quote of ['"', "'"]) {
      // The other quote stands for itself.
      const source = `${quote}${body}${quote === '"' ? "'" : '"'}${quote}`;
      assert.equal(stringText(stringLiteralValue(source)), stringText(node(source)), JSON.stringify(source));
    }
  }
});

test('every unit that an escape can name is read as Node reads it', () => {
  for (let unit = 0; unit <= 0xffff; unit += 1) {
    const source = `"\\u${unit.toString(16).padStart(4, '0')}"`;
    assert.equal(stringLiteralValue(source).charCodeAt(0), unit);
  }
});

test('a form that strict code refuses has no value', () => {
  for (const source of ['"\\1"', '"\\8"', '"\\00"', '"\\x4"', '"\\u123"', '"\\u{}"', '"\\u{110000}"', '"a', 'a"', '"a\nb"', '"a\\"', '`a`', '"']) {
    if (!source.startsWith('`')) assert.throws(() => node(source), SyntaxError, source);
    assert.throws(() => stringLiteralValue(source), TypeError, source);
  }
});
