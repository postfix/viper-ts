// Run by typescript-api.test.ts: asks for an analysis of <dir>/big.ts and leaves on SIGTERM.
// The compiler is stopped before the request, so no machine is fast enough to
// finish the analysis before the signal; a blocked main thread would never see it.
import { existsSync, readFileSync, readdirSync, writeSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { API } from "typescript/async";

const dir = process.argv[2]!;
const api = new API({ cwd: dir, runExternalCode: false });
await api.createProgram([`${dir}/empty.ts`], {});
const [compiler] = readdirSync("/proc/self/task")
  .flatMap((task) => readFileSync(`/proc/self/task/${task}/children`, "utf8").split(" ").filter(Boolean))
  .map(Number);

process.on("SIGTERM", async () => {
  writeSync(1, "signal\n");
  process.kill(compiler!, "SIGCONT");
  await api.close();
  // Exiting would end the compiler too, so first see that close() did.
  while (existsSync(`/proc/${compiler}`)) await sleep(10);
  process.exit(143);
});

// Standard input ends when the test process is gone, also after SIGKILL. A
// stopped compiler would not notice that on its own.
process.stdin.resume().on("end", () => {
  process.kill(compiler!, "SIGKILL");
  process.exit(1);
});

writeSync(1, `compiler ${compiler}\n`);
process.kill(compiler!, "SIGSTOP");
const stopped = (): boolean =>
  readdirSync(`/proc/${compiler}/task`).every((task) =>
    readFileSync(`/proc/${compiler}/task/${task}/stat`, "utf8").includes(") T "),
  );
while (!stopped()) await sleep(1);

api.createProgram([`${dir}/big.ts`], {})
  .then((program) => program.getSemanticDiagnostics())
  .then(() => writeSync(1, "finished\n"), () => {});
// The client writes its request in a setImmediate that it queues from a
// microtask, so the second one here runs after the request has left.
setImmediate(() => setImmediate(() => writeSync(1, "sent\n")));
