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
// The search ends after this many scans in a row that found nothing and saw no process
// come or go. Where processes start all the time no scan is like that, and it ends after
// EMPTY_SCANS in a row that found nothing. A scan of a few thousand processes takes a
// tenth of a second on a loaded machine, and every program pays for these.
const QUIET_SCANS = 3;
const EMPTY_SCANS = 5;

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
// process is in `base`: it moves nothing that it did not start. Not while another Viper-TS
// has a group there: that one is inside it to start a program, and could not come back.
function enableMemory(root: string): boolean {
  const listed = (file: string) => read(join(root, file)).split(/\s+/).filter(Boolean);
  const shared = () => readdirSync(root).some((name) =>
    /^viper-ts-\d+-/.test(name) && !name.startsWith(`viper-ts-${process.pid}-`));
  try {
    if (listed("cgroup.subtree_control").includes("memory")) return true;
    if (!listed("cgroup.controllers").includes("memory")) return false;
    if (shared() || listed("cgroup.procs").some((pid) => pid !== String(process.pid))) return false;
    const own = join(root, `viper-ts-${process.pid}-self`);
    mkdirSync(own);
    home = own;
    enter(own);
    writeFileSync(join(root, "cgroup.subtree_control"), "+memory");
    enabledMemory = true;
    // Looked at again: it can have made its group while the controller was turned on.
    if (!shared()) return true;
    restore(root);
    return false;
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
  // The way back is closed: another process has turned a controller on for the groups
  // below `root`. Viper-TS is still in the program's group, so that is never killed. The
  // program is, and Viper-TS moves to a group of its own and makes no more of them.
  function abandon(pid: number | undefined): void {
    if (pid !== undefined) {
      search.began(pid);
      search.kill();
      attempt(() => process.kill(-pid, "SIGKILL"));
    }
    const own = join(root, `viper-ts-${process.pid}-self`);
    attempt(() => mkdirSync(own));
    attempt(() => {
      enter(own);
      home = own;
    });
    base = null;
  }
  return {
    way: "cgroup",
    spawn(start) {
      // A child process starts in the group of its parent. So Viper-TS enters the group,
      // starts the program and leaves again, all before anything else of it can run.
      enter(group);
      let child: ReturnType<typeof start> | undefined;
      try {
        child = start(search.env);
      } finally {
        try {
          enter(home);
          filled = true;
        } catch (error) {
          abandon(child?.pid);
          // Without a process ID nothing started, and the caller learns why from the child.
          if (child === undefined || child.pid !== undefined) throw error;
        }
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
      // A process was killed for want of memory, and this group's own limit was hit: without
      // that the kill was for a limit around Viper-TS. Where a file cannot be read, the limit
      // is not said to have held.
      const counted = (file: string, name: string) => new RegExp(`^${name} [1-9]`, "m").test(read(join(group, file)));
      if (limited) attempt(() => (reached = counted("memory.events", "oom_kill") && counted("memory.events.local", "oom")));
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

// undefined when there is no such process any more.
const owner = (pid: number) => statSync(`/proc/${pid}`, { throwIfNoEntry: false })?.uid;
const ownUser = (pid: number) => owner(pid) === process.getuid!();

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
  // The program's ID, which names its session, for as long as it is certain to be the
  // program's: the kernel uses it again only once the session has no process left.
  let session: number | undefined;

  // One scan of /proc: the processes of the tree that have not ended, each of them
  // stopped. `known` holds those stopped before. `found` counts those stopped now, and
  // `complete` says that no process came or went while the scan went on.
  function scan(known: Map<number, number>): { left: Entry[]; found: number; complete: boolean } {
    // Another process has the program's ID by now.
    const current = entry(leader!.pid);
    if (current !== undefined && current.start !== leader!.start) session = undefined;
    let inSession = false;
    const tree = new Map<number, Entry>();
    let found = 0;
    const add = (one: Entry) => {
      tree.set(one.pid, one);
      if (one.ended || known.get(one.pid) === one.start || !signal(one, "SIGSTOP")) return;
      known.set(one.pid, one.start);
      found++;
    };
    const seen = new Set<number>();
    const others: Entry[] = [];
    let complete = true;
    // Listed a second time for what began while the first ones were read.
    for (const again of [false, true]) {
      // The newest first, so that a chain of forks is caught at its newest link.
      const listed = readdirSync("/proc").map(Number).filter((pid) => Number.isInteger(pid) && !seen.has(pid));
      if (again && listed.length > 0) complete = false;
      for (const pid of listed.sort((a, b) => b - a)) {
        seen.add(pid);
        if (pid === process.pid) continue;
        const user = owner(pid);
        const one = user === process.getuid!() ? entry(pid) : undefined;
        if (one === undefined) {
          if (user === undefined || user === process.getuid!()) complete = false;
          continue;
        }
        // Nothing that is older than the program was begun by it.
        if (one.start < leader!.start) continue;
        inSession ||= one.session === session;
        if (known.get(one.pid) === one.start || one.session === session) add(one);
        else if (marked(one.pid)) add({ ...one, byIdOnly: true });
        else others.push(one);
      }
    }
    for (let grown = true; grown; ) {
      grown = false;
      for (const one of others) {
        const parent = tree.get(one.parent);
        if (parent === undefined || tree.has(one.pid) || one.start < parent.start) continue;
        add(one);
        grown = true;
      }
    }
    // The program has ended and nothing is in its session: the number can be given out.
    if (current === undefined && complete && !inSession) session = undefined;
    return { left: [...tree.values()].filter((one) => !one.ended), found, complete };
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
    let empty = 0;
    let quiet = 0;
    for (let round = 0; leader !== undefined && performance.now() < deadline; round++) {
      // First all are stopped, so that none starts another one or loses its parent
      // while the search goes on. Then all are killed.
      const { left, found, complete } = scan(stopped);
      if (found > 0 && round < STOP_ROUNDS) continue;
      killGroup();
      for (const one of left) signal(one, "SIGKILL");
      empty = left.length === 0 ? empty + 1 : 0;
      quiet = left.length === 0 && complete ? quiet + 1 : 0;
      if (quiet === QUIET_SCANS || empty === EMPTY_SCANS) break;
      pause(1);
    }
    // The same after the whole search, which killed what was in the session.
    if (leader !== undefined && entry(leader.pid) === undefined) session = undefined;
  }

  return {
    env: { [RUN_VARIABLE]: id } as Record<string, string>,
    // Right after the start: it can have ended already, but Node has not collected it,
    // so it is still listed.
    began(pid: number | undefined): void {
      const found = pid === undefined ? undefined : entry(pid);
      if (found === undefined) return;
      leader = { pid: found.pid, start: found.start };
      session = found.pid;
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
