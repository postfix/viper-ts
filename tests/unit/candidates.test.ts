// The receipt holds the prover's failing inputs also when nothing can run them, as candidates: no result of a
// run of them is known, so they show no violation.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { validateReceipt, type TargetResult } from "../../src/evidence/receipt.ts";
import { refuseEnsures, run, setup, standIn, type Target } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };

// The main program is refused at its postcondition, with this counterexample.
const refusing = (counterexample: Record<string, string>) => standIn((program) =>
  (program.includes("assert false") ? {} : { errors: refuseEnsures(program, { counterexample }) }));

const SIGN = "export function f(x: bigint): bigint {\n  return x;\n}\n";

async function judged(t: Parameters<typeof setup>[0], source: string, target: Target, counterexample: Record<string, string>) {
  const s = setup(t, { files: { "src/f.ts": source }, targets: [target] });
  const { output, receipt } = await run({ ...s.options, runner: refusing(counterexample) });
  return { output, receipt: receipt!, target: receipt!.targets[0]! as TargetResult };
}

describe("candidates", { concurrency: 4 }, () => {

test("without a container engine the receipt holds the prover's input as a candidate that nothing has run", LIMIT, async (t) => {
  const { output, target } = await judged(t, SIGN, { ensures: ["result >= 0n"] }, { v0_x: "(- 7)" });
  // The verdict is that of a rejected proof: a candidate is no violation.
  assert.deepEqual([output.status, output.reasonCode, target.replay!.status], ["NOT_PROVED", "OBLIGATION_REJECTED", "unavailable"]);
  assert.deepEqual(target.candidateInputs, { execution: "not_run", inputs: [[{ type: "bigint", value: "-7" }]] });
});

test("a candidate number keeps NaN and the sign of zero in its 64 bits", LIMIT, async (t) => {
  const source = "export function f(x: number, y: number): number {\n  return y > 0 ? x : y;\n}\n";
  const { target } = await judged(t, source, { ensures: ["result === 1"] }, { v0_x: "(_ NaN 11 53)", v1_y: "(_ -zero 11 53)" });
  assert.deepEqual(target.candidateInputs!.inputs, [[
    { type: "number", value: "7ff8000000000000" }, { type: "number", value: "8000000000000000" },
  ]]);
});

test("a candidate with a record has the object and its fields", LIMIT, async (t) => {
  const source = "export function f(a: { value: bigint }): bigint {\n  return a.value;\n}\n";
  const { target } = await judged(t, source,
    { ensures: ["result >= 0n"], effects: [{ root: "a", field: "value", mode: "read" }] },
    { v0_a: "$Ref!val!0", s0_0: "(- 2)" });
  assert.deepEqual(target.candidateInputs!.inputs, [{
    arguments: [{ type: "record", ref: "o0" }], objects: [{ id: "o0", fields: { value: { type: "bigint", value: "-2" } } }],
  }]);
});

test("a candidate with an array has its length, with default values for elements that the prover does not give", LIMIT, async (t) => {
  const source = "export function f(a: bigint[]): number {\n  return a.length;\n}\n";
  const { target } = await judged(t, source, { ensures: ["result === 0"] }, { v0_a: "$Ref!val!0", e_len0: "2" });
  assert.deepEqual(target.candidateInputs!.inputs, [{
    arguments: [{ type: "record", ref: "o0" }],
    objects: [{ id: "o0", elements: [{ type: "bigint", value: "0" }, { type: "bigint", value: "0" }] }],
  }]);
});

test("an input of the prover that breaks requires is no candidate, and without one there is no field", LIMIT, async (t) => {
  const { target } = await judged(t, SIGN, { requires: ["x > 0n"], ensures: ["result < 0n"] }, { v0_x: "0" });
  assert.equal("candidateInputs" in target, false);
});

test("a run on a container engine reports no candidate: it has run the inputs", LIMIT, async (t) => {
  for (const [ensures, status] of [["result >= 0n", "VIOLATION"], ["result === x", "NOT_PROVED"]] as const) {
    const s = setup(t, { files: { "src/f.ts": SIGN }, targets: [{ ensures: [ensures] }] });
    s.withEngine();
    const { output, receipt } = await run({ ...s.options, runner: refusing({ v0_x: "(- 7)" }) });
    assert.equal(output.status, status);
    assert.equal("candidateInputs" in receipt!.targets[0]!, false, status);
  }
});

test("a receipt takes candidates only for a rejected or undecided target, with inputs of its parameters", LIMIT, async (t) => {
  const { receipt } = await judged(t, SIGN, { ensures: ["result >= 0n"] }, { v0_x: "(- 7)" });
  assert.equal(validateReceipt(receipt), null);
  const copy = structuredClone(receipt);
  copy.targets[0]!.candidateInputs!.inputs = [[{ type: "boolean", value: true }]];
  assert.match(validateReceipt(copy) ?? "", /candidate/);
});

});
