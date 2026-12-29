// A built-in that is replaced through a computed key: Object.is(x, x) is false when the code runs, and was proved
// true. (The directive that was not seen has no such claim: the lowering checks the type of every value it takes,
// so a hidden type error inside the subset is still refused, as tests/unit/loosened.test.ts shows the directive is.)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup, run } from "../unit/helpers/run.ts";
import { hostTools } from "./helpers/tools.ts";

const IS = "export function h(x: number): boolean { return Object.is(x, x); }\n";
const REPLACES: Record<string, string> = {
  directly: "const k = 'constructor';\n({} as any)[k].is = () => false;",
  "through an object member": "const k = 'constructor';\nconst held = { o: ({} as any)[k] };\nheld.o.is = () => false;",
  "through a return value": "function get(k: string): any { return ({} as any)[k]; }\nget('constructor').is = () => false;",
  "through a typed parameter": "function change(o: { is: unknown }): void { o.is = () => false; }\nconst k = 'constructor';\nchange(({} as any)[k]);",
  "through Reflect.get": "const k = 'constructor';\nReflect.get({}, k).is = () => false;",
};
// The search does not follow the value into a member of an object or out of a function.
const MARKED = new Set(["through an object member", "through a return value"]);

describe("replaced built-ins", { concurrency: 2 }, () => {
  for (const [name, replaces] of Object.entries(REPLACES)) {
    test(`a claim that a replaced Object.is makes false is not PROVED: ${name}`, { timeout: 900_000 }, async (t) => {
      const s = setup(t, {
        files: { "package.json": '{"type":"module"}', "src/is.ts": IS, "src/other.ts": `${replaces}\nexport {};\n` },
        targets: [{ file: "src/is.ts", symbol: "h", ensures: ["result === true"] }],
      });
      const { output } = await run({
        ...s.options,
        lockPath: fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)),
        configPath: s.write("real.json", JSON.stringify({ schemaVersion: 1, ...hostTools() })),
        runner: undefined,
      });
      // Never a plain PROVED: refused, or marked where the value is not followed.
      const [found] = output.targets;
      assert.deepEqual([found!.status, found!.reasonCode, found!.caveats?.map(({ code }) => code)],
        MARKED.has(name) ? ["PROVED", null, ["KEY_NOT_FOLLOWED"]] : ["UNSUPPORTED", "BUILTIN_MAY_CHANGE", undefined], JSON.stringify(output));
    });
  }
});
