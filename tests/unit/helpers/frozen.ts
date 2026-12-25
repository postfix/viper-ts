// The hashes that corpus/frozen.json holds. `node tests/unit/helpers/frozen.ts` freezes the corpus as it is.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sha256 } from "../../../src/hash.ts";
import { stableStringify } from "../../../src/json.ts";
import { treeHashes } from "./content.ts";

export interface Hashes { manifest: string; cases: Record<string, string> }
export interface Frozen extends Hashes {
  schemaVersion: 1;
  /** A later change: the case, or "manifest", with its new hash. */
  changes: { id: string; sha256: string; reason: string }[];
}

const root = new URL("../../../", import.meta.url);
export const FROZEN_FILE = fileURLToPath(new URL("corpus/frozen.json", root));
export const readFrozen = (): Frozen => JSON.parse(readFileSync(FROZEN_FILE, "utf8"));

export function current(): Hashes {
  const manifest = readFileSync(new URL("corpus/manifest.json", root));
  const files = Object.entries(treeHashes()).filter(([path]) => path.startsWith("corpus/cases/"));
  const ids: string[] = JSON.parse(manifest.toString()).cases.map((one: { id: string }) => one.id);
  return {
    manifest: sha256(manifest),
    cases: Object.fromEntries(ids.map((id) => [id, sha256(Buffer.from(stableStringify(
      files.filter(([path]) => path.startsWith(`corpus/cases/${id}/`)))))])),
  };
}

export function frozenProblems(frozen: Frozen, now: Hashes): string[] {
  const problems = frozen.changes.filter((one) => !one.reason).map((one) => `the change of ${one.id} has no reason`);
  // The hash that stands for each: the frozen one, or that of its last change.
  const stands = new Map([["manifest", frozen.manifest], ...Object.entries(frozen.cases),
    ...frozen.changes.map((one): [string, string] => [one.id, one.sha256])]);
  if (stands.get("manifest") !== now.manifest) problems.push("the manifest is not the frozen one");
  for (const id of new Set([...stands.keys(), ...Object.keys(now.cases)])) {
    if (id !== "manifest" && stands.get(id) !== now.cases[id]) problems.push(`case ${id} is not the frozen one`);
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (existsSync(FROZEN_FILE)) throw new Error("the corpus is frozen: a change needs a new entry under `changes`, with a reason");
  writeFileSync(FROZEN_FILE, `${JSON.stringify({ schemaVersion: 1, ...current(), changes: [] }, null, 1)}\n`);
}
