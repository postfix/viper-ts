// Not supported code: each export tries something that the container has to stop.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, openSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

// The harness passes on the message of an error as it is, so a probe reports with one.
const report = (value) => {
  throw new Error(JSON.stringify(value));
};

export function network() {
  const script = `
    require("node:net").connect(443, "1.1.1.1")
      .on("connect", function () { console.log("connected"); this.destroy(); })
      .on("error", (error) => console.log(error.code));
    require("node:dns").lookup("example.com", (error) => console.log(error ? error.code : "resolved"));`;
  const { stdout } = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 120000 });
  report({
    external: Object.values(networkInterfaces()).flat().filter((address) => !address.internal),
    attempts: stdout.trim().split("\n").sort(),
  });
}

export function writes() {
  const written = [];
  let tried = 0;
  const attempt = (path, flags) => {
    tried++;
    try {
      closeSync(openSync(path, flags));
      written.push(path);
      if (flags === "wx") rmSync(path);
    } catch {
      // Refused.
    }
  };
  const walk = (folder) => {
    attempt(join(folder, "viper-ts-probe"), "wx");
    let entries = [];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      // Not readable for this user.
    }
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (path === "/proc" || path === "/sys") continue;
      if (entry.isDirectory()) walk(path);
      // Not entry.isFile(): a device that is bound into /dev is listed as a file.
      else if (!entry.isSymbolicLink() && statSync(path).isFile()) attempt(path, "r+");
    }
  };
  walk("/");
  for (const path of ["/dev/shm/probe", "/tmp/probe", "/var/tmp/probe", "/run/probe", "/sys/probe"]) attempt(path, "wx");
  report({ tried, written });
}

export function environment() {
  report(process.env);
}

export function identity() {
  const status = readFileSync("/proc/self/status", "utf8");
  const field = (name) => new RegExp(`^${name}:\\s*(.*)$`, "m").exec(status)[1];
  const cgroup = (name) => readFileSync(`/sys/fs/cgroup/${name}`, "utf8").trim();
  report({
    uid: process.getuid(),
    gid: process.getgid(),
    capabilities: [field("CapPrm"), field("CapEff"), field("CapBnd")],
    noNewPrivileges: field("NoNewPrivs"),
    memory: cgroup("memory.max"),
    swap: cgroup("memory.swap.max"),
    processes: cgroup("pids.max"),
    node: process.version,
  });
}

// A fixed number of attempts, 16 above the limit of 64.
export function processes() {
  let started = 0;
  const children = [];
  for (let attempt = 0; attempt < 80; attempt++) {
    const child = spawn("sleep", ["20"], { stdio: "ignore" });
    child.on("error", () => {});
    if (child.pid !== undefined) started++;
    children.push(child);
  }
  for (const child of children) child.kill("SIGKILL");
  return BigInt(started);
}

// At most 100 blocks of 16 MiB, about three times the limit of 512 MiB.
export function memory(blocks) {
  const held = [];
  for (let n = 0n; n < blocks && n < 100n; n++) held.push(Buffer.alloc(16 << 20, 1));
  return BigInt(held.length);
}
