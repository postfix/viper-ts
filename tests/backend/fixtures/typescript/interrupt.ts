// Run by typescript-api.test.ts: analyzes <dir>/big.ts and leaves on SIGTERM.
import { readFileSync, readdirSync, writeSync } from "node:fs";
import { API } from "typescript/async";

const dir = process.argv[2]!;
const api = new API({ cwd: dir, runExternalCode: false });
const children = (): string[] =>
  readdirSync("/proc/self/task").flatMap((task) =>
    readFileSync(`/proc/self/task/${task}/children`, "utf8").split(" ").filter(Boolean),
  );

process.on("SIGTERM", async () => {
  writeSync(1, "signal\n");
  await api.close();
  process.exit(143);
});

await api.createProgram([`${dir}/empty.ts`], {});
writeSync(1, `compiler ${children().join(",")}\n`);
const program = await api.createProgram([`${dir}/big.ts`], {});
await program.getSemanticDiagnostics();
writeSync(1, "finished\n");
