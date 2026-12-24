// The body in temporaries computes what Node computes for the source, and throws where Node throws.
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import type { Expression, Statement, Variable } from '../../src/lower/ir.ts';
import { inTemporaries } from '../../src/lower/temporaries.ts';
import { lower } from './fixtures/lowered.ts';

type Value = bigint | boolean | number;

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
      default: return atom(e);
    }
  };
  const list = (statements: Statement[]): { returned: Value } | undefined => {
    for (const s of statements) {
      if (s.kind === 'assign') store.set(s.variable, operation(s.value));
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
