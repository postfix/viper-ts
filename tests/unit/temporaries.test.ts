// The body in temporaries computes what Node computes for the source, and throws where Node throws.
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import type { Expression, Statement, Variable } from '../../src/lower/ir.ts';
import { inTemporaries } from '../../src/lower/temporaries.ts';
import { lowerControl } from './fixtures/controlled.ts';
import { lower } from './fixtures/lowered.ts';

// A record is an object with fields; `any` keeps the reads and writes of the interpreter short.
type Value = bigint | boolean | number | string | Record<string, any>;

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
    if (e.kind === 'literal') return e.value as Value;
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

// A record that notes each read of a field, and the object under it.
const RAW = Symbol('raw');
function noted(name: string, raw: { value: bigint }, log: string[]) {
  return new Proxy(raw, {
    get(target, field) {
      if (field === RAW) return target;
      log.push(`read ${name}.${String(field)}`);
      return Reflect.get(target, field);
    },
  });
}

// Runs a body in temporaries with loops and calls. A call is one step: the callee itself runs without notes.
function traced(body: Statement[], parameters: Value[], call: (callee: number, args: Value[]) => Value, log: string[]) {
  const store = new Map<Variable, Value>();
  const read = (variable: Variable) => (variable.kind === 'parameter' ? parameters[variable.index] : store.get(variable))!;
  const atom = (e: Expression): Value => (e.kind === 'literal' ? e.value as Value : read((e as { variable: Variable }).variable));
  const operation = (e: Expression): Value => {
    switch (e.kind) {
      case 'unary': return e.operator === '!' ? !atom(e.operand) : -(atom(e.operand) as number);
      case 'binary': return OPERATIONS[e.operator]!(atom(e.left), atom(e.right));
      case 'conditional': return [atom(e.whenTrue), atom(e.whenFalse)][atom(e.condition) ? 0 : 1]!;
      case 'field': {
        // Only the records of the parameters are noted, as in Node.
        if (e.object.kind === 'parameter') log.push(`read ${e.object.name}.${e.field}`);
        return (read(e.object) as Record<string, any>)[e.field];
      }
      case 'allocate': return Object.fromEntries(e.fields.map(({ name, value }) => [name, atom(value)]));
      case 'call': return call(e.callee, e.arguments.map(atom));
      default: return atom(e);
    }
  };
  let rounds = 0;
  const list = (statements: Statement[]): { returned: Value } | undefined => {
    for (const s of statements) {
      if (s.kind === 'assign') store.set(s.variable, operation(s.value));
      else if (s.kind === 'write') (read(s.object) as Record<string, any>)[s.field] = atom(s.value);
      else if (s.kind === 'return') return { returned: atom(s.value) };
      else if (s.kind === 'if') {
        const found = list(atom(s.condition) ? s.thenBody : s.elseBody);
        if (found) return found;
      } else if (s.kind === 'loop') {
        for (;;) {
          assert.ok(rounds++ < 100);
          list(s.test);
          if (!atom(s.condition)) break;
          list(s.body);
          list(s.update);
        }
      } else assert.fail('a dropped call is in no temporary');
    }
    return undefined;
  };
  return list(body)!.returned;
}

const CALLEES = `interface Cell { value: bigint }
export function bump(a: Cell): bigint { a.value = a.value + 1n; return a.value; }
export function minus(x: bigint, y: bigint): bigint { return x - y; }
`;
const CALLED: [string, string][] = [
  ['operands', 'return a.value - bump(a) + a.value * bump(b);'],
  ['and_or', 'if (p && bump(a) > 0n || b.value > 2n && bump(b) > 0n || bump(a) < 0n) { return a.value; } return b.value;'],
  ['conditional', 'return p ? bump(a) + b.value : a.value + bump(b);'],
  ['calls', 'return minus(a.value, bump(a)) * minus(bump(b), b.value) + minus(minus(bump(a), a.value), bump(b));'],
  ['write', 'a.value = bump(a) + a.value; b.value = bump(b); return a.value;'],
  ['literal', 'const c = { value: a.value }; const d = { value: bump(a) }; const e = { value: a.value }; return c.value - d.value + e.value;'],
  ['condition', 'while (a.value < 6n && bump(a) < b.value + 4n) { bump(b); } return a.value;'],
  ['update', 'let s = 0n; for (let i = bump(a); i < bump(b) + 3n; i = i + bump(a)) { s = s + a.value; } return s;'],
  ['dropped', 'bump(a); minus(a.value, bump(b)); return b.value;'],
];

test('the typed form reads and calls in the order in which Node does, also in the condition of a loop', { timeout: 600_000 }, async () => {
  const source = CALLEES + CALLED.map(([name, body]) =>
    `export function ${name}(a: Cell, b: Cell, p: boolean): bigint { ${body} }`).join('\n');
  const invariants = (body: string) => (/\b(while|for) \(/.test(body) ? [['true']] : []);
  const lowered = await lowerControl(source, [
    { symbol: 'bump', effects: ['w a.value'] }, { symbol: 'minus' },
    ...CALLED.map(([symbol, body]) => ({ symbol, effects: ['w a.value', 'w b.value'], invariants: invariants(body) })),
  ]);
  for (const [i, [name, body]] of CALLED.entries()) {
    const fn = lowered[i + 2]!;
    const { body: temporaries } = inTemporaries(fn.body);
    const java = new Function('a', 'b', 'p', 'bump', 'minus', body) as (...args: unknown[]) => Value;
    for (const [x, y, same, p] of [[0n, 0n, false, true], [1n, 4n, false, false], [2n, 2n, true, true], [-1n, 3n, true, false]] as const) {
      const why = `${name} with ${x}, ${y}, ${same}, ${p}`;
      const run = (typed: boolean) => {
        const log: string[] = [];
        const a = { value: x as bigint };
        const b = same ? a : { value: y as bigint };
        const bump = (cell: any) => {
          const raw = cell[RAW] ?? cell;
          log.push(`call bump(${raw === a ? 'a' : 'b'})`);
          return ++raw.value === undefined ? 0n : raw.value;
        };
        const minus = (l: bigint, r: bigint) => {
          log.push(`call minus(${l}, ${r})`);
          return l - r;
        };
        const result = typed
          ? traced(temporaries, [a, b, p], (callee, args) => (fn.callees[callee]!.symbol === 'bump'
            ? bump(args[0]) : minus(args[0] as bigint, args[1] as bigint)), log)
          : java(noted('a', a, log), same ? noted('b', a, log) : noted('b', b, log), p, bump, minus);
        return { result, log, a: a.value, b: b.value };
      };
      assert.deepEqual(run(true), run(false), why);
    }
  }
});
