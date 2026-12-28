import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { environment, type Start } from "../evidence/invocations.ts";
import { JsonInputError, loadSchema, parseJson } from "../json.ts";
import { run, type RunResult } from "../process.ts";
import { portableMessage, refusal, removeFolderOrName } from "../terminal.ts";

export interface RunnerInput {
  javaPath: string;
  runnerJarPath: string;
  z3Path: string;
  programPath: string;
  // The temporary folder of the run. Each call makes its own subfolder and removes it.
  workDir: string;
  timeoutMs: number;
}

export interface Position {
  line: number;
  column: number;
}

export interface RunnerError {
  kind: string;
  reason: string | null;
  member: string | null;
  start: Position | null;
  end: Position | null;
  message: string;
  counterexample?: Record<string, string>;
  // Why Z3 answered neither yes nor no. A plainly false claim can have one too.
  reasonUnknown?: string;
}

export type Outcome = "success" | "verification_failure" | "input_error" | "timeout" | "out_of_memory" | "internal_error";

export interface RunnerResult {
  schemaVersion: 1;
  outcome: Outcome;
  siliconVersion: string;
  options: string[];
  checkedMembers: string[];
  errors: RunnerError[];
  elapsedMs: number;
}

// What one run of the runner gave. The decision step reads `outcome`; the rest is evidence.
export interface RunnerRun {
  // The outcome in the result file, or the one that stands for a runner without a usable result.
  outcome: Outcome;
  result: RunnerResult | null;
  // The result file as written, also when it is not used.
  resultBytes: Buffer | null;
  // Why `result` is null.
  failure: string | null;
  // null when a signal ended the process or it did not start.
  exitCode: number | null;
  elapsedMs: number;
  // The proof time in seconds.
  budget: number;
  options: string[];
  // Standard output, then standard error.
  log: Buffer;
  // What was started, for invocations.json. A stand-in gives none.
  start?: Start;
}

const MiB = 1024 * 1024;
// Silicon's own time limit starts only after Java and Z3 have started.
const STOP_AFTER_MS = 30_000;
const MAX_OUTPUT_BYTES = 16 * MiB;

// Java ignores TMPDIR, and writes performance data to /tmp unless it is turned off.
const javaArguments = (javaTemp: string, jar: string) =>
  ["-Xss128m", "-Xmx4g", "-XX:+ExitOnOutOfMemoryError", "-XX:-UsePerfData", `-Djava.io.tmpdir=${javaTemp}`, "-jar", jar];

interface ResultFile {
  bytes: Buffer | null;
  result: RunnerResult | null;
  problem: string | null;
}

// What the schema cannot say. A runner that failed before it read the options lists none.
function contradiction(result: RunnerResult, sent: string[]): string | null {
  const { outcome, errors, options } = result;
  if (outcome !== "internal_error" && !isDeepStrictEqual(options, sent)) return "The result lists other options";
  if (outcome === "success" && errors.length > 0) return "The result reports success with errors";
  if (outcome === "verification_failure" && errors.length === 0) return "The result reports a failure without errors";
  return null;
}

async function readResult(path: string, options: string[]): Promise<ResultFile> {
  const maxBytes = 64 * MiB;
  let bytes: Buffer | null = null;
  try {
    // The size is checked before the file is read into memory.
    if ((await stat(path)).size > maxBytes) throw new Error(`it is larger than ${maxBytes} bytes`);
    bytes = await readFile(path);
    const result = parseJson<RunnerResult>(bytes, { maxBytes, validate: loadSchema("runner-result") });
    const problem = contradiction(result, options);
    return { bytes, result: problem === null ? result : null, problem };
  } catch (error) {
    // The text of a syntax error quotes the file, which can hold paths.
    const syntax = error instanceof JsonInputError && error.kind === "syntax";
    const why = syntax ? "it is not valid JSON" : portableMessage(error);
    return { bytes, result: null, problem: `The result file cannot be read: ${why}` };
  }
}

// A result counts if the runner ended normally, or wrote a valid non-proof result (such as
// verification_failure) before a shutdown timeout. A proof ("success") requires exit code 0 per
// decision.ts, so a killed runner never produces an inconsistent success. Exit code 3 is Java's full heap.
function judge(ran: RunResult, file: ResultFile): Pick<RunnerRun, "outcome" | "result" | "failure"> {
  const unusable = (outcome: Outcome, failure: string) => ({ outcome, result: null, failure });
  if (ran.ended === "timeout") {
    if (file.result !== null && file.result.outcome !== "success") {
      return { outcome: file.result.outcome, result: file.result, failure: null };
    }
    return unusable("timeout", "The runner was stopped at its time limit");
  }
  if (ran.ended === "output_limit") return unusable("internal_error", "The runner wrote too much output");
  const how = ran.exitCode === null ? `signal ${ran.signal}` : `exit code ${ran.exitCode}`;
  const refused = () => refusal(Buffer.concat([ran.stdout, ran.stderr]));
  if (ran.exitCode !== 0 && ran.exitCode !== 3) {
    const why = refused();
    return unusable("internal_error", `The runner ended with ${how}${why ? `: ${why}` : ""}`);
  }
  if (file.result !== null) return { outcome: file.result.outcome, result: file.result, failure: null };
  // Exit code 3 without a valid result file is Java's full heap, also where the output names a refusal that Java
  // survived: an uncaught one ends it with exit code 1.
  if (ran.exitCode === 3) return unusable("out_of_memory", file.problem!);
  const why = refused();
  return unusable("internal_error", why ? `The runner ended with ${how}: ${why}` : file.problem!);
}

