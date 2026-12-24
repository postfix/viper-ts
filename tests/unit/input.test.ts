import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalInput, checkInput, fromFile, heapText, inputText, isTooLarge, toFile, type Input } from "../../src/evidence/input.ts";
import type { Parameter } from "../../src/frontend/subset.ts";
import type { Value } from "../../src/values.ts";

const big = (value: bigint): Value => ({ type: "bigint", value: String(value) });
const ref = (name: string) => ({ type: "record" as const, ref: name });
const cell = (name: string): Parameter => ({ name, type: "record", fields: [{ name: "value", type: "bigint" }] });
const CELLS = [cell("a"), cell("b")];
const object = (id: string, value = -1n) => ({ id, fields: { value: big(value) } });
const shared: Input = { arguments: [ref("o0"), ref("o0")], objects: [object("o0")] };
const two: Input = { arguments: [ref("o0"), ref("o1")], objects: [object("o0"), object("o1")] };

test("a list of values is an input without objects, and goes back to the list", () => {
  assert.deepEqual(fromFile([big(1n)]), { arguments: [big(1n)], objects: [] });
  assert.deepEqual(toFile(fromFile([big(1n)])), [big(1n)]);
  assert.deepEqual(toFile({ arguments: [], objects: [] }), []);
});

test("an input with a record keeps the object form", () => {
  assert.equal(fromFile(shared), shared);
  assert.equal(toFile(shared), shared);
});

test("a fitting input has no problem", () => {
  assert.equal(checkInput(shared, CELLS), null);
  assert.equal(checkInput(two, CELLS), null);
  assert.equal(checkInput(fromFile([big(1n)]), [{ name: "x", type: "bigint" }]), null);
  const scalarBetween: Input = { arguments: [ref("o0"), big(2n), ref("o1")], objects: [object("o0"), object("o1")] };
  assert.equal(checkInput(scalarBetween, [cell("a"), { name: "n", type: "bigint" }, cell("b")]), null);
  // A record without a modeled field is an object without fields.
  assert.equal(checkInput({ arguments: [ref("o0")], objects: [{ id: "o0", fields: {} }] }, [{ name: "a", type: "record", fields: [] }]), null);
  // A shared object has the fields that the types of its parameters declare, together.
  const other: Parameter = { name: "b", type: "record", fields: [{ name: "open", type: "boolean" }] };
  const both = { id: "o0", fields: { value: big(1n), open: { type: "boolean" as const, value: true } } };
  assert.equal(checkInput({ arguments: [ref("o0"), ref("o0")], objects: [both] }, [cell("a"), other]), null);
});

test("each fault of an input is named", () => {
  const faults: [string, Input, RegExp][] = [
    ["number of arguments", { arguments: [ref("o0")], objects: [object("o0")] }, /needs 2 values/],
    ["a scalar for a record", { arguments: [big(1n), ref("o0")], objects: [object("o0")] }, /needs a record for a/],
    ["repeated ID", { arguments: two.arguments, objects: [object("o0"), object("o0")] }, /IDs o0, o1/],
    ["a gap", { arguments: [ref("o0"), ref("o2")], objects: [object("o0"), object("o2")] }, /IDs o0, o1/],
    ["wrong order of use", { arguments: [ref("o1"), ref("o0")], objects: two.objects }, /order/],
    ["unknown object", { arguments: [ref("o0"), ref("o1")], objects: [object("o0")] }, /unknown object o1/],
    ["unused object", { arguments: shared.arguments, objects: two.objects }, /unused object o1/],
    ["missing field", { arguments: shared.arguments, objects: [{ id: "o0", fields: {} }] }, /needs the field value in o0/],
    ["extra field", { arguments: shared.arguments, objects: [{ id: "o0", fields: { value: big(1n), more: big(2n) } }] }, /extra field more in o0/],
    ["__proto__", { arguments: shared.arguments, objects: [{ id: "o0", fields: JSON.parse('{"value":{"type":"bigint","value":"1"},"__proto__":{"type":"bigint","value":"1"}}') }] }, /extra field __proto__/],
    ["wrong type", { arguments: shared.arguments, objects: [{ id: "o0", fields: { value: { type: "boolean", value: true } } }] }, /needs a bigint for the field value of o0/],
  ];
  for (const [name, input, message] of faults) assert.match(checkInput(input, CELLS) ?? "", message, name);
  // A field that the object only inherits is missing.
  const constructor: Parameter = { name: "a", type: "record", fields: [{ name: "constructor", type: "bigint" }] };
  assert.match(checkInput({ arguments: [ref("o0")], objects: [{ id: "o0", fields: {} }] }, [constructor]) ?? "", /needs the field constructor/);
});

test("the canonical JSON tells one shared object from two equal ones", () => {
  const equal: Input = { arguments: [ref("o0"), ref("o1")], objects: [object("o0"), object("o1")] };
  assert.notEqual(canonicalInput(shared), canonicalInput(equal));
  assert.equal(canonicalInput(fromFile([big(1n)])), '[{"type":"bigint","value":"1"}]');
});

test("the text of an input counts values, references, objects, field names and 100 for each", () => {
  assert.equal(inputText(fromFile([big(-12n), { type: "boolean", value: false }])), 3 + 100 + 5 + 100);
  // Two references, one object, one field "value" of "-1".
  assert.equal(inputText(shared), 100 + 100 + 100 + (5 + 2 + 100));
  assert.equal(heapText([]), 0);
  assert.equal(heapText(two.objects), 2 * (100 + 5 + 2 + 100));
  const sized = (digits: number) => fromFile([{ type: "bigint", value: "9".repeat(digits) }]);
  assert.equal(isTooLarge(sized(128 * 1024 - 100)), false);
  assert.equal(isTooLarge(sized(128 * 1024 - 99)), true);
});

test("an object with fewer fields than its parameter declares is refused without a walk over all of them", () => {
  let reads = 0;
  const fields = Array.from({ length: 10_000 }, (_, i) => ({ get name() { reads++; return `f${i}`; }, type: "bigint" as const }));
  const input: Input = { arguments: [{ type: "record", ref: "o0" }], objects: [{ id: "o0", fields: { f0: { type: "bigint", value: "0" } } }] };
  assert.equal(checkInput(input, [{ name: "a", type: "record", fields }]), "needs the field f1 in o0");
  assert.ok(reads <= 10, `${reads} reads`);
});
