// invocations.json: every compiler, runner and container program that a run started, with the arguments that it
// was given (evidence design "Invocation manifest", R-EVD-01). Each path of the computer is a placeholder.
import { isDeepStrictEqual } from "node:util";
import { stableStringify } from "../json.ts";
import type { Receipt } from "./receipt.ts";

// How the problem of a replay begins that the checks of the file refused. Of the replays that are unavailable,
// only such a one can have started the compiler.
export const NOT_RUN = "Replay does not run this file: ";

export type Tool = "compiler" | "runner" | "precondition" | "probe" | "container";

// What the code that starts a program says of the start.
export interface Start {
  program: string;
  arguments: string[];
  environment: Record<string, string>;
  config?: { siliconOptions: string[] };
  // Of what the program was given to work on: the Viper program, or the input of the container.
  inputSha256?: string;
  // Of the container: the export that its harness calls, which its input names beside the inputs of replay.json.
  export?: string;
  timeoutMs?: number;
}

// `target` is null for what a run does for all of its targets, such as the parse of the clauses.
export interface Invocation extends Start { target: number | null; tool: Tool }

export interface InvocationFile {
  schemaVersion: 1;
  command: { name: "verify"; timeoutMs: number; witnesses: boolean };
  runs: Invocation[];
}

// What the starts of a run are written to. `target` is the target that is being judged.
export class Invocations {
  readonly runs: Invocation[] = [];
  target: number | null = null;
  add(tool: Tool, start: Start): void {
    this.runs.push({ target: this.target, tool, ...start });
  }
}

// An argument whose value is a path of this computer, after `=` or as a whole.
export const withoutPaths = (argument: string) => argument.replace(/(^|=)\/[\s\S]*$/, "$1<path>");

// The environment that every program gets (process.ts), with what `more` adds.
export const environment = (more: Record<string, string> = {}) =>
  ({ PATH: "/usr/bin:/bin", LANG: "C.UTF-8", TMPDIR: "<temporary folder>", ...more });

// The only program that a start of each tool names.
const PROGRAMS: Record<Tool, string> = {
  compiler: "<compiler>", runner: "<javaPath>", precondition: "<javaPath>", probe: "<javaPath>", container: "<container program>",
};
// What a proof was given and what it wrote.
const PROOF_FILES: Partial<Record<Tool, [program: string, log: string]>> = {
  runner: ["program.vpr", "log.txt"], precondition: ["precondition.vpr", "precondition-log.txt"], probe: ["probe.vpr", "probe-log.txt"],
};

// The files of a target that only a started program writes.
const WRITTEN = [["log.txt", "runner"], ["precondition-log.txt", "precondition"], ["probe-log.txt", "probe"], ["replay.json", "container"]] as const;

// Every start must be one that the receipt and the files of the bundle account for: its program is that of the
// tool, a target has one proof, one precondition program and one container at most, each proof was given the
// saved program and left its log, a replay stands behind each start of it, and each file that a program wrote has
// the start of that program. A run that failed as a whole, or a target whose tool failed, can lack a file.
export function invocationProblem(
  { runs }: InvocationFile, { scope, targets }: Pick<Receipt, "scope" | "targets">, hashOf: (path: string) => string | undefined,
): string | null {
  const seen = new Set<string>();
  for (const { target, tool, program, inputSha256 } of runs) {
    const what = `the ${tool} of target ${target}`;
    if (program !== PROGRAMS[tool]) return `${what} has another program than ${PROGRAMS[tool]}`;
    // Only the clauses of all targets are parsed for no target.
    if (target === null) {
      if (tool !== "compiler") return `${what} is of no target`;
      continue;
    }
    const of = targets[target];
    if (of === undefined) return `${what} is of no target of the receipt`;
    const settled = scope === "targets" && of.status !== "TOOL_ERROR";
    const replayed = of.replay !== undefined && of.replay.status !== "not_needed";
    if ((tool === "compiler" || tool === "container") && settled && !replayed) return `${what} has no replay that would start it`;
    if (tool === "compiler") continue;
    if (seen.has(`${tool} ${target}`)) return `${what} is listed twice`;
    seen.add(`${tool} ${target}`);
    const files = PROOF_FILES[tool];
    if (!files) {
      // A container that is not known to have started leaves no record.
      const unstarted = of.replay?.status === "unavailable" || of.replay?.status === "failed";
      if (settled && hashOf(`targets/${target}/replay.json`) === undefined && !unstarted) return `${what} has no replay.json`;
      continue;
    }
    const [saved, log] = files.map((name) => hashOf(`targets/${target}/${name}`));
    if (settled && (saved === undefined || log === undefined)) return `${what} has not its ${files.join(" and ")}`;
    if (saved !== undefined && inputSha256 !== saved) return `inputSha256 of ${what} is not the hash of ${files[0]}`;
  }
  for (const [target, { status, backend }] of targets.entries()) {
    if (scope !== "targets" || status === "TOOL_ERROR") continue;
    for (const [name, tool] of WRITTEN) {
      if (hashOf(`targets/${target}/${name}`) !== undefined && !seen.has(`${tool} ${target}`)) {
        return `targets/${target} has ${name} and no ${tool} start`;
      }
    }
    // `backend` is what the runner said, so it says that it ran also where its log is gone.
    if (backend && !seen.has(`runner ${target}`)) return `targets/${target} has a backend and no runner start`;
  }
  return null;
}

