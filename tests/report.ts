// Runs every case of the corpus and writes corpus/report.json (M4 design "Traceability"):
// `node tests/report.ts`, on a clean commit, with the host configuration of the real tools.
// `node tests/report.ts --check` compares the stored report with its schema, the manifest, traceability.json
// and toolchain.lock.json.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { sha256 } from "../src/hash.ts";
import { loadSchema, parseJson } from "../src/json.ts";
import { loadLockFile } from "../src/toolchain.ts";
import { counts, createWorkspace, runCase, viperTs, type CorpusCase } from "./corpus/harness.ts";
import { readTraceability, type Traceability } from "./unit/helpers/traceability.ts";
import type { Reference } from "./unit/helpers/qualification.ts";

type Result = CorpusCase["expected"];
/** One case as it ran: what the command printed, and the hash of each program and of the receipt. */
export interface Ran { id: string; actual: Result; artifacts: Record<string, string> }
interface Entry extends Ran {
  origin: string; group: string; mark: string; rules: string[]; requirements: string[];
  expected: Result; toolchainSha256: string; review: { role: string; sha256: string };
}
interface Requirement { id: string; rules: string[]; tests: Reference[]; cases: number; asExpected: number; open?: string }
export interface Report {
  schemaVersion: 1; commit: string; toolchainSha256: string;
  counts: Record<"byGroup" | "byMark" | "byStatus" | "byReason" | "byOrigin", Record<string, number>>;
  cases: Entry[]; requirements: Requirement[];
}
export interface Inputs { cases: CorpusCase[]; traceability: Traceability; lockSha256: string }

const root = fileURLToPath(new URL("..", import.meta.url));
const REPORT = "corpus/report.json";
const read = (path: string) => readFileSync(join(root, path));

export const inputs = (): Inputs => ({
  cases: JSON.parse(read("corpus/manifest.json").toString()).cases,
  traceability: readTraceability(),
  lockSha256: sha256(read("toolchain.lock.json")),
});

// The cases of a requirement: those it names, and those that use one of its rules.
const requirementsOf = (c: CorpusCase, { requirements }: Traceability) =>
  requirements.filter((one) => one.cases.includes(c.id) || c.rules.some((rule) => one.rules.includes(rule))).map(({ id }) => id);

// Whether a case ended as the manifest expects, or in one of the statuses that it allows.
const asExpected = (c: CorpusCase, actual: Result) =>
  isDeepStrictEqual(actual, c.expected) || (actual.status !== c.expected.status && (c.allowed?.includes(actual.status) ?? false));

// What a report says about a case apart from its run.
const fixed = (c: CorpusCase, { traceability, lockSha256 }: Inputs) => ({
  origin: c.origin, group: c.group, mark: c.mark, rules: c.rules, requirements: requirementsOf(c, traceability),
  expected: c.expected, toolchainSha256: lockSha256,
  review: { role: c.review?.role ?? "", sha256: c.review?.sha256 ?? "" },
});

const count = (keys: string[]) => {
  const found: Record<string, number> = {};
  for (const key of keys) found[key] = (found[key] ?? 0) + 1;
  return found;
};

export function makeReport(found: Inputs, commit: string, ran: Ran[]): Report {
  const byId = new Map(ran.map((one) => [one.id, one]));
  const cases = found.cases.flatMap((c): Entry[] => {
    const one = byId.get(c.id);
    return one ? [{ id: c.id, ...fixed(c, found), actual: one.actual, artifacts: one.artifacts }] : [];
  });
  const { byMark, byStatus, byOrigin } = counts(found.cases, new Map(cases.map((c) => [c.id, c.actual.status])));
  // A copy, so that the report shares no list with what it was made from.
  return structuredClone({
    schemaVersion: 1,
    commit,
    toolchainSha256: found.lockSha256,
    counts: {
      byGroup: count(cases.map((c) => c.group)), byMark, byStatus,
      byReason: count(cases.map((c) => c.actual.reasonCode ?? "none")), byOrigin,
    },
    cases,
    requirements: found.traceability.requirements.map(({ id, rules, tests, open }) => {
      const own = found.cases.filter((c) => requirementsOf(c, found.traceability).includes(id));
      return {
        id, rules, tests, cases: own.length,
        asExpected: own.filter((c) => byId.has(c.id) && asExpected(c, byId.get(c.id)!.actual)).length,
        ...(open !== undefined && { open }),
      };
    }),
  });
}

