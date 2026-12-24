// The body in temporaries computes what Node computes for the source, and throws where Node throws.
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import type { Expression, Statement, Variable } from '../../src/lower/ir.ts';
import { inTemporaries } from '../../src/lower/temporaries.ts';
import { lower } from './fixtures/lowered.ts';

// A record is an object with fields; `any` keeps the reads and writes of the interpreter short.
type Value = bigint | boolean | number | Record<string, any>;

const OPERATIONS: Record<string, (a: any, b: any) => Value> = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b,
  '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
  '===': (a, b) => a === b, '!==': (a, b) => a !== b,
  // Both operands have been read: in the temporaries form neither of them can throw.
  '&&': (a, b) => a && b, '||': (a, b) => a || b,
};

/** Runs statements in which each assignment holds at most one operation. */
function run(body: Statement[], parameters: Value[]): Value {
  const store = new Map<Variable, Value>();
  const atom = (e: Expression): Value => {
    if (e.kind === 'literal') return e.value;
    assert.equal(e.kind, 'variable', 'an operand that is not a variable or a literal');
    const { variable } = e as Extract<Expression, { kind: 'variable' }>;
    const value = variable.kind === 'parameter' ? parameters[variable.index] : store.get(variable);
    assert.notEqual(value, undefined, `read before assigned: ${variable.kind} ${variable.index}`);
    return value!;
  };
  const operation = (e: Expression): Value => {
    switch (e.kind) {
      case 'unary': return e.operator === '!' ? !atom(e.operand) : -(atom(e.operand) as number);
      case 'binary': return OPERATIONS[e.operator]!(atom(e.left), atom(e.right));
      // Viper computes neither side again: both are variables or literals.
      case 'conditional': return [atom(e.whenTrue), atom(e.whenFalse)][atom(e.condition) ? 0 : 1]!;
      case 'field': return (atom({ kind: 'variable', variable: e.object, type: 'record', span: e.span }) as any)[e.field];
      case 'allocate': return Object.fromEntries(e.fields.map(({ name, value }) => [name, atom(value)]));
      default: return atom(e);
    }
  };
  const list = (statements: Statement[]): { returned: Value } | undefined => {
    for (const s of statements) {
      if (s.kind === 'assign') store.set(s.variable, operation(s.value));
      else if (s.kind === 'write') {
        const value = atom(s.value);
        (atom({ kind: 'variable', variable: s.object, type: 'record', span: s.span }) as any)[s.field] = value;
      }
      else if (s.kind === 'return') return { returned: atom(s.value) };
      else if (s.kind === 'if') {
        const found = list(atom(s.condition) ? s.thenBody : s.elseBody);
        if (found) return found;
      }
    }
    return undefined;
  };
  return list(body)!.returned;
}

const outcome = (call: () => Value) => {
  try {
    return call();
  } catch (error) {
    assert.ok(error instanceof RangeError, String(error));
    return 'throws';
  }
};

const BIGINTS = [-7n, -2n, -1n, 0n, 1n, 2n, 7n];
const NUMBERS = [-Infinity, -2, -0, 0, 0.1, 0.2, 3, NaN];
const BOOLEANS = [false, true];

// The parameters, the result type, the body and the values of each parameter.
const FUNCTIONS: [string, string, string, Value[][]][] = [
  ['a: bigint, b: bigint', 'bigint', 'return b === 0n ? 0n : a / (a / b);', [BIGINTS, BIGINTS]],
  ['a: bigint, b: bigint', 'bigint', 'return a / b % (b - 1n) + -a * b;', [BIGINTS, BIGINTS]],
  ['a: bigint, b: bigint', 'boolean', 'return b !== 0n && a / b > 0n || b === 0n && a % (b + 1n) === 0n;', [BIGINTS, BIGINTS]],
  ['a: bigint, p: boolean', 'boolean', 'return p || a / a === 1n;', [BIGINTS, BOOLEANS]],
  ['a: bigint, p: boolean', 'boolean', 'return (p && a / a === 1n) || !p;', [BIGINTS, BOOLEANS]],
  ['a: bigint, b: bigint', 'bigint', 'return (a > b ? b / a > 0n : a / b > 0n) ? a % b : b % a;', [BIGINTS, BIGINTS]],
  ['a: bigint, b: bigint', 'bigint',
    'let r = a; if (r % 2n === 0n) { r = b !== 0n ? r / b : -r; } else if (r > b) { return r - b; } r = r + r; return r;',
    [BIGINTS, BIGINTS]],
  ['x: number, y: number, p: boolean', 'number', 'x = x + y * 2; return p && x < y ? -x : x / (y - 0.1);',
    [NUMBERS, NUMBERS, BOOLEANS]],
  // Each has a division in one place only, below another operation, so the whole side that holds it has to
  // stay behind its short circuit.
  ['a: bigint, b: bigint', 'bigint', 'return b !== 0n ? -(a / b) : 0n;', [BIGINTS, BIGINTS]],
  ['a: bigint, b: bigint', 'bigint', 'return b !== 0n ? 1n + a / b : 0n;', [BIGINTS, BIGINTS]],
  ['a: bigint, b: bigint', 'bigint', 'return b !== 0n ? (a / b > 0n ? 1n : 2n) : 0n;', [BIGINTS, BIGINTS]],
  ['a: bigint, b: bigint', 'bigint', 'return b !== 0n ? (a > 0n ? a / b : 2n) : 0n;', [BIGINTS, BIGINTS]],
  ['a: bigint, b: bigint', 'bigint', 'return b !== 0n ? (a > 0n ? 2n : a / b) : 0n;', [BIGINTS, BIGINTS]],
];

