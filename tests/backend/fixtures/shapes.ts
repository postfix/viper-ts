// Every form of semantics/rules.json inside every other, as the typed form that emit.ts writes.
// Silicon's position of an expression depends on the forms at its two ends, so this measures them.
import type { BinaryOperator, Expression, FunctionIr, ValueType, Variable } from '../../../src/lower/ir.ts';

const span = { file: 'contracts.json', startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };

// Makes new parameters and notes the divisors, which a contract has to keep away from zero.
export interface Made { parameters: Variable[]; divisors: Expression[] }

export interface Form {
  name: string;
  type: ValueType;
  operands: ValueType[];
  make(made: Made, operands: Expression[]): Expression;
}

export function variable(made: Made, type: ValueType): Expression {
  const found: Variable = { kind: 'parameter', index: made.parameters.length, name: 'x', type };
  made.parameters.push(found);
  return { kind: 'variable', type, variable: found, span };
}
const literal = (value: bigint | boolean | number): Expression =>
  ({ kind: 'literal', type: typeof value === 'bigint' ? 'bigint' : typeof value === 'number' ? 'number' : 'boolean', value, span });

const binary = (operator: BinaryOperator, of: ValueType, type: ValueType): Form => ({
  name: `${operator}:${of}`, type, operands: [of, of],
  make(made, [left, right]) {
    // Dividing numbers gives no obligation.
    if (of === 'bigint' && (operator === '/' || operator === '%')) made.divisors.push(right!);
    return { kind: 'binary', operator, left: left!, right: right!, type, span };
  },
});
const unary = (operator: '!' | '-', type: ValueType): Form => ({
  name: `unary ${operator}${type === 'number' ? ':number' : ''}`, type, operands: [type],
  make: (_, [operand]) => ({ kind: 'unary', operator, operand: operand!, type, span }),
});
const conditional = (type: ValueType): Form => ({
  name: `?:${type}`, type, operands: ['boolean', type, type],
  make: (_, [condition, whenTrue, whenFalse]) =>
    ({ kind: 'conditional', condition: condition!, whenTrue: whenTrue!, whenFalse: whenFalse!, type, span }),
});
const leaf = (name: string, type: ValueType, make: Form['make']): Form => ({ name, type, operands: [], make });

export const FORMS: Form[] = [
  leaf('boolean variable', 'boolean', (made) => variable(made, 'boolean')),
  leaf('bigint variable', 'bigint', (made) => variable(made, 'bigint')),
  leaf('true', 'boolean', () => literal(true)),
  leaf('false', 'boolean', () => literal(false)),
  leaf('2', 'bigint', () => literal(2n)),
  unary('!', 'boolean'),
  unary('-', 'bigint'),
  binary('&&', 'boolean', 'boolean'),
  binary('||', 'boolean', 'boolean'),
  ...(['<', '<=', '>', '>='] as const).map((operator) => binary(operator, 'bigint', 'boolean')),
  ...(['===', '!=='] as const).flatMap((operator) =>
    (['bigint', 'boolean'] as const).map((of) => binary(operator, of, 'boolean'))),
  ...(['+', '-', '*', '/', '%'] as const).map((operator) => binary(operator, 'bigint', 'bigint')),
  conditional('boolean'),
  conditional('bigint'),
];

export const NUMBER_FORMS: Form[] = [
  leaf('number variable', 'number', (made) => variable(made, 'number')),
  leaf('number 2', 'number', () => literal(2)),
  unary('-', 'number'),
  ...(['<', '<=', '>', '>=', '===', '!=='] as const).map((operator) => binary(operator, 'number', 'boolean')),
  ...(['+', '-', '*', '/'] as const).map((operator) => binary(operator, 'number', 'number')),
  conditional('number'),
];

// `operand` in the place `at` of `form`, with new variables everywhere else.
function around(made: Made, form: Form, at: number, operand: (made: Made) => Expression): Expression {
  return form.make(made, form.operands.map((type, i) => (i === at ? operand(made) : variable(made, type))));
}
const plain = (form: Form) => (made: Made) => form.make(made, form.operands.map((type) => variable(made, type)));

export interface Shape { name: string; make(made: Made): Expression }

/** Boolean expressions: each form in each place of each form, and three deep along both sides. */
export function shapes(forms = FORMS): Shape[] {
  const fitting = (type: ValueType) => forms.filter((form) => form.type === type);
  const found: Shape[] = fitting('boolean').map((form) => ({ name: form.name, make: plain(form) }));
  for (const outer of fitting('boolean')) {
    for (const [at, type] of outer.operands.entries()) {
      for (const inner of fitting(type)) {
        found.push({ name: `${outer.name} [${at}] ${inner.name}`, make: (made) => around(made, outer, at, plain(inner)) });
      }
    }
    for (const side of ['left', 'right']) {
      const end = (form: Form) => (side === 'left' ? 0 : form.operands.length - 1);
      for (const middle of outer.operands.length ? fitting(outer.operands[end(outer)]!) : []) {
        for (const inner of middle.operands.length ? fitting(middle.operands[end(middle)]!) : []) {
          found.push({
            name: `${outer.name} ${side} ${middle.name} ${side} ${inner.name}`,
            make: (made) => around(made, outer, end(outer), (m) => around(m, middle, end(middle), plain(inner))),
          });
        }
      }
    }
  }
  return found;
}

/** One method with `clause` as its postcondition. With `guarded`, no division in it can fail. */
export function method(name: string, shape: Shape, guarded: boolean): FunctionIr {
  const made: Made = { parameters: [], divisors: [] };
  const expression = shape.make(made);
  const zero = literal(0n);
  const requires = (guarded ? made.divisors : []).map((divisor, i) => ({
    id: `requires[${i}]`, span,
    expression: { kind: 'binary', operator: '!==', left: divisor, right: zero, type: 'boolean', span } as Expression,
  }));
  return {
    name, span, parameters: made.parameters, locals: [], returnType: 'boolean', requires,
    ensures: [{ id: 'ensures[0]', span, expression }],
    body: [{ kind: 'return', value: literal(false), span }], fields: [], effects: [],
  };
}
