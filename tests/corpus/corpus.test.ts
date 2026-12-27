// Runs every corpus case with the real tools. The first tests check the harness itself
// with a stand-in command, so that a wrong result cannot pass unseen.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadSchema, parseJson } from "../../src/json.ts";
import type { Rule } from "../../src/lower/lower.ts";
import { CASES as LOOPS_AND_CALLS } from "../backend/fixtures/control.ts";
import { FALSE_CASES, TRUE_CASES, type HeapCase } from "../backend/fixtures/heap.ts";
import { reviewHash, treeHashes } from "../unit/helpers/content.ts";
import type { Input } from "../../src/evidence/input.ts";
import type { Trace } from "../../src/evidence/trace.ts";
import {
  checkManifest, compareWithTrace, createWorkspace, floors, runCase, totals, unreviewed, viperTs,
  type CorpusCase, type Manifest,
} from "./harness.ts";
import { HANG_MS } from "../unit/helpers/hang.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => readFileSync(join(root, path));
const manifest = parseJson<Manifest>(read("corpus/manifest.json"), { maxBytes: 1 << 20, validate: loadSchema("corpus") });
const rules: Rule[] = JSON.parse(read("semantics/rules.json").toString()).rules;
const folders = readdirSync(join(root, "corpus/cases"));
const workspace = createWorkspace(root);
// VIPER_TS_CORPUS_KEEP keeps the copied cases and their bundles, to look into a difference.
after(() => {
  if (!process.env.VIPER_TS_CORPUS_KEEP) workspace.remove();
});

// Starting a process takes long on a busy machine.
const LIMIT = { timeout: HANG_MS };
const byId = (id: string) => manifest.cases.find((c) => c.id === id)!;

interface Answer {
  output: { status: string; reasonCode: string | null; targets: object[] };
  exit: number;
  features?: string[];
  // The features of each target, where they differ.
  perTarget?: string[][];
  assumptions?: { id: string; text: string }[];
  kind?: string;
  reproduce?: string;
}

// What a correct command would answer for a case.
function correct(c: CorpusCase): Answer {
  const { status, reasonCode, targets } = c.expected;
  const exit = status === "PROVED" ? 0 : status === "VIOLATION" || status === "NOT_PROVED" ? 1 : status === "TOOL_ERROR" ? 3 : 2;
  return { output: { status, reasonCode, targets: targets.map((t) => ({ file: "src.ts", ...t })) }, exit, features: [...c.rules, "scalar.bool"].sort() };
}

// A command that gives the same answer whatever it is asked.
function standIn(t: TestContext, answer: Answer): string[] {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-stand-in-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "stand-in.mjs"), `
import { mkdirSync, writeFileSync } from "node:fs";
const answer = ${JSON.stringify(answer)};
const [command, ...args] = process.argv.slice(2);
if (command === "reproduce") {
  const result = answer.reproduce ?? "match";
  console.log(JSON.stringify({ result, differences: [] }));
  process.exitCode = result === "match" ? 0 : 1;
} else {
  const out = args[args.indexOf("--out") + 1];
  mkdirSync(out);
  const targets = answer.output.targets.map(({ file, symbol, status, reasonCode }, i) => {
    const claim = { features: answer.perTarget?.[i] ?? answer.features, kind: answer.kind ?? "functional", assumptions: answer.assumptions ?? [] };
    return { target: { relativePath: file, symbol }, status, reasonCode, claim };
  });
  writeFileSync(out + "/receipt.json", JSON.stringify({ status: answer.output.status, reasonCode: answer.output.reasonCode, targets }));
  console.log(JSON.stringify({ ...answer.output, diagnostics: [], receipt: out + "/receipt.json" }));
  process.exitCode = answer.exit;
}
`);
  return [process.execPath, join(dir, "stand-in.mjs")];
}

const judge = (t: TestContext, c: CorpusCase, answer: Answer) => runCase(c, workspace, standIn(t, answer));

function withTarget(answer: Answer, change: object): Answer {
  const [first, ...rest] = answer.output.targets;
  return { ...answer, output: { ...answer.output, targets: [{ ...first, ...change }, ...rest] } };
}

