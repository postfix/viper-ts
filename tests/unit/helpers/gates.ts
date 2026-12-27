// The gates of semantics/qualification.json are opened by qualification only. A test of what is behind a
// gate opens it through the parameter of verify(), or in its own copy of the program.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CapabilityId } from "../../../src/frontend/capabilities.ts";

export const ALL_CAPABILITIES: ReadonlySet<CapabilityId> =
  new Set(["scalar.bool", "scalar.bigint", "scalar.number", "scalar.string", "scalar.tagged", "heap.record", "control.loop", "call.closed", "function.inferred-result", "scalar.math", "module.constant", "function.value", "scalar.number-bits", "scalar.number-shift", "scalar.bigint-bits", "scalar.number-remainder", "scalar.bigint-power", "scalar.builtins", "heap.array", "heap.array.tagged", "heap.array.record", "contract.quantifier"]);

/** Every gate but that of records: a state that does not depend on semantics/qualification.json. */
export const WITHOUT_RECORDS: ReadonlySet<CapabilityId> = new Set([...ALL_CAPABILITIES].filter((id) => id !== "heap.record"));

/**
 * Opens every gate in a copy of the program, never in the repository. A capability without an entry in
 * semantics/qualification.json gets one, and the copy's schema takes the longer list.
 */
export function openGatesOfCopy(program: string): void {
  const path = join(program, "semantics/qualification.json");
  const qualification = JSON.parse(readFileSync(path, "utf8"));
  qualification.capabilities = [...ALL_CAPABILITIES].map((id) => ({ id, gate: "open" }));
  writeFileSync(path, JSON.stringify(qualification));
  const schemaPath = join(program, "schemas/qualification.schema.json");
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
  schema.properties.capabilities.maxItems = ALL_CAPABILITIES.size;
  writeFileSync(schemaPath, JSON.stringify(schema));
}
