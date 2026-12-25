// The check of the text of a program: it accepts what emit.ts writes, and refuses a program whose exit of a
// loop or whose assignment was changed (M4 design "Obligations").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionIr, Statement } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { textProblem } from '../../src/silver/text.ts';
import { lowerControl, type Controlled } from './fixtures/controlled.ts';

const LIMIT = { timeout: 600_000 };
const SOURCE = `interface Cell { value: bigint }
export function bump(a: Cell): bigint { a.value = a.value + 1n; return a.value; }
export function plain(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }
export function endless(): bigint { let k = 0n; while (true) { k = 1n; } return k; }
export function never(): bigint { let k = 0n; while (false) { k = 1n; } return k; }
export function nested(n: bigint, p: boolean): bigint {
  let s = 0n;
  for (let i = 0n; i < n; i = i + 1n) {
    if (p) { for (let j = 0n; p && j < n / 2n; j = j + 1n) { s = s + j; } } else { }
    while (p) { s = s + (i > 0n ? i / i : 0n); }
  }
  return s;
}
export function calls(a: Cell, p: boolean): bigint {
  let c = a;
  while (bump(c) < 3n) { c = { value: 0n }; if (p) { c = a; } bump(a); }
  while (p) { }
  n(a);
  return c.value;
}
export function n(a: Cell): bigint { n2(); return 1n; }
export function n2(): bigint { return 1n; }`;
const CONTRACTS: Controlled[] = [
  { symbol: 'bump', effects: ['w a.value'] },
  { symbol: 'plain', invariants: [['i <= n']] },
  { symbol: 'endless', invariants: [['true']] },
  { symbol: 'never', invariants: [['true']] },
  { symbol: 'nested', invariants: [['true'], ['true'], ['true']] },
  { symbol: 'n2' },
  { symbol: 'n' },
  { symbol: 'calls', effects: ['w a.value'], invariants: [['c.value >= 0n'], ['true']] },
];

const lowered = lowerControl(SOURCE, CONTRACTS);

const assigned = (list: Statement[]): string[] => list.flatMap((s) =>
  s.kind === 'assign' ? [s.variable.name]
    : s.kind === 'if' ? assigned([...s.thenBody, ...s.elseBody])
    : s.kind === 'loop' ? assigned([...s.body, ...s.update]) : []);

function refused(fn: FunctionIr, text: string, what: string): void {
  assert.notEqual(textProblem(text, fn), undefined, `${fn.name}: ${what}\n${text}`);
}

test('every program of the emitter is accepted', LIMIT, async () => {
  for (const fn of await lowered) assert.equal(textProblem(emitProgram(fn).text, fn), undefined, fn.name);
});

const EXIT = /^( +)if \(!(\w+)\) \{\n +goto l_exit(\d+)\n +\}\n/gm;

test('an exit left out, not negated, in a branch or written twice is refused', LIMIT, async () => {
  let exits = 0;
  for (const fn of await lowered) {
    const { text } = emitProgram(fn);
    for (const found of text.matchAll(EXIT)) {
      exits++;
      const [exit, indent, condition, loop] = found as unknown as [string, string, string, string];
      const changed = (to: string) => text.slice(0, found.index) + to + text.slice(found.index + exit.length);
      refused(fn, changed(''), `exit ${loop} left out`);
      refused(fn, changed(exit.replace('!', '')), `exit ${loop} without !`);
      refused(fn, changed(`${indent}if (true) {\n${exit}${indent}}\n`), `exit ${loop} in a branch`);
      refused(fn, changed(exit + exit), `exit ${loop} twice`);
      refused(fn, changed(exit.replace(`l_exit${loop}`, 'l_end')), `exit ${loop} to the end`);
      for (const literal of ['true', 'false']) {
        if (literal !== condition) refused(fn, changed(exit.replace(condition, literal)), `exit ${loop} on !${literal}`);
      }
    }
  }
  assert.equal(exits, 8);
});

test('a label of a loop left out, a second while and a jump out of another place are refused', LIMIT, async () => {
  for (const fn of await lowered) {
    const { text } = emitProgram(fn);
    for (const [label] of text.matchAll(/^ +label l_(loop|exit)\d+\n/gm)) {
      refused(fn, text.replace(label, ''), `${label.trim()} left out`);
      refused(fn, text.replace(label, label + label), `${label.trim()} twice`);
    }
    if (!text.includes('while (true)')) continue;
    refused(fn, text.replace('while (true)', 'while (false)'), 'while (false)');
    refused(fn, text.replace('  label l_end\n', '  while (true)\n  {\n  }\n  label l_end\n'), 'a second while');
    refused(fn, text.replace('  label l_end\n', '  goto l_exit0\n  label l_end\n'), 'another jump');
  }
});

test('each assignment left out is refused, also the update of a for', LIMIT, async () => {
  for (const fn of await lowered) {
    const { text } = emitProgram(fn);
    let found = 0;
    for (const line of text.matchAll(/^ +([cv]\d+_\w+) := .*\n/gm)) {
      found++;
      const changed = text.slice(0, line.index) + text.slice(line.index + line[0].length);
      refused(fn, changed, `${line[0].trim()} left out`);
    }
    // One line for each assignment of the typed form.
    assert.equal(found, assigned(fn.body).length, fn.name);
  }
});
