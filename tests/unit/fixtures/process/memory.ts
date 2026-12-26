// Usage: memory.ts [outer]. Run alone in a cgroup of its own. Prints one JSON line: the results
// of a program over and one under a memory limit, and the state of the group afterwards. With
// "outer" the cgroup has a lower limit than the programs, and only the program over is run.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../../../src/process.ts";
import { HANG_MS } from "../../helpers/hang.ts";

const group = () => join("/sys/fs/cgroup", /^0::(.*)$/m.exec(readFileSync("/proc/self/cgroup", "utf8"))![1]!);
const before = group();
// The second process of the program takes the memory, so the limit has to hold for both. It asks to be the
// first one that the kernel kills: under a limit around Viper-TS the kernel would otherwise take the
// largest process there, which can be this one.
const hog = "require('node:fs').writeFileSync('/proc/self/oom_score_adj', '1000'); const kept = []; for (let i = 0; i < 64; i++) kept.push(Buffer.alloc(16 << 20, 1));";
const parent = `require("node:child_process").spawnSync(process.execPath, ["-e", ${JSON.stringify(hog)}]); setInterval(() => {}, 1000)`;
const outer = process.argv[2] === "outer";
const limited = (script: string, memoryLimitBytes = 256 << 20) => run({
  program: process.execPath, args: ["-e", script], cwd: "/", timeoutMs: HANG_MS, maxOutputBytes: 1000,
  memoryLimitBytes,
});

if (outer) {
  const { memory, signal } = await limited(parent, 2 ** 32);
  process.stdout.write(JSON.stringify({ memory, signal }));
  process.exit(0);
}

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
