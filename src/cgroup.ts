// Stops every process that a started program began (R-SEC-03). Both ways search /proc: the
// program's session, the descendants of what was found, and every process that has the
// run's variable in its environment.
// - "cgroup": the program also starts inside a cgroup v2 group of its own, below the group
//   of Viper-TS. cgroup.kill stops everything in it, and the group is removed. A process
//   that the search does not find is stopped too, unless it has left the group.
// - "proc": where no such group can be made, there is only the search.
// Not found by the search: a process that has left the session, has its environment cleared
// and has lost its parent before the search. In the "cgroup" way it must also have moved
// itself out of the group. The search can also miss a process that forks and ends so often
// that no scan of many reads it. Neither way stops a program that asks another service of
// the host to start a process.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Tree {
  way: "cgroup" | "proc";
  // Calls start(), which starts the program before it returns, with the variables that
  // the program must get.
  spawn<T extends { pid?: number }>(start: (env: Record<string, string>) => T): T;
  // Kills every process of the tree. It does not wait for them to end.
  kill(): void;
  // Kills, removes the group, and says whether the memory limit was reached. Once only.
  close(): { memoryLimitReached?: boolean };
}

const RUN_VARIABLE = "VIPER_TS_RUN";
// Only a process that the kernel cannot end, such as one that waits for a dead disk, is
// still there after this long.
const STOP_MS = 10_000;
// After this many scans that each found another process, those found are killed all the same.
const STOP_ROUNDS = 10;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const read = (path: string) => readFileSync(path, "utf8");

// The group that Viper-TS runs in, when programs can be started in groups below it, and
// the group that it is in itself: another one while a memory limit needs that.
let base: string | null | undefined;
let home: string;
let groups = 0;
let memoryTrees = 0;
let enabledMemory = false;

const enter = (group: string) => writeFileSync(join(group, "cgroup.procs"), String(process.pid));

function find(): string | null {
  if (base !== undefined) return base;
  try {
    const own = /^0::(.*)$/m.exec(read("/proc/self/cgroup"))![1]!;
    const found = join("/sys/fs/cgroup", own);
    const probe = join(found, `viper-ts-${process.pid}-probe`);
    mkdirSync(probe);
    try {
      // cgroup.kill is new in Linux 5.14.
      statSync(join(probe, "cgroup.kill"));
      enter(probe);
      enter(found);
    } finally {
      rmdirSync(probe);
    }
    base = home = found;
  } catch {
    base = null;
  }
  return base;
}

// The memory controller can be turned on for the groups below `base` only while `base`
// holds no process. Viper-TS then moves into a group of its own, and only when no other
// process is in `base`: it moves nothing that it did not start.
function enableMemory(root: string): boolean {
  const listed = (file: string) => read(join(root, file)).split(/\s+/).filter(Boolean);
  try {
    if (listed("cgroup.subtree_control").includes("memory")) return true;
    if (!listed("cgroup.controllers").includes("memory")) return false;
    if (listed("cgroup.procs").some((pid) => pid !== String(process.pid))) return false;
    const own = join(root, `viper-ts-${process.pid}-self`);
    mkdirSync(own);
    home = own;
    enter(own);
    writeFileSync(join(root, "cgroup.subtree_control"), "+memory");
    enabledMemory = true;
    return true;
  } catch {
    restore(root);
    return false;
  }
}

// Puts back what enableMemory() changed.
function restore(root: string): void {
  if (home === root) return;
  try {
    if (enabledMemory) writeFileSync(join(root, "cgroup.subtree_control"), "-memory");
    enabledMemory = false;
    enter(root);
    const own = home;
    home = root;
    removeGroup(own);
  } catch {
    // Viper-TS stays in its own group, which the next program is then started from.
  }
}

// Removes a group whose processes have been killed, with the groups that they made below it.
function removeGroup(group: string): void {
  for (const deadline = performance.now() + STOP_MS; ; pause(1)) {
    try {
      for (const entry of readdirSync(group, { withFileTypes: true })) {
        if (entry.isDirectory()) removeGroup(join(group, entry.name));
      }
      rmdirSync(group);
      return;
    } catch (error) {
      // EBUSY: a process in it has not ended yet.
      if ((error as NodeJS.ErrnoException).code !== "EBUSY" || performance.now() > deadline) return;
    }
  }
}

// The program is to be killed whatever happens to the files of its group, which the
// program's user can write to and remove.
const attempt = (step: () => void) => {
  try {
    step();
  } catch {
    // Such as a group that is gone.
  }
};

function cgroupTree(root: string, memoryLimitBytes: number | undefined): Tree {
  const search = procSearch();
  const group = join(root, `viper-ts-${process.pid}-${groups++}`);
  mkdirSync(group);
  const limited = memoryLimitBytes !== undefined && enableMemory(root);
  if (limited) memoryTrees++;
  // True while the group holds only what the program began. Never kill it otherwise.
  let filled = false;
  const kill = () =>
    search.kill(() => {
      if (filled) attempt(() => writeFileSync(join(group, "cgroup.kill"), "1"));
    });
  return {
    way: "cgroup",
    spawn(start) {
      // A child process starts in the group of its parent. So Viper-TS enters the group,
      // starts the program and leaves again, all before anything else of it can run.
      enter(group);
      let child;
      try {
        child = start(search.env);
      } finally {
        enter(home);
        filled = true;
      }
      search.began(child.pid);
      // Set only now: while Viper-TS was in the group, the limit would have counted for it.
      if (limited) {
        writeFileSync(join(group, "memory.max"), String(memoryLimitBytes));
        // No swap, and at the limit the whole tree is stopped, not one process of it.
        for (const [file, value] of [["memory.swap.max", "0"], ["memory.oom.group", "1"]] as const) {
          try {
            writeFileSync(join(group, file), value);
          } catch {
            // A kernel without swap has no such file.
          }
        }
      }
      return child;
    },
    kill,
    close() {
      kill();
      let reached: boolean | undefined;
      // Where the file cannot be read, the limit is not said to have held.
      if (limited) attempt(() => (reached = /^oom_kill [1-9]/m.test(read(join(group, "memory.events")))));
      removeGroup(group);
      if (limited && --memoryTrees === 0) restore(root);
      return reached === undefined ? {} : { memoryLimitReached: reached };
    },
  };
}

