// Design "What a run writes and keeps": what is left out of the saved files when all files of the bundle together
// would be over a limit: of their bytes, or of the values of the JSON files. Without this, such a run would have no bundle at all.
import { sha256 } from "../hash.ts";
import { structureOf } from "../json.ts";
import { contentBytes, isAdded, MAX_ADDED_RECEIPT_BYTES } from "./bundle.ts";
import { shortened } from "../terminal.ts";
import { ADDED_KINDS, GAVE_UP_NOTE, leftOutNote, obligationsFile, type Obligation, type TargetResult } from "./receipt.ts";

// What stays of a log or of the result of a proof that failed.
const KEPT = 64 * 1024;

interface Saved {
  runs?: { violates: unknown }[];
  outcome?: unknown;
  errors?: { counterexample?: unknown; message?: string; reasonUnknown?: string }[];
}

const bytesOf = (value: unknown) => Buffer.from(`${JSON.stringify(value)}\n`);

function parsed(bytes: Uint8Array): Saved | undefined {
  try {
    return (JSON.parse(Buffer.from(bytes).toString()) ?? undefined) as Saved | undefined;
  } catch {
    return undefined;
  }
}

// The first and the last part.
function cutLog(bytes: Uint8Array): Buffer {
  const half = KEPT / 2;
  const mark = `\n[... ${bytes.length - KEPT} bytes left out ...]\n`;
  return Buffer.concat([bytes.subarray(0, half), Buffer.from(mark), bytes.subarray(-half)]);
}

// The bytes to save in place of a file and what the target then says, or undefined when the file stays.
type Smaller = (bytes: Uint8Array, target: TargetResult) => { bytes: Buffer; target: TargetResult } | undefined;

const noted = (target: TargetResult, what: string): TargetResult =>
  ({ ...target, diagnostics: [...target.diagnostics, leftOutNote(what)] });

// The runs of a replay record. A violation keeps its run, which shows it. Without one, replay has not finished
// as far as the bundle can show.
const smallerRecord: Smaller = (bytes, target) => {
  const record = parsed(bytes);
  const replay = target.replay;
  if (!record?.runs?.length || !replay) return undefined;
  const violation = replay.status === "violation_found";
  const runs = violation ? [record.runs.find(({ violates }) => violates !== null)!] : [];
  if (runs.length === record.runs.length) return undefined;
  const changed = violation ? target : {
    ...target, replay: { status: "failed" as const, ...(replay.executionIdentity && { executionIdentity: replay.executionIdentity }) },
  };
  return {
    bytes: bytesOf({ ...record, runs, cut: true }),
    target: noted(changed, `the ${violation ? "other " : ""}runs of replay.json were left out`),
  };
};

const smallerLog = (name: string): Smaller => (bytes, target) => {
  if (bytes.length <= KEPT + 100) return undefined;
  const cut = cutLog(bytes);
  // The receipt has the hash of the log of the main proof.
  const { backend } = target;
  const [before, after] = [sha256(bytes), sha256(cut)];
  const changed = backend ? { ...target, backend: { ...backend, logDigests: backend.logDigests.map((one) => (one === before ? after : one)) } } : target;
  return { bytes: cut, target: noted(changed, `the middle of ${name} was left out`) };
};

// The errors of a proof that failed: reproduce compares the outcome and the members. A file that a stopped runner
// left without its end is not JSON. It is cut like a log and stays unreadable.
const smallerResult = (name: string): Smaller => (bytes, target) => {
  if (bytes.length <= KEPT) return undefined;
  const result = parsed(bytes);
  if (result === undefined) return smallerLog(name)(bytes, target);
  if (result.outcome === "success" || !result.errors?.length) return undefined;
  const { counterexample, message, reasonUnknown, ...first } = result.errors[0]!;
  const texts = { ...(message !== undefined && { message: shortened(message) }), ...(reasonUnknown !== undefined && { reasonUnknown: shortened(reasonUnknown) }) };
  const left = [
    result.errors.length > 1 && "all but the first error",
    counterexample !== undefined && "the counterexample",
    (texts.message !== message || texts.reasonUnknown !== reasonUnknown) && "the middle of a long text",
  ].filter(Boolean);
  if (left.length === 0) return undefined;
  return {
    bytes: bytesOf({ ...result, errors: [{ ...first, ...texts }], cut: true }),
    target: noted(target, `${left.join(" and ")} of ${name} ${left.length > 1 || result.errors.length > 1 ? "were" : "was"} left out`),
  };
};

// In the order in which they are given up.
const STEPS: [string, Smaller][][] = [
  [["replay.json", smallerRecord]],
  ["log.txt", "precondition-log.txt", "probe-log.txt"].map((name) => [name, smallerLog(name)]),
  ["runner-result.json", "precondition-result.json", "probe-result.json"].map((name) => [name, smallerResult(name)]),
];

