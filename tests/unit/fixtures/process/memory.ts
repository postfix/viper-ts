// Usage: memory.ts. Run alone in a cgroup of its own. Prints one JSON line: the results of
// a program over and one under a memory limit, and the state of the group afterwards.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../../../src/process.ts";

const group = () => join("/sys/fs/cgroup", /^0::(.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"))![1]!);
const before = group();
// The second process of the program takes the memory, so the limit has to hold for both.
const hog = "const kept = []; for (let i = 0; i < 64; i++) kept.push(Buffer.alloc(16 << 20, 1));";
const parent = `require("node:child_process").spawnSync(process.execPath, ["-e", ${JSON.stringify(hog)}]); setInterval(() => {}, 1000)`;
const limited = (script: string) => run({
  program: process.execPath, args: ["-e", script], cwd: "/", timeoutMs: 120_000, maxOutputBytes: 1000,
  memoryLimitBytes: 256 << 20,
});

// Both at once: the group of Viper-TS changes with the first and back with the last.
const [over, under] = await Promise.all([limited(parent), limited("")]);
const pick = ({ memory, signal, exitCode, ended, containment }: Awaited<ReturnType<typeof run>>) =>
  ({ memory, signal, exitCode, ended, containment });
process.stdout.write(JSON.stringify({
  over: pick(over),
  under: pick(under),
  moved: group() !== before,
  left: readdirSync(before, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name),
  controllers: readFileSync(join(before, "cgroup.subtree_control"), "utf8").trim(),
}));