describe("harness", { concurrency: true }, () => {
  test("runs the program with a lock file that names the configured runner", LIMIT, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "viper-ts-config-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "viper-ts"));
    const jar = join(dir, "runner.jar");
    writeFileSync(jar, "runner");
    const config = { schemaVersion: 1, javaPath: "/j/bin/java", runnerJarPath: jar, z3Path: "/z" };
    writeFileSync(join(dir, "viper-ts/config.json"), JSON.stringify(config));
    const [, cli] = viperTs(workspace, { XDG_CONFIG_HOME: dir });
    const lock = JSON.parse(readFileSync(join(cli, "../../toolchain.lock.json"), "utf8"));
    const published = JSON.parse(read("toolchain.lock.json").toString()).tools.runner;
    assert.equal(lock.tools.runner.sha256, published?.sha256 ?? createHash("sha256").update("runner").digest("hex"));
    assert.ok(existsSync(cli));
  });

  test("accepts the expected answer", LIMIT, async (t) => {
    for (const id of ["true-abs", "false-abs-positive", "reject-compiler-version", "mixed-targets", "reject-duplicate-key"]) {
      assert.deepEqual(await judge(t, byId(id), correct(byId(id))), [], id);
    }
  });

  test("refuses a wrong status, reason and exit code, and says what was expected and what came", LIMIT, async (t) => {
    const c = byId("false-abs-positive");
    const good = correct(c);
    const status = await judge(t, c, withTarget(good, { status: "NOT_PROVED" }));
    assert.match(status.join("\n"), /expected.*VIOLATION.*got.*NOT_PROVED/s);
    const reason = await judge(t, c, withTarget(good, { reasonCode: "RUNTIME_ERROR" }));
    assert.match(reason.join("\n"), /expected.*POSTCONDITION_VIOLATED.*got.*RUNTIME_ERROR/s);
    assert.match((await judge(t, c, { ...good, exit: 0 })).join("\n"), /exit code/);
    assert.match((await judge(t, c, { ...good, output: { ...good.output, targets: [] } })).join("\n"), /expected.*got/s);
  });

  test("takes a heap capability in claim.features as a capability, not as a rule", LIMIT, async (t) => {
    const c = byId("true-heap-update");
    const answer = correct(c);
    assert.deepEqual(await judge(t, c, { ...answer, features: [...c.rules, "heap.record", "scalar.bigint"].sort() }), []);
    assert.match((await judge(t, c, { ...answer, features: c.rules })).join("\n"), /no capability/);
  });

  test("takes the capabilities of constants and of results that are not written as capabilities", LIMIT, async (t) => {
    for (const [id, capability] of [["true-constant-own", "module.constant"], ["true-inferred-result", "function.inferred-result"]] as const) {
      const c = byId(id);
      assert.deepEqual(await judge(t, c, { ...correct(c), features: [...c.rules, capability, "scalar.bigint"].sort() }), []);
    }
  });

  test("takes the rules of a case from the claims of all its targets, without the loop and call capabilities", LIMIT, async (t) => {
    const c = byId("true-call-alias");
    const callee = c.rules.filter((rule) => rule !== "call");
    const perTarget = [[...callee, "control.loop", "scalar.bigint"].sort(), [...c.rules, "call.closed", "control.loop", "heap.record"].sort()];
    assert.deepEqual(await judge(t, c, { ...correct(c), perTarget }), []);
    const without = await judge(t, c, { ...correct(c), perTarget: [perTarget[0]!, perTarget[0]!] });
    assert.match(without.join("\n"), /claim\.features/);
  });

  test("asks a proof about a function that never ends for the text that names its loop", LIMIT, async (t) => {
    for (const [id, loop] of [["true-loop-endless", "src.ts:2 in f"], ["true-call-endless", "src.ts:2 in endless"]] as const) {
      const c = byId(id);
      const text = `these loops are not proved to end, and the claim says nothing about a call that does not: ${loop}`;
      const answer = { ...correct(c), features: [...c.rules, "control.loop"].sort() };
      assert.deepEqual(await judge(t, c, { ...answer, assumptions: [{ id: "loops-may-not-end", text }] }), [], id);
      assert.match((await judge(t, c, answer)).join("\n"), /loops-may-not-end/, id);
      const other = [{ id: "loops-may-not-end", text: `${text}x` }];
      assert.match((await judge(t, c, { ...answer, assumptions: other })).join("\n"), /loops-may-not-end/, id);
    }
  });

  test("takes a target in another file than src.ts", LIMIT, async (t) => {
    const c = byId("true-call-import");
    assert.deepEqual(await judge(t, c, correct(c)), []);
    const problems = await judge(t, c, withTarget(correct(c), { file: "src.ts" }));
    assert.match(problems.join("\n"), /expected.*count\.ts.*got/s);
  });

  test("refuses a claim without the rules of the case", LIMIT, async (t) => {
    const c = byId("true-abs");
    const problems = await judge(t, c, { ...correct(c), features: c.rules.filter((rule) => rule !== "negate") });
    assert.match(problems.join("\n"), /features.*negate/s);
    assert.match((await judge(t, c, { ...correct(c), features: c.rules })).join("\n"), /no capability/);
    const safety = byId("true-safety-only");
    assert.match((await judge(t, safety, correct(safety))).join("\n"), /safety-only/);
    assert.deepEqual(await judge(t, safety, { ...correct(safety), kind: "safety-only" }), []);
  });

  test("refuses a bundle that does not reproduce", LIMIT, async (t) => {
    for (const id of ["true-abs", "false-abs-positive", "true-number-abs", "false-number-abs-nan", "true-heap-update", "false-heap-update"]) {
      const c = byId(id);
      assert.match((await judge(t, c, { ...correct(c), reproduce: "mismatch" })).join("\n"), /reproduce.*mismatch/s, id);
    }
  });

  test("reports a PROVED for a false or rejected case as a false proof", LIMIT, async (t) => {
    const proved = { status: "PROVED", reasonCode: null };
    for (const id of ["false-abs-positive", "reject-loop", "reject-duplicate-key"]) {
      const good = correct(byId(id));
      const answer = { output: { ...proved, targets: [{ file: "src.ts", symbol: "abs", ...proved }] }, exit: 0, features: good.features };
      assert.match((await judge(t, byId(id), answer))[0], /^FALSE PROOF/, id);
    }
    // Only the target, not the run.
    const c = byId("false-abs-positive");
    assert.match((await judge(t, c, withTarget(correct(c), proved)))[0], /^FALSE PROOF/);
    const mixed = byId("mixed-targets");
    const answer = correct(mixed);
    answer.output.targets[1] = { file: "src.ts", symbol: "countDown", ...proved };
    assert.match((await judge(t, mixed, answer))[0], /^FALSE PROOF/);
  });

  test("accepts only the allowed statuses for a case that depends on the environment", LIMIT, async (t) => {
    const c: CorpusCase = { ...byId("open-number-commutative"), allowed: ["INCONCLUSIVE", "PROVED"] };
    const answer = (status: string, reasonCode: string | null, exit: number): Answer => ({
      output: { status, reasonCode, targets: [{ file: "src.ts", symbol: "f", status, reasonCode }] },
      exit,
      features: correct(c).features,
    });
    assert.deepEqual(await judge(t, c, correct(c)), []);
    assert.deepEqual(await judge(t, c, answer("PROVED", null, 0)), []);
    assert.match((await judge(t, c, answer("NOT_PROVED", "OBLIGATION_REJECTED", 1))).join("\n"), /expected.*got.*NOT_PROVED/s);
    // The exit code and the reason still have to fit the status that came.
    assert.match((await judge(t, c, answer("PROVED", null, 2))).join("\n"), /exit code: expected 0/);
    assert.match((await judge(t, c, answer("PROVED", "TIMEOUT", 0))).join("\n"), /expected.*got.*TIMEOUT/s);
    // Without the set, only the expected status.
    const strict = { ...byId("open-number-commutative"), allowed: undefined };
    assert.match((await judge(t, strict, answer("PROVED", null, 0))).join("\n"), /expected.*got.*PROVED/s);
  });

  test("refuses a set of allowed statuses that could hide a wrong result", () => {
    const check = (id: string, allowed: string[]) =>
      checkManifest({ ...manifest, cases: manifest.cases.map((c) => (c.id === id ? { ...c, allowed } : c)) }, rules, folders);
    assert.deepEqual(check("open-number-commutative", ["INCONCLUSIVE", "PROVED"]), []);
    for (const [id, allowed] of [
      ["open-number-commutative", ["PROVED", "NOT_PROVED"]],
      ["open-number-commutative", ["INCONCLUSIVE", "TOOL_ERROR"]],
      ["open-number-commutative", ["INCONCLUSIVE", "PROVED", "VIOLATION"]],
      ["false-abs-positive", ["VIOLATION", "PROVED"]],
      ["reject-loop", ["INPUT_ERROR", "PROVED"]],
      ["true-abs", ["PROVED", "VIOLATION"]],
    ] as const) {
      assert.match(check(id, [...allowed]).join("\n"), new RegExp(`${id}: allowed`), `${id} ${allowed}`);
    }
  });

  // Section 11 of the spec: a set of statuses for a case that depends on the environment. A faster
  // computer may decide what a slower one gives up on; with the status INCONCLUSIVE, TIMEOUT stays.
  test("every case that runs out of time has a set of statuses, none of them VIOLATION", LIMIT, async (t) => {
    const timed = manifest.cases.filter((c) => c.expected.reasonCode === "TIMEOUT");
    assert.deepEqual(timed.map((c) => c.id), ["open-number-commutative", "open-short-time-limit"]);
    for (const c of timed) assert.deepEqual(c.allowed, ["INCONCLUSIVE", "NOT_PROVED", "PROVED"], c.id);
    const other = withTarget(correct(timed[0]!), { reasonCode: "SOLVER_UNKNOWN" });
    assert.match((await judge(t, timed[0]!, other)).join("\n"), /expected.*TIMEOUT.*got.*SOLVER_UNKNOWN/s);
  });

  test("tells the status that the command printed", LIMIT, async (t) => {
    const seen: string[] = [];
    const run = (id: string, answer: Answer) => runCase(byId(id), workspace, standIn(t, answer), undefined, (status) => seen.push(status));
    await run("false-abs-positive", correct(byId("false-abs-positive")));
    await run("true-abs", { ...correct(byId("true-abs")), output: { status: "NOT_PROVED", reasonCode: "OBLIGATION_REJECTED", targets: [] } });
    await runCase(byId("true-abs"), workspace, [process.execPath, "-e", "process.exit(3)", "--"], undefined, (status) => seen.push(status));
    assert.deepEqual(seen, ["VIOLATION", "NOT_PROVED", "NO_RESULT"]);
  });

  test("counts every case by mark, actual status and origin", () => {
    const cases = ["true-abs", "true-min", "false-abs-positive", "reject-loop", "open-number-commutative"].map((id): CorpusCase => ({ ...byId(id), review: undefined }));
    const actual = new Map([
      ["true-abs", "PROVED"],
      ["true-min", "NO_RESULT"],
      ["false-abs-positive", "VIOLATION"],
      ["reject-loop", "INPUT_ERROR"],
    ]);
    const review = { role: "reviewer", claim: "true", witness: "none", sha256: reviewHash(cases[0]!, treeHashes()) };
    assert.deepEqual(totals([{ ...cases[0], review }, ...cases.slice(1)], actual), {
      cases: 5,
      byMark: { prove: 2, counterexample: 1, MISSING_INVARIANT: 1, not_proved: 1 },
      byStatus: { PROVED: 1, NO_RESULT: 1, VIOLATION: 1, INPUT_ERROR: 1, NOT_RUN: 1 },
      byOrigin: { written: 5 },
      rows: [
        { mark: "prove", status: "PROVED", origin: "written", cases: 1 },
        { mark: "prove", status: "NO_RESULT", origin: "written", cases: 1 },
        { mark: "counterexample", status: "VIOLATION", origin: "written", cases: 1 },
        { mark: "MISSING_INVARIANT", status: "INPUT_ERROR", origin: "written", cases: 1 },
        { mark: "not_proved", status: "NOT_RUN", origin: "written", cases: 1 },
      ],
      unreviewed: ["true-min", "false-abs-positive", "reject-loop", "open-number-commutative"],
    });
  });

  test("counts the Test262 cases of one commit as one origin", () => {
    const origins = ["test262 3bdf15a6e251: test/a.js (all assertions)", "test262 3bdf15a6e251: test/b.js, CHECK#1", "written"];
    const cases = origins.map((origin, i) => ({ ...byId("true-abs"), id: `case-${i}`, origin }));
    const counted = totals(cases, new Map());
    assert.deepEqual(counted.byOrigin, { "test262 3bdf15a6e251": 2, written: 1 });
    assert.equal(counted.rows.length, 2);
  });

  test("refuses a manifest with a missing case or a case that does not use its rule", () => {
    const without = { ...manifest, cases: manifest.cases.filter((c) => c.id !== "false-early-return") };
    assert.match(checkManifest(without, rules, folders).join("\n"), /false-early-return/);
    const unused = { ...manifest, cases: manifest.cases.map((c) => (c.id === "true-sign" ? { ...c, rules: [] } : c)) };
    assert.match(checkManifest(unused, rules, folders).join("\n"), /true-sign.*return/);
    const proved = { ...manifest, cases: manifest.cases.map((c) => (c.id === "false-subtract" ? { ...c, expected: byId("true-abs").expected } : c)) };
    assert.match(checkManifest(proved, rules, folders).join("\n"), /false-subtract.*PROVED/);
  });

  test("refuses a manifest with too few cases, or too few with floating-point", () => {
    const fewer = { ...manifest, cases: manifest.cases.slice(0, 99) };
    assert.match(checkManifest(fewer, rules, fewer.cases.map((c) => c.id)).join("\n"), /Only 99 cases/);
    const keep = (cases: CorpusCase[]): Manifest => {
      const ids = new Set(cases.map((c) => c.id));
      const unmarked = (c: CorpusCase) => ({ ...c, categories: c.categories?.filter((category) => category !== "floating-point") });
      return { ...manifest, cases: manifest.cases.map((c) => (ids.has(c.id) ? c : unmarked(c))) };
    };
    const marked = manifest.cases.filter((c) => c.categories?.includes("floating-point"));
    // One of each group and then others, so that only the number is too small.
    const one = ["true", "false", "rejected", "open"].map((group) => marked.find((c) => c.group === group)!);
    const rest = marked.filter((c) => !one.includes(c));
    assert.deepEqual(checkManifest(keep([...one, ...rest.slice(0, 11)]), rules, folders), []);
    assert.deepEqual(checkManifest(keep([...one, ...rest.slice(0, 10)]), rules, folders), ["Only 14 cases with floating-point"]);
    for (const group of ["true", "false", "rejected", "open"]) {
      const without = keep(marked.filter((c) => c.group !== group));
      assert.deepEqual(checkManifest(without, rules, folders), [`No ${group} case with floating-point`], group);
    }
  });

  test("refuses a manifest with fewer than 200 cases, or too few with heap", () => {
    // Only the counts: the other problems of a manifest have their own tests.
    const counted = (cases: CorpusCase[]) =>
      checkManifest({ ...manifest, cases }, rules, cases.map((c) => c.id)).filter((problem) => /^(Only|No) /.test(problem));
    const marked = manifest.cases.filter((c) => c.categories?.includes("heap"));
    assert.deepEqual(counted(manifest.cases), []);
    const others = manifest.cases.filter((c) =>
      !marked.includes(c) && !c.categories?.some((category) => category === "floating-point" || category === "real-world"));
    // Keep one floating-point case from each group when trimming the manifest.
    const floatingGroups = new Set(["true", "false", "rejected", "open"].map((group) =>
      manifest.cases.find((c) => c.group === group && c.categories?.includes("floating-point"))));
    const floating = manifest.cases.filter((c) => !marked.includes(c) && c.categories?.includes("floating-point")
      && !c.categories.includes("real-world") && !floatingGroups.has(c));
    const removed = new Set([...others, ...floating.reverse()].slice(0, manifest.cases.length - 199));
    const fewer = manifest.cases.filter((c) => !removed.has(c));
    assert.deepEqual(counted(fewer), ["Only 199 cases"]);
    const keep = (kept: CorpusCase[]) => manifest.cases.map((c) =>
      kept.includes(c) ? c : { ...c, categories: c.categories?.filter((category) => category !== "heap") });
    // One of each group and then others, so that only the number is too small. No heap case is open.
    const one = ["true", "false", "rejected"].map((group) => marked.find((c) => c.group === group)!);
    const rest = marked.filter((c) => !one.includes(c));
    assert.deepEqual(counted(keep([...one, ...rest.slice(0, 12)])), []);
    assert.deepEqual(counted(keep([...one, ...rest.slice(0, 11)])), ["Only 14 cases with heap"]);
    for (const group of ["true", "false", "rejected"]) {
      assert.deepEqual(counted(keep(marked.filter((c) => c.group !== group))), [`No ${group} case with heap`], group);
    }
  });

  test("refuses a manifest with too few false, refused or real-world cases", () => {
    const counted = (change: (c: CorpusCase) => CorpusCase) =>
      checkManifest({ ...manifest, cases: manifest.cases.map(change) }, rules, folders).filter((problem) => /^Only /.test(problem));
    // The first `left` cases of a group stay in it.
    const fewer = (group: CorpusCase["group"], left: number) => {
      const kept = new Set(manifest.cases.filter((c) => c.group === group).slice(0, left));
      return (c: CorpusCase): CorpusCase => (c.group !== group || kept.has(c) ? c : { ...c, group: "open" });
    };
    assert.deepEqual(counted(fewer("false", 20)), []);
    assert.deepEqual(counted(fewer("false", 19)), ["Only 19 false cases"]);
    assert.deepEqual(counted(fewer("rejected", 15)), []);
    assert.deepEqual(counted(fewer("rejected", 14)), ["Only 14 refused cases"]);
    // The floor counts functions, which are the targets of the cases of the category.
    const real = manifest.cases.filter((c) => c.categories?.includes("real-world"));
    const unmarked = (left: CorpusCase) => (c: CorpusCase) =>
      real.includes(c) && c !== left ? { ...c, categories: c.categories!.filter((category) => category !== "real-world") } : c;
    const noble = byId("real-noble-modular");
    assert.deepEqual(counted(unmarked(byId("real-vscode-numbers"))), ["Only 3 real-world functions"]);
    const five = { ...noble, expected: { ...noble.expected, targets: [...noble.expected.targets, noble.expected.targets[0]!] } };
    assert.deepEqual(counted((c) => (c === noble ? five : unmarked(noble)(c))), []);
  });

  test("takes proved callees in a false call case, and no other proved target", () => {
    const problems = (id: string, change: (c: CorpusCase) => CorpusCase) =>
      checkManifest({ ...manifest, cases: manifest.cases.map((c) => (c.id === id ? change(c) : c)) }, rules, folders)
        .filter((problem) => problem.startsWith(`${id}: a false case`));
    const same = (c: CorpusCase) => c;
    const reversed = (c: CorpusCase) => ({ ...c, expected: { ...c.expected, targets: [...c.expected.targets].reverse() } });
    assert.deepEqual(problems("false-call-alias", same), []);
    // The caller is proved.
    assert.equal(problems("false-call-alias", reversed).length, 1);
    // Not a call case.
    assert.equal(problems("false-call-alias", (c) => ({ ...c, categories: [] })).length, 1);
  });

  test("refuses a true case with a set of allowed statuses", () => {
    const cases = manifest.cases.map((c) => (c.id === "true-abs" ? { ...c, allowed: ["PROVED", "INCONCLUSIVE"] } : c));
    assert.match(checkManifest({ ...manifest, cases }, rules, folders).join("\n"), /true-abs: allowed/);
  });

  test("the schema takes the categories control, call and real-world", () => {
    const text = JSON.stringify({ ...manifest, cases: [{ ...manifest.cases[0], categories: ["control", "call", "real-world"] }] });
    const parsed = parseJson<Manifest>(Buffer.from(text), { maxBytes: 1 << 20, validate: loadSchema("corpus") });
    assert.deepEqual(parsed.cases[0].categories, ["control", "call", "real-world"]);
  });

  // The stand-in for trace.ts answers for abs(a), which is |a|.
  test("reports where Node and the trace differ", LIMIT, async () => {
    const c = byId("true-abs");
    const abs = (change: (value: bigint) => object) => (_fn: unknown, input: Input) => {
      const a = BigInt((input.arguments[0] as { value: string }).value);
      return change(a < 0n ? -a : a) as Trace;
    };
    const returned = (value: bigint) => ({ end: "returned", value: { type: "bigint", value: String(value) }, heap: [] });
    assert.deepEqual(await compareWithTrace(c, workspace, abs(returned)), []);
    assert.match((await compareWithTrace(c, workspace, abs((n) => returned(n + 1n))))[0]!, /true-abs abs.*Node.*trace/s);
    assert.match((await compareWithTrace(c, workspace, abs(() => ({ end: "division-by-zero" }))))[0]!, /division-by-zero/);
    // A trace without an end says nothing about the input, so nothing is compared.
    assert.match((await compareWithTrace(c, workspace, abs(() => ({ end: "work" }))))[0]!, /no input was compared/);
  });

  test("runs a default-exported helper while comparing its caller", LIMIT, async () => {
    for (const id of ["true-default-import", "false-default-import", "true-default-function-import"]) {
      assert.deepEqual(await compareWithTrace(byId(id), workspace), [], id);
    }
  });

  test("runs an exported function value while comparing its caller", LIMIT, async () => {
    assert.deepEqual(await compareWithTrace(byId("true-function-value-import"), workspace), []);
  });

  test("compares array reads and writes through Node and the trace", LIMIT, async () => {
    assert.deepEqual(await compareWithTrace(byId("true-element-call"), workspace), []);
  });

  test("compares the final heap of Node with that of the trace", LIMIT, async () => {
    const c = byId("true-heap-update");
    const problems = await compareWithTrace(c, workspace, () => ({ end: "returned", value: { type: "bigint", value: "0" }, heap: [] }) as Trace);
    assert.match(problems[0]!, /heap/);
  });

  test("refuses a mark that disagrees with the expected result", () => {
    const marked = (id: string, mark: string) => ({ ...manifest, cases: manifest.cases.map((c) => (c.id === id ? { ...c, mark } : c)) });
    for (const [id, wrong] of [
      ["true-abs", "counterexample"],
      ["false-abs-positive", "prove"],
      ["open-clause-division", "counterexample"],
      ["open-number-commutative", "prove"],
      ["reject-loop", "INVALID_CONTRACT"],
      ["reject-loop", "not_proved"],
      ["reject-vacuous", "counterexample"],
    ]) {
      assert.deepEqual(checkManifest(marked(id, wrong), rules, folders).filter((p) => p.includes("mark")).length, 1, `${id} ${wrong}`);
    }
    // A run that is PROVED with a target that is not.
    const mixed = byId("mixed-targets");
    const half = { ...mixed, mark: "prove", expected: { ...mixed.expected, status: "PROVED", reasonCode: null } };
    const cases = manifest.cases.map((c) => (c.id === mixed.id ? half : c));
    assert.match(checkManifest({ ...manifest, cases }, rules, folders).join("\n"), /mixed-targets: mark/);
  });

  test("the schema needs a mark, and takes a set of allowed statuses and a review record", () => {
    const parse = (change: object) => {
      const text = JSON.stringify({ ...manifest, cases: [{ ...manifest.cases[0], ...change }] });
      return parseJson<Manifest>(Buffer.from(text), { maxBytes: 1 << 20, validate: loadSchema("corpus") }).cases[0];
    };
    const review = { role: "reviewer of the corpus", claim: "true for every input", witness: "none: the claim is true", sha256: "0".repeat(64) };
    assert.deepEqual(parse({ review }).review, review);
    assert.deepEqual(parse({ allowed: ["PROVED", "INCONCLUSIVE"] }).allowed, ["PROVED", "INCONCLUSIVE"]);
    assert.throws(() => parse({ mark: undefined }));
    assert.throws(() => parse({ mark: "proved" }));
    assert.throws(() => parse({ allowed: ["PROVED"] }));
    assert.throws(() => parse({ allowed: ["PROVED", "PROVED"] }));
    assert.throws(() => parse({ allowed: ["PROVED", "OTHER"] }));
    for (const missing of ["role", "claim", "witness", "sha256"]) {
      assert.throws(() => parse({ review: { ...review, [missing]: undefined } }), missing);
      assert.throws(() => parse({ review: { ...review, [missing]: "" } }), missing);
    }
  });

  // The gates ask for the records, see tests/unit/qualification.test.ts.
  test("counts a review record only for the content that it names", () => {
    const files = treeHashes();
    const [first, second] = ["true-abs", "true-min"].map((id): CorpusCase => ({ ...byId(id), review: undefined }));
    const record = (c: CorpusCase) => ({ ...c, review: { role: "reviewer", claim: "true", witness: "none", sha256: reviewHash(c, files) } });
    assert.deepEqual(unreviewed([record(first), second]), ["true-min"]);
    assert.deepEqual(unreviewed([{ ...record(first), args: ["--timeout-ms", "1"] }, record(second)]), ["true-abs"]);
    assert.deepEqual(unreviewed([{ ...record(first), review: record(second).review }]), ["true-abs"]);
  });

  test("the schema takes the categories floating-point and heap, each once", () => {
    const parse = (categories: string[]) => {
      const text = JSON.stringify({ ...manifest, cases: [{ ...manifest.cases[0], categories }] });
      return parseJson<Manifest>(Buffer.from(text), { maxBytes: 1 << 20, validate: loadSchema("corpus") });
    };
    assert.deepEqual(parse(["floating-point"]).cases[0].categories, ["floating-point"]);
    assert.deepEqual(parse(["heap", "floating-point"]).cases[0].categories, ["heap", "floating-point"]);
    assert.deepEqual(parse([]).cases[0].categories, []);
    assert.throws(() => parse(["floating-point", "floating-point"]));
    assert.throws(() => parse(["heap", "heap"]));
    assert.throws(() => parse(["integer"]));
  });
});

