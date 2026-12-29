// A built-in that is replaced through a computed key: Object.is(x, x) is false when the code runs, and was proved
// true. (The directive that was not seen has no such claim: the lowering checks the type of every value it takes,
// so a hidden type error inside the subset is still refused, as tests/unit/loosened.test.ts shows the directive is.)
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup, run } from "../unit/helpers/run.ts";
import { hostTools } from "./helpers/tools.ts";

const IS = "export function h(x: number): boolean { return Object.is(x, x); }\n";
const REPLACES = "const k = 'constructor';\n({} as any)[k].is = () => false;\nexport {};\n";

test("a claim that a replaced Object.is makes false is not PROVED", { timeout: 900_000 }, async (t) => {
  const s = setup(t, {
    files: { "package.json": '{"type":"module"}', "src/is.ts": IS, "src/other.ts": REPLACES },
    targets: [
      // False once other.ts is loaded.
      { file: "src/is.ts", symbol: "h", ensures: ["result === true"] },
    ],
  });
  const { output } = await run({
    ...s.options,
    lockPath: fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)),
    configPath: s.write("real.json", JSON.stringify({ schemaVersion: 1, ...hostTools() })),
    runner: undefined,
  });
  assert.deepEqual(output.targets.map(({ status, reasonCode }) => [status, reasonCode]),
    [["UNSUPPORTED", "BUILTIN_MAY_CHANGE"]], JSON.stringify(output));
});
