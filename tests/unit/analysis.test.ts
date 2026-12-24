import { test } from "node:test";
import assert from "node:assert/strict";
import { neededOf } from "../../src/analysis.ts";
import type { Expression, FunctionIr, Statement, Variable } from "../../src/lower/ir.ts";

const at = (startByte: number) => ({ file: "src/f.ts", startByte, endByte: startByte + 1, startUtf16: startByte, endUtf16: startByte + 1 });
const object: Variable = { kind: "parameter", index: 0, name: "a", type: "record", fields: ["value"] };
const local: Variable = { kind: "local", index: 1, name: "n", type: "bigint" };
const read = (n: number): Expression => ({ kind: "field", object, field: "value", type: "bigint", state: "current", span: at(n) });
const variable: Expression = { kind: "variable", variable: local, type: "bigint", span: at(0) };
const literal: Expression = { kind: "literal", type: "bigint", value: 1n, span: at(0) };
// Only the body counts here.
const fn = (body: Statement[]): FunctionIr => ({
  name: "f", span: at(0), parameters: [object], locals: [local], returnType: "bigint", requires: [], ensures: [], fields: [], effects: [],
  callees: [], body,
});

test("the accesses of a body are its field reads and field writes, each with the span of its obligation", () => {
  const body: Statement[] = [
    { kind: "assign", variable: local, value: { kind: "unary", operator: "-", type: "bigint", operand: read(1), span: at(0) }, span: at(0) },
    {
      kind: "if", span: at(0),
      condition: { kind: "binary", operator: "<", type: "boolean", left: read(2), right: read(3), span: at(0) },
      thenBody: [{ kind: "write", object, field: "value", value: read(4), targetSpan: at(5), span: at(0) }],
      elseBody: [{
        kind: "assign", variable: local, span: at(0),
        value: { kind: "conditional", type: "bigint", condition: read(6), whenTrue: read(7), whenFalse: read(8), span: at(0) },
      }],
    },
    // The writes that fill a new object have no obligation, the reads for their values have one.
    { kind: "assign", variable: object, value: { kind: "allocate", type: "record", fields: [{ name: "value", value: read(9) }], span: at(0) }, span: at(0) },
    // Neither does a copy of a parameter, which reads no field.
    { kind: "assign", variable: local, value: variable, span: at(0) },
    { kind: "return", value: literal, span: at(0) },
    { kind: "return", value: read(10), span: at(0) },
  ];
  const reads = (...starts: number[]) => starts.map((n) => ({ kind: "read_effect", sourceSpan: at(n) }));
  assert.deepEqual(neededOf(fn(body)), [...reads(1, 2, 3, 4), { kind: "write_effect", sourceSpan: at(5) }, ...reads(6, 7, 8, 9, 10)]);
  assert.deepEqual(neededOf(fn([])), []);
});
