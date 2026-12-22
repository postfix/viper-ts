import { test } from "node:test";
import assert from "node:assert/strict";
import { readCounterexample, type ModelParameter } from "../../src/evidence/model.ts";

const x: ModelParameter = { name: "v0_x", type: "bigint" };
const flag: ModelParameter = { name: "v1_flag", type: "boolean" };
const big = "1" + "0".repeat(5000);

test("reads each parameter, in parameter order", () => {
  assert.deepEqual(readCounterexample({ v1_flag: "false", v0_x: "123456789" }, [x, flag]), [
    { type: "bigint", value: "123456789" }, { type: "boolean", value: false },
  ]);
  assert.deepEqual(readCounterexample({ v0_x: "0", v1_flag: "true" }, [x, flag]), [
    { type: "bigint", value: "0" }, { type: "boolean", value: true },
  ]);
  assert.deepEqual(readCounterexample({}, []), []);
});

test("reads negative and very large values", () => {
  assert.deepEqual(readCounterexample({ v0_x: "(- 5)" }, [x]), [{ type: "bigint", value: "-5" }]);
  // Silicon writes a stored literal without the brackets of Z3.
  assert.deepEqual(readCounterexample({ v0_x: "-5" }, [x]), [{ type: "bigint", value: "-5" }]);
  assert.deepEqual(readCounterexample({ v0_x: big }, [x]), [{ type: "bigint", value: big }]);
  assert.deepEqual(readCounterexample({ v0_x: `(- ${big})` }, [x]), [{ type: "bigint", value: `-${big}` }]);
});

test("ignores variables that are not parameters", () => {
  assert.deepEqual(readCounterexample({ v0_x: "1", r_result: "x@1", c0_x: "7", "v0_x@1": "9" }, [x]), [{ type: "bigint", value: "1" }]);
});

test("a missing parameter discards the counterexample", () => {
  assert.equal(readCounterexample(undefined, [x]), null);
  assert.equal(readCounterexample(undefined, []), null);
  assert.equal(readCounterexample({ v0_x: "1" }, [x, flag]), null);
  assert.equal(readCounterexample({ "v0_x@1": "1" }, [x]), null);
  assert.equal(readCounterexample({}, [{ name: "toString", type: "bigint" }]), null);
});

test("text that is not a value of the parameter's type discards the counterexample", () => {
  for (const text of [
    "", "x", "v0_x@1@01", "-0", "-007", "--5", "- 5", "+5", "007", "(- 0)", "(- -5)", "(-5)", "( - 5)", "(- 5) ", "5 ", " 5", "5\n", "1.0", "1/2",
    "0x10", "5n", "true", "(- (- 5))",
  ]) {
    assert.equal(readCounterexample({ v0_x: text }, [x]), null, JSON.stringify(text));
  }
  for (const text of ["", "0", "1", "True", "TRUE", "true ", "$Snap.unit"]) {
    assert.equal(readCounterexample({ v1_flag: text }, [flag]), null, JSON.stringify(text));
  }
});