test('the temporaries form gives what Node gives for the source', { timeout: 600_000 }, async () => {
  const sources = FUNCTIONS.map(([parameters, result, body], i) => `function f${i}(${parameters}): ${result} { ${body} }`);
  const lowered = await lower(sources.join('\n'), FUNCTIONS.map((_, i) => ({ symbol: `f${i}` })));
  for (const [i, [, , , values]] of FUNCTIONS.entries()) {
    const real = new Function(`return ${stripTypeScriptTypes(sources[i]!)}`)() as (...args: Value[]) => Value;
    const { body } = inTemporaries(lowered[i]!.body);
    const inputs = values.reduce<Value[][]>((all, next) => all.flatMap((first) => next.map((v) => [...first, v])), [[]]);
    for (const input of inputs) {
      assert.deepStrictEqual(outcome(() => run(body, input)), outcome(() => real(...input)), `${sources[i]} with ${input}`);
    }
  }
});

// The parameters a and b are records, which can be one object, and p is a boolean.
const RECORD_BODIES = [
  'return a.v > 0n && b.v > 0n ? 1n : 0n;',
  'return p || a.v === 1n ? b.w : 0n;',
  'return (p && b.v > a.w) || a.v < 0n ? 1n : 0n;',
  'return a === b && a.v > 0n ? a.w : b.w;',
  'return a.v - b.w * a.w;',
  'return p ? -a.v : b.v;',
  'return !(b.v > 0n) ? 1n : 0n;',
  'a.v = a.v + b.v; return a.v;',
  'a.v = b.w; b.w = a.v + a.v; return a.v > 0n || b.v > 0n ? b.w : a.w;',
  'const c = p ? a : b; c.v = c.v + 1n; return p ? a.v : b.v;',
  'const c = p && a.v > 0n ? a : b; c.v = 5n; return a.v;',
  'if (a.v > b.v) { b.w = a.w; } else if (b.w > 0n) { a.w = -b.w; return a.w; } return b.v;',
  'const c = { w: b.w, v: a.v + b.v }; c.v = c.v + a.w; return c.v * 100n + c.w;',
  'let c = a; c = { v: c.v + 1n, w: p ? c.w : b.w }; c.w = c.w + c.v; return c.w;',
  'const x = a.v; const c = { v: x, w: x }; const d = { v: x, w: x }; c.v = c.v + 1n; return c === d ? 0n : d.v - c.v;',
  // Two choices in one statement: each needs a temporary of its own.
  'return (p ? a : b) === (p ? b : a) ? 1n : 0n;',
];
const PAIRS = [[1n, 2n], [-3n, 5n], [0n, -1n]] as const;

test('fields are read and written in the order in which JavaScript does it', { timeout: 600_000 }, async () => {
  const sources = RECORD_BODIES.map((body, i) =>
    `function f${i}(a: { v: bigint; w: bigint }, b: { v: bigint; w: bigint }, p: boolean): bigint { ${body} }`);
  const lowered = await lower(sources.join('\n'), RECORD_BODIES.map((_, i) => ({ symbol: `f${i}` })));
  for (const [i] of RECORD_BODIES.entries()) {
    const real = new Function(`return ${stripTypeScriptTypes(sources[i]!)}`)() as (...args: unknown[]) => Value;
    const { body, temporaries } = inTemporaries(lowered[i]!.body);
    assert.ok(temporaries.every((t) => ['bigint', 'boolean', 'record'].includes(t.type)));
    for (const [first, second, same, p] of PAIRS.flatMap((first) => PAIRS.flatMap((second) =>
      [false, true].flatMap((same) => [false, true].map((p) => [first, second, same, p] as const))))) {
      const outcomeOf = (call: (args: Value[]) => Value) => {
        const log: string[] = [];
        const object = (name: string, [v, w]: readonly [bigint, bigint]) => new Proxy({ v, w } as Record<string, bigint>, {
          get: (target, field: string) => { log.push(`read ${name}.${field}`); return target[field]; },
          set: (target, field: string, value: bigint) => { log.push(`write ${name}.${field} ${value}`); target[field] = value; return true; },
        });
        const a = object('a', first);
        const result = call([a, same ? a : object('b', second), p]);
        return { result, log };
      };
      assert.deepStrictEqual(outcomeOf((args) => run(body, args)), outcomeOf((args) => real(...args)),
        `${sources[i]} with ${first}, ${second}, ${same}, ${p}`);
    }
  }
});
