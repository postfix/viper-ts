// Hashes of what the recorded runs tested and of what a reviewer of a case saw.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sha256 } from "../../../src/hash.ts";
import { stableStringify } from "../../../src/json.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const FOLDERS = [".github", "corpus", "runner", "schemas", "semantics", "src", "tests"];
const FILES = ["package.json", "package-lock.json", "toolchain.lock.json", "tsconfig.json", "tsconfig.test.json"];
// Build output, the fetched Silicon sources, and the file that records the hash.
const LEFT_OUT = /(^|\/)(node_modules|target)$|^runner\/silicon$|^semantics\/qualification\.json$/;

/** The hash of every file that a run tests, by its path in the repository. */
export function treeHashes(): Record<string, string> {
  const hashes: Record<string, string> = {};
  const add = (path: string) => (hashes[path] = sha256(readFileSync(`${ROOT}/${path}`)));
  const walk = (folder: string) => {
    for (const entry of readdirSync(`${ROOT}/${folder}`, { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      if (LEFT_OUT.test(path)) continue;
      if (entry.isDirectory()) walk(path);
      else add(path);
    }
  };
  FOLDERS.forEach(walk);
  FILES.forEach(add);
  return hashes;
}

const digest = (value: unknown) => sha256(Buffer.from(stableStringify(value)));

/**
 * What the runs tested. The review records are left out: no run depends on them, and each one has its
 * own hash.
 */
export function testedHash(files: Record<string, string>, cases: object[]): string {
  const manifest = cases.map((one) => ({ ...one, review: undefined }));
  return digest({ ...files, "corpus/manifest.json": manifest });
}

export interface Reviewed {
  id: string; mark: string; allowed?: string[]; group: string; rules: string[];
  expected: object; args?: string[]; compilerVersion?: string;
}

/** What the reviewer of a case saw: its folder and what the manifest expects of it. */
export function reviewHash({ id, mark, allowed, group, rules, expected, args, compilerVersion }: Reviewed, files: Record<string, string>): string {
  const folder = Object.entries(files).filter(([path]) => path.startsWith(`corpus/cases/${id}/`));
  return digest({ files: Object.fromEntries(folder), mark, allowed, group, rules, expected, args, compilerVersion });
}