test("the manifest has every case, and each rule has its cases", (t) => {
  t.diagnostic(`floors: ${JSON.stringify(floors(manifest.cases))}`);
  assert.deepEqual(checkManifest(manifest, rules, folders), []);
});

test("Node and the trace agree on every input of every case with a loop, a call or a module constant", { timeout: 3_600_000 }, async () => {
  const problems: string[] = [];
  for (const c of manifest.cases) {
    const constant = c.rules.some((rule) => rule.startsWith("constant-"));
    if (c.group === "rejected" || !(constant || c.categories?.some((category) => category === "control" || category === "call"))) continue;
    try {
      problems.push(...(await compareWithTrace(c, workspace)));
    } catch (error) {
      problems.push(`${c.id}: ${(error as Error).message}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("test262.json and the t262- cases name each other", () => {
  const { commit, files } = JSON.parse(read("corpus/test262.json").toString());
  // The manifest is the lock of the campaign: it pins the Test262 commit and the ECMAScript edition.
  assert.equal(manifest.test262Commit, commit);
  assert.equal(manifest.ecmascriptEdition, JSON.parse(read("semantics/rules.json").toString()).ecmascriptEdition);
  for (const { file, cases, reason } of files) assert.ok((cases === undefined) !== (reason === undefined), file);
  const listed = [...new Set<string>(files.flatMap((f: { cases?: string[] }) => f.cases ?? []))].sort();
  const adapted = manifest.cases.map((c) => c.id).filter((id) => id.startsWith("t262-")).sort();
  assert.deepEqual(listed, adapted);
  // Each adapted source keeps where it comes from and the copyright notice that the license asks for.
  for (const id of adapted) {
    const source = read(`corpus/cases/${id}/src.ts`).toString();
    assert.ok(source.includes(commit) && /^\/\/ Copyright .*All rights reserved/m.test(source), id);
  }
});

// The tokens of a source without its comments and layout. A `;` before a `}` separates nothing.
function tokens(source: string): string {
  const found = source.match(/\/\/.*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\w+|===|!==|=>|&&|\|\||<=|>=|\+\+|--|\+=|-=|\S/g)!;
  const code = found.filter((token) => !token.startsWith("//") && !token.startsWith("/*"));
  return code.filter((token, i) => !(token === ";" && code[i + 1] === "}")).join(" ");
}

// The backend tests cannot read the corpus, so they hold copies (M3 design, "Backend tests").
test("each copy in tests/backend/fixtures/heap.ts is its corpus case", () => {
  const source = (id: string) => read(`corpus/cases/${id}/src.ts`).toString();
  const copies: HeapCase[] = [...TRUE_CASES, ...Object.values(FALSE_CASES)];
  for (const { id, source: copy, effects, requires = [], ensures } of copies) {
    const [target, ...more] = JSON.parse(read(`corpus/cases/${id}/contracts.json`).toString()).targets;
    assert.deepEqual([more, target.file, target.symbol, target.invariants], [[], "src.ts", "f", []], id);
    assert.equal(tokens(copy), tokens(source(id)), id);
    const written = target.effects.map(({ root, field, mode }: Record<string, string>) => `${mode![0]} ${root}.${field}`);
    assert.deepEqual([effects, requires, ensures], [written, target.requires, target.ensures], id);
  }
  // The design's ordinary record cases have copies here. Arrays of records have their own backend tests.
  const recordRules = new Set(rules.filter((rule) => rule.capability === "heap.record").map((rule) => rule.id));
  const listed = manifest.cases.filter((c) => c.group === "true" && c.categories?.includes("heap")
    && c.rules.some((id) => recordRules.has(id)) && !c.rules.includes("record-array-domain") && !c.id.startsWith("t262-"))
    .map((c) => c.id).filter((id) => !id.startsWith("true-heap-shorthand"));
  assert.deepEqual(TRUE_CASES.map((c) => c.id).sort(), listed.sort());
});

test("each copy in tests/backend/fixtures/control.ts is its corpus case", () => {
  // The copy of the case over three files names them by letters.
  const NAMES: Record<string, string> = { "a.ts": "src.ts", "b.ts": "barrel.ts", "c.ts": "count.ts" };
  const inCorpus = new Set(manifest.cases.map((c) => c.id));
  const copies = LOOPS_AND_CALLS.filter(({ id }) => inCorpus.has(id));
  for (const { id, files } of copies) {
    // A copy calls its function under test `f`: in the corpus it is the last target.
    const { targets } = JSON.parse(read(`corpus/cases/${id}/contracts.json`).toString());
    const { symbol } = targets.at(-1);
    for (const [name, copy] of Object.entries(files)) {
      const renamed = copy.replace(/'\.\/([bc])\.js'/g, (_, letter: string) => `"./${NAMES[`${letter}.ts`]!.slice(0, -3)}.js"`);
      const source = read(`corpus/cases/${id}/${NAMES[name]}`).toString().replace(`function ${symbol}(`, "function f(");
      assert.equal(tokens(renamed), tokens(source), `${id} ${name}`);
    }
  }
  // Every true case with a loop or a call has its copy, but one whose run does not end has no result to claim.
  const listed = manifest.cases.map((c) => c.id).filter((id) => /^true-(loop|call)-/.test(id) && !id.endsWith("-endless"));
  assert.deepEqual(copies.map(({ id }) => id).sort(), listed.sort());
});

// Two cases at a time, so that at most two provers run.
// Its own limit, so that a --test-timeout for single tests does not cancel the whole group.
describe("corpus", { concurrency: 2, timeout: 86_400_000 }, () => {
  let command: string[];
  const actual = new Map<string, string>();
  // VIPER_TS_CORPUS_TOTALS names a file that also gets the totals.
  after(() => {
    const found = totals(manifest.cases, actual);
    console.log(`corpus totals, ${found.cases} cases`);
    for (const name of ["byMark", "byStatus", "byOrigin"] as const) console.log(`${name} ${JSON.stringify(found[name])}`);
    for (const { mark, status, origin, cases } of found.rows) console.log(`${cases} x ${mark} / ${status} / ${origin}`);
    console.log(`${found.unreviewed.length} cases without a review record: ${found.unreviewed.join(" ")}`);
    const file = process.env.VIPER_TS_CORPUS_TOTALS;
    // The record of the runs also needs the status of each case that may end in more than one way.
    const allowed = Object.fromEntries(manifest.cases.filter((c) => c.allowed).map((c) => [c.id, actual.get(c.id) ?? "NOT_RUN"]));
    if (file) writeFileSync(file, `${JSON.stringify({ ...found, allowed }, null, 2)}\n`);
  });
  before(() => {
    command = viperTs(workspace, { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME });
  });
  for (const c of manifest.cases) {
    // A proof may take its whole time limit, and then a second time in reproduce.
    test(c.id, { timeout: 3_600_000 }, async (t) => {
      const start = Date.now();
      const problems = await runCase(c, workspace, command, t.signal, (status) => actual.set(c.id, status));
      // Printed at once: a false proof must not wait for the end of the run.
      console.log(`${c.id} ${Math.round((Date.now() - start) / 1000)}s ${problems[0]?.split("\n")[0] ?? "as expected"}`);
      if (problems.length > 0) assert.fail(problems.join("\n"));
    });
  }
});
