// A variable that gets another array literal: the true claim is proved and the false one is not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup, run } from "../unit/helpers/run.ts";
import { hostTools } from "./helpers/tools.ts";

const BODIES = {
  straight: "function NAME(): bigint { let a = [1n]; a = [2n, 3n]; return a[1]; }",
  branch: "function NAME(p: boolean): number { let a = [1n]; if (p) { a = [2n, 3n]; } return a.length; }",
  loop: "function NAME(n: bigint): bigint { let a = [n]; let i = 0; while (i < a.length) { a = [n, n]; i++; } return 0n; }",
};
// The clause, and whether it holds for every input.
const CASES = [
  ["straight", "result === 3n", true], ["straight", "result === 1n", false],
  ["branch", "p ? result === 2 : result === 1", true], ["branch", "result === 1", false],
  ["loop", "result === 0n", true], ["loop", "result === 1n", false],
] as const;

test("claims about a variable that gets another array literal are decided", { timeout: 900_000 }, async (t) => {
  let source = "";
  const targets = CASES.map(([body, clause], index) => {
    const name = `${body}_${index}`;
    const from = source.length;
    source += `export ${BODIES[body].replace("NAME", name)}\n`;
    const start = source.indexOf("while (", from);
    const invariants = start < 0 ? [] : [{ loop: { startByte: start, endByte: source.indexOf("}", start) + 1 }, clauses: ["true"] }];
    return { symbol: name, ensures: [clause], invariants };
  });
  const s = setup(t, { files: { "src/f.ts": source }, targets });
  const { output } = await run({
    ...s.options,
    timeoutMs: 120_000,
    lockPath: fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)),
    configPath: s.write("real.json", JSON.stringify({ schemaVersion: 1, ...hostTools() })),
    runner: undefined,
  });
  assert.deepEqual(output.targets.map(({ status }) => status), CASES.map(([, , holds]) => (holds ? "PROVED" : "NOT_PROVED")), JSON.stringify(output));
});
