// Runs one corpus case with a given command and lists everything that is not as expected.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { statusOf } from "../../src/decision.ts";
import { exitCode } from "../../src/evidence/receipt.ts";
import type { HostEnvironment } from "../../src/process.ts";
import { hostConfigPath, loadLockFile } from "../../src/toolchain.ts";
import { reviewHash, treeHashes } from "../unit/helpers/content.ts";
import { openGatesOfCopy } from "../unit/helpers/gates.ts";

interface Result {
  status: string;
  reasonCode: string | null;
}
type Target = Result & { symbol: string };

export interface CorpusCase {
  id: string;
  origin: string;
  mark: string;
  allowed?: string[];
  review?: { role: string; claim: string; witness: string; sha256: string };
  group: "true" | "false" | "rejected" | "open";
  categories?: ("floating-point" | "heap")[];
  rules: string[];
  expected: Result & { targets: Target[] };
  args?: string[];
  compilerVersion?: string;
}
export interface Manifest {
  schemaVersion: 1;
  ecmascriptEdition: string;
  test262Commit: string;
  cases: CorpusCase[];
}
export interface Rule {
  id: string;
  cases: { true: string[]; false: string[] };
}

const REPRODUCED = ["true-abs", "false-abs-positive", "true-number-abs", "false-number-abs-nan", "true-heap-update", "false-heap-update"];

// The mark of section 11 of the spec that an expected result stands for. A refused case is
// marked with the name of its rejection, which is the reason code. A tool error has no mark.
function markOf({ status, reasonCode, targets }: CorpusCase["expected"]): string | null | undefined {
  if (status === "PROVED") return targets.every((target) => target.status === "PROVED") ? "prove" : undefined;
  if (status === "VIOLATION") return "counterexample";
  if (status === "NOT_PROVED" || status === "INCONCLUSIVE") return "not_proved";
  return status === "UNSUPPORTED" || status === "INPUT_ERROR" ? reasonCode : undefined;
}

// A record of another content than the present one counts as none.
export function unreviewed(cases: CorpusCase[]): string[] {
  const files = treeHashes();
  return cases.filter((c) => c.review?.sha256 !== reviewHash(c, files)).map((c) => c.id);
}

// The origin of a Test262 case names its files. The totals count the cases of one commit together.
const sourceOf = (origin: string) => origin.replace(/^(test262 [0-9a-f]+):.*$/s, "$1");

// Section 11 of the spec: every case counts, so unsupported and unknown cases stay in the
// denominator. `actual` has the status of each case that ran.
export function counts(cases: CorpusCase[], actual: ReadonlyMap<string, string>) {
  const found = cases.map((c) => ({ mark: c.mark, status: actual.get(c.id) ?? "NOT_RUN", origin: sourceOf(c.origin) }));
  return {
    cases: cases.length,
    byMark: count(found.map((f) => f.mark)),
    byStatus: count(found.map((f) => f.status)),
    byOrigin: count(found.map((f) => f.origin)),
  };
}

function count(keys: string[]) {
  const found: Record<string, number> = {};
  for (const key of keys) found[key] = (found[key] ?? 0) + 1;
  return found;
}

export function totals(cases: CorpusCase[], actual: ReadonlyMap<string, string>) {
  const rows = count(cases.map((c) => show({ mark: c.mark, status: actual.get(c.id) ?? "NOT_RUN", origin: sourceOf(c.origin) })));
  return {
    ...counts(cases, actual),
    rows: Object.entries(rows).map(([key, n]) => ({ ...(JSON.parse(key) as { mark: string; status: string; origin: string }), cases: n })),
    unreviewed: unreviewed(cases),
  };
}

