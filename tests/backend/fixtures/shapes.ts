// Expression forms on bigint, boolean, number and record values, each inside every other, as the typed form
// that emit.ts writes.
// Silicon's position of an expression depends on the forms at its two ends, so this measures them.
import type { BinaryOperator, Expression, FunctionIr, State, Type, ValueType, Variable } from '../../../src/lower/ir.ts';

const span = { file: 'contracts.json', startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };

// Makes new parameters and notes the divisors, which a contract has to keep away from zero. A record parameter
// with a field gets a `read` effect on it.
export interface Made { parameters: Variable[]; divisors: Expression[] }

export interface Form {
  name: string;
  type: Type;
  operands: Type[];
  make(made: Made, operands: Expression[]): Expression;
}

export function variable(made: Made, type: Type): Expression {
  const found: Variable = { kind: 'parameter', index: made.parameters.length, name: 'x', type };
  made.parameters.push(found);
  return { kind: 'variable', type, variable: found, span };
}
const literal = (value: bigint | boolean | number): Expression =>
  ({ kind: 'literal', type: typeof value === 'bigint' ? 'bigint' : typeof value === 'number' ? 'number' : 'boolean', value, span });

const binary = (operator: BinaryOperator, of: Type, type: Type): Form => ({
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
const conditional = (type: Type): Form => ({
  name: `?:${type}`, type, operands: ['boolean', type, type],
  make: (_, [condition, whenTrue, whenFalse]) =>
    ({ kind: 'conditional', condition: condition!, whenTrue: whenTrue!, whenFalse: whenFalse!, type, span }),
});
const leaf = (name: string, type: Type, make: Form['make']): Form => ({ name, type, operands: [], make });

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

// `a.f` or `old(a.f)` of a new record parameter with that one field.
const fieldName = { bigint: 'i', boolean: 'b', number: 'n' } as const;
const field = (type: keyof typeof fieldName, state: State): Form => leaf(`${state} ${type} field`, type, (made) => {
  const name = fieldName[type];
  const object: Variable = { kind: 'parameter', index: made.parameters.length, name: 'r', type: 'record', fields: [name] };
  made.parameters.push(object);
  return { kind: 'field', object, field: name, type, state, span };
});

export const HEAP_FORMS: Form[] = [
  field('boolean', 'current'), field('bigint', 'current'), field('boolean', 'entry'), field('bigint', 'entry'),
  leaf('record variable', 'record', (made) => variable(made, 'record')),
  binary('===', 'record', 'boolean'),
  binary('!==', 'record', 'boolean'),
  conditional('record'),
];
export const NUMBER_FIELD_FORMS: Form[] = [field('number', 'current'), field('number', 'entry')];

// `operand` in the place `at` of `form`, with new variables everywhere else.
function around(made: Made, form: Form, at: number, operand: (made: Made) => Expression): Expression {
  return form.make(made, form.operands.map((type, i) => (i === at ? operand(made) : variable(made, type))));
}
const plain = (form: Form) => (made: Made) => form.make(made, form.operands.map((type) => variable(made, type)));

export interface Shape { name: string; make(made: Made): Expression }

/** Boolean expressions: each form in each place of each form, and three deep along both sides. */
export function shapes(forms = FORMS): Shape[] {
  const fitting = (type: Type) => forms.filter((form) => form.type === type);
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
  const records = made.parameters.filter((parameter) => parameter.fields?.length);
  const fields = (['boolean', 'bigint', 'number'] as const)
    .map((type) => ({ name: fieldName[type], type }))
    .filter(({ name }) => records.some((record) => record.fields!.includes(name)))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const effects = records.map((record, i) => (
    { id: `effects[${i}]`, parameter: record.index, field: record.fields![0]!, mode: 'read' as const, span }));
  return {
    name, span, parameters: made.parameters, locals: [], returnType: 'boolean', requires,
    ensures: [{ id: 'ensures[0]', span, expression }],
    callees: [], body: [{ kind: 'return', value: literal(false), span }], fields, effects,
  };
}
