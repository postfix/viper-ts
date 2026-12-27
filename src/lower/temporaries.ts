// Turns each operation of a function body into one assignment to a typed temporary, in the order in which
// JavaScript evaluates them: operands first, the left one before the right one (spec R-SEM-04). Variables
// and literals stay where they stand. Contract clauses stay expressions. A call is such an operation: its
// arguments come first, and what stands before it in the source is read before it (M4 design "Order of
// evaluation"). The condition of a loop is computed by the statements in its `test`.
import type { Expression, Statement, Type, Variable } from './ir.ts';
import { comparesLengths, integralConstant, isLength } from './lengths.ts';

/** Whether JavaScript can throw on this operation itself. Dividing numbers never does. */
export const throws = (e: Expression) =>
  e.kind === 'binary' && (e.operator === '/' || e.operator === '%' || e.operator === '**') && e.type === 'bigint';

// Whether something in `e` must not be computed where JavaScript leaves it unread: an operation that can
// throw, a field read, which has a check that could ask for an effect that the code does not use, or a call,
// which changes objects and has checks of its own. The
// recursion is as deep as the nesting, at most 200 levels.
function mustBeSkipped(e: Expression): boolean {
  switch (e.kind) {
    case 'literal':
    case 'variable': return false;
    case 'unary':
    case 'length':
    case 'array-length':
    case 'wrap': return mustBeSkipped(e.operand);
    case 'binary': return throws(e) || mustBeSkipped(e.left) || mustBeSkipped(e.right);
    case 'conditional': return mustBeSkipped(e.condition) || mustBeSkipped(e.whenTrue) || mustBeSkipped(e.whenFalse);
    case 'field':
    case 'element-field':
    // It has its checks.
    case 'element':
    // It has a check.
    case 'narrow': return true;
    // A literal is only the whole value of a variable, never an operand.
    case 'allocate':
    case 'array-literal': throw new TypeError('a literal inside an expression');
    case 'quantifier': throw new TypeError('a quantifier in a body');
    case 'call': return true;
  }
}