export async function runRunner(input: RunnerInput): Promise<RunnerRun> {
  const folder = await mkdtemp(join(resolve(input.workDir), "runner-"));
  try {
    const config = join(folder, "config.json");
    const output = join(folder, "result.json");
    const temp = join(folder, "silicon");
    const javaTemp = join(folder, "java");
    const budget = Math.ceil(input.timeoutMs / 1000);
    // Once with the paths of this run and once with placeholders, for invocations.json.
    const command = (paths: { z3: string; temp: string; javaTemp: string; jar: string; program: string; config: string; output: string }) => {
      const options = [
        "--exhaleMode=1",
        "--moreJoins=2",
        "--numberOfParallelVerifiers=1",
        "--numberOfErrorsToReport=0",
        "--counterexample=variables",
        `--z3Exe=${paths.z3}`,
        `--timeout=${budget}`,
        `--tempDirectory=${paths.temp}`,
        "--proverArgs=-memory:4096",
        "--disableDefaultPlugins",
        "--reportReasonUnknown",
        // The same for every program, with and without the type number (M2 design "Solver options").
        "--proverConfigArgs=smt.relevancy=0",
      ];
      const args = [...javaArguments(paths.javaTemp, paths.jar),
        "--input", paths.program, "--config", paths.config, "--output", paths.output];
      return { options, args };
    };
    const { options, args } = command({
      z3: input.z3Path, temp, javaTemp, jar: input.runnerJarPath, program: resolve(input.programPath), config, output,
    });
    const recorded = command({
      z3: "<z3Path>", temp: "<temporary folder>", javaTemp: "<temporary folder>", jar: "<runnerJar>",
      program: `<${basename(input.programPath)}>`, config: "<temporary folder>", output: "<temporary folder>",
    });
    const start: Start = {
      program: "<javaPath>", arguments: recorded.args, environment: environment(),
      config: { siliconOptions: recorded.options }, timeoutMs: input.timeoutMs + STOP_AFTER_MS,
    };
    await mkdir(temp);
    await mkdir(javaTemp);
    await writeFile(config, JSON.stringify({ schemaVersion: 1, siliconOptions: options }));
    const started = performance.now();
    let ran: RunResult;
    try {
      ran = await run({
        program: input.javaPath,
        args,
        cwd: folder,
        timeoutMs: input.timeoutMs + STOP_AFTER_MS,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        // The runner stops when its input closes, so it does not outlive Viper-TS.
        stdin: "open",
      });
    } catch (error) {
      // Java is the only program that this starts.
      const spawnFailed = (error as NodeJS.ErrnoException).syscall?.startsWith("spawn");
      const what = spawnFailed ? "Java cannot be started (javaPath in the host configuration)" : "The runner could not run";
      return {
        outcome: "internal_error", result: null, resultBytes: null,
        failure: `${what}: ${refusal(error) ?? portableMessage(error)}`,
        exitCode: null, elapsedMs: Math.round(performance.now() - started), budget, options, log: Buffer.alloc(0), start,
      };
    }
    const file = await readResult(output, options);
    return {
      ...judge(ran, file),
      resultBytes: file.bytes,
      exitCode: ran.exitCode,
      elapsedMs: Math.round(ran.elapsedMs),
      budget,
      options,
      log: Buffer.concat([ran.stdout, ran.stderr]),
      start,
    };
  } finally {
    removeFolderOrName(folder);
  }
}

// Only a hang reaches this: a shorter limit would report, on a loaded computer, tools that a run could use.
const PROBE_LIMIT_MS = 10 * 60_000;

// For check-env: Java with the runner JAR, and Z3, are started once as a run starts them, and nothing is
// proved. Without arguments the runner loads, says how it is called and ends with exit code 1.
// Returns why one of them would not work here, or undefined.
export async function probeRunner(
  input: Pick<RunnerInput, "javaPath" | "runnerJarPath" | "z3Path" | "workDir"> & { timeoutMs?: number },
): Promise<string | undefined> {
  const { javaPath, runnerJarPath, z3Path, timeoutMs = PROBE_LIMIT_MS } = input;
  const folder = await mkdtemp(join(resolve(input.workDir), "probe-"));
  try {
    const why = async (name: string, program: string, args: string[], good: (ran: RunResult) => boolean) => {
      // A message of another program names the files by these words, not by their folders.
      const short = (text: string) => portableMessage({
        message: text.replaceAll(program, basename(program)).replaceAll(runnerJarPath, "<runnerJar>"),
      }).slice(0, 300);
      let ran: RunResult;
      try {
        // As for a run: the runner stops when its input closes.
        ran = await run({ program, args, cwd: folder, timeoutMs, maxOutputBytes: MAX_OUTPUT_BYTES, stdin: "open" });
      } catch (error) {
        return `${name}: ${refusal(error) ?? portableMessage(error)}`;
      }
      if (ran.ended === "timeout") return `${name}: no end within ${timeoutMs / 1000} s`;
      if (ran.ended === "output_limit") return `${name}: wrote too much output`;
      if (good(ran)) return undefined;
      const how = ran.exitCode === null ? `signal ${ran.signal}` : `exit code ${ran.exitCode}`;
      const said = ran.stderr.toString().split("\n").find((line) => line.trim() !== "");
      const refused = refusal(Buffer.concat([ran.stdout, ran.stderr]));
      return `${name}: ${how}${refused ? `: ${refused}` : said === undefined ? "" : `: ${short(said.trim())}`}`;
    };
    return await why("Java and the runner JAR do not start", javaPath, javaArguments(folder, runnerJarPath),
      (ran) => ran.exitCode === 1 && ran.stderr.includes("requirement failed: usage: --input "))
      ?? await why("Z3 does not start", z3Path, ["--version"], (ran) => ran.exitCode === 0);
  } finally {
    removeFolderOrName(folder);
  }
}
