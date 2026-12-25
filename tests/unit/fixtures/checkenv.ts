// Usage: checkenv.ts <group | none> <options of checkEnv as JSON>. Runs checkEnv() where /proc is of another
// PID namespace, and where a cgroup can be made ("group") or not ("none"). Both are what the reads of the
// files show: the calls that make a group are stand-ins. Prints the result and whether replay was probed.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { checkEnv, type CheckEnvOptions } from "../../../src/toolchain.ts";

const [cgroup, options] = process.argv.slice(2) as [string, string];
const GROUP = "/sys/fs/cgroup/viper-ts-test";
const read = fs.readFileSync;
mock.method(fs, "readFileSync", ((path: string, encoding: "utf8") => {
  // Two numbers: this /proc is of a namespace above the own.
  if (path === "/proc/self/status") return `NSpid:\t${process.pid + 1}\t${process.pid}\n`;
  if (path === "/proc/self/cgroup") return cgroup === "group" ? "0::/viper-ts-test\n" : "";
  return read(path, encoding);
}) as typeof fs.readFileSync);
for (const name of ["mkdirSync", "rmdirSync", "statSync", "writeFileSync"] as const) {
  const real = fs[name] as (...args: unknown[]) => unknown;
  mock.method(fs, name, ((...args: unknown[]) => (String(args[0]).startsWith(GROUP) ? {} : real(...args))) as never);
}
syncBuiltinESMExports();

let probed = false;
const result = await checkEnv({ ...(JSON.parse(options) as CheckEnvOptions), probeReplay: async () => void (probed = true), probeCompiler: async () => undefined, probeTools: async () => undefined });
process.stdout.write(JSON.stringify({ ...result, probed }));
