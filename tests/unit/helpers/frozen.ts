// The hashes that corpus/frozen.json holds. `node tests/unit/helpers/frozen.ts` freezes the corpus as it is, and
// `node tests/unit/helpers/frozen.ts "<reason>"` adds an entry for each later change. No entry is written over.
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

// The hash that stands for each: the frozen one, or that of its last change.
const standing = (frozen: Frozen) => new Map([["manifest", frozen.manifest], ...Object.entries(frozen.cases),
  ...frozen.changes.map((one): [string, string] => [one.id, one.sha256])]);

// `frozen` with an entry behind the others for each hash that no longer stands.
export function addChanges(frozen: Frozen, now: Hashes, reason: string): Frozen {
  if (!reason) throw new Error("a change needs a reason");
  const stands = standing(frozen);
  const changed = [["manifest", now.manifest] as const, ...Object.entries(now.cases)].filter(([id, sha256]) => stands.get(id) !== sha256);
  if (changed.length === 0) throw new Error("nothing changed since the last entry");
  return { ...frozen, changes: [...frozen.changes, ...changed.map(([id, sha256]) => ({ id, sha256, reason }))] };
}

export function frozenProblems(frozen: Frozen, now: Hashes): string[] {
  const problems = frozen.changes.filter((one) => !one.reason).map((one) => `the change of ${one.id} has no reason`);
  const stands = standing(frozen);
  if (stands.get("manifest") !== now.manifest) problems.push("the manifest is not the frozen one");
  for (const id of new Set([...stands.keys(), ...Object.keys(now.cases)])) {
    if (id !== "manifest" && stands.get(id) !== now.cases[id]) problems.push(`case ${id} is not the frozen one`);
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const reason = process.argv[2];
  if (existsSync(FROZEN_FILE) && reason === undefined) throw new Error("the corpus is frozen: give the reason of the change as an argument");
  const frozen = existsSync(FROZEN_FILE) ? addChanges(readFrozen(), current(), reason!) : { schemaVersion: 1, ...current(), changes: [] };
  writeFileSync(FROZEN_FILE, `${JSON.stringify(frozen, null, 1)}\n`);
}