// The values of each file, counted once: verify looks after every target.
const counted = new WeakMap<Uint8Array, number>();
// The files that version 3 adds are not counted, nor the node IDs of a program: they have their own room.
function marksOf(path: string, bytes: Uint8Array): number {
  if (!path.endsWith(".json") || isAdded(path)) return 0;
  let marks = counted.get(bytes);
  if (marks === undefined) counted.set(bytes, (marks = structureOf(bytes).marks));
  return marks;
}

const RESULT = /^targets\/(\d+)\/((?:precondition|runner|probe)-result\.json)$/;

function namesOf(bytes: Uint8Array): number {
  const names = new Set<string>();
  structureOf(bytes, names);
  return names.size;
}

// The names in the counterexamples differ from proof to proof. The results are counted last, the smallest first,
// and one that brings the key names over `most` is made smaller.
function fitNames(files: Map<string, Uint8Array>, targets: TargetResult[], most: number): void {
  let named = 0;
  const results: { index: number; name: string; path: string; bytes: Uint8Array }[] = [];
  for (const [path, bytes] of files) {
    const found = RESULT.exec(path);
    if (found) results.push({ index: Number(found[1]), name: found[2]!, path, bytes });
    else if (path.endsWith(".json") && !isAdded(path)) named += namesOf(bytes);
  }
  for (const { index, name, path, bytes } of results.sort((a, b) => a.bytes.length - b.bytes.length)) {
    const own = namesOf(bytes);
    const next = named + own > most ? smallerResult(name)(bytes, targets[index]!) : undefined;
    named += next ? namesOf(next.bytes) : own;
    if (!next) continue;
    files.set(path, next.bytes);
    targets[index] = next.target;
  }
}

/** The obligations as version 2 has them: a give-up is a rejected obligation there. */
export const olderObligations = (obligations: Obligation[]): Obligation[] =>
  obligations.filter(({ kind }) => !ADDED_KINDS.has(kind)).map(({ nodeId: _, gaveUp, ...obligation }) => (gaveUp
    ? { ...obligation, state: "REJECTED", diagnostic: obligation.diagnostic!.slice(0, -GAVE_UP_NOTE.length) }
    : obligation));

// Makes files smaller until all of them have at most `limit` bytes and values, the largest first, and changes the
// targets to match. When `fileMarks` is given, one with more values is made smaller first. When `keys` is given, the
// different key names of each JSON file also add up to at most so many. What cannot be
// made smaller stays: writeBundle then refuses the bundle.
// What version 3 adds to obligations.json, and `added` bytes of it in the receipt, have room of their own
// (evidence design "Limits"): counted against the limit of version 2, they would have files cut earlier.
export function fitBundle(
  files: Map<string, Uint8Array>, targets: TargetResult[],
  limit: { bytes: number; added?: number; marks: number; fileMarks?: number; keys?: number },
): void {
  const fileMarks = limit.fileMarks ?? Infinity;
  for (const step of STEPS) {
    for (let index = 0; index < targets.length; index++) {
      for (const [name, smaller] of step) {
        const path = `targets/${index}/${name}`;
        const bytes = files.get(path);
        const next = bytes && marksOf(path, bytes) > fileMarks ? smaller(bytes, targets[index]!) : undefined;
        if (!next) continue;
        files.set(path, next.bytes);
        targets[index] = next.target;
      }
    }
  }
  if (limit.keys !== undefined) fitNames(files, targets, limit.keys);
  const total = { bytes: 0, marks: 0 };
  for (const [path, bytes] of files) {
    total.bytes += contentBytes(path, bytes);
    total.marks += marksOf(path, bytes);
  }
  const grown = targets.reduce((sum, { obligations }, index) => (!files.has(`targets/${index}/obligations.json`) ? sum
    : sum + obligationsFile(obligations).length - obligationsFile(olderObligations(obligations)).length), limit.added ?? 0);
  const bytesLimit = limit.bytes + Math.min(grown, MAX_ADDED_RECEIPT_BYTES);
  const fits = () => total.bytes <= bytesLimit && total.marks <= limit.marks;
  for (const step of STEPS) {
    if (fits()) return;
    const found = targets.flatMap((_, index) => step.flatMap(([name, smaller]) => {
      const path = `targets/${index}/${name}`;
      const bytes = files.get(path);
      // A log has no values, so a smaller one helps only the bytes.
      return bytes && (total.bytes > bytesLimit || name.endsWith(".json")) ? [{ index, path, bytes, smaller }] : [];
    })).sort((a, b) => b.bytes.length - a.bytes.length);
    for (const { index, path, bytes, smaller } of found) {
      if (fits()) return;
      const next = smaller(bytes, targets[index]!);
      if (!next) continue;
      total.bytes += next.bytes.length - bytes.length;
      total.marks += marksOf(path, next.bytes) - marksOf(path, bytes);
      files.set(path, next.bytes);
      targets[index] = next.target;
    }
  }
}
