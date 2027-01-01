// The stand-in must report as checked what Silicon reports, or an ordinary program gives RESULT_INCONSISTENT in a
// test and not for a user.
import assert from "node:assert/strict";
import { test } from "node:test";
import { run, setup, standIn } from "./helpers/run.ts";

test("the stand-in does not report a method without a body as checked", { timeout: 120_000 }, async (t) => {
  const s = setup(t, {
    files: { "src/f.ts": "export function f(n: bigint): bigint { let a = [n]; a = [n, n]; return 0n; }\n" },
    targets: [{ ensures: [] }],
  });
  const { output } = await run({ ...s.options, runner: standIn() });
  assert.deepEqual([output.status, output.reasonCode], ["PROVED", null], JSON.stringify(output));
});
