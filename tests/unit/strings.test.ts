// The type string outside the proof (doc/viper-ts-strings-design.md, "Values in files"): evaluation, the
// forms in files, the witness candidates, the trace and the capability.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { brokenClause, clauseEnvironment, evaluate, satisfies, Work } from "../../src/evaluate.ts";
import { capabilitiesOf } from "../../src/frontend/capabilities.ts";
import type { Parameter } from "../../src/frontend/subset.ts";
import { checkInput } from "../../src/evidence/input.ts";
import { readCounterexample } from "../../src/evidence/model.ts";
import { candidates, checkWitnesses, readWitnesses } from "../../src/evidence/witness.ts";
import { stringText, type Value } from "../../src/values.ts";
import type { BinaryOperator, Expression, FunctionIr, Variable } from "../../src/lower/ir.ts";

const span = { file: "src/f.ts", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const text = (value: string): Value => ({ type: "string", value: stringText(value) });
const lit = (value: string): Expression => ({ kind: "literal", value, type: "string", span });
const S: Variable = { kind: "parameter", index: 0, name: "s", type: "string" };
const read: Expression = { kind: "variable", variable: S, type: "string", span };
const bin = (operator: BinaryOperator, left: Expression, right: Expression): Expression =>
  ({ kind: "binary", operator, left, right, type: "boolean", span });
const clause = (expression: Expression) => ({ id: "requires[0]", expression, span });
const input = (value: string) => ({ arguments: [text(value)], objects: [] });

test("=== and !== on strings compare the code units, as Node does", () => {
  const samples = ["", "a", "b", "ab", "\ud800", "\udc00", "\ud83d\ude00", "\u00e9", "e\u0301", "a\u0000"];
  for (const a of samples) {
    for (const b of samples) {
      assert.equal(evaluate(bin("===", lit(a), lit(b)), clauseEnvironment([])), a === b);
      assert.equal(evaluate(bin("!==", read, lit(b)), clauseEnvironment([a])), a !== b);
    }
  }
});

test("a string argument and a string result are decoded from their hex digits", async () => {
  const lone = "a\ud800";
  assert.equal(await satisfies([clause(bin("===", read, lit(lone)))], input(lone)), true);
  assert.equal(await satisfies([clause(bin("===", read, lit(lone)))], input("a")), false);
  const result: Variable = { kind: "result", index: -1, name: "result", type: "string" };
  const same = clause(bin("===", { kind: "variable", variable: result, type: "string", span }, read));
  assert.equal(await brokenClause([same], input(lone), text(lone), []), null);
  assert.equal(await brokenClause([same], input(lone), text("a"), []), "requires[0]");
});

test("a comparison of long strings costs work by their length", () => {
  const long = "x".repeat(6400);
  const work = new Work();
  evaluate(bin("===", lit(long), lit(long)), clauseEnvironment([]), work);
  assert.equal(work.used, 3 + 100);
});

test("an input has a string for a string parameter", () => {
  const parameters = [{ name: "s", type: "string" }] as Parameter[];
  assert.equal(checkInput(input("a"), parameters), null);
  assert.equal(checkInput({ arguments: [{ type: "bigint", value: "1" }], objects: [] }, parameters), "needs a string for s");
  assert.equal(checkWitnesses([input("a".repeat(10_000))], parameters), null);
});

test("a witness file holds a string as four lowercase hex digits for each code unit, at most 10,000 units", async () => {
  const file = (value: string) => Buffer.from(JSON.stringify(
    { schemaVersion: 1, targets: [{ file: "src/f.ts", symbol: "f", inputs: [[{ type: "string", value }]] }] }));
  const contracts = [{ file: "src/f.ts", symbol: "f" }] as Parameters<typeof readWitnesses>[1];
  for (const good of ["", "0061", "d800dc00", stringText("x".repeat(10_000))]) {
    assert.deepEqual(await readWitnesses(file(good), contracts), [[{ arguments: [{ type: "string", value: good }], objects: [] }]]);
  }
  for (const bad of ["61", "00610", "004G", "D800", stringText("x".repeat(10_001))]) {
    await assert.rejects(readWitnesses(file(bad), contracts), { reasonCode: "INVALID_WITNESS_FILE" }, bad.slice(0, 20));
  }
});

test("the candidates of a string parameter are its literals, then the fixed strings", () => {
  const fn: FunctionIr = {
    name: "f", span, parameters: [S], locals: [], returnType: "string",
    // Written with `!`: `s !== "red"` would take "red" out of the list.
    requires: [clause({ kind: "unary", operator: "!", operand: bin("===", read, lit("red")), type: "boolean", span })], ensures: [clause(bin("===", read, lit("a")))],
    body: [{ kind: "return", value: lit("blue"), span }], fields: [], effects: [], callees: [],
  };
  assert.deepEqual([...candidates(fn)].map((found) => found.arguments[0]), ["red", "a", "blue", "", "\ud800"].map(text));
});

test("a counterexample of Silicon gives no value of a string", () => {
  assert.equal(readCounterexample({ v0_s: "Seq(1)" }, [{ name: "v0_s", type: "string" }]), null);
});

// The state of its gate is that of semantics/qualification.json, which qualification.test.ts holds to the evidence.
test("a string needs the capability scalar.string", () => {
  assert.deepEqual(capabilitiesOf([], ["string"]).capabilities, ["scalar.string"]);
  // The three schemas that list the capabilities.
  for (const name of ["rules", "qualification", "command-output"]) {
    const schema = readFileSync(new URL(`../../schemas/${name}.schema.json`, import.meta.url), "utf8");
    assert.match(schema, /"scalar\.string"/, name);
  }
});
