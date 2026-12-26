// check-env starts Java with the runner JAR, and Z3, once each and proves nothing. The programs here are
// stand-ins, most of which do not start.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { probeRunner, runRunner } from "../../src/backend/runner.ts";
import { HANG_MS } from "./helpers/hang.ts";
import { waitFor } from "./helpers/wait.ts";

const LIMIT = { timeout: HANG_MS };
const USAGE = "echo 'java.lang.IllegalArgumentException: requirement failed: usage: --input <file.vpr>' >&2\nexit 1";

// Each stand-in is a shell script, or bytes. Without one, it starts as the real tool does.
// The limit of a start is one that only a hang reaches, unless the case is about the limit.
function probed(t: TestContext, programs: { java?: string | Buffer; z3?: string | Buffer } = {}, timeoutMs = HANG_MS) {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-probe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const program = (name: string, content: string | Buffer) => {
    const path = join(dir, name);
    writeFileSync(path, typeof content === "string" ? `#!/bin/sh\n${content}\n` : content, { mode: 0o755 });
    return path;
  };
  const javaPath = program("java", programs.java ?? `echo "$@" >'${join(dir, "arguments")}'\n${USAGE}`);
  const z3Path = program("z3", programs.z3 ?? "echo 'Z3 version 4.13.3 - 64 bit'");
  const work = mkdtempSync(join(dir, "work-"));
  const answer = probeRunner({ javaPath, runnerJarPath: join(dir, "runner.jar"), z3Path, workDir: work, timeoutMs });
  return { dir, work, answer };
}

test("tools that start give no cause, and Java gets the options of a run with the runner JAR", LIMIT, async (t) => {
  const s = probed(t);
  assert.equal(await s.answer, undefined);
  const { readFileSync } = await import("node:fs");
  const args = readFileSync(join(s.dir, "arguments"), "utf8");
  assert.match(args, /^-Xss128m -Xmx4g -XX:\+ExitOnOutOfMemoryError -XX:-UsePerfData -Djava\.io\.tmpdir=\S+ -jar \S+runner\.jar\n$/);
  // Nothing of the probe stays.
  assert.deepEqual(readdirSync(s.work), []);
});

test("a tool that does not start, ends with an error or does not end is named with its cause", LIMIT, async (t) => {
  // A program of another computer: an ELF header and nothing that runs here.
  const foreign = Buffer.from("\x7fELF\x02\x01\x01\0\0\0\0\0\0\0\0\0\x02\0\xb7\0", "latin1");
  const library = "echo \"$0: error while loading shared libraries: libgomp.so.1: cannot open shared object file\" >&2\nexit 127";
  const cases: [Parameters<typeof probed>[1], RegExp, ("java" | "z3")?][] = [
    [{ java: foreign }, /^Java and the runner JAR do not start: /],
    [{ z3: foreign }, /^Z3 does not start: /],
    [{ java: library }, /^Java and the runner JAR do not start: exit code 127: java: error while loading shared libraries: libgomp\.so\.1/],
    [{ z3: library }, /^Z3 does not start: exit code 127: z3: error while loading shared libraries: libgomp\.so\.1/],
    [{ java: "echo 'Error: Unable to access jarfile' >&2\nexit 1" }, /^Java and the runner JAR do not start: exit code 1: Error: Unable to access jarfile$/],
    [{ java: "exit 0" }, /^Java and the runner JAR do not start: exit code 0/],
    [{ z3: "exit 3" }, /^Z3 does not start: exit code 3$/],
    [{}, /^Java and the runner JAR do not start: no end within 1 s$/, "java"],
    [{}, /^Z3 does not start: no end within 1 s$/, "z3"],
  ];
  // The limit passes when the test says so, and only once the program that does not end runs: no program that
  // ends can be taken for one that does not, however long it takes.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [programs, cause, hangs] of cases) {
    const asleep = join(mkdtempSync(join(tmpdir(), "viper-ts-probe-")), "asleep");
    t.after(() => rmSync(dirname(asleep), { recursive: true, force: true }));
    const sleeper = hangs && { [hangs]: `: >'${asleep}'\nexec sleep 600` };
    const { answer } = probed(t, sleeper || programs, hangs ? 1000 : undefined);
    if (hangs) {
      await waitFor(() => existsSync(asleep), "the program sleeps", answer!);
      t.mock.timers.tick(1000);
    }
    assert.match((await answer)!, cause);
  }
});

