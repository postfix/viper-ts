// A stand-in for replay gives a record without starting a container. A bundle with a replay.json needs that
// start, so this gives it the one that replay would have made for the inputs of the record.
import { readFileSync } from "node:fs";
import { containerInput, recordedStart } from "../../../src/evidence/container.ts";
import type { ReplayOptions, ReplayReport } from "../../../src/evidence/replay.ts";
import { sha256 } from "../../../src/hash.ts";

const { replayImage } = JSON.parse(readFileSync(new URL("../../../toolchain.lock.json", import.meta.url), "utf8"));

export const withStart = (replay: (given: ReplayOptions) => Promise<object>) => async (given: ReplayOptions): Promise<ReplayReport> => {
  const report = await replay(given) as ReplayReport;
  if (!report.record || report.start) return report;
  const inputs = report.record.runs.map((one) => one.input);
  const start = recordedStart({ name: "podman", version: "", path: "", env: {} }, replayImage, "f");
  return { ...report, start: { ...start, inputSha256: sha256(containerInput("f", inputs)) } };
};