export function checkManifest(manifest: Manifest, rules: Rule[], folders: string[]): string[] {
  const problems: string[] = [];
  const ids = manifest.cases.map((c) => c.id);
  for (const id of new Set([...ids, ...folders])) {
    const listed = ids.filter((other) => other === id).length;
    if (listed !== 1 || !folders.includes(id)) problems.push(`${id}: listed ${listed} times, folder: ${folders.includes(id)}`);
  }
  if (ids.length < 200) problems.push(`Only ${ids.length} cases`);
  // A claim about records is proved, refuted or refused: the list has no open case with heap.
  for (const [category, groups] of [["floating-point", ["true", "false", "rejected", "open"]], ["heap", ["true", "false", "rejected"]]] as const) {
    const marked = manifest.cases.filter((c) => c.categories?.includes(category));
    if (marked.length < 15) problems.push(`Only ${marked.length} cases with ${category}`);
    for (const group of groups) {
      if (!marked.some((c) => c.group === group)) problems.push(`No ${group} case with ${category}`);
    }
  }
  for (const { id, group, mark, allowed: set, rules: used, expected } of manifest.cases) {
    if (mark !== markOf(expected)) problems.push(`${id}: mark ${mark}, but the expected result is ${show(expected)}`);
    const statuses = [expected.status, ...expected.targets.map((target) => target.status)];
    if (set !== undefined) {
      // A claim cannot be both proved and refuted, and a crash is never a result to accept.
      const wrong =
        !set.includes(expected.status) ||
        set.includes("TOOL_ERROR") ||
        (set.includes("PROVED") && (set.includes("VIOLATION") || group === "false" || group === "rejected")) ||
        (set.includes("VIOLATION") && group === "true");
      if (wrong) problems.push(`${id}: allowed ${show(set)} for a ${group} case that expects ${expected.status}`);
    }
    if (group === "true" && statuses.some((status) => status !== "PROVED")) problems.push(`${id}: a true case must be PROVED`);
    if (group === "false" && statuses.includes("PROVED")) problems.push(`${id}: a false case expects PROVED`);
    if (group === "rejected" && expected.status === "PROVED") problems.push(`${id}: a rejected case expects PROVED`);
    if (group !== "rejected" && used.length === 0) problems.push(`${id}: no rules`);
    for (const rule of used) if (!rules.some((known) => known.id === rule)) problems.push(`${id}: unknown rule ${rule}`);
  }
  for (const rule of rules) {
    for (const group of ["true", "false"] as const) {
      if (rule.cases[group].length === 0) problems.push(`Rule ${rule.id} has no ${group} case`);
      for (const id of rule.cases[group]) {
        const found = manifest.cases.find((c) => c.id === id);
        if (found?.group !== group) problems.push(`${id}: missing, or not a ${group} case (rule ${rule.id})`);
        else if (!found.rules.includes(rule.id)) problems.push(`${id}: does not use its rule ${rule.id}`);
      }
    }
  }
  return problems;
}

