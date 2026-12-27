// Runs one corpus case with a given command and lists everything that is not as expected.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { runInNewContext } from "node:vm";
import { SyntaxKind, type CallExpression, type ExportAssignment, type ExportDeclaration, type Identifier } from "typescript/ast";
import { statusOf } from "../../src/decision.ts";
import { Work } from "../../src/evaluate.ts";
import type { Input } from "../../src/evidence/input.ts";
import { exitCode, type Value } from "../../src/evidence/receipt.ts";
import { traceFunction, type Trace } from "../../src/evidence/trace.ts";
import { candidates, satisfiesInTurns } from "../../src/evidence/witness.ts";
import { callsOf, runOrder } from "../../src/frontend/calls.ts";
import { checkClauses, namedConstants, parseClauses, readContracts } from "../../src/frontend/contracts.ts";
import { openProject } from "../../src/frontend/project.ts";
import { checkFunction, type CalleeEntry, type FunctionCheck } from "../../src/frontend/subset.ts";
import { lowerFunction, type Callee } from "../../src/lower/lower.ts";
import type { FunctionIr } from "../../src/lower/ir.ts";
import type { HostEnvironment } from "../../src/process.ts";
import { hostConfigPath, installedPrograms, loadLockFile } from "../../src/toolchain.ts";
import { stringOf, stringText, numberOf, numberText } from "../../src/values.ts";
import { reviewHash, treeHashes } from "../unit/helpers/content.ts";
import { openGatesOfCopy } from "../unit/helpers/gates.ts";
import { DIRECT } from "../../src/confine.ts";

interface Result {
  status: string;
  reasonCode: string | null;
}
// `file` is left out for a target in src.ts.
type Target = Result & { symbol: string; file?: string };