// What a repeat can show of a start. The time limit and the temporary names are not part of it. A container's
// environment is that of the computer, and its input has the recorded witness first in a repeat: a reader makes
// its hash from replay.json. The compiler's program is recorded as `<compiler>` in every run, confined or not, so
// it cannot differ.
function compared(
  { target, tool, program, arguments: given, environment: variables, config, inputSha256, export: called }: Invocation, reported = false,
): string {
  const container = tool === "container";
  return stableStringify({
    target, tool, program, arguments: given, environment: container ? null : variables,
    config: config && config.siliconOptions.filter((option) => !option.startsWith("--timeout=")),
    inputSha256: container || reported ? null : (inputSha256 ?? null), export: called ?? null,
  });
}

// The same for both proofs, but the name of the program and what it holds.
const asProof = ({ program, arguments: given, environment: variables, config }: Invocation) => compared({
  target: null, tool: "runner", program, environment: variables, ...(config && { config }),
  arguments: given.map((one) => (one === "<precondition.vpr>" ? "<program.vpr>" : one)),
});

export interface Repeat {
  // The targets with a `replay` difference, and those with a `resource_limit` difference.
  replayDiffers: ReadonlySet<number>;
  limited: ReadonlySet<number>;
  // Those with a `program` difference: the input of their proofs is that program.
  programDiffers: ReadonlySet<number>;
  // Those whose replay finished in neither run.
  unfinished: ReadonlySet<number>;
  // For the recorded run and the repeated one: the targets whose record allows a compiler start of their replay.
  mayCompile: readonly [ReadonlySet<number>, ReadonlySet<number>];
  // Another container engine, which is given other arguments.
  otherEngine: boolean;
}

// The proof of the repeated run that stands for a precondition program that it did not run: that of the target,
// or any other, as all are started alike.
export function proofFor({ runs }: InvocationFile, target: number | null): Invocation | undefined {
  const proofs = runs.filter(({ tool }) => tool === "runner" || tool === "precondition");
  return proofs.find((one) => one.target === target) ?? proofs[0];
}

const startedBy = ({ runs }: InvocationFile) => new Set(runs.map(({ target, tool }) => `${tool} ${target}`));

// Whether the repeated run started something else than the recorded one. Where the replay of a target differs,
// its compiler and container starts do too, and where a time limit ended one run, also which proofs there are.
// A precondition program that the repeat does not run, because its input is recorded, is compared with a proof
// that the repeat did run. Where replay finished in neither run, it can have got as far as the compiler in one run
// only. Such a start is held against the record of its own run, and against the compiler starts of the repeat.
export function invocationsDiffer(recorded: InvocationFile, repeated: InvocationFile, { replayDiffers, limited, programDiffers, unfinished, mayCompile, otherEngine }: Repeat): boolean {
  const [before, after] = [startedBy(recorded), startedBy(repeated)];
  const skipped = ({ target, tool }: Invocation) => tool === "precondition" && !after.has(`${tool} ${target}`);
  const isOpen = (target: number | null) => target !== null && (replayDiffers.has(target) || limited.has(target));
  const kept = ({ runs }: InvocationFile) => runs.filter(({ target, tool }) => {
    const open = isOpen(target);
    if (tool === "container") return !(open || otherEngine || (target !== null && unfinished.has(target)));
    const start = `${tool} ${target}`;
    if (tool === "compiler") return !open && !(target !== null && unfinished.has(target) && !(before.has(start) && after.has(start)));
    return !(target !== null && limited.has(target) && !(before.has(start) && after.has(start))) &&
      !(tool === "precondition" && !after.has(start)) &&
      // Only a proof has probes: a run without one differs in its status, and reproduce compares the probe files.
      !(tool === "probe" && !(before.has(start) && after.has(start)));
  }).map((one) => compared(one, one.target !== null && programDiffers.has(one.target))).sort();
  const compilers = (runs: Invocation[]) => runs.filter(({ tool }) => tool === "compiler");
  const made = new Set(compilers(repeated.runs).map((one) => compared({ ...one, target: null })));
  const forged = [recorded, repeated].some(({ runs }, side) => compilers(runs).some((one) => one.target !== null &&
    unfinished.has(one.target) && !isOpen(one.target) && !(mayCompile[side]!.has(one.target) && made.has(compared({ ...one, target: null })))));
  const unlike = recorded.runs.filter(skipped).some((one) => {
    const proof = proofFor(repeated, one.target);
    return proof !== undefined && asProof(one) !== asProof(proof);
  });
  return forged || unlike || recorded.command.witnesses !== repeated.command.witnesses || !isDeepStrictEqual(kept(recorded), kept(repeated));
}