// A folder whose subfolders are the copied cases, below the pinned typescript packages.
export function createWorkspace(root: string) {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-corpus-"));
  for (const name of ["typescript", "@typescript/typescript-linux-x64"]) {
    cpSync(join(root, "node_modules", name), join(dir, "node_modules", name), { recursive: true });
  }
  return { root, dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
type Workspace = ReturnType<typeof createWorkspace>;

// A project that asks for another compiler gets its own parent folder with stand-in packages.
function parentFolder(c: CorpusCase, workspace: Workspace): string {
  if (c.compilerVersion === undefined) return workspace.dir;
  const parent = mkdtempSync(join(workspace.dir, "stub-"));
  for (const name of ["typescript", "@typescript/typescript-linux-x64"]) {
    mkdirSync(join(parent, "node_modules", name), { recursive: true });
    writeFileSync(join(parent, "node_modules", name, "package.json"), JSON.stringify({ name, version: c.compilerVersion }));
  }
  return parent;
}

function start(command: string[], args: string[], cwd: string, signal?: AbortSignal) {
  return new Promise<{ exit: number | string; stdout: string; stderr: string }>((resolve) => {
    execFile(command[0], [...command.slice(1), ...args], { cwd, signal, maxBuffer: 16 << 20 }, (error, stdout, stderr) =>
      resolve({ exit: error === null ? 0 : (error.code ?? String(error.signal)), stdout, stderr }),
    );
  });
}

function parse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const show = (value: unknown) => JSON.stringify(value);

// `ran` gets the status that the command printed for the whole run.
export async function runCase(
  c: CorpusCase,
  workspace: Workspace,
  command: string[],
  signal?: AbortSignal,
  ran?: (status: string) => void,
): Promise<string[]> {
  const project = mkdtempSync(join(parentFolder(c, workspace), `${c.id}-`));
  cpSync(join(workspace.root, "corpus/cases", c.id), project, { recursive: true });
  const out = join(mkdtempSync(join(workspace.dir, "out-")), "bundle");
  const args = ["verify", "--project", join(project, "tsconfig.json"), "--contracts", join(project, "contracts.json"), "--out", out];
  if (existsSync(join(project, "witnesses.json"))) args.push("--witnesses", join(project, "witnesses.json"));
  // A long limit, so that a busy machine does not turn a result into a timeout.
  if (!c.args?.includes("--timeout-ms")) args.push("--timeout-ms", "600000");
  const run = await start(command, [...args, ...(c.args ?? [])], workspace.dir, signal);

  const printed = parse(run.stdout);
  const receipt = typeof printed?.receipt === "string" && existsSync(printed.receipt) ? parse(readFileSync(printed.receipt, "utf8")) : undefined;
  const results = [printed, receipt].map((found) => ({
    status: found?.status,
    reasonCode: found?.reasonCode,
    targets: (found?.targets ?? []).map((t: any) => ({
      file: t.file ?? t.target?.relativePath,
      symbol: t.symbol ?? t.target?.symbol,
      status: t.status,
      reasonCode: t.reasonCode,
    })),
  }));

  ran?.(results[0].status ?? "NO_RESULT");

  const problems: string[] = [];
  // The most important check: nothing false or unsupported may be proved.
  if (c.group === "false" || c.group === "rejected") {
    const proved = results.some(
      (got) => got.status === "PROVED" || got.targets.some((t: Target, i: number) => t.status === "PROVED" && c.expected.targets[i]?.status !== "PROVED"),
    );
    if (proved) problems.push(`FALSE PROOF: case ${c.id} of group "${c.group}" got PROVED`);
  }

  // A case that depends on the environment may end with another status of its allowed set,
  // with a reason code that belongs to that status. Output and receipt must still agree.
  const either = (expected: Result, got: any): Result =>
    got?.status !== expected.status && c.allowed?.includes(got?.status) && statusOf(got.reasonCode) === got.status
      ? { status: got.status, reasonCode: got.reasonCode }
      : expected;
  const { status, reasonCode } = either(c.expected, results[0]);
  const want = {
    status,
    reasonCode,
    targets: c.expected.targets.map((t, i) => ({ file: "src.ts", ...t, ...either(t, results[0].targets[i]) })),
  };
  for (const [name, got] of [["output", results[0]], ["receipt", results[1]]] as const) {
    if (!isDeepStrictEqual(got, want)) problems.push(`${name}: expected ${show(want)}, got ${show(got)}`);
  }
  const exit = exitCode(status as Parameters<typeof exitCode>[0]);
  if (run.exit !== exit) problems.push(`exit code: expected ${exit}, got ${run.exit}`);

  // claim.features has the rules of the case and, among them, the capabilities that the target needs.
  const features: string[] | undefined = receipt?.targets?.[0]?.claim?.features;
  const used = features?.filter((feature) => !/^(scalar|heap)\./.test(feature));
  if (c.rules.length > 0 && !isDeepStrictEqual(used, c.rules)) {
    problems.push(`claim.features: expected ${show(c.rules)}, got ${show(features)}`);
  }
  if (c.rules.length > 0 && used?.length === features?.length) problems.push(`claim.features: no capability in ${show(features)}`);
  const contracts = parse(readFileSync(join(project, "contracts.json"), "utf8"));
  for (const [i, target] of (receipt?.targets ?? []).entries()) {
    const kind = contracts.targets[i]?.ensures.length === 0 ? "safety-only" : "functional";
    if (target.claim !== undefined && target.claim.kind !== kind) problems.push(`claim.kind: expected ${kind}, got ${target.claim.kind}`);
  }

  if (problems.length === 0 && REPRODUCED.includes(c.id)) {
    const again = await start(command, ["reproduce", "--bundle", out], workspace.dir, signal);
    if (again.exit !== 0 || parse(again.stdout)?.result !== "match") {
      problems.push(`reproduce: expected match and exit code 0, got exit code ${again.exit}: ${again.stdout}${again.stderr.slice(-2000)}`);
    }
  }
  if (problems.length > 0) {
    problems.push(`bundle: ${out}\ncommand: exit ${run.exit}\nstdout: ${run.stdout.slice(0, 2000)}\nstderr: ${run.stderr.slice(-2000)}`);
  }
  return problems;
}

// The command under test: a copy of the program, with every gate open, because the cases are part of
// what qualifies a rule. When the lock file has no entry for the runner, the copy also gets one for
// the runner of the host configuration.
export function viperTs({ root, dir }: Workspace, host: HostEnvironment): string[] {
  const lock = loadLockFile(join(root, "toolchain.lock.json"));
  const program = mkdtempSync(join(dir, "program-"));
  for (const name of ["src", "schemas", "semantics", "package.json"]) cpSync(join(root, name), join(program, name), { recursive: true });
  openGatesOfCopy(program);
  symlinkSync(join(root, "node_modules"), join(program, "node_modules"));
  if (lock.tools.runner === undefined) {
    const { runnerJarPath } = JSON.parse(readFileSync(hostConfigPath(host), "utf8"));
    const sha256 = createHash("sha256").update(readFileSync(runnerJarPath)).digest("hex");
    lock.tools.runner = { version: "0.1.0", sha256, url: "https://example.invalid/runner" };
  }
  writeFileSync(join(program, "toolchain.lock.json"), JSON.stringify(lock));
  return [process.execPath, join(program, "src/cli.ts")];
}
