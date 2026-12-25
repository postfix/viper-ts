// Hashes of what the recorded runs tested and of what a reviewer of a case saw.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sha256 } from "../../../src/hash.ts";
import { stableStringify } from "../../../src/json.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const FOLDERS = [".github", "corpus", "runner", "schemas", "semantics", "src", "tests"];
const FILES = ["package.json", "package-lock.json", "toolchain.lock.json", "tsconfig.json", "tsconfig.test.json"];
// The submodule with the Silicon sources, which git lists as one entry, the file that records the hash, the
// report, which is written after the recorded runs, and node_modules, which .gitignore does not name when it is a link.
const LEFT_OUT = /(^|\/)node_modules$|^runner\/silicon$|^semantics\/qualification\.json$|^corpus\/report\.json$/;

/**
 * The hash of every file that a run tests, by its path in the repository. These are the files that git
 * does not ignore: a clean checkout has no others.
 */
export function treeHashes(root = ROOT): Record<string, string> {
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...FOLDERS, ...FILES],
    { cwd: root, encoding: "utf8", maxBuffer: 16 << 20 });
  // A file that was deleted and not yet committed is listed too.
  const paths = listed.split("\0").filter((path) => path !== "" && !LEFT_OUT.test(path) && existsSync(`${root}/${path}`));
  return Object.fromEntries(paths.map((path) => [path, sha256(readFileSync(`${root}/${path}`))]));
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
  id: string; origin: string; mark: string; allowed?: string[]; group: string; rules: string[];
  expected: object; args?: string[]; compilerVersion?: string;
}

/** What the reviewer of a case saw: its folder, its origin and what the manifest expects of it. */
export function reviewHash({ id, origin, mark, allowed, group, rules, expected, args, compilerVersion }: Reviewed, files: Record<string, string>): string {
  const folder = Object.entries(files).filter(([path]) => path.startsWith(`corpus/cases/${id}/`));
  return digest({ files: Object.fromEntries(folder), origin, mark, allowed, group, rules, expected, args, compilerVersion });
}
