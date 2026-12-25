// The gates of semantics/qualification.json are opened by qualification only. A test of what is behind a
// gate opens it through the parameter of verify(), or in its own copy of the program.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CapabilityId } from "../../../src/frontend/capabilities.ts";

export const ALL_CAPABILITIES: ReadonlySet<CapabilityId> =
  new Set(["scalar.bool", "scalar.bigint", "scalar.number", "scalar.string", "scalar.tagged", "heap.record", "control.loop", "call.closed", "function.inferred-result", "scalar.math"]);

/** Every gate but that of records: a state that does not depend on semantics/qualification.json. */
export const WITHOUT_RECORDS: ReadonlySet<CapabilityId> = new Set([...ALL_CAPABILITIES].filter((id) => id !== "heap.record"));

/** Opens every gate in a copy of the program, never in the repository. */
export function openGatesOfCopy(program: string): void {
  const path = join(program, "semantics/qualification.json");
  const qualification = JSON.parse(readFileSync(path, "utf8"));
  for (const capability of qualification.capabilities) capability.gate = "open";
  writeFileSync(path, JSON.stringify(qualification));
}
