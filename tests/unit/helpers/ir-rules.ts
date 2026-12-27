// The rules that the nodes of a lowered function need, to hold against the rules that the front end recorded: a
// rule that the front end misses would leave a claim without a rule that its program uses.
import assert from 'node:assert/strict';
import type { Expression, FunctionIr, Statement, Variable } from '../../../src/lower/ir.ts';
import { ruleFor, ruleOn, rules } from '../../../src/lower/lower.ts';
import { isArray, isTagged } from '../../../src/values.ts';

// The lowered form has no trace of a block, of an import or of how an update was written, nor of a constant of
// Math, which is a number literal there, or of where a result type comes from.
const UPDATES = ['++', '--', '+=', '-=', '*=', '/=', '%=', '&&=', '||=', '&=', '|=', '^=', '<<=', '>>=', '>>>=', '**='];
const UNSEEN = new Set(['block', 'import-function', 'math-constant-number', 'function-value', 'default-import',
  'global-nan', 'global-infinity', 'number-max-safe-integer', 'number-is-nan', 'number-is-finite', 'number-is-integer', 'number-is-safe-integer', 'object-is-bigint', 'object-is-boolean', 'object-is-number', 'object-is-record', 'object-is-string', 'object-is-tagged',
  ...['bigint', 'boolean', 'number', 'string'].map((type) => `inferred-result-${type}`),
  ...rules.filter(({ syntax }) => syntax !== null && UPDATES.includes(syntax)).map(({ id }) => id)]);

export function loweredRules(fn: FunctionIr): Set<string> {
  const used = new Set<string>();
  if ([...fn.parameters, ...fn.locals].some(({ type, literals, nullable }) => isArray(type) && (literals || nullable))) {
    used.add('tagged-array-domain');
  }
  if ([...fn.parameters, ...fn.locals].some(({ type }) => type === 'record[]')) used.add('record-array-domain');
  const declared = new Set<Variable>();
  const operation = (syntax: string | null, operands: Expression[]) => ruleFor(syntax, operands.map(({ type }) => type))!.rule.id;

  function expression(e: Expression): void {
    switch (e.kind) {
      case 'variable': return;
      case 'literal': {
        if (e.constant !== undefined) used.add(`constant-${e.value === null ? 'null' : e.value === undefined ? 'undefined' : e.type}`);
        if (e.value !== null && e.value !== undefined) return void used.add(ruleFor(null, [], e.type)!.rule.id);
        // `null` and `undefined` take the tagged type that is wanted, without a node of their own.
        if (e.type !== 'nullish') used.add('wrap-tagged');
        return void used.add(e.value === null ? 'literal-null' : 'literal-undefined');
      }
      case 'wrap': used.add('wrap-tagged'); return expression(e.operand);
      case 'narrow': used.add('narrow'); return expression(e.operand);
      case 'length': used.add('length-string'); return expression(e.operand);
      case 'array-length': used.add('array-length'); return expression(e.operand);
      case 'element-field': expression(e.object);
      case 'field': return void used.add(ruleOn('read-field', e.type));
      case 'element': used.add(ruleOn('read-element', e.type)); return [e.array, e.index].forEach(expression);
      case 'unary': used.add(operation(e.operator, [e.operand])); return expression(e.operand);
      case 'binary': {
        const tagged = (e.operator === '===' || e.operator === '!==') && isTagged(e.left.type as 'bigint');
        // The rules of `Object.is` are unseen, and those of a tagged and a record operand have no signatures.
        if (e.operator !== 'Object.is') {
          used.add(tagged ? (e.operator === '===' ? 'equal-tagged' : 'not-equal-tagged') : operation(e.operator, [e.left, e.right]));
        }
        return [e.left, e.right].forEach(expression);
      }
      case 'conditional': {
        const parts = [e.condition, e.whenTrue, e.whenFalse];
        used.add(e.type !== 'record' && isTagged(e.type) ? 'conditional-tagged' : operation(null, parts));
        return parts.forEach(expression);
      }
      case 'quantifier': {
        used.add(e.quantifier);
        return [...e.ranges.flatMap(({ start, end }) => [start, end]), e.body].forEach(expression);
      }
      case 'allocate': {
        used.add('allocate-record');
        for (const { value } of e.fields) {
          used.add(ruleOn('initial-field', value.type));
          expression(value);
        }
        return;
      }
      case 'array-literal': {
        used.add('allocate-array');
        for (const value of e.elements) {
          used.add(ruleOn('initial-element', value.type));
          expression(value);
        }
        return;
      }
      case 'call': {
        used.add(ruleOn('call', e.type));
        for (const argument of e.arguments) {
          used.add(ruleOn('argument', argument.type));
          expression(argument);
        }
      }
    }
  }

  function statement(s: Statement): void {
    switch (s.kind) {
      case 'assign': {
        const { variable, value } = s;
        // The first assignment of a local is its declaration; that of a copy is added by the lowering.
        const first = !declared.has(variable);
        declared.add(variable);
        if (variable.kind === 'copy' && first) return;
        used.add(ruleOn(variable.kind === 'local' && first ? 'declare' : 'assign', variable.type));
        return expression(value);
      }
      case 'write-element-field': expression(s.object);
      case 'write': used.add(ruleOn('write-field', s.value.type)); return expression(s.value);
      // An update reads the element by the array and the index of the write.
      case 'write-element':
        used.add(ruleOn('write-element', s.value.type));
        return (s.update ? [s.value] : [s.array, s.index, s.value]).forEach(expression);
      case 'return': used.add(ruleOn('return', fn.returnType)); return expression(s.value);
      case 'if':
        used.add('if');
        expression(s.condition);
        return [...s.thenBody, ...s.elseBody].forEach(statement);
      case 'loop':
        used.add(s.form);
        expression(s.condition);
        [...s.body, ...s.update].forEach(statement);
        return s.invariants.forEach(({ expression: clause }) => expression(clause));
      case 'evaluate': return expression(s.value);
    }
  }

  fn.body.forEach(statement);
  for (const { expression: clause } of [...fn.requires, ...fn.ensures]) expression(clause);
  return used;
}

export function assertRules(fn: FunctionIr, recorded: Iterable<string>): void {
  const seen = (ids: Iterable<string>) => [...new Set(ids)].filter((id) => !UNSEEN.has(id)).sort();
  assert.deepEqual(seen(recorded), seen(loweredRules(fn)), `the rules of ${fn.name}`);
}
