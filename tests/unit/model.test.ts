import { test } from "node:test";
import assert from "node:assert/strict";
import { readCounterexample as readInput, type ModelParameter } from "../../src/evidence/model.ts";
import type { Effect, FunctionIr, Variable } from "../../src/lower/ir.ts";
import { modelParameters } from "../../src/silver/emit.ts";

// The parameters here are scalars, so the input is its list of arguments.
function readCounterexample(model: Record<string, string> | undefined, parameters: ModelParameter[]) {
  const input = readInput(model, parameters);
  if (input === null) return null;
  assert.deepEqual(input.objects, []);
  return input.arguments;
}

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

const n: ModelParameter = { name: "v0_n", type: "number" };
const numberFor = (text: string) => readCounterexample({ v0_n: text }, [n]);
// (fp sign exponent fraction), as Z3 writes a number: S * 2^63 + E * 2^52 + M.
const fp = (s: string | number, e: string | number, m: string | number) => `(fp (_ bv${s} 1) (_ bv${e} 11) (_ bv${m} 52))`;

test("reads each form of a number", () => {
  for (const [text, bits] of [
    ["(_ NaN 11 53)", "7ff8000000000000"],
    ["(_ +zero 11 53)", "0000000000000000"],
    ["(_ -zero 11 53)", "8000000000000000"],
    ["(_ +oo 11 53)", "7ff0000000000000"],
    ["(_ -oo 11 53)", "fff0000000000000"],
    [fp(0, 1023, 0), "3ff0000000000000"],
    [fp(1, 1024, "2251799813685248"), "c008000000000000"],
    [fp(0, 0, 1), "0000000000000001"],
    [fp(1, 0, 1), "8000000000000001"],
    [fp(0, 1, 0), "0010000000000000"],
    [fp(0, 2046, "4503599627370495"), "7fefffffffffffff"],
    [fp(1, 2046, "4503599627370495"), "ffefffffffffffff"],
  ] as const) {
    assert.deepEqual(numberFor(text), [{ type: "number", value: bits }], text);
  }
});

test("any other text is not a number", () => {
  for (const text of [
    // An infinity and a NaN have their own forms, and so has a zero.
    fp(0, 2047, 0), fp(0, 2047, 1), fp(0, 0, 0), fp(1, 0, 0),
    // M = 2^52 does not fit the fraction.
    fp(0, 1, "4503599627370496"), fp(0, 1, "9999999999999999"), fp(0, 1, "10000000000000000"),
    fp(2, 1, 1), fp(0, "01", 1), fp(0, 1, "01"), fp(0, 10000, 1),
    "1.0", "1", "0", "-0", "(- 5)", "NaN", "Infinity", "true", "", "toString",
    "3ff0000000000000", "(_ NaN 8 24)", "(_ +zero 11 53) ", " (_ NaN 11 53)",
    `${fp(0, 1023, 0)} `, `${fp(0, 1023, 0)}\n`, ` ${fp(0, 1023, 0)}`, "(fp #b0 #b01111111111 #x0000000000000)",
  ]) {
    assert.equal(numberFor(text), null, JSON.stringify(text));
  }
  // The texts of a number are no other value.
  assert.equal(readCounterexample({ v0_x: "(_ +zero 11 53)" }, [x]), null);
  assert.equal(readCounterexample({ v1_flag: "(_ NaN 11 53)" }, [flag]), null);
});

test("an entry value is named by the parameter and the modeled field, and only for a field with an effect", () => {
  const span = { file: "a.ts", startUtf16: 0, endUtf16: 0, startByte: 0, endByte: 0 };
  const parameters: Variable[] = [
    { kind: "parameter", index: 0, name: "n", type: "bigint" },
    { kind: "parameter", index: 1, name: "b", type: "record", fields: ["y", "z"] },
  ];
  const effects: Effect[] = [{ id: "effects[0]", parameter: 1, field: "z", mode: "read", span }];
  const fields = [{ name: "x", type: "bigint" }, { name: "y", type: "boolean" }, { name: "z", type: "number" }] as const;
  const fn = { parameters, effects, fields: [...fields] } as unknown as FunctionIr;
  assert.deepEqual(modelParameters(fn)[1], {
    name: "v1_b", type: "record",
    fields: [{ name: "y", type: "boolean", entry: null }, { name: "z", type: "number", entry: "s1_2" }],
  });
});
