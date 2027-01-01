// The values of Silicon's counterexamples that the candidate inputs are read from.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup, run } from "../unit/helpers/run.ts";
import { hostTools } from "./helpers/tools.ts";

const SOURCE = `export function same(x: string): string { return x; }
export function long(x: string): number { return x.length; }
export function tagged(o: { kind: "a" | "b"; n: bigint }): bigint { return o.n; }
export function either(x: bigint | null, y: string | undefined): boolean { return x === null; }
export function fields(o: { n: bigint | null; s: string | undefined }): boolean { return o.n === null && o.s === undefined; }
`;

test("Silicon's strings and tagged values are read", { timeout: 900_000 }, async (t) => {
  const read = (field: string) => ({ root: "o", field, mode: "read" });
  const s = setup(t, { files: { "src/f.ts": SOURCE }, targets: [
    { symbol: "same", requires: ['x !== ""'], ensures: ['result === "a"'] },
    { symbol: "long", ensures: ["result !== 40"] },
    { symbol: "tagged", ensures: ["result >= 0n"], effects: [read("kind"), read("n")] },
    { symbol: "either", ensures: ["result === true"] },
    { symbol: "fields", ensures: ["result === false"], effects: [read("n"), read("s")] },
  ] });
  const { output, receipt } = await run({
    ...s.options,
    lockPath: fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)),
    configPath: s.write("real.json", JSON.stringify({ schemaVersion: 1, ...hostTools() })),
    runner: undefined,
  });
  for (const { target, status, candidateInputs } of receipt!.targets) {
    assert.equal(status, "NOT_PROVED", target.symbol);
    assert.equal(candidateInputs!.unavailable, undefined, `${target.symbol}: ${JSON.stringify(output)}`);
  }
  const [same, long, tagged, either, fields] = receipt!.targets.map(({ candidateInputs }) => candidateInputs!.inputs[0]!);
  const text = (value: unknown) => (value as { value: string }).value;
  assert.match(text((same as unknown[])[0]), /^([0-9a-f]{4})+$/);
  assert.equal(text((long as unknown[])[0]).length, 160);
  const objects = (input: unknown) => (input as { objects: { fields: Record<string, { type: string; value?: string }> }[] }).objects[0]!.fields;
  assert.match(objects(tagged)["kind"]!.value!, /^006[12]$/);
  assert.equal((either as unknown[]).length, 2);
  assert.deepEqual([objects(fields)["n"]!.type, objects(fields)["s"]!.type], ["null", "undefined"]);
});
