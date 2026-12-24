// Design "What a run writes and keeps": what is left out of the saved files when all files of the bundle together
// would be over the limit. Without this, such a run would have no bundle at all.
import { sha256 } from "../hash.ts";
import { shortened } from "../terminal.ts";
import { leftOutNote, type TargetResult } from "./receipt.ts";

// What stays of a log or of the result of a proof that failed.
const KEPT = 64 * 1024;

interface Saved {
  runs?: { violates: unknown }[];
  outcome?: unknown;
  errors?: { counterexample?: unknown; message?: string }[];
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
    bytes: bytesOf({ ...record, runs }),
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

// The errors of a proof that failed, with their counterexamples. reproduce compares the outcome and the members.
const smallerResult = (name: string): Smaller => (bytes, target) => {
  const result = bytes.length <= KEPT ? undefined : parsed(bytes);
  if (result?.outcome === "success" || !result?.errors?.length) return undefined;
  const { counterexample: _, ...first } = result.errors[0]!;
  const errors = [{ ...first, ...(first.message !== undefined && { message: shortened(first.message) }) }];
  return { bytes: bytesOf({ ...result, errors }), target: noted(target, `all but the first error of ${name} were left out`) };
};

// In the order in which they are given up.
const STEPS: [string, Smaller][][] = [
  [["replay.json", smallerRecord]],
  ["log.txt", "precondition-log.txt"].map((name) => [name, smallerLog(name)]),
  ["runner-result.json", "precondition-result.json"].map((name) => [name, smallerResult(name)]),
];

// Makes files smaller until all of them have at most `limit` bytes, the largest first, and changes the targets to
// match. What cannot be made smaller stays: writeBundle then refuses the bundle.
export function fitBundle(files: Map<string, Uint8Array>, targets: TargetResult[], limit: number): void {
  let total = 0;
  for (const bytes of files.values()) total += bytes.length;
  for (const step of STEPS) {
    if (total <= limit) return;
    const found = targets.flatMap((_, index) => step.flatMap(([name, smaller]) => {
      const path = `targets/${index}/${name}`;
      const bytes = files.get(path);
      return bytes ? [{ index, path, bytes, smaller }] : [];
    })).sort((a, b) => b.bytes.length - a.bytes.length);
    for (const { index, path, bytes, smaller } of found) {
      if (total <= limit) return;
      const next = smaller(bytes, targets[index]!);
      if (!next) continue;
      total += next.bytes.length - bytes.length;
      files.set(path, next.bytes);
      targets[index] = next.target;
    }
  }
}
