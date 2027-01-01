// Repeats the run of a bundle and compares the two (design "`reproduce`"). A bundle can come from another
// person: nothing in it chooses a program or an option, and nothing is written but into the temporary folder.
import { isNegativeExponent } from "./evaluate.ts";
import { LABEL } from "./evidence/redacted.ts";
import { mkdtemp, realpath, writeFile, lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { RunnerInput, RunnerRun } from "./backend/runner.ts";
import { BundleError, MAX_FILE_BYTES, MAX_RECEIPT_BYTES, MAX_RECEIPT_MARKS, readBundle, type Bundle } from "./evidence/bundle.ts";
import { checkInput, fromFile, isTooLarge, type FileInput } from "./evidence/input.ts";
import type { replayTarget } from "./evidence/replay.ts";
import { isLeftOutNote, isSearchNote, RECEIPT_VERSION, type Backend, type Diagnostic, type ReasonCode, type TargetResult, type Toolchain } from "./evidence/receipt.ts";
import type { CallsSink } from "./analysis.ts";
import { calleeRow, statusOf, type CallAt } from "./decision.ts";
import { loadSchema, parseProjectJson, stableStringify, structureOf, type ParseOptions, parsePlainJson } from "./json.ts";
import type { HostEnvironment } from "./process.ts";
import { removeFolderOrName } from "./terminal.ts";
import {
  checkPlatform, checkTools, codeDigest, folderDigest, hostConfigPath, loadHostConfig, loadLockFile, requireTools, ToolError,
  toolchainUsed, type LockFile,
} from "./toolchain.ts";
import type { CapabilityId } from "./frontend/capabilities.ts";
import { invocationsDiffer, NOT_RUN, proofFor, type InvocationFile, type Repeat } from "./evidence/invocations.ts";
import { verify, type Recorded, type VerifyOptions } from "./verify.ts";

export interface Difference {
  // null outside `targets`.
  target: number | null;
  item: "bundle" | "toolchain" | "replay" | "resource_limit" | "program" | "obligations" | "status" | "reasonCode" | "receipt" | "confinement";
}

type Item = Difference["item"];

// The calls of each target of the contract, as the repeated run read them.
export type Calls = readonly (readonly CallAt[] | undefined)[];

// Differences that come from this computer alone.
const LOCAL: Item[] = ["toolchain", "replay", "resource_limit", "confinement"];

// Only a match confirms the evidence, so every other result has the exit code of an evidence error (§9 of the
// spec).
export function resultOf(found: Difference[]): { result: "match" | "mismatch" | "undecided"; exitCode: 0 | 3 } {
  if (found.some(({ item }) => !LOCAL.includes(item))) return { result: "mismatch", exitCode: 3 };
  return found.length > 0 ? { result: "undecided", exitCode: 3 } : { result: "match", exitCode: 0 };
}

const checkReplay = loadSchema("replay");
const checkResult = loadSchema("runner-result");

// undefined also for text that is not JSON. For a file that readStrict has accepted before, or whose form does
// not matter.
function read<T>(bytes: Buffer | undefined): T | undefined {
  if (bytes === undefined) return undefined;
  try {
    return JSON.parse(bytes.toString()) as T;
  } catch {
    return undefined;
  }
}

// Read as strictly as the receipt: a key written twice would hide text that nobody checks (R-SEC-01). undefined
// also for text that is not JSON, or that `validate` refuses.
async function readStrict<T>(bytes: Buffer | undefined, validate: ParseOptions["validate"] = () => null): Promise<T | undefined> {
  if (bytes === undefined) return undefined;
  try {
    return await parseProjectJson<T>(bytes, { maxBytes: MAX_FILE_BYTES, validate });
  } catch {
    return undefined;
  }
}

// A saved runner result file of the recorded bundle that does not have its form. A runner that was stopped or
// crashed can leave a cut-off file, which is not JSON and which verify saves as it is. Its target then proves
// nothing. A complete JSON value in another form is never accepted.
const UNUSABLE = ["timeout", "out_of_memory", "internal_error"];
async function malformed({ receipt, files }: Bundle): Promise<boolean> {
  for (const [index, { backend, nonVacuity }] of receipt.targets.entries()) {
    const wrong = async (name: string, unusable: boolean) => {
      const bytes = files.get(`targets/${index}/${name}`);
      if (bytes === undefined || (await readStrict(bytes, checkResult)) !== undefined) return false;
      return !(unusable && read(bytes) === undefined);
    };
    // A precondition program that gave no result leaves no known input.
    if (await wrong("runner-result.json", UNUSABLE.includes(backend?.decision ?? ""))) return true;
    if (await wrong("precondition-result.json", nonVacuity?.status === "unknown")) return true;
  }
  return false;
}

const same = (a: Buffer | undefined, b: Buffer | undefined) => (a === undefined ? b === undefined : b !== undefined && a.equals(b));
const spans = (diagnostics: Diagnostic[]) => diagnostics.map(({ span }) => span);

const limitOf = ({ reasonCode, backend }: TargetResult): string | undefined => {
  if (backend?.decision === "timeout" || backend?.decision === "out_of_memory") return backend.decision;
  return reasonCode === "TIMEOUT" ? "timeout" : reasonCode === "OUT_OF_MEMORY" ? "out_of_memory" : undefined;
};

// A replay that was due and did not run to its end, which depends on the computer.
const lacking = (status: string | undefined) => status === "unavailable" || status === "failed";

function replayDiffers({ replay: a }: TargetResult, { replay: b }: TargetResult): boolean {
  if (a === undefined || b === undefined || a.status === "not_needed" || b.status === "not_needed") return false;
  return lacking(a.status) !== lacking(b.status);
}

// Without the time limit and the paths of this computer. When both proofs ran out, also without what
// depends on the way it happened.
const backendOf = (backend: Backend | undefined, ranOut: boolean) => backend && {
  selectedMembers: backend.selectedMembers,
  decision: backend.decision,
  ...(!ranOut && { observedMembers: backend.observedMembers, exitCode: backend.exitCode }),
  options: backend.options.map((option) => option.replace(/^(--(?:timeout|z3Exe|tempDirectory)=)[\s\S]*/, "$1")),
};

interface Result { outcome?: unknown; checkedMembers?: unknown }

// Silicon stops at its own limit, with a result file, or at the process limit, without one.
const preconditionRanOut = (bytes: Buffer | undefined) => {
  const outcome = read<Result | null>(bytes)?.outcome;
  return bytes === undefined || outcome === "timeout" || outcome === "out_of_memory";
};

const sameResult = (a: Buffer, b: Buffer, allowTruncated = false) => {
  const [first, second] = [read<Result>(a), read<Result>(b)];
  if (allowTruncated && first === undefined && second === undefined) return true;
  return first !== undefined && second !== undefined && first !== null && second !== null &&
    first.outcome === second.outcome && isDeepStrictEqual(first.checkedMembers, second.checkedMembers);
};

interface ReplayFileRun { input: FileInput; noResult?: true; violates: string | null; [outcome: string]: unknown }
interface ReplayFile { executionIdentity: unknown; runs: ReplayFileRun[] }

const readReplay = (bytes: Buffer | undefined) => readStrict<ReplayFile>(bytes, checkReplay);

// The inputs can differ by Silicon's suggestions. An input that both runs have did the same in both, unless one
// run stopped before its result.
async function sameRuns(a: Buffer, b: Buffer): Promise<boolean> {
  const [first, second] = [await readReplay(a), await readReplay(b)];
  if (!first || !second || !isDeepStrictEqual(first.executionIdentity, second.executionIdentity)) return false;
  // By the canonical JSON: in another order of its keys, an input would count as one that only one run has.
  const runs = new Map(second.runs.map((run) => [stableStringify(run.input), run]));
  return first.runs.every((run) => {
    const other = runs.get(stableStringify(run.input));
    return other === undefined || run.noResult || other.noResult || isDeepStrictEqual(run, other);
  });
}

// Whether the runs of a replay.json can be those of its target: each input fits the parameters. Replay takes
// the first run that broke something as the violation, so that run is the one of the receipt's witness, with
// what it did and what it broke, and without a violation no run broke anything.
function runsFit(runs: ReplayFileRun[], { claim, replay }: TargetResult): boolean {
  if (!claim || !runs.every(({ input }) => {
    const witness = fromFile(input);
    return !isTooLarge(witness) && checkInput(witness, claim.inputDomain) === null;
  })) return false;
  const first = runs.find((run) => run.violates !== null);
  if (replay?.status !== "violation_found") return first === undefined;
  const { witness, concreteOutcome, clauseId, effect } = replay;
  const threw = concreteOutcome && "threw" in concreteOutcome ? concreteOutcome.threw : undefined;
  const violates = effect ? "undeclared-access" : (clauseId ?? (threw && isNegativeExponent(threw) ? "negative-exponent" : "division-by-zero"));
  const own = stableStringify(witness);
  return first !== undefined && first.violates === violates && stableStringify(first.input) === own &&
    Object.entries(concreteOutcome!).every(([name, value]) => isDeepStrictEqual(first[name], value));
}

// A caller that its callees ended: it has no claim, no program and no file.
const CALLEE_REASONS = ["CALLEE_NOT_PROVED", "CALLEE_INCONCLUSIVE", "CALLEE_FAILED"];
const endedByCallees = ({ reasonCode, claim }: TargetResult) => claim === undefined && CALLEE_REASONS.includes(reasonCode!);

// What a caller reports when its own result differs only because callees are undecided (M4 design "reproduce"):
// with the recorded results of those callees in place of the repeated ones, the rule of the run gives the recorded
// result. Undefined when it does not, so a limit of one callee hides no other difference.
async function calleeCause(
  calls: readonly CallAt[], a: TargetResult, recorded: Bundle, repeated: Bundle, items: (index: number) => Promise<Item[]>,
): Promise<Item | undefined> {
  const results = [...repeated.receipt.targets];
  const causes = new Set<Item>();
  for (const { index } of calls) {
    const found = await items(index);
    if (found.length === 0 || !found.every((one) => one === "resource_limit" || one === "replay")) continue;
    results[index] = recorded.receipt.targets[index]!;
    found.forEach((one) => causes.add(one));
  }
  const row = calleeRow(calls, results);
  // Without such a callee, the recorded caller has its own result, which a proof gave: it has a claim.
  const fits = row
    ? endedByCallees(a) && a.reasonCode === row.reasonCode && isDeepStrictEqual(spans(a.diagnostics), [row.call.span])
    : a.claim !== undefined;
  if (!fits) return undefined;
  return causes.has("resource_limit") ? "resource_limit" : causes.has("replay") ? "replay" : undefined;
}

// The files of one target, against each other and against the repeated run's receipt.
async function compareTarget(
  index: number, recorded: Bundle, repeated: Bundle, calls: Calls, items: (index: number) => Promise<Item[]>,
): Promise<Item[]> {
  const a = recorded.receipt.targets[index]!;
  const b = repeated.receipt.targets[index]!;
  const found = new Set<Item>();
  const differ = (item: Item, when: boolean) => when && found.add(item);
  const old = (name: string) => recorded.files.get(`targets/${index}/${name}`);
  const now = (name: string) => repeated.files.get(`targets/${index}/${name}`);
  const bothHave = (name: string) => (old(name) === undefined) === (now(name) === undefined);

  const [before, after] = [endedByCallees(a), endedByCallees(b)];
  differ("bundle", before && [...recorded.files.keys()].some((path) => path.startsWith(`targets/${index}/`)));
  // The recorded identity of the execution is that of replay.json (R-SEC-04). Also a replay that did not finish
  // has one, and the comparison of replay below does not look at it then.
  const identity = a.replay?.executionIdentity;
  const saved = await readReplay(old("replay.json"));
  // A file without the schema's form is not the same as no file.
  differ("bundle", (saved === undefined) !== (old("replay.json") === undefined) || !isDeepStrictEqual(identity, saved?.executionIdentity));
  differ("bundle", saved !== undefined && !runsFit(saved.runs, a));
  const ending = ({ status, reasonCode, diagnostics }: TargetResult) => [status, reasonCode, spans(diagnostics)];
  if ((before || after) && !isDeepStrictEqual(ending(a), ending(b))) {
    const made = calls[index] ?? [];
    const cause = await calleeCause(made, a, recorded, repeated, items);
    // A caller that was ended in one run has no program or claim to compare with those of the other.
    if (cause || (before !== after && made.length > 0 && (before ? b : a).claim)) {
      // The ended run has no program, so a recorded one is forged.
      differ("program", before && old("program.vpr") !== undefined);
      // `absent` names the reason code. A reader refuses any other text than the one that follows from the other
      // fields (validateReceipt), so it says nothing of its own.
      const rest = ({ status, reasonCode, diagnostics, absent, ...others }: TargetResult) => others;
      differ("receipt", before && after ? !isDeepStrictEqual(rest(a), rest(b)) : !isDeepStrictEqual(a.target, b.target));
      found.add(cause ?? "status");
      return order(found);
    }
  }

  const ranPrecondition = old("precondition-log.txt") !== undefined && now("precondition-log.txt") !== undefined;
  // A program that ran out always leaves nonVacuity unknown, so a missing result beside a witness is forged.
  const oldRanOut = a.nonVacuity?.status === "unknown" && preconditionRanOut(old("precondition-result.json"));
  const nowRanOut = b.nonVacuity?.status === "unknown" && preconditionRanOut(now("precondition-result.json"));
  const replay = replayDiffers(a, b);
  const limit = limitOf(a) !== limitOf(b) || (ranPrecondition && oldRanOut !== nowRanOut);
  // The same limit in both runs.
  const ranOut = !limit && limitOf(a) !== undefined;

  differ("receipt", identity !== undefined && b.replay?.executionIdentity !== undefined &&
    !isDeepStrictEqual(identity, b.replay.executionIdentity));
  differ("replay", replay && !limit);
  differ("resource_limit", limit);
  // The resolved contract follows from the claim, so another claim is the one difference of both.
  const claimed = !isDeepStrictEqual(a.claim, b.claim);
  differ("program", !same(old("program.vpr"), now("program.vpr")) || !same(old("precondition.vpr"), now("precondition.vpr")) ||
    !same(old("map.json"), now("map.json")) || (!claimed && !same(old("resolved-contract.json"), now("resolved-contract.json"))));
  differ("receipt", !isDeepStrictEqual(a.target, b.target) || claimed);
  // The sender chooses the recorded time limit, so what the repeat shows without regard to time is compared
  // also here: no limit makes PROVED from VIOLATION, and the recorded witnesses are tried first in every run.
  // Only the new run may find a violation or an input, because Silicon can suggest other ones.
  // The recorded witness is tried first. When it is found again, how it was found the first time does not matter.
  const known = a.nonVacuity?.status === "witness_found" && b.nonVacuity?.status === "witness_found" &&
    isDeepStrictEqual(a.nonVacuity.witness, b.nonVacuity.witness);
  const violated = b.status === "VIOLATION";
  differ("status", [a.status, b.status].sort().join() === "PROVED,VIOLATION" || (a.backend?.decision === "success" && violated));
  differ("receipt", a.nonVacuity?.status === "witness_found" && !known);
  differ("receipt", a.replay?.status === "violation_found" && !lacking(b.replay?.status) && !isDeepStrictEqual(a.replay, b.replay));
  differ("receipt", a.nonVacuity?.status === "impossible" && (b.nonVacuity?.status === "witness_found" || violated));
  // A crashed runner did not finish its proof.
  const finished = ({ backend }: TargetResult) => backend?.decision === "success" || backend?.decision === "verification_failure";
  differ("obligations", finished(a) && finished(b) && !isDeepStrictEqual(a.obligations, b.obligations));
  if (limit) return order(found);

  // The trace runs on this computer and tries the recorded input first, so it needs no container. Its work is
  // counted, not timed. Which other inputs replay gives it can differ, so only a recorded false clause must be
  // found again as it is.
  if (!ranOut) {
    differ("receipt", (a.trace === undefined) !== (b.trace === undefined));
    differ("receipt", a.trace?.status === "clause_false" && !isDeepStrictEqual(a.trace, b.trace));
  }

  differ("status", !replay && a.status !== b.status);
  differ("reasonCode", !replay && a.reasonCode !== b.reasonCode);

  differ("obligations", !isDeepStrictEqual(a.obligations, b.obligations) || !same(old("obligations.json"), now("obligations.json")));

  // The text of a replay problem is a diagnostic without a position. It is also not compared when both replays did not
  // finish and one of them for the size of the bundle, which leaves the other one with a diagnostic or without.
  const unfinished = lacking(a.replay?.status) && lacking(b.replay?.status);
  const cut = unfinished && [a, b].some(({ diagnostics }) => diagnostics.some(isLeftOutNote));
  const messages = ({ diagnostics }: TargetResult) =>
    spans(diagnostics.filter((one) => !isLeftOutNote(one) && !(known && isSearchNote(one))))
      .filter((span) => !(replay || cut) || span !== null);
  differ("receipt", !isDeepStrictEqual(messages(a), messages(b)) || !isDeepStrictEqual(backendOf(a.backend, ranOut), backendOf(b.backend, ranOut)));

  differ("receipt", !known && !isDeepStrictEqual(a.nonVacuity, b.nonVacuity));
  if (!replay) {
    const bare = (status: TargetResult["replay"]) => (status && lacking(status.status) ? { status: "lacking" } : status);
    differ("receipt", !isDeepStrictEqual(bare(a.replay), bare(b.replay)));
    const [first, second] = [old("replay.json"), now("replay.json")];
    // A replay that did not finish can have stopped before it saved anything.
    differ("receipt", (!unfinished && !bothHave("replay.json")) || (first !== undefined && second !== undefined && !(await sameRuns(first, second))));
  }

  differ("receipt", !bothHave("log.txt") || (!ranOut && !bothHave("runner-result.json")));
  const bothInternalError = a.backend?.decision === "internal_error" && b.backend?.decision === "internal_error";
  const result = (name: string, allowTruncated = false) => {
    const [first, second] = [old(name), now(name)];
    return first !== undefined && second !== undefined && !sameResult(first, second, allowTruncated);
  };
  differ("receipt", (!ranOut && result("runner-result.json", bothInternalError)) || (!(ranPrecondition && oldRanOut) && result("precondition-result.json")));
  if (!ranPrecondition) {
    // The recorded input of Silicon is tried first, so the precondition program does not run again.
    const skipped = a.nonVacuity?.method === "silicon" && now("precondition-log.txt") === undefined;
    const first = old("precondition-result.json");
    differ("receipt", skipped
      ? old("precondition-log.txt") === undefined || read<Result>(first)?.outcome !== "verification_failure"
      : !bothHave("precondition-log.txt") || !bothHave("precondition-result.json"));
  }
  // The probes, which follow a proof. One without an answer ran out on the computer that has it, so it is a
  // limit of that computer; the files of its run then differ too.
  const marks = [a, b].flatMap(({ caveats = [] }) => caveats);
  const unanswered = !isDeepStrictEqual(a.caveats, b.caveats) && marks.some(({ code }) => code.endsWith("_UNCHECKED"));
  differ("resource_limit", unanswered);
  if (a.status === "PROVED" && b.status === "PROVED" && !unanswered) {
    differ("program", !same(old("probe.vpr"), now("probe.vpr")));
    differ("receipt", !isDeepStrictEqual(a.caveats, b.caveats) || !isDeepStrictEqual(a.clauseAnswers, b.clauseAnswers) || !bothHave("probe-log.txt") ||
      (!marks.some(({ code }) => code.endsWith("_UNCHECKED")) && result("probe-result.json")));
  }
  return order(found);
}

const ORDER: Item[] = ["bundle", "replay", "resource_limit", "confinement", "program", "obligations", "status", "reasonCode", "receipt"];
const order = (found: Set<Item>) => ORDER.filter((item) => found.has(item));

// How the compiler ran on the sender's computer is the sender's statement: a repeat cannot show it. A repeat
// confines under the rules of this computer, so a confined run that was recorded as unconfined is no difference.
// A report that one side lacks differs like any other field.
function confinementDifference(recorded: Bundle["receipt"]["confinement"], repeated: Bundle["receipt"]["confinement"]): "confinement" | "receipt" | null {
  if (!recorded || !repeated) return recorded === repeated ? null : "receipt";
  if (recorded.mode === "unconfined" && repeated.mode === "confined") return null;
  return isDeepStrictEqual(recorded, repeated) ? null : "confinement";
}

// The targets whose replay finished in neither run: whether it got as far as its container depends on each computer.
const unfinishedIn = (a: Bundle["receipt"], b: Bundle["receipt"]) => new Set(a.targets.flatMap(({ replay }, index) =>
  (lacking(replay?.status) && lacking(b.targets[index]?.replay?.status) ? [index] : [])));

// The targets of a run whose record is known to allow that its replay started the compiler: one that failed, and
// one that the checks of the file refused. A diagnostic of another wording allows none. Where diagnostics were left
// out for the size of the bundle, the record cannot say, so it allows one.
const mayCompile = ({ targets }: Bundle["receipt"]) => new Set(targets.flatMap(({ replay, diagnostics }, index) =>
  (replay?.status === "failed" || diagnostics.some((one) => one.message.startsWith(NOT_RUN) || isLeftOutNote(one)) ? [index] : [])));

const startsOf = ({ files }: Bundle) => readStrict<InvocationFile>(files.get("invocations.json"));

async function startsDiffer(recorded: Bundle, repeated: Bundle, repeat: Repeat): Promise<boolean> {
  const [a, b] = [recorded, repeated].map(({ files }) => files.has("invocations.json"));
  if (!a || !b) return a !== b;
  return invocationsDiffer((await startsOf(recorded))!, (await startsOf(repeated))!, repeat);
}

const otherEngine = (a: Bundle, b: Bundle) =>
  !isDeepStrictEqual(a.receipt.toolchain.containerEngine, b.receipt.toolchain.containerEngine);

// What no comparison of two runs covers, and no reader of the bundle could check against its own files. The
// answer says it (doc/support.md).
async function notCompared(recorded: Bundle, repeated: Bundle, slowEngine: boolean): Promise<string | undefined> {
  const [a, b] = [await startsOf(recorded), await startsOf(repeated)];
  if (!a || !b) return undefined;
  const left = new Set<string>();
  const unfinished = unfinishedIn(recorded.receipt, repeated.receipt);
  // Such a start is accepted from one run only (invocationsDiffer).
  const compiled = [a, b].map(({ runs }) => new Set(runs.flatMap(({ target, tool }) => (tool === "compiler" ? [target] : []))));
  for (const index of unfinished) {
    if (compiled[0]!.has(index) !== compiled[1]!.has(index)) {
      left.add(`the compiler start of the replay of targets/${index}, which only one of the two runs has`);
    }
  }
  for (const { target, tool } of a.runs) {
    if (tool === "container") {
      const has = b.runs.some((one) => one.tool === tool && one.target === target);
      if (!has && unfinished.has(target!)) {
        left.add(`the container start of targets/${target}, whose replay finished in neither run`);
      }
      if (slowEngine) {
        left.add("the container starts, as the container engine of this computer did not answer in time");
      } else if (otherEngine(recorded, repeated)) {
        const none = repeated.receipt.toolchain.containerEngine === undefined;
        left.add(`the container starts, as ${none ? "this repeat has no" : "this computer has another"} container engine`);
      }
      const record = read<{ cut?: true }>(recorded.files.get(`targets/${target}/replay.json`));
      if (!record || record.cut) left.add(`the input of the container of targets/${target}, which is not saved whole`);
    }
    if (tool === "precondition" && !proofFor(b, target)) {
      left.add(`the precondition start of targets/${target}, as this computer started no proof`);
    }
  }
  for (const { target, tool } of b.runs) {
    if (tool === "container" && unfinished.has(target!) && !a.runs.some((one) => one.tool === tool && one.target === target)) {
      left.add(`the container start of targets/${target}, whose replay finished in neither run`);
    }
  }
  return left.size > 0 ? `Not compared: ${[...left].join("; ")}` : undefined;
}

// Every difference between the recorded bundle and that of the repeated run.
export async function differences(recorded: Bundle, repeated: Bundle, calls: Calls = []): Promise<Difference[]> {
  const found: Difference[] = [];
  const run = new Set<Item>();
  const [a, b] = [recorded.receipt, repeated.receipt];

  // toolchain.json is the receipt's toolchain once more.
  if (!isDeepStrictEqual(await readStrict(recorded.files.get("toolchain.json")), { schemaVersion: 2, ...a.toolchain })) run.add("bundle");

  const sources = recorded.source.size === repeated.source.size &&
    [...recorded.source].every(([path, bytes]) => repeated.source.get(path)?.equals(bytes));
  if (
    a.scope !== b.scope || !sources || !isDeepStrictEqual(recorded.links, repeated.links) || !isDeepStrictEqual(a.inputs, b.inputs) ||
    !isDeepStrictEqual(spans(a.diagnostics), spans(b.diagnostics)) || a.targets.length !== b.targets.length ||
    ["contracts.json", "witnesses.json"].some((path) => !same(recorded.files.get(path), repeated.files.get(path)))
  ) {
    run.add("receipt");
  }
  const confinement = confinementDifference(a.confinement, b.confinement);
  if (confinement) run.add(confinement);
  for (const item of run) found.push({ target: null, item });

  const count = Math.min(a.targets.length, b.targets.length);
  const compared = new Map<number, Promise<Item[]>>();
  const items = (index: number): Promise<Item[]> => {
    if (index >= count) return Promise.resolve([]);
    let known = compared.get(index);
    if (!known) {
      // Set before the comparison starts, so that a cycle of callees ends.
      compared.set(index, Promise.resolve([]));
      known = compareTarget(index, recorded, repeated, calls, items);
      compared.set(index, known);
    }
    return known;
  };
  const replayDiffers = new Set<number>();
  const limited = new Set<number>();
  const programDiffers = new Set<number>();
  for (let index = 0; index < count; index++) {
    // A signal is handled from the event loop, so each target waits for one turn of it.
    await turn();
    for (const item of await items(index)) {
      found.push({ target: index, item });
      if (item === "replay") replayDiffers.add(index);
      if (item === "resource_limit") limited.add(index);
      if (item === "program") programDiffers.add(index);
    }
    // Which proofs and replays a caller has that its callees ended in one run follows from the callees.
    if ([a, b].some(({ targets }) => endedByCallees(targets[index]!))) limited.add(index);
  }
  const repeat = { replayDiffers, limited, programDiffers, unfinished: unfinishedIn(a, b), mayCompile: [mayCompile(a), mayCompile(b)] as const, otherEngine: otherEngine(recorded, repeated) };
  if (a.schemaVersion !== 2 && !run.has("receipt") && await startsDiffer(recorded, repeated, repeat)) {
    found.splice(run.size, 0, { target: null, item: "receipt" });
  }
  return found;
}

export interface ReproduceOptions {
  bundle: string;
  // Replaces the saved time limit.
  timeoutMs?: number;
  lockPath: string;
  host: HostEnvironment;
  // The private folder of the run.
  workDir: string;
  // Only tests pass these.
  configPath?: string;
  compiler?: string;
  openCapabilities?: ReadonlySet<CapabilityId>;
  runner?: (input: RunnerInput) => Promise<RunnerRun>;
  replay?: typeof replayTarget;
}

export type ReproduceOutput =
  // `message` says why there was nothing to repeat.
  | { result: "match" | "mismatch" | "undecided"; differences: Difference[]; message?: string }
  // The bundle cannot be read, or its own files contradict each other (§8 of the spec: corrupt evidence). Only
  // reproduce has this reason: no receipt is made for it.
  | { status: "TOOL_ERROR"; reasonCode: "CORRUPT_EVIDENCE"; result: "mismatch"; differences: Difference[] }
  // It was not repeated: a tool failed, or this computer or the bundle cannot be handled.
  | { status: "TOOL_ERROR" | "UNSUPPORTED"; reasonCode: ReasonCode }
  // Only reproduce has this reason: no receipt is made for it.
  | { status: "UNSUPPORTED"; reasonCode: "UNSUPPORTED_RECEIPT_VERSION" | "REDACTED_REPORT"; message: string };

interface Reproduced { output: ReproduceOutput; exitCode: 0 | 2 | 3 }

function ended(found: Difference[], message?: string): Reproduced {
  const { result, exitCode } = resultOf(found);
  if (found.some(({ item }) => item === "bundle")) {
    return { output: { status: "TOOL_ERROR", reasonCode: "CORRUPT_EVIDENCE", result: "mismatch", differences: found }, exitCode: 3 };
  }
  return { output: { result, differences: found, ...(message !== undefined && { message }) }, exitCode };
}
const only = (item: Item) => ended([{ target: null, item }]);
const failure = (reasonCode: ReasonCode): Reproduced => statusOf(reasonCode) === "UNSUPPORTED"
  ? { output: { status: "UNSUPPORTED", reasonCode }, exitCode: 2 }
  : { output: { status: "TOOL_ERROR", reasonCode }, exitCode: 3 };

// What this computer would record, or nothing when a tool is not the one of the lock file. The container
// program does not affect a proof.
async function installedToolchain(lock: LockFile, options: ReproduceOptions): Promise<Toolchain | undefined> {
  try {
    const tools = await checkTools(lock, loadHostConfig(options.configPath ?? hostConfigPath(options.host)));
    requireTools(tools);
    const semanticsDigest = await folderDigest(fileURLToPath(new URL("../semantics", import.meta.url)));
    const { schemaVersion: _, ...used } = toolchainUsed({ lock, tools, semanticsDigest, codeDigest: await codeDigest() });
    return used;
  } catch (error) {
    if (error instanceof ToolError) return undefined;
    throw error;
  }
}

function recordedOf({ nonVacuity, replay, trace, reasonCode }: TargetResult, index: number, bundle: Bundle): Recorded {
  const witness = nonVacuity?.status === "witness_found" ? fromFile(nonVacuity.witness!) : undefined;
  const replayWitness = replay?.witness && fromFile(replay.witness);
  const traceInput = trace?.input && fromFile(trace.input);
  return {
    ...(witness && { witness }),
    ...(replayWitness && { replayWitness }),
    ...(traceInput && { traceInput }),
    // An input from Silicon says that the program ran, so a bundle without it shows as a difference.
    precondition: nonVacuity?.method === "silicon" || bundle.files.has(`targets/${index}/precondition.vpr`),
    toolFailed: reasonCode === "CONFINEMENT_FAILED",
  };
}

const checkRedacted = loadSchema("redacted-report");
// A report says less of each target than its receipt, so it is not longer than the longest receipt and has no
// more values.
const MAX_REDACTED_BYTES = MAX_RECEIPT_BYTES;
// Its schema names each key that it may have, some tens of them, however long it is.
const MAX_REDACTED_KEY_NAMES = 1_000;

// Whether `path` is a redacted report, which has nothing to repeat (R-EVD-01). Anything else is left to the
// reader of a bundle.
async function isRedacted(path: string): Promise<boolean> {
  try {
    const found = await lstat(path);
    if (!found.isFile() || found.size > MAX_REDACTED_BYTES) return false;
    const bytes = await readFile(path);
    // Before it is parsed, which no signal stops: what it costs grows with the values, and most of all with
    // different key names, not with the bytes alone.
    const names = new Set<string>();
    if (structureOf(bytes, names, MAX_REDACTED_KEY_NAMES).marks > MAX_RECEIPT_MARKS || names.size > MAX_REDACTED_KEY_NAMES) return false;
    parsePlainJson(bytes, { maxBytes: MAX_REDACTED_BYTES, validate: checkRedacted });
    return true;
  } catch {
    return false;
  }
}

export async function reproduce(options: ReproduceOptions): Promise<Reproduced> {
  let lock: LockFile;
  try {
    checkPlatform();
    lock = loadLockFile(options.lockPath);
  } catch (error) {
    if (error instanceof ToolError) return failure(error.reasonCode);
    throw error;
  }
  if (await isRedacted(options.bundle)) {
    return { output: { status: "UNSUPPORTED", reasonCode: "REDACTED_REPORT", message: LABEL }, exitCode: 2 };
  }
  // Reading a bundle parses its JSON with the TypeScript package, which runs only once its hash is checked.
  const installed = await installedToolchain(lock, options);
  if (!installed) return only("toolchain");
  let recorded: Bundle;
  try {
    recorded = await readBundle(options.bundle);
  } catch (error) {
    if (error instanceof BundleError && error.reasonCode === "version") {
      const output = { status: "UNSUPPORTED", reasonCode: "UNSUPPORTED_RECEIPT_VERSION", message: error.message } as const;
      return { output, exitCode: 2 };
    }
    if (error instanceof BundleError) return only("bundle");
    throw error;
  }
  const { receipt, files, links } = recorded;
  const { projectPath, projectFile } = receipt.inputs;
  const contracts = files.get("contracts.json");
  // Without a proof, or without what one needs, there is nothing to repeat.
  // A run that ended before any proof left sound evidence with nothing to repeat.
  if (receipt.scope === "run") {
    const message = `the run of this bundle ended before any proof, with ${receipt.reasonCode}, so there is nothing to repeat`;
    return { output: { result: "mismatch", differences: [{ target: null, item: "bundle" }], message }, exitCode: 3 };
  }
  if (!links || !contracts || projectPath === undefined || projectFile === undefined) return only("bundle");
  const twice = (paths: string[]) => new Set(paths).size !== paths.length;
  if (twice(links.links.map(({ path }) => path)) || twice([...links.unreadFiles, ...links.unreadFolders])) return only("bundle");
  if (await malformed(recorded)) return only("bundle");
  // Only in the form that verify writes, so that source/ stands for one folder.
  const { absoluteBase } = links;
  if (absoluteBase === undefined || resolve(absoluteBase) !== absoluteBase) return only("bundle");
  const { containerEngine: _, ...then } = receipt.toolchain;
  if (!isDeepStrictEqual(then, installed)) {
    const made = then.codeDigest !== installed.codeDigest ? "by another build of Viper-TS, whose checks differ from those of this one"
      : "with other tools than this computer has";
    return ended([{ target: null, item: "toolchain" }], `the bundle was made ${made}: nothing was repeated, so its results are ` +
      "neither confirmed nor refuted here. Repeat it with the build that made it, or verify the source again.");
  }

  let work: string | undefined;
  try {
    // Without links, which verify refuses on the way to the contract file, and TMPDIR can lead through one.
    work = await realpath(await mkdtemp(join(resolve(options.workDir), "reproduce-")));
    const write = async (name: string, bytes: Buffer) => {
      const path = join(work!, name);
      await writeFile(path, bytes);
      return path;
    };
    // The compiler answers from the bundle, as at the folders where the project was. Nothing has to exist there.
    const root = resolve(absoluteBase, projectPath);
    const witnesses = files.get("witnesses.json");
    const missed: string[] = [];
    let slowEngine = false;
    const out = join(work, "run");
    const calls: (readonly CallAt[])[] = [];
    const repeat: VerifyOptions & CallsSink = {
      onCalls: (target, made) => void (calls[target] = made),
      projectFile: join(root, projectFile),
      contracts: await write("contracts.json", contracts),
      ...(witnesses && { witnesses: await write("witnesses.json", witnesses) }),
      out,
      timeoutMs: options.timeoutMs ?? receipt.options.timeoutMs,
      lockPath: options.lockPath,
      host: options.host,
      workDir: work,
      ...(options.configPath !== undefined && { configPath: options.configPath }),
      ...(options.compiler !== undefined && { compiler: options.compiler }),
      ...(options.openCapabilities && { openCapabilities: options.openCapabilities }),
      ...(options.runner && { runner: options.runner }),
      ...(options.replay && { replay: options.replay }),
      skipProjectCompiler: true,
      onSlowEngine: () => (slowEngine = true),
      ...(receipt.schemaVersion !== RECEIPT_VERSION && { receiptVersion: receipt.schemaVersion }),
      saved: {
        projectPath,
        files: [...recorded.source].map(([path, bytes]) => ({ path, bytes })),
        links: links.links,
        unreadFiles: links.unreadFiles,
        unreadFolders: links.unreadFolders,
        ...(links.outside && { outside: links.outside }),
        ...(links.unsearchedLink !== undefined && { unsearchedLink: links.unsearchedLink }),
        ...(receipt.inputs.externalRoots && { externalRoots: receipt.inputs.externalRoots }),
        absoluteBase,
        missed: (paths) => { for (const path of paths) missed.push(path); },
      },
      recorded: receipt.targets.map((target, index) => recordedOf(target, index, recorded)),
    };
    const { output } = await verify(repeat);
    if (missed.length > 0) return only("bundle");
    if (output.receipt === null) return failure(output.reasonCode!);
    const repeated = await readBundle(out);
    // A tool that failed now says nothing about the bundle.
    const broke = repeated.receipt.targets.find(({ status }, index) =>
      status === "TOOL_ERROR" && receipt.targets[index]?.status !== "TOOL_ERROR");
    if (broke) return failure(broke.reasonCode!);
    if (repeated.receipt.scope === "run" && repeated.receipt.status === "TOOL_ERROR") return failure(repeated.receipt.reasonCode!);
    return ended(await differences(recorded, repeated, calls), await notCompared(recorded, repeated, slowEngine));
  } finally {
    // On a signal, the caller removes the folder around it.
    if (work !== undefined) removeFolderOrName(work);
  }
}
