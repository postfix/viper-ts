// `analyze` says for each target whether `verify` would start its proof, and runs none.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSchema } from "../../src/json.ts";
import { analyzeProject } from "../../src/verify.ts";
import { setup, type Target } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const validate = loadSchema("command-output");
const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));

const SOURCE = `export function id(x: bigint): bigint { return x; }
export function count(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }
export function twice(n: bigint): bigint { return count(n) + count(n); }
export function last(a: bigint): bigint { for (const x of [a]) { return x; } return a; }
export function after(a: bigint): bigint { return last(a); }
`;

const target = (symbol: string, more: Target = {}): Target => ({ file: "src/f.ts", symbol, ensures: [], ...more });

async function analyzed(t: Parameters<typeof setup>[0], targets: Target[], source = SOURCE) {
  const s = setup(t, { files: { "src/f.ts": source }, targets });
  // A proof would need the runner.
  const runner = () => assert.fail("analyze started the runner");
  const { output, exitCode } = await analyzeProject({ ...s.options, runner });
  assert.equal(validate(output), null, JSON.stringify(output));
  assert.equal(existsSync(s.options.out), false);
  return { output, exitCode };
}

describe("analyze", { concurrency: 4 }, () => {

test("targets that verify would prove are SUPPORTED, also callers of them", LIMIT, async (t) => {
  const { output, exitCode } = await analyzed(t, [target("id")]);
  assert.deepEqual([exitCode, output], [0, {
    status: "SUPPORTED", reasonCode: null, diagnostics: [], targets: [{ file: "src/f.ts", symbol: "id", support: "SUPPORTED", reasonCode: null }],
  }]);
});

test("a missing invariant, also that of a callee, is told apart from unsupported code", LIMIT, async (t) => {
  const { output, exitCode } = await analyzed(t, ["id", "count", "twice", "last", "after"].map((symbol) => target(symbol)));
  assert.deepEqual(output.targets.map(({ symbol, support, reasonCode, blockedBy }) => [symbol, support, reasonCode, blockedBy?.map((one) => one.symbol)]), [
    ["id", "SUPPORTED", null, undefined],
    ["count", "MISSING_INVARIANT", "MISSING_INVARIANT", undefined],
    ["twice", "MISSING_INVARIANT", "INVALID_CALLEE", ["count"]],
    ["last", "UNSUPPORTED", "UNSUPPORTED_SYNTAX", undefined],
    ["after", "UNSUPPORTED", "UNSUPPORTED_CALL", ["last"]],
  ]);
  assert.deepEqual([exitCode, output.status, output.reasonCode], [2, "UNSUPPORTED", "UNSUPPORTED_SYNTAX"]);
  // The place of the loop without an invariant, and of the call.
  const at = (symbol: string) => output.targets.find((one) => one.symbol === symbol)!.diagnostics![0]!.span!.startByte;
  assert.equal(at("count"), SOURCE.indexOf("while"));
  assert.equal(at("twice"), SOURCE.indexOf("count(n) + count(n)"));
});

test("a clause that is no boolean expression of the target is INPUT_ERROR", LIMIT, async (t) => {
  const { output, exitCode } = await analyzed(t, [target("id", { ensures: ["result >="] })]);
  assert.deepEqual([exitCode, output.status, output.reasonCode, output.targets[0]!.support],
    [2, "INPUT_ERROR", "INVALID_CONTRACT", "INPUT_ERROR"]);
});

test("a reason of the whole run is that of every target", LIMIT, async (t) => {
  const { output, exitCode } = await analyzed(t, [target("id"), target("count")], "export function id(x: bigint): number { return x; }\n");
  assert.deepEqual([exitCode, output.status, output.reasonCode], [2, "INPUT_ERROR", "TYPE_ERROR"]);
  assert.deepEqual(output.targets.map((one) => [one.support, one.reasonCode]), [["INPUT_ERROR", "TYPE_ERROR"], ["INPUT_ERROR", "TYPE_ERROR"]]);
  assert.ok(output.diagnostics.length > 0);
});

test("the command line takes --project and --contracts, and nothing that only a proof uses", () => {
  for (const [args, message] of [
    [["analyze"], "--project is missing"],
    [["analyze", "--project", "tsconfig.json"], "--contracts is missing"],
    [["analyze", "--project", "tsconfig.json", "--contracts", "c.json", "--out", "o"], "Unknown option: --out"],
  ] as const) {
    assert.throws(() => execFileSync(process.execPath, [CLI, ...args], { stdio: ["ignore", "pipe", "ignore"] }), (error: { status: number; stdout: Buffer }) => {
      assert.deepEqual([error.status, JSON.parse(error.stdout.toString())], [2, { status: "INPUT_ERROR", reasonCode: "INVALID_ARGUMENTS", message }]);
      return true;
    });
  }
});

});