export function inTemporaries(body: Statement[]): { body: Statement[]; temporaries: Variable[] } {
  const temporaries: Variable[] = [];
  // The temporaries of each type, and how many of them the present statement of the source holds. No value in
  // a temporary is read after its statement, so the next one takes the same variables again. With a new
  // variable for every operation, the proof of 1,024 `if` statements took about twice as long.
  const ofType = new Map<Type, Variable[]>();
  const taken = new Map<Type, number>();

  const temporary = ({ type, span }: Expression) => {
    const all = ofType.get(type) ?? [];
    ofType.set(type, all);
    const next = taken.get(type) ?? 0;
    let variable = all[next];
    if (!variable) {
      variable = { kind: 'temporary', index: temporaries.length, name: '', type };
      temporaries.push(variable);
      all.push(variable);
    }
    taken.set(type, next + 1);
    return { variable, read: { kind: 'variable' as const, variable, type, span } };
  };
  // What an update has computed already, for the read of the element that it writes.
  const computed = new Map<Expression, Expression>();
  const assign = (variable: Variable, value: Expression): Statement => ({ kind: 'assign', variable, value, span: value.span });

  // Appends to `out` what computes `e`, and returns the variable or literal that then holds its value.
  function value(e: Expression, out: Statement[]): Expression {
    const known = computed.get(e);
    if (known) return known;
    let operation: Expression;
    switch (e.kind) {
      case 'literal':
      case 'variable': return e;
      // No operation: it stays where it stands.
      case 'wrap': return { ...e, operand: value(e.operand, out) };
      case 'unary':
      case 'length':
      case 'array-length':
      case 'narrow':
        operation = { ...e, operand: value(e.operand, out) };
        break;
      case 'binary': {
        // A length is not put into a temporary where it is compared as an integer.
        if (comparesLengths(e)) {
          const side = (one: Expression) => (isLength(one) ? { ...one, operand: value(one.operand, out) } : one);
          operation = { ...e, left: side(e.left), right: side(e.right) };
          break;
        }
        const left = value(e.left, out);
        // JavaScript may leave the right side of `&&` and `||` unread. Where something there must be skipped, it
        // is computed only in the branch that reads it: `a && b` is `a ? b : false`, `a || b` is `a ? true : b`.
        if ((e.operator === '&&' || e.operator === '||') && mustBeSkipped(e.right)) {
          const decided: Expression = { kind: 'literal', type: 'boolean', value: e.operator === '||', span: e.span };
          return e.operator === '&&' ? branches(e, left, e.right, decided, out) : branches(e, left, decided, e.right, out);
        }
        // A literal count of a shift on bigint, also a negative one, stays where it stands: its value decides the form.
        const count = e.type === 'bigint' && (e.operator === '<<' || e.operator === '>>') &&
          e.right.kind === 'unary' && e.right.operator === '-' && e.right.operand.kind === 'literal';
        operation = { ...e, left, right: count ? e.right : value(e.right, out) };
        break;
      }
      case 'conditional': {
        const condition = value(e.condition, out);
        if (mustBeSkipped(e.whenTrue) || mustBeSkipped(e.whenFalse)) return branches(e, condition, e.whenTrue, e.whenFalse, out);
        // Nothing in either side can be observed, so both are computed and one is chosen.
        operation = { ...e, condition, whenTrue: value(e.whenTrue, out), whenFalse: value(e.whenFalse, out) };
        break;
      }
      // Read once, at its place: a later write must not change what was read.
      case 'field':
        operation = e;
        break;
      case 'element-field': {
        const object = value(e.object, out);
        if (object.kind !== 'variable') throw new TypeError('a field of an element without an object temporary');
        operation = { ...e, kind: 'field', object: object.variable };
        break;
      }
      // The array, then the index, then the checks and the read. An index that is a constant stays as it is
      // written, which says where the element is.
      case 'element': {
        const array = value(e.array, out);
        const constant = e.index.kind === 'literal' || integralConstant(e.index) !== undefined;
        operation = { ...e, array, index: constant ? e.index : value(e.index, out) };
        break;
      }
      // The values in source order, then the object. emit.ts sets the fields in that order.
      case 'allocate':
        operation = { ...e, fields: e.fields.map((field) => ({ name: field.name, value: value(field.value, out) })) };
        break;
      // The values in source order, then the array.
      case 'array-literal':
        operation = { ...e, elements: e.elements.map((element) => value(element, out)) };
        break;
      case 'call':
        operation = { ...e, arguments: e.arguments.map((argument) => value(argument, out)) };
        break;
      case 'quantifier': throw new TypeError('a quantifier in a body');
    }
    const { variable, read } = temporary(operation);
    out.push(assign(variable, operation));
    return read;
  }

  // An `if` whose branches compute one side each into the same temporary.
  function branches(e: Expression, condition: Expression, whenTrue: Expression, whenFalse: Expression, out: Statement[]): Expression {
    const { variable, read } = temporary(e);
    const [thenBody, elseBody] = [whenTrue, whenFalse].map((side) => {
      const list: Statement[] = [];
      list.push(assign(variable, value(side, list)));
      return list;
    }) as [Statement[], Statement[]];
    out.push({ kind: 'if', condition, thenBody, elseBody, span: e.span });
    return read;
  }

  function list(statements: Statement[]): Statement[] {
    const out: Statement[] = [];
    for (const s of statements) {
      // The condition of an `if` is read before the statements of its branches, which may take it again.
      taken.clear();
      if (s.kind === 'loop') {
        // Its `init` stands before it. The condition is read directly after `test`.
        const test: Statement[] = [];
        const condition = value(s.condition, test);
        out.push({ ...s, test, condition, body: list(s.body), update: list(s.update) });
      } else if (s.kind === 'evaluate') {
        // The dropped result goes into a temporary: the operation itself is the statement.
        value(s.value, out);
      } else if (s.kind === 'write-element-field') {
        const object = value(s.object, out);
        if (object.kind !== 'variable') throw new TypeError('a field of an element without an object temporary');
        computed.set(s.object, object);
        out.push({ ...s, kind: 'write', object: object.variable, value: value(s.value, out) });
        computed.clear();
      } else if (s.kind === 'write-element') {
        // The array, then the index, then the value. An update reads the element by the same two expressions,
        // which are computed only here.
        const array = value(s.array, out);
        const index = s.index.kind === 'literal' || integralConstant(s.index) !== undefined ? s.index : value(s.index, out);
        if (s.update) computed.set(s.array, array).set(s.index, index);
        out.push({ ...s, array, index, value: value(s.value, out) });
        computed.clear();
      } else if (s.kind === 'if') {
        const condition = value(s.condition, out);
        out.push({ ...s, condition, thenBody: list(s.thenBody), elseBody: list(s.elseBody) });
      } else {
        // Also of a write, whose object is a variable: no expression assigns one, so it is the same
        // object before and after the value.
        const computed = value(s.value, out);
        if (s.kind === 'assign' && s.value.kind === 'array-literal' && computed.kind === 'variable') {
          if (s.variable.literals) computed.variable.literals = s.variable.literals;
          if (s.variable.nullable) computed.variable.nullable = s.variable.nullable;
        }
        out.push({ ...s, value: computed });
      }
    }
    return out;
  }

  return { body: list(body), temporaries };
}
