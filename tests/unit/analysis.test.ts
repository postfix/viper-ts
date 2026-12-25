import { test } from "node:test";
import assert from "node:assert/strict";
import { divisionsOf, lineCounter, neededOf } from "../../src/analysis.ts";
import type { Callee } from "../../src/lower/lower.ts";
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

// A callee with one `requires` clause and one effect on its second parameter.
const callee: Callee = {
  file: "src/f.ts", symbol: "g", target: 1,
  fn: {
    ...fn([]), effects: [{ id: "effects[0]", parameter: 1, field: "value", mode: "write", span: at(0) }],
    requires: [{ id: "requires[0]", expression: variable, span: at(0) }],
  },
};
const call = (n: number, ...args: Expression[]): Extract<Expression, { kind: "call" }> =>
  ({ kind: "call", callee: 0, arguments: args, type: "bigint", span: at(n) });
const argument = (n: number): Expression => ({ kind: "variable", variable: object, type: "record", span: at(n) });

test("a call needs its argument reads, a check for each effect and clause of the callee, and its transfer", () => {
  const body: Statement[] = [
    { kind: "evaluate", value: call(20, read(1), argument(2)), span: at(20) },
    { kind: "return", value: { kind: "unary", operator: "-", type: "bigint", operand: call(30, literal, argument(3)), span: at(0) }, span: at(0) },
  ];
  const of = (at_: number, arg: number) => [
    { kind: "call_effect", sourceSpan: at(arg), callee: { index: 0, id: "effects[0]" } },
    { kind: "call_requires", sourceSpan: at(at_), callee: { index: 0, id: "requires[0]" } },
    { kind: "call_transfer", sourceSpan: at(at_), callee: { index: 0 } },
  ];
  assert.deepEqual(neededOf({ ...fn(body), callees: [callee] }), [{ kind: "read_effect", sourceSpan: at(1) }, ...of(20, 2), ...of(30, 3)]);
});

test("a loop needs the accesses of its condition, body and update, and the start and the round of each clause", () => {
  const loop: Statement = {
    kind: "loop", index: 0, form: "for", test: [], condition: read(1), span: at(0), scope: [],
    body: [{ kind: "write", object, field: "value", value: read(2), targetSpan: at(3), span: at(0) }],
    update: [{ kind: "assign", variable: local, value: read(4), span: at(0) }],
    invariants: [{ id: "invariants[0].clauses[0]", expression: read(9), span: at(5) }],
  };
  assert.deepEqual(neededOf(fn([loop])), [
    { kind: "read_effect", sourceSpan: at(1) }, { kind: "read_effect", sourceSpan: at(2) }, { kind: "write_effect", sourceSpan: at(3) },
    { kind: "read_effect", sourceSpan: at(4) },
    { kind: "invariant_entry", clauseId: "invariants[0].clauses[0]", sourceSpan: at(5) },
    { kind: "invariant_kept", clauseId: "invariants[0].clauses[0]", sourceSpan: at(5) },
  ]);
});

test("a division in a loop, in a call argument and in an invariant has one obligation each", () => {
  const divide = (n: number): Expression => ({ kind: "binary", operator: "/", type: "bigint", left: literal, right: variable, span: at(n) });
  const loop: Statement = {
    kind: "loop", index: 0, form: "while", test: [], condition: divide(1), span: at(0), scope: [], body: [
      { kind: "evaluate", value: call(2, divide(3)), span: at(2) },
    ],
    update: [{ kind: "assign", variable: local, value: divide(4), span: at(0) }],
    invariants: [{ id: "invariants[0].clauses[0]", expression: divide(5), span: at(5) }],
  };
  const source = (n: number) => ({ kind: "source_division", sourceSpan: at(n) });
  assert.deepEqual(divisionsOf({ requires: [], ensures: [], body: [loop] }), [
    source(1), source(3), source(4), { kind: "contract_division", clauseId: "invariants[0].clauses[0]", sourceSpan: at(5) },
  ]);
});

// The start line of each loop, from one pass over its file.
test("lineCounter gives the line of each position, with every kind of line end", () => {
  const ends = ["\n", "\r", "\r\n", "\u2028", "\u2029"];
  // Long enough that the ends lie on both sides of every mark that the counter keeps.
  const text = Array.from({ length: 4000 }, (_, i) => "x".repeat(i % 7) + ends[i % ends.length]!).join("");
  const lineOf = lineCounter(text);
  for (let at = 0; at <= text.length; at += at < 9000 ? 1 : 97) {
    assert.equal(lineOf(at), text.slice(0, at).split(/\r\n|[\r\n\u2028\u2029]/).length, `at ${at}`);
  }
});

// The reads of the file are counted. The counter gets an object that has only what it may use of a text.
test("lineCounter does not read the file again for each loop", () => {
  const length = 16 * 1024 * 1024;
  let reads = 0;
  const text = { length, charCodeAt: (at: number) => (reads++, at >= 0 && at < length ? 10 : NaN) };
  const lineOf = lineCounter(text as unknown as string);
  reads = 0;
  for (let i = 0; i < 1000; i++) assert.equal(lineOf(length - i), length - i + 1);
  // From the nearest mark on, two reads at most for each place. A pass for each loop would make 16 * 10^9.
  assert.ok(reads <= 1000 * 2 * 4096, `${reads} reads`);
});
