// targets/<n>/resolved-contract.json (evidence design "Resolved contract", R-EVD-01).
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvedExpression } from "../../src/evidence/contract.ts";
import { lower } from "./fixtures/lowered.ts";

const LIMIT = { timeout: 600_000 };

test("a resolved clause says the types, the operators and the state of each read", LIMIT, async () => {
  const [fn, record] = await lower(`export function f(x: bigint, p: boolean, n: number): bigint { return x; }
export interface C { value: bigint }
export function g(a: C): bigint { a.value = 1n; return 0n; }`, [
    { symbol: "f", ensures: ["result >= 0n", "!p || -x !== (p ? x : 1n)", "n === 1.5"] },
    { symbol: "g", effects: ["w a.value"], ensures: ["a.value === old(a.value)"] },
  ]);
  assert.deepEqual([...fn!.ensures, ...record!.ensures].map(({ expression }) => resolvedExpression(expression)), [
    "(>= result:bigint 0:bigint)",
    "(|| (! p:boolean) (!== (- x:bigint) (if p:boolean x:bigint 1:bigint)))",
    "(=== n:number 3ff8000000000000:number)",
    "(=== a.value:bigint entry:a.value:bigint)",
  ]);
});
