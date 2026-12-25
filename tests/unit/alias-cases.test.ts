// The conditions of the emitted program, evaluated for every way in which the record parameters can be the
// same object (M3 design "Alias cases"): each object has exactly one full permission, never two and never
// none, the check of an access holds exactly for an object that a root names, and the frame applies exactly
// to an object that no writer names.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emitProgram } from '../../src/silver/emit.ts';
import { lowerControl } from './fixtures/controlled.ts';
import { lower } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };
const NAMES = 'abcdefg';

/** Each way to split `n` parameters into objects, as the object of each parameter. */
function cases(n: number): number[][] {
  if (n === 0) return [[]];
  return cases(n - 1).flatMap((one) => Array.from({ length: Math.max(-1, ...one) + 2 }, (_, object) => [...one, object]));
}

// A condition of the program: comparisons of two references joined by && and ||, with brackets.
function holds(condition: string, object: (name: string) => number): boolean {
  const code = condition.replace(/(v\d+_\w+) (==|!=) (v\d+_\w+)/g, (_, left: string, operator: string, right: string) =>
    String((object(left) === object(right)) === (operator === '==')));
  assert.match(code, /^(true|false|&&|\|\||[() ])+$/, condition);
  return new Function(`return (${code});`)() as boolean;
}

test('the number of cases is the Bell number', () => {
  assert.deepEqual([2, 3, 4, 5, 6, 7].map((n) => cases(n).length), [2, 5, 15, 52, 203, 877]);
});

// Roots and writers by their positions: all write, only the last one, every second one, and one parameter
// without an effect.
const SHAPES: { name: string; mode: (i: number, n: number) => 'w' | 'r' | null }[] = [
  { name: 'all', mode: () => 'w' },
  { name: 'last', mode: (i, n) => (i === n - 1 ? 'w' : 'r') },
  { name: 'every', mode: (i) => (i % 2 === 0 ? 'w' : 'r') },
  { name: 'bare', mode: (i, n) => (n > 2 && i === 1 ? null : i === 0 ? 'w' : 'r') },
];
const COUNTS = [2, 3, 4, 5, 6, 7];

const functions = COUNTS.flatMap((n) => SHAPES.map(({ name, mode }) => {
  const names = [...NAMES.slice(0, n)];
  const modes = names.map((_, i) => mode(i, n));
  // Every parameter is read, and every one written, so that each has both checks.
  const body = names.map((p) => `${p}.value = ${p}.value;`).join(' ');
  return {
    symbol: `${name}${n}`, n, modes,
    source: `export function ${name}${n}(${names.map((p) => `${p}: { value: bigint }`).join(', ')}): bigint { ${body} return 0n; }`,
    effects: names.flatMap((p, i) => (modes[i] ? [`${modes[i]} ${p}.value`] : [])),
  };
}));

test('in every case of 2 to 7 roots, each object has one permission, and checks and frames fit', LIMIT, async () => {
  const lowered = await lower(functions.map((f) => f.source).join('\n'), functions);
  for (const [i, { symbol, n, modes }] of functions.entries()) {
    const { text } = emitProgram(lowered[i]!);
    const permissions = (word: string) => [...text.matchAll(new RegExp(`^  ${word} (?:\\((.+)\\) ==> )?acc\\((v\\d+_\\w)\\.f0_value\\)$`, 'gm'))]
      .map(([, condition, root]) => ({ condition: condition ?? 'true', root: root! }));
    const checks = [...text.matchAll(/^ *assert \((.*)\)\n *(\w+)(?:\.f0_value)? := (\w+)/gm)];
    const frames = [...text.matchAll(/^  ensures (?:\((.+)\) ==> )?\((v\d+_\w)\.f0_value == old\(\2\.f0_value\)\)$/gm)];
    const roots = modes.flatMap((mode, p) => (mode ? [p] : []));
    assert.equal(permissions('requires').length, roots.length, symbol);
    assert.deepEqual(permissions('ensures'), permissions('requires'), symbol);
    assert.equal(checks.length, 2 * n, symbol);
    assert.equal(frames.length, modes.filter((mode) => mode === 'r').length, symbol);
    for (const one of cases(n)) {
      const object = (name: string) => one[Number(/^v(\d+)_/.exec(name)![1])]!;
      const why = `${symbol} ${one.join('')}`;
      for (const found of new Set(one)) {
        const held = permissions('requires').filter((p) => object(p.root) === found && holds(p.condition, object));
        assert.equal(held.length, roots.some((p) => one[p] === found) ? 1 : 0, `${why}: object ${found}`);
      }
      // A permission whose condition is false for its object was taken by an earlier root.
      for (const [, condition, target, value] of checks) {
        // `t0 := v1_b.f0_value` reads, and `v1_b.f0_value := t0` writes.
        const reads = !/^v\d+_/.test(target!);
        const at = object(reads ? value! : target!);
        const allowed = modes.some((mode, p) => (reads ? mode !== null : mode === 'w') && one[p] === at);
        assert.equal(holds(condition!, object), allowed, `${why}: ${condition}`);
      }
      for (const [, condition, root] of frames) {
        const written = modes.some((mode, p) => mode === 'w' && one[p] === object(root!));
        assert.equal(holds(condition ?? 'true', object), !written, `${why}: frame of ${root}`);
      }
    }
  }
});

// The permission lines of a loop, with record variables that can each be any of the objects.
test('in every alias case of records and variables of a loop, exactly one line holds for each object', LIMIT, async () => {
  const shapes = [2, 3, 4].flatMap((n) => [0, 1, 2, 3].flatMap((m) => SHAPES.map(({ name, mode }) => {
    const names = [...NAMES.slice(0, n)];
    const modes = names.map((_, i) => mode(i, n));
    const locals = Array.from({ length: m }, (_, i) => `let c${i} = a;`).join(' ');
    return {
      symbol: `${name}${n}_${m}`, n, m, modes,
      source: `export function ${name}${n}_${m}(${names.map((p) => `${p}: { value: bigint }`).join(', ')}): bigint {
        ${locals} while (false) { const x = a.value; } return 0n; }`,
      effects: names.flatMap((p, i) => (modes[i] ? [`${modes[i]} ${p}.value`] : [])),
    };
  })));
  const lowered = await lowerControl(shapes.map((f) => f.source).join('\n'),
    shapes.map(({ symbol, effects }) => ({ symbol, effects, invariants: [['true']] })));
  for (const [i, { symbol, n, m, modes }] of shapes.entries()) {
    const { text } = emitProgram(lowered[i]!);
    const lines = [...text.matchAll(/^    invariant (?:\((.+)\) ==> )?acc\((v\d+_\w+)\.f0_value\)$/gm)]
      .map(([, condition, head]) => ({ condition: condition ?? 'true', head: head! }));
    assert.equal(lines.length, modes.filter((mode) => mode !== null).length + m, symbol);
    // Every way in which the parameters and the variables are objects, the parameters first.
    for (const one of cases(n + m)) {
      const object = (name: string) => one[Number(/^v(\d+)_/.exec(name)![1])]!;
      for (const found of new Set(one)) {
        const held = lines.filter((line) => object(line.head) === found && holds(line.condition, object));
        const root = modes.some((mode, p) => mode !== null && one[p] === found);
        // A variable holds the object of a parameter without an effect, or one that no parameter has.
        const made = one.slice(n).includes(found) && !one.slice(0, n).includes(found);
        assert.equal(held.length, root || made ? 1 : 0, `${symbol} ${one.join('')}: object ${found}`);
      }
    }
  }
});
