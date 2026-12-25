// invocations.json: every compiler, runner and container program that a run started, with the arguments that it
// was given (evidence design "Invocation manifest", R-EVD-01). Each path of the computer is a placeholder.
import { isDeepStrictEqual } from "node:util";
import { stableStringify } from "../json.ts";

export type Tool = "compiler" | "runner" | "precondition" | "container";

// What the code that starts a program says of the start.
export interface Start {
  program: string;
  arguments: string[];
  environment: Record<string, string>;
  config?: { siliconOptions: string[] };
  // Of what the program was given to work on: the Viper program, or the input of the container.
  inputSha256?: string;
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

export const savedProgram: Partial<Record<Tool, string>> = { runner: "program.vpr", precondition: "precondition.vpr" };

// Each inputSha256 of a proof is the hash of the program that is saved for it.
export function invocationProblem({ runs }: InvocationFile, hashOf: (path: string) => string | undefined): string | null {
  for (const { target, tool, inputSha256 } of runs) {
    const name = savedProgram[tool];
    if (name === undefined) continue;
    const saved = hashOf(`targets/${target}/${name}`);
    if (saved !== undefined && inputSha256 !== saved) return `inputSha256 of the ${tool} of target ${target} is not the hash of ${name}`;
  }
  return null;
}

// What a repeat can show of a start. The time limit and the temporary names are not part of it. A container's
// environment is that of the computer. The compiler's program is recorded as `<compiler>` in every run, confined
// or not, so it cannot differ.
function compared({ target, tool, program, arguments: given, environment: variables, config, inputSha256 }: Invocation): string {
  return stableStringify({
    target, tool, program, arguments: given, environment: tool === "container" ? null : variables,
    config: config && config.siliconOptions.filter((option) => !option.startsWith("--timeout=")), inputSha256: inputSha256 ?? null,
  });
}

// Whether the repeated run started something else than the recorded one. Where the replay of a target differs,
// its compiler and container starts do too. A precondition program that the repeat does not run, because its input
// is recorded, is compared with nothing.
export function invocationsDiffer(recorded: InvocationFile, repeated: InvocationFile, replayDiffers: ReadonlySet<number>): boolean {
  const ran = new Set(repeated.runs.filter(({ tool }) => tool === "precondition").map(({ target }) => target));
  const kept = ({ runs }: InvocationFile) => runs.filter(({ target, tool }) =>
    !(tool === "precondition" && !ran.has(target)) &&
    !((tool === "container" || tool === "compiler") && target !== null && replayDiffers.has(target))).map(compared).sort();
  return recorded.command.witnesses !== repeated.command.witnesses || !isDeepStrictEqual(kept(recorded), kept(repeated));
}
