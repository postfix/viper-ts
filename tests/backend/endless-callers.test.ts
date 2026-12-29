// A loop that never ends proves whatever its contract says, also a contradiction, and a caller then proves what it
// likes. Silicon does, and the receipt has to mark every such target.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup, run, type Target } from "../unit/helpers/run.ts";
import { hostTools } from "./helpers/tools.ts";

const LOOPS = `export function spin(): bigint { let i = 0n; while (i !== -1n) { i = i + 1n; } return i; }
export function quiet(): bigint { let j = 0n; while (j !== -1n) { j = j + 1n; } return j; }
export function once(): bigint { let k = 0n; while (k < 3n) { k = k + 1n; } return k; }
`;
const NEAR = `${LOOPS}export function direct(): bigint { return spin(); }
export function second(): bigint { return direct(); }
export function third(): bigint { const x = second(); return x; }
export function dropped(): bigint { spin(); return 777n; }
export function inBranch(c: boolean): bigint { if (c) { return spin(); } return 777n; }
export function behindAnd(c: boolean): boolean { return c && spin() === 5n; }
export function harmless(): bigint { return once(); }
export function left(n: bigint): bigint { return right(n); }
export function right(n: bigint): bigint { return left(n); }
`;
const FAR = `import { spin, once } from "./loops.js";
export function far(): bigint { return spin(); }
export function farther(): bigint { return far(); }
export function farHarmless(): bigint { return once(); }
`;

const startByte = (loop: string) => LOOPS.indexOf(loop);
const looped = (symbol: string, loop: string, counter: string, clause: string, ensures: string[]): Target => ({ file: "src/loops.ts", symbol, ensures,
  invariants: [{ loop: { startByte: startByte(loop), endByte: LOOPS.indexOf(`} return ${counter};`) + 1 }, clauses: [clause] }] });
const near = (symbol: string, ensures = ["result === 777n"]): Target => ({ file: "src/loops.ts", symbol, ensures });
const far = (symbol: string, ensures = ["result === 777n"]): Target => ({ file: "src/far.ts", symbol, ensures });

test("no caller of a loop that never ends is a plain PROVED", { timeout: 900_000 }, async (t) => {
  const targets = [
    looped("spin", "while (i !== -1n)", "i", "i >= 0n", ["result === 1n", "result === 2n"]),
    looped("quiet", "while (j !== -1n)", "j", "true", ["result === -1n"]),
    looped("once", "while (k < 3n)", "k", "k >= 0n && k <= 3n", ["result === 3n"]),
    near("direct"), near("second"), near("third"), near("dropped"), near("inBranch"), near("behindAnd", ["result === false"]),
    near("harmless", ["result === 3n"]), near("left"), near("right"),
    far("far"), far("farther"), far("farHarmless", ["result === 3n"]),
  ];
  const s = setup(t, { files: { "package.json": '{"type":"module"}', "src/loops.ts": NEAR, "src/far.ts": FAR }, targets });
  const { output, receipt } = await run({
    ...s.options,
    lockPath: fileURLToPath(new URL("../../toolchain.lock.json", import.meta.url)),
    configPath: s.write("real.json", JSON.stringify({ schemaVersion: 1, ...hostTools() })),
    runner: undefined,
  });
  const found = Object.fromEntries(receipt!.targets.map(({ target, status, caveats = [] }) => [target.symbol,
    status !== "PROVED" ? status : caveats.map(({ code, callee }) => (callee === undefined ? code : `${code} ${callee}`)).join()]));
  const inherited = "MAY_NOT_END 0,PROVES_FALSE 0";
  // Where the caller's own probe of `false` proves too, it says so beside the mark of the callee.
  const own = `${inherited},PROVES_FALSE`;
  assert.deepEqual(found, {
    spin: "MAY_NOT_END,PROVES_FALSE",
    quiet: "MAY_NOT_END",
    once: "",
    direct: own, second: inherited, third: inherited, dropped: own, inBranch: inherited, behindAnd: inherited,
    harmless: "",
    // Recursion is not supported, so nothing of it is proved.
    left: found["left"], right: found["right"],
    far: own, farther: inherited,
    farHarmless: "",
  }, JSON.stringify(output));
  for (const name of ["left", "right"]) assert.notEqual(receipt!.targets.find(({ target }) => target.symbol === name)!.status, "PROVED", name);
});