/** What is wrong or missing in a stored report; nothing when it is complete. */
export function reportProblems(report: Report, found: Inputs): string[] {
  const invalid = loadSchema("report")(report);
  if (invalid !== null) return [invalid];
  const problems: string[] = [];
  if (report.toolchainSha256 !== found.lockSha256) problems.push("the report is not of the tools of toolchain.lock.json");
  // What the runs gave is taken from the report, and everything else from the content as it is now.
  const want = makeReport(found, report.commit, report.cases);
  for (const [kind, stored, wanted] of [["case", report.cases, want.cases], ["requirement", report.requirements, want.requirements]] as const) {
    const have = new Map<string, object>(stored.map((one) => [one.id, one]));
    const ids = kind === "case" ? found.cases.map((c) => c.id) : found.traceability.requirements.map((one) => one.id);
    for (const id of ids) if (!have.has(id)) problems.push(`${kind} ${id} is missing`);
    for (const id of have.keys()) if (!ids.includes(id)) problems.push(`${kind} ${id} is not one of the present content`);
    for (const one of wanted) {
      const other = have.get(one.id) as Record<string, unknown> | undefined;
      if (other === undefined) continue;
      const differing = Object.keys({ ...one, ...other }).filter((key) => !isDeepStrictEqual((one as unknown as Record<string, unknown>)[key], other[key]));
      if (differing.length > 0) problems.push(`${kind} ${one.id}: other ${differing.join(", ")}`);
    }
  }
  for (const c of found.cases) {
    const stored = report.cases.find((one) => one.id === c.id);
    if (stored && !asExpected(c, stored.actual)) problems.push(`case ${c.id} ended ${JSON.stringify(stored.actual)}`);
  }
  if (!isDeepStrictEqual(report.counts, want.counts)) problems.push("the counts are not those of the cases");
  return problems;
}

// The names under which a receipt has the tools of the lock file.
const LOCKED: Record<string, string> = { parser: "typescript", compiler: "typescript", node: "node", jvm: "java", runner: "runner", z3: "z3" };

/** The tool of a receipt whose hash is not the one of the lock file, or undefined. */
export function otherTool(used: object, lock: { tools: Record<string, { sha256: string }> }): string | undefined {
  for (const [name, tool] of Object.entries(used as Record<string, { sha256?: string }>)) {
    const locked = lock.tools[LOCKED[name] ?? ""];
    if (locked && tool.sha256 !== locked.sha256) return LOCKED[name];
  }
  return undefined;
}

// Every case, one at a time, so that one prover runs.
async function run(): Promise<void> {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const changed = git("status", "--porcelain", "--untracked-files=all", "--", ".", `:(exclude)${REPORT}`, ":(exclude)semantics/qualification.json");
  if (changed !== "") throw new Error(`commit these changes first:\n${changed}`);
  const found = inputs();
  const lock = loadLockFile(join(root, "toolchain.lock.json"));
  const workspace = createWorkspace(root);
  const ran: Ran[] = [];
  try {
    const command = viperTs(workspace, { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME });
    for (const c of found.cases) {
      let actual: Result | undefined;
      let bundle = "";
      const problems = await runCase(c, workspace, command, undefined, (_, printed, out) => {
        bundle = out;
        const { status, reasonCode, targets = [] } = printed ?? {};
        actual = { status, reasonCode, targets: targets.map(({ file, symbol, status, reasonCode }: any) =>
          ({ ...(file !== "src.ts" && { file }), symbol, status, reasonCode })) };
      });
      console.log(`${c.id} ${problems[0]?.split("\n")[0] ?? "as expected"}`);
      if (actual?.status === undefined) throw new Error(`${c.id} printed no result`);
      const artifacts: Record<string, string> = {};
      let names: string[] = [];
      try {
        names = readdirSync(bundle, { recursive: true, encoding: "utf8" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      for (const name of names.filter((name) => name === "receipt.json" || name.endsWith(".vpr")).sort()) {
        artifacts[name] = sha256(readFileSync(join(bundle, name)));
      }
      if (artifacts["receipt.json"] !== undefined) {
        const other = otherTool(JSON.parse(readFileSync(join(bundle, "receipt.json"), "utf8")).toolchain, lock);
        if (other !== undefined) throw new Error(`the receipt of ${c.id} names ${other} with another hash than the lock file`);
      }
      ran.push({ id: c.id, actual, artifacts });
    }
  } finally {
    workspace.remove();
  }
  const report = makeReport(found, git("rev-parse", "HEAD").trim(), ran);
  writeFileSync(join(root, REPORT), `${JSON.stringify(report, null, 2)}\n`);
  for (const problem of reportProblems(report, found)) console.log(problem);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--check") {
    const problems = reportProblems(parseJson<Report>(read(REPORT), { maxBytes: 8 << 20, validate: loadSchema("report") }), inputs());
    for (const problem of problems) console.log(problem);
    process.exitCode = problems.length === 0 ? 0 : 1;
  } else if (process.argv[2] === undefined) await run();
  else throw new Error("usage: node tests/report.ts [--check]");
}