// Java starts slowly on a loaded computer. Without a limit of the caller, only one that a hang reaches ends a start.
test("a tool that does not end is named after ten minutes", LIMIT, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-probe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const javaPath = join(dir, "java");
  writeFileSync(javaPath, `#!/bin/sh\n: >'${join(dir, "asleep")}'\nexec sleep 600\n`, { mode: 0o755 });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answer = probeRunner({ javaPath, runnerJarPath: join(dir, "runner.jar"), z3Path: javaPath, workDir: dir });
  await waitFor(() => existsSync(join(dir, "asleep")), "Java sleeps", answer);
  t.mock.timers.tick(10 * 60_000);
  assert.equal(await answer, "Java and the runner JAR do not start: no end within 600 s");
});

// What a program says when the system refuses it something can stand beside paths, so none of it is repeated.
const REFUSED = "the system refused a new thread, process or memory";
const REFUSALS = [
  "echo 'java.lang.OutOfMemoryError: unable to create native thread at /home/x' >&2\nexit 1",
  "echo '[warning][os,thread] Failed to start thread - pthread_create failed (EAGAIN)'\necho 'Error: Could not create the Java Virtual Machine.' >&2\nexit 1",
  "echo 'os::commit_memory failed; error=Cannot allocate memory'\nexit 1",
  "echo '/home/x/java: fork: Resource temporarily unavailable' >&2\nexit 254",
];

test("check-env says that the system refused a thread to Java, and nothing that Java wrote", LIMIT, async (t) => {
  for (const java of REFUSALS) {
    const how = /exit (\d+)$/.exec(java)![1];
    assert.equal(await probed(t, { java }).answer, `Java and the runner JAR do not start: exit code ${how}: ${REFUSED}`, java);
  }
});

test("a run says that the system refused a thread to the runner, and nothing that it wrote", LIMIT, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "viper-ts-probe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const javaPath = join(dir, "java");
  const run = () => runRunner({ javaPath, runnerJarPath: join(dir, "runner.jar"), z3Path: javaPath, workDir: dir, programPath: join(dir, "program.vpr"), timeoutMs: HANG_MS });
  for (const java of [...REFUSALS, "echo 'java.lang.OutOfMemoryError: unable to create native thread' >&2\nexit 3"]) {
    writeFileSync(javaPath, `#!/bin/sh\n${java}\n`, { mode: 0o755 });
    const { outcome, failure } = await run();
    const how = /exit (\d+)$/.exec(java)![1];
    // Exit code 3 without a result file is Java's full heap, whatever the output says.
    if (how === "3") assert.equal(outcome, "out_of_memory", java);
    else assert.deepEqual([outcome, failure], ["internal_error", `The runner ended with exit code ${how}: ${REFUSED}`], java);
  }
  // The system can also refuse to start Java itself.
  writeFileSync(javaPath, "#!/bin/sh\n", { mode: 0o755 });
  const spawned = t.mock.method(childProcess, "spawn", () => {
    throw Object.assign(new Error(`spawn ${javaPath} ENOMEM`), { code: "ENOMEM", syscall: `spawn ${javaPath}` });
  });
  syncBuiltinESMExports();
  t.after(() => { spawned.mock.restore(); syncBuiltinESMExports(); });
  assert.equal((await run()).failure, `Java cannot be started (javaPath in the host configuration): ${REFUSED}`);
});
