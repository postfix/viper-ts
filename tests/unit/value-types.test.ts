// Every value type has an answer in each part that the tests below name: the emitter, the evaluator of
// clauses, also from the file form of an input and of a returned value, the candidates, the counterexample
// reader and the harness. So does a record, which is no VALUE_TYPE. A type that is added to VALUE_TYPES without one of these fails here, instead of
// being treated as another type (M2 design D11). The written type in a source is in subset.test.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { brokenClause, evaluate, clauseEnvironment, satisfies, type Concrete } from '../../src/evaluate.ts';
import { writeWorkFolder } from '../../src/evidence/container.ts';
import { readCounterexample } from '../../src/evidence/model.ts';
import { candidates } from '../../src/evidence/witness.ts';
import type { Clause, Expression, FunctionIr, Variable } from '../../src/lower/ir.ts';
import { emitProgram, modelParameters } from '../../src/silver/emit.ts';
import { numberText, VALUE_TYPES, type Value, type ValueType } from '../../src/values.ts';

interface Sample {
  // The value in JavaScript, in a file and in a counterexample of Silicon; null where none is read from one.
  concrete: Concrete;
  value: Value;
  model: string | null;
}

// -0 for number: its sign is easy to lose on the way.
const SAMPLES: Partial<Record<ValueType, Sample>> = {
  bigint: { concrete: -12345678901234567890n, value: { type: 'bigint', value: '-12345678901234567890' }, model: '(- 12345678901234567890)' },
  boolean: { concrete: false, value: { type: 'boolean', value: false }, model: 'false' },
  number: { concrete: -0, value: { type: 'number', value: numberText(-0) }, model: '(_ -zero 11 53)' },
  // A lone surrogate and a zero unit are easy to lose. A sequence of a counterexample is not decoded.
  string: { concrete: 'a\ud800\0', value: { type: 'string', value: '0061d8000000' }, model: null },
};

const span = { file: 'contracts.json', startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };

// The function returns its argument.
function identity(type: ValueType) {
  const variable: Variable = { kind: 'parameter', index: 0, name: 'x', type };
  const read: Expression = { kind: 'variable', type, variable, span };
  const fn: FunctionIr = {
    name: 'f', span, parameters: [variable], locals: [], returnType: type, requires: [], ensures: [],
    callees: [], body: [{ kind: 'return', value: read, span }], fields: [], effects: [],
  };
  return { fn, read };
}

for (const type of VALUE_TYPES) {
  test(`${type} has a name in the program, a value in a clause, candidates and a counterexample text`, () => {
    const sample = SAMPLES[type];
    assert.ok(sample, `no sample of ${type}`);
    const { concrete, value, model } = sample;
    const { fn, read } = identity(type);
    assert.match(emitProgram(fn).text, new RegExp(String.raw`^method m_f\(v0_x: [A-Z]\w*\) returns \(r_result: [A-Z]\w*\)`, 'm'));
    const literal = { kind: 'literal', type, value: concrete, span } as Expression;
    assert.ok(Object.is(evaluate(literal, clauseEnvironment([])), concrete), 'literal');
    assert.ok(Object.is(evaluate(read, clauseEnvironment([concrete])), concrete), 'variable');
    // Replay and the search read an input and a returned value in the file form.
    const input = { arguments: [value], objects: [] };
    const result: Expression = { kind: 'variable', type, variable: { kind: 'result', index: 0, name: 'result', type }, span };
    const equals = (left: Expression, operator: '===' | '!=='): Clause =>
      ({ id: operator, span, expression: { kind: 'binary', type: 'boolean', operator, left, right: read, span } });
    assert.equal(satisfies([equals(read, '===')], input), true, 'input in the file form');
    assert.equal(brokenClause([equals(result, '===')], input, value, []), null, 'returned value in the file form');
    assert.equal(brokenClause([equals(result, '!==')], input, value, []), '!==', 'broken clause');
    const first = candidates(fn).next().value;
    assert.equal(first?.arguments[0]?.type, type, 'candidates');
    assert.deepEqual(readCounterexample({ v0_x: model ?? 'Seq_1' }, [{ name: 'v0_x', type }]), model === null ? null : input);
  });

  test(`${type} returns unchanged through harness.mjs`, (t) => {
    const sample = SAMPLES[type];
    assert.ok(sample, `no sample of ${type}`);
    const folder = mkdtempSync(join(tmpdir(), 'viper-ts-values-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    writeWorkFolder(folder, Buffer.from('export function f(x) { return x; }\n'));
    const printed = execFileSync(process.execPath, [join(folder, 'harness.mjs')],
      { input: JSON.stringify({ export: 'f', inputs: [[sample.value]] }) });
    assert.deepEqual(JSON.parse(printed.toString()), { index: 0, returned: sample.value });
  });
}

// A record is the one type of a variable that is none of VALUE_TYPES: its values are the fields of objects.
test('record has a name in the program, a slot for each field, a counterexample text and a way through the harness', (t) => {
  const object: Variable = { kind: 'parameter', index: 0, name: 'a', type: 'record', fields: ['value'] };
  const read: Expression = { kind: 'field', object, field: 'value', type: 'bigint', state: 'current', span };
  const fn: FunctionIr = {
    name: 'f', span, parameters: [object], locals: [], returnType: 'bigint', requires: [], ensures: [],
    callees: [], body: [{ kind: 'return', value: read, span }], fields: [{ name: 'value', type: 'bigint' }],
    effects: [{ id: 'effects[0]', parameter: 0, field: 'value', mode: 'read', span }],
  };
  assert.match(emitProgram(fn).text, /^method m_f\(v0_a: Ref\) returns \(r_result: Int\)$/m);
  const first = candidates(fn).next().value;
  assert.deepEqual(first?.arguments, [{ type: 'record', ref: 'o0' }], 'candidates');
  assert.deepEqual(Object.keys(first!.objects[0]!.fields), ['value'], 'one slot for each field');
  const input = { arguments: [{ type: 'record' as const, ref: 'o0' }], objects: [{ id: 'o0', fields: { value: SAMPLES.bigint!.value } }] };
  const model = { v0_a: '$Ref!val!0', s0_0: SAMPLES.bigint!.model! };
  assert.deepEqual(readCounterexample(model, modelParameters(fn)), input, 'counterexample text');
  const folder = mkdtempSync(join(tmpdir(), 'viper-ts-values-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeWorkFolder(folder, Buffer.from('export function f(a) { return a.value; }\n'));
  const printed = execFileSync(process.execPath, [join(folder, 'harness.mjs')], { input: JSON.stringify({ export: 'f', inputs: [input] }) });
  assert.deepEqual(JSON.parse(printed.toString()), {
    index: 0, returned: SAMPLES.bigint!.value, heap: input.objects,
    accesses: [{ operation: 'read', object: 'o0', field: 'value' }], agree: true,
  });
});