interface Entry {
  pid: number;
  parent: number;
  session: number;
  // When the process started. With the process ID it names one process: an ID is used again.
  start: number;
  ended: boolean;
  // Nothing but the run's variable shows that the process belongs to the tree.
  byIdOnly?: boolean;
}

function entry(pid: number): Entry | undefined {
  try {
    const stat = read(`/proc/${pid}/stat`);
    // The name, which can hold anything, is in parentheses. The fields follow the last one.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return {
      pid,
      parent: Number(fields[1]),
      session: Number(fields[3]),
      start: Number(fields[19]),
      ended: fields[0] === "Z" || fields[0] === "X",
    };
  } catch {
    return undefined;
  }
}

const ownUser = (pid: number) => {
  try {
    return statSync(`/proc/${pid}`).uid === process.getuid!();
  } catch {
    return false;
  }
};

function procSearch() {
  const id = randomUUID();
  const mark = `\0${RUN_VARIABLE}=${id}\0`;
  const marked = (pid: number) => {
    try {
      return `\0${read(`/proc/${pid}/environ`)}`.includes(mark);
    } catch {
      return false;
    }
  };
  let leader: { pid: number; start: number } | undefined;

  // The processes of the tree that have not ended. `known` holds those found before.
  function members(known: Map<number, number>): Entry[] {
    const all = readdirSync("/proc").flatMap((name) => {
      const pid = Number(name);
      if (!Number.isInteger(pid) || pid === process.pid || !ownUser(pid)) return [];
      const found = entry(pid);
      // Nothing that is older than the program was begun by it.
      return found !== undefined && found.start >= leader!.start ? [found] : [];
    });
    // The program's ID names its session. It is not the program's any more when
    // another process has that ID by now.
    const current = entry(leader!.pid);
    const session = current === undefined || current.start === leader!.start ? leader!.pid : undefined;
    const found = new Map<number, Entry>();
    for (const one of all) {
      if (known.get(one.pid) === one.start || one.session === session) found.set(one.pid, one);
      else if (marked(one.pid)) found.set(one.pid, { ...one, byIdOnly: true });
    }
    for (let grown = true; grown; ) {
      grown = false;
      for (const one of all) {
        const parent = found.get(one.parent);
        if (parent === undefined || found.has(one.pid) || one.start < parent.start) continue;
        found.set(one.pid, one);
        grown = true;
      }
    }
    return [...found.values()].filter((one) => !one.ended);
  }

  // User, start time and run ID are looked at again right before the signal: the process
  // ID can have gone to another process. False when nothing was signalled.
  function signal(one: Entry, name: "SIGSTOP" | "SIGKILL"): boolean {
    if (!ownUser(one.pid) || entry(one.pid)?.start !== one.start || (one.byIdOnly && !marked(one.pid))) return false;
    try {
      process.kill(one.pid, name);
      return true;
    } catch {
      return false; // It has ended.
    }
  }

  // `killGroup` is called once all that the search finds is stopped, so that it has seen
  // who began whom, and again after every scan.
  function search(killGroup: () => void): void {
    const stopped = new Map<number, number>();
    const deadline = performance.now() + STOP_MS;
    for (let round = 0; leader !== undefined && performance.now() < deadline; round++) {
      const left = members(stopped);
      // First all are stopped, so that none starts another one or loses its parent
      // while the search goes on. Then all are killed.
      const running = left.filter((one) => stopped.get(one.pid) !== one.start);
      for (const one of running) {
        if (signal(one, "SIGSTOP")) stopped.set(one.pid, one.start);
      }
      if (running.length > 0 && round < STOP_ROUNDS) continue;
      killGroup();
      if (left.length === 0) return;
      for (const one of left) signal(one, "SIGKILL");
      pause(1);
    }
  }

  return {
    env: { [RUN_VARIABLE]: id } as Record<string, string>,
    // Right after the start: it can have ended already, but Node has not collected it,
    // so it is still listed.
    began(pid: number | undefined): void {
      const found = pid === undefined ? undefined : entry(pid);
      if (found !== undefined) leader = { pid: found.pid, start: found.start };
    },
    // Never throws.
    kill(killGroup: () => void = () => {}): void {
      attempt(() => search(killGroup));
      killGroup();
    },
  };
}

function procTree(): Tree {
  const search = procSearch();
  return {
    way: "proc",
    spawn(start) {
      const child = start(search.env);
      search.began(child.pid);
      return child;
    },
    kill: () => search.kill(),
    close() {
      search.kill();
      return {};
    },
  };
}

// `memoryLimitBytes` is a hard limit for the whole tree. It holds only when close()
// returns memoryLimitReached: false or true, and not when it leaves that out.
export function createTree(way?: "proc", memoryLimitBytes?: number): Tree {
  const root = way === "proc" ? null : find();
  if (root !== null) {
    try {
      return cgroupTree(root, memoryLimitBytes);
    } catch {
      // Such as the limit on the number of groups.
    }
  }
  return procTree();
}
