// A bundle of another build of Viper-TS says that it is one and what to run. Its receipt has the same version,
// but that build can have written texts that this one does not.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { report } from "../../src/report.ts";
import { reproduce } from "../../src/reproduce.ts";
import { ALL_CAPABILITIES } from "./helpers/gates.ts";
import { run, setup, standIn } from "./helpers/run.ts";

interface Stored {
  toolchain: { codeDigest: string };
  targets: { claim: { assumptions: { text: string }[] } }[];
}

async function bundleOf(t: TestContext) {
  const s = setup(t, {
    files: { "src/f.ts": "export function f(x: bigint): bigint { return x; }\n" },
    targets: [{ ensures: ["result === x"] }],
  });
  const { output } = await run({ ...s.options, runner: standIn() });
  assert.equal(output.status, "PROVED", JSON.stringify(output));
  const { out: bundle, lockPath, host, workDir, configPath } = s.options;
  const change = (edit: (receipt: Stored) => void) => {
    const path = join(bundle, "receipt.json");
    const receipt = JSON.parse(readFileSync(path, "utf8")) as Stored;
    edit(receipt);
    writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
  };
  return {
    change,
    reproduce: () => reproduce({ bundle, lockPath, host, workDir, configPath: configPath!, openCapabilities: ALL_CAPABILITIES, runner: standIn() }),
    report: () => report({ bundle, out: s.at("report.json"), lockPath, host, configPath: configPath! }),
  };
}

const otherBuild = (receipt: Stored) => void (receipt.toolchain.codeDigest = "0".repeat(64));
const otherText = (receipt: Stored) => void (receipt.targets[0]!.claim.assumptions[0]!.text += " As another build said it.");

// Where such a bundle can be read, reproduce.test.ts has what is said of it.
const LIMIT = { timeout: 600_000 };

test("a bundle that another build wrote in its own words is not called corrupt", LIMIT, async (t) => {
  const bundle = await bundleOf(t);
  bundle.change((receipt) => (otherBuild(receipt), otherText(receipt)));
  const message = "the bundle (receipt version 4) was made by another build of Viper-TS, and this build cannot check it: "
    + "run `viper-ts reproduce` with the build that made it, or `viper-ts verify` on the project again";
  const refused = { status: "UNSUPPORTED", reasonCode: "UNSUPPORTED_RECEIPT_VERSION", message };
  assert.deepEqual(await bundle.reproduce(), { output: refused, exitCode: 2 });
  assert.deepEqual(await bundle.report(), { output: refused, exitCode: 2 });
});

test("a changed text in a bundle of this build is still corrupt evidence", LIMIT, async (t) => {
  const bundle = await bundleOf(t);
  bundle.change(otherText);
  assert.equal(((await bundle.reproduce()).output as { reasonCode: string }).reasonCode, "CORRUPT_EVIDENCE");
  assert.equal(((await bundle.report()).output as { reasonCode: string }).reasonCode, "CORRUPT_EVIDENCE");
});