export interface CorpusCase {
  id: string;
  origin: string;
  mark: string;
  allowed?: string[];
  review?: { role: string; claim: string; witness: string; sha256: string };
  group: "true" | "false" | "rejected" | "open";
  categories?: ("floating-point" | "heap" | "control" | "call" | "real-world")[];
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

// The cases whose claim holds because a loop never ends, each with that loop (M4 design "Assumptions").
const ENDLESS: Record<string, string> = { "true-loop-endless": "src.ts:2 in f", "true-call-endless": "src.ts:2 in endless" };

const REPRODUCED = ["true-abs", "false-abs-positive", "true-number-abs", "false-number-abs-nan", "true-heap-update", "false-heap-update",
  "false-tagged-array-read-contract", "false-tagged-array-write-old",
  "false-record-array-initialize", "false-record-array-read-field", "false-record-array-write-slot"];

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

// The counts that the spec sets a floor for (section 11). A refused case is one with an unsupported source or
// an input error. A real-world function is a target of a case with that category.
export function floors(cases: CorpusCase[]) {
  const marked = (category: string) => cases.filter((c) => (c.categories as string[] | undefined)?.includes(category));
  return {
    cases: cases.length,
    false: cases.filter((c) => c.group === "false").length,
    refused: cases.filter((c) => c.group === "rejected").length,
    heap: marked("heap").length,
    floatingPoint: marked("floating-point").length,
    realWorldFunctions: marked("real-world").reduce((sum, c) => sum + c.expected.targets.length, 0),
  };
}

// The rules whose gate is closed: a case can use one, and they have no lists of cases yet.
const CLOSED_RULES: ReadonlySet<string> = new Set(
  JSON.parse(readFileSync(new URL("../../semantics/rules-closed.json", import.meta.url), "utf8")).rules.map((rule: { id: string }) => rule.id));

export function checkManifest(manifest: Manifest, rules: Rule[], folders: string[]): string[] {
  const problems: string[] = [];
  const ids = manifest.cases.map((c) => c.id);
  for (const id of new Set([...ids, ...folders])) {
    const listed = ids.filter((other) => other === id).length;
    if (listed !== 1 || !folders.includes(id)) problems.push(`${id}: listed ${listed} times, folder: ${folders.includes(id)}`);
  }
  if (ids.length < 200) problems.push(`Only ${ids.length} cases`);
  const counted = floors(manifest.cases);
  if (counted.false < 20) problems.push(`Only ${counted.false} false cases`);
  if (counted.refused < 15) problems.push(`Only ${counted.refused} refused cases`);
  if (counted.realWorldFunctions < 5) problems.push(`Only ${counted.realWorldFunctions} real-world functions`);
  // A claim about records is proved, refuted or refused, and one about an array can also stay open: no open case
  // with heap is asked for.
  for (const [category, groups] of [["floating-point", ["true", "false", "rejected", "open"]], ["heap", ["true", "false", "rejected"]]] as const) {
    const marked = manifest.cases.filter((c) => c.categories?.includes(category));
    if (marked.length < 15) problems.push(`Only ${marked.length} cases with ${category}`);
    for (const group of groups) {
      if (!marked.some((c) => c.group === group)) problems.push(`No ${group} case with ${category}`);
    }
  }
  for (const { id, group, categories, mark, allowed: set, rules: used, expected } of manifest.cases) {
    if (mark !== markOf(expected)) problems.push(`${id}: mark ${mark}, but the expected result is ${show(expected)}`);
    const statuses = [expected.status, ...expected.targets.map((target) => target.status)];
    if (set !== undefined) {
      // A claim cannot be both proved and refuted, and a crash is never a result to accept.
      const wrong =
        !set.includes(expected.status) ||
        set.includes("TOOL_ERROR") ||
        (set.includes("PROVED") && (set.includes("VIOLATION") || group === "false" || group === "rejected")) ||
        group === "true";
      if (wrong) problems.push(`${id}: allowed ${show(set)} for a ${group} case that expects ${expected.status}`);
    }
    if (group === "true" && statuses.some((status) => status !== "PROVED")) problems.push(`${id}: a true case must be PROVED`);
    // A false call case has callees that are proved. They stand before the caller, which has the false claim.
    const callees = categories?.includes("call") && expected.targets.at(-1)?.status !== "PROVED" && expected.status !== "PROVED";
    if (group === "false" && !callees && statuses.includes("PROVED")) problems.push(`${id}: a false case expects PROVED`);
    if (group === "rejected" && expected.status === "PROVED") problems.push(`${id}: a rejected case expects PROVED`);
    if (group !== "rejected" && used.length === 0) problems.push(`${id}: no rules`);
    for (const rule of used) {
      if (!CLOSED_RULES.has(rule) && !rules.some((known) => known.id === rule)) problems.push(`${id}: unknown rule ${rule}`);
    }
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
export function parentFolder(c: CorpusCase, workspace: Workspace): string {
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

const read = (value: Value): unknown =>
  value.type === "bigint" ? BigInt(value.value) : value.type === "number" ? numberOf(value.value) : value.type === "string" ? stringOf(value.value)
    : "value" in value ? value.value : value.type === "null" ? null : undefined;

// `ran` gets the status that the command printed for the whole run, what it printed, and the bundle folder.
export async function runCase(
  c: CorpusCase,
  workspace: Workspace,
  command: string[],
  signal?: AbortSignal,
  ran?: (status: string, printed: any, bundle: string) => void,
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

  ran?.(results[0].status ?? "NO_RESULT", printed, out);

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

  // claim.features has the rules of a target and, among them, the capabilities that it needs. The rules of a
  // case are those of all its targets.
  const claimed: string[] = (receipt?.targets ?? []).flatMap((t: any) => t.claim?.features ?? []);
  const features = claimed.length === 0 ? undefined : [...new Set(claimed)].sort();
  const used = features?.filter((feature) => !/^(scalar|heap|control|call|function|module|contract)\./.test(feature));
  if (c.rules.length > 0 && !isDeepStrictEqual(used, c.rules)) {
    problems.push(`claim.features: expected ${show(c.rules)}, got ${show(features)}`);
  }
  if (c.rules.length > 0 && used?.length === features?.length) problems.push(`claim.features: no capability in ${show(features)}`);
  if (ENDLESS[c.id] !== undefined) {
    const text = `these loops are not proved to end, and the claim says nothing about a call that does not: ${ENDLESS[c.id]}`;
    const found = receipt?.targets?.at(-1)?.claim?.assumptions?.find((a: any) => a.id === "loops-may-not-end");
    if (found?.text !== text) problems.push(`loops-may-not-end: expected ${show(text)}, got ${show(found?.text)}`);
  }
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

// How `trace.ts` follows one input of a lowered function.
type Follow = (fn: FunctionIr, input: Input, work: Work) => Trace;

// Far above what an input needs that the trace has followed to its end.
const NODE_LIMIT_MS = 10_000;
const TRACE_WORK = 5_000_000;

const written = (value: unknown): Value =>
  typeof value === "number" ? { type: "number", value: numberText(value) }
    : typeof value === "bigint" ? { type: "bigint", value: String(value) }
    : typeof value === "string" ? { type: "string", value: stringText(value) }
    : value === null ? { type: "null" }
    : value === undefined ? { type: "undefined" }
    : { type: "boolean", value: value as boolean };

// Node runs the sources as they are: it strips the types and takes x.ts for an import of x.js.
registerHooks({
  resolve(specifier, context, next) {
    const source = specifier.endsWith(".js") && context.parentURL?.endsWith(".ts")
      ? new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL) : undefined;
    return source && existsSync(source) ? next(source.href, context) : next(specifier, context);
  },
});

// Every input of a case, run in Node and followed by the trace (M4 design "What a rejected invariant means").
// Unlike replay, this also counts an error of Node where the trace returns. The inputs are the candidates that
// satisfy the preconditions.
export async function compareWithTrace(c: CorpusCase, workspace: Workspace, follow: Follow = traceFunction): Promise<string[]> {
  const folder = mkdtempSync(join(workspace.dir, `trace-${c.id}-`));
  cpSync(join(workspace.root, "corpus/cases", c.id), folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), '{"type":"module"}');
  const contracts = await readContracts(readFileSync(join(folder, "contracts.json")));
  const compiler = join(installedPrograms().typescriptPlatform, "lib", "tsc");
  const project = await openProject({ projectFile: join(folder, "tsconfig.json"), projectCompiler: "skip", start: DIRECT, externalRoots: [] });
  const problems: string[] = [];
  try {
    const clauses = contracts.flatMap(({ requires, ensures, invariants }) =>
      [...requires, ...ensures, ...invariants.flatMap((entry) => entry.clauses)]);
    const left = project.analysisLeftMs();
    const parsed = await project.analyze(() => parseClauses(clauses, DIRECT, compiler, left));
    // As in analysis.ts: the calls of every target give the order, so that a callee is lowered before its callers.
    const targets = [];
    for (const contract of contracts) {
      const found = await project.target(contract.file, contract.symbol);
      const calls = (await callsOf(found, project)).map(({ node, callee }) => {
        if ("problem" in callee) throw new Error(`${contract.symbol}: ${callee.problem}`);
        return { node, index: contracts.findIndex((one) => one.file === callee.file && one.symbol === callee.symbol) };
      });
      targets.push({ contract, found, calls });
    }
    const judged: { check: FunctionCheck; fn: FunctionIr }[] = [];
    for (const index of runOrder(targets.map(({ calls }) => calls.map((call) => call.index))).order) {
      const { contract, found, calls } = targets[index]!;
      const entries = new Map(calls.map((call): [CallExpression, CalleeEntry] => [call.node,
        { signature: { target: call.index, check: judged[call.index]!.check, effects: contracts[call.index]!.effects } }]));
      const check = await project.analyze(() =>
        checkFunction(found.node.getSourceFile(), found.node, found.checker, contract, found, entries,
          // The corpus runs with every gate open.
          { inferResult: true, constants: true, functionValues: true, arrays: true, taggedArrays: true, recordArrays: true }));
      if (check.reasonCode !== null) throw new Error(`${contract.symbol}: ${check.rejections[0]?.message}`);
      const named = await project.analyze(() => namedConstants(found, contract, parsed, check.loops, true));
      const { constants: clauseConstants } = checkClauses(contract, { moduleNames: named, parameters: check.parameters,
        returnType: check.returnType!, ...(check.returnNullable && { returnNullable: check.returnNullable }),
        ...(check.undefinedHidden && { undefinedHidden: true }), ...(check.math && { math: true }) }, parsed, check.loops);
      const signature = {
      ...(check.constants && { constants: check.constants }),
      clauseConstants,
      parameters: check.parameters, returnType: check.returnType!, fields: check.fields,
      ...(check.returnNullable && { returnNullable: check.returnNullable }),
      ...(check.undefinedHidden && { undefinedHidden: true }),
      ...(check.returnLiterals && { returnLiterals: check.returnLiterals }),
      ...(check.localDomains && { localDomains: check.localDomains }),
      ...(check.math && { math: true }),
    };
      const callees = new Map(calls.map((call): [CallExpression, Callee] => [call.node,
        { file: contracts[call.index]!.file, symbol: contracts[call.index]!.symbol, target: call.index, fn: judged[call.index]!.fn }]));
      const fn = await project.analyze(() => lowerFunction(found, contract, signature, parsed, check.loops, callees));
      judged[index] = { check, fn };
      const source = found.node.getSourceFile();
      const exportedAs = source.statements.flatMap((statement) => {
        if (statement.kind === SyntaxKind.ExportAssignment) {
          const assignment = statement as ExportAssignment;
          return !assignment.isExportEquals && assignment.expression.kind === SyntaxKind.Identifier &&
            (assignment.expression as Identifier).text === contract.symbol ? ["default"] : [];
        }
        if (statement.kind !== SyntaxKind.ExportDeclaration) return [];
        const declaration = statement as ExportDeclaration;
        if (declaration.moduleSpecifier !== undefined || declaration.exportClause?.kind !== SyntaxKind.NamedExports) return [];
        return declaration.exportClause.elements.filter((element) => (element.propertyName ?? element.name).text === contract.symbol)
          .map((element) => element.name.text);
      });
      const namedExport = await found.exportsValue(contract.symbol);
      const defaultExport = found.node.modifiers?.some((modifier) => modifier.kind === SyntaxKind.DefaultKeyword) || exportedAs.includes("default");
      // A target that Node already exports should run through that binding; otherwise expose it in this copy.
      if (!namedExport && exportedAs.length === 0 && !defaultExport) {
        appendFileSync(join(folder, contract.file), `\nexport { ${contract.symbol} };\n`);
      }
      const module = await import(pathToFileURL(join(folder, contract.file)).href);
      const exportedName = namedExport ? contract.symbol : exportedAs[0] ?? (defaultExport ? "default" : contract.symbol);
      const run = module[exportedName];
      let compared = 0;
      for (const input of candidates(fn)) {
        if (!(await satisfiesInTurns(fn.requires, input))) continue;
        const name = `${c.id} ${contract.symbol} ${show(input.arguments)} ${show(input.objects)}`;
        const trace = follow(fn, input, new Work(TRACE_WORK));
        if (trace.end === "work" || trace.end === "too-large") continue;
        compared += 1;
        const difference = differs(run, input, trace);
        if (difference) problems.push(`${name}: ${difference}`);
        // One input tells what is wrong.
        if (difference) break;
      }
      // No function of an endless case returns for any input, so there is nothing to compare there.
      if (compared === 0 && ENDLESS[c.id] === undefined) problems.push(`${c.id} ${contract.symbol}: no input was compared`);
      if (compared > 0 && ENDLESS[c.id] !== undefined) problems.push(`${c.id} ${contract.symbol}: the trace of an endless function ends`);
    }
  } finally {
    await project.close();
  }
  return problems;
}

function differs(run: (...args: unknown[]) => unknown, input: Input, trace: Trace): string | undefined {
  const records = new Map(input.objects.flatMap(({ id, fields }) => fields
    ? [[id, Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, read(value)]))] as const] : []));
  const objects = new Map<string, Record<string, unknown>>(records);
  for (const { id, elements } of input.objects) {
    if (!elements) continue;
    objects.set(id, elements.map((value) => value.type === "record" ? records.get(value.ref) : read(value)) as unknown as Record<string, unknown>);
  }
  const ids = new Map([...records].map(([id, record]) => [record, id]));
  const args = input.arguments.map((a) => (a.type === "record" ? objects.get(a.ref) : read(a)));
  let result: unknown;
  try {
    // The limit of vm also ends the function, which is of this context.
    result = runInNewContext("run(...args)", { run, args }, { timeout: NODE_LIMIT_MS });
  } catch (error) {
    const { message } = error as Error;
    if (trace.end === "division-by-zero" && message === "Division by zero") return undefined;
    return `Node threw ${message}, the trace: ${trace.end}`;
  }
  if (trace.end !== "returned") return `Node returned ${String(result)}, the trace: ${trace.end}`;
  if (!isDeepStrictEqual(written(result), trace.value)) {
    return `Node returned ${show(written(result))}, the trace ${show(trace.value)}`;
  }
  const heap = input.objects.map(({ id, fields, elements }) => {
    const object = objects.get(id)!;
    if (!elements) return { id, fields: Object.fromEntries(Object.keys(fields).map((name) => [name, written(object[name])])) };
    const { length } = object as unknown as unknown[];
    return { id, length, elements: Object.fromEntries(Object.entries(object).map(([index, value]) => {
      const ref = ids.get(value as Record<string, unknown>);
      return [index, ref === undefined ? written(value) : { type: "record", ref }];
    })) };
  });
  const traced = input.objects.map(({ id }) => trace.heap.find((object) => object.id === id));
  if (!isDeepStrictEqual(heap, traced)) return `the final heap of Node is ${show(heap)}, that of the trace ${show(traced)}`;
  return undefined;
}
