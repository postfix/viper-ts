// Stops the processes that a started program began (R-SEC-03).
// The IDs in /proc are used only where /proc shows the PID namespace of Viper-TS. Elsewhere
// process.kill() would take them for other processes: a program then starts only in a group,
// nothing is searched ("cgroup-only"), and without a group none starts.
// - "cgroup": the program starts inside a cgroup v2 group of its own, below the group of
//   Viper-TS. cgroup.kill stops everything in the group. When the group is empty, /proc is
//   searched for processes that have left it, and again only when one was found, or when
//   something still holds the output open after the program's end. The group is removed.
// - "proc": where no such group can be made, /proc is searched until several searches in a
//   row have found nothing.
// A search takes the processes that have the run's variable in their environment, those in
// the program's session, and the descendants of these, each only while its parent's ID is
// still that parent's. It takes none by the session that started after the program had
// ended, or once another process has the program's ID: never signalling a foreign process
// comes before finding every process of the tree.
// Not found: a process that has left the session, shows no run variable and has lost its
// parent before a search has taken it as a descendant. It shows none when its environment
// is cleared, or cannot be read because it is not dumpable, as with a program file of mode
// 0111. In the "cgroup" way it must also have moved itself out of the group; its parent is
// gone there when it was in the group, which is stopped first. In the "proc" way a parent
// in the program's process group is gone too, because that group is killed as soon as the
// program ends.
// A process that starts a program file shows an empty environment for a moment. A search
// waits EXEC_MS for it, once for each process, and WAIT_MS for all together. While /proc
// shows that the start goes on, a search does not end, up to STOP_MS; a process that used up
// a whole search so is not waited for again. A longer start, or many processes with an empty
// environment, can hide the variable.
// A search reads the newest processes first. It can still miss a chain of forks whose
// newest link has always moved on between its look-up and its read: in the "cgroup" way a
// very fast chain that has left the group, which is searched for only once. Neither way
// stops a program that asks another service of the host to start a process.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, readlinkSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sendSignal } from "./signal.ts";

export interface Tree {
  // "cgroup-only": the group is stopped, and what has left it is not searched for.
  way: "cgroup" | "cgroup-only" | "proc";
  // Whether the kernel keeps the group to the memory limit: only with the memory controller.
  memory: boolean;
  // Calls start(), which starts the program before it returns, with the variables that
  // the program must get. When `hold` is true, the child must wait for fd 3 to close
  // before exec'ing the target program so the memory limit is set first.
  spawn<T extends { pid?: number; stdio?: readonly unknown[] }>(start: (env: Record<string, string>, hold?: boolean) => T): T;
  // Takes a program that was started without spawn(), such as one that a library starts, and puts the memory
  // limit on it. What it used before stays outside the limit. Only the "cgroup" way has a limit.
  adopt(pid: number): void;
  // The program has ended, as its "exit" event says.
  ended(): void;
  // Kills the processes of the tree.
  kill(): void;
  // Kills what may be left, removes the group, and says whether the memory limit was
  // reached. `heldOpen`: something still held the output open. Once only.
  close(heldOpen?: boolean): { memoryLimitReached?: boolean };
}

const RUN_VARIABLE = "VIPER_TS_RUN";
// Only a process that the kernel cannot end, such as one that waits for a dead disk, is
// still there after this long.
const STOP_MS = 10_000;
// After this many scans that each found another process, those found are killed all the same.
const STOP_ROUNDS = 10;
// Without a group the search ends after this many scans in a row that found nothing and saw
// no process come or go. Where processes start all the time no scan is like that, and it
// ends after EMPTY_SCANS in a row that found nothing. A scan of a few thousand processes
// takes a tenth of a second on a loaded machine, and every program without a group pays
// for these.
const QUIET_SCANS = 3;
const EMPTY_SCANS = 5;
// At most this many of the newest process IDs that the list of /proc lacks are looked up.
const NEW_IDS = 256;
// How long a search waits for a process that shows an empty environment, and how long one search
// waits for all of them together: many such processes must not use up the time of STOP_MS.
const EXEC_MS = 2;
const WAIT_MS = 100;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const read = (path: string) => readFileSync(path, "utf8");
// Whether /proc shows the IDs that process.kill() takes. NSpid has the own ID in the PID namespace of
// this /proc and in each one below it down to the own: one number where the two are the same. A /proc
// of a namespace that does not hold the own one has no "self". Without the line (gVisor, Linux before
// 4.1 or without PID namespaces) the ID in "status" and the one that "self" leads to must both be the
// own. Throws when no file descriptor is free, which says nothing about /proc.
export function procIsOwn(): boolean {
  const own = (text: string | undefined) => Number(text) === process.pid;
  try {
    const status = read("/proc/self/status");
    const ids = /^NSpid:(.*)$/m.exec(status)?.[1]!.trim().split(/\s+/);
    if (ids !== undefined) return ids.length === 1 && own(ids[0]);
    return own(/^Pid:\s*(\d+)$/m.exec(status)?.[1]) && own(readlinkSync("/proc/self"));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "EMFILE" || code === "ENFILE") throw error;
    return false;
  }
}

// Whether the processes of a program can be stopped: the test of createTree().
export const canStopPrograms = (): boolean => procIsOwn() || find() !== null;

// The time now, in the unit of the start time of a process: hundredths of a second since boot.
const now = () => Math.round(Number(read("/proc/uptime").split(" ")[0]) * 100);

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

function cgroupTree(root: string, memoryLimitBytes: number | undefined, searchable: boolean): Tree {
  const search = procSearch();
  const group = join(root, `viper-ts-${process.pid}-${groups++}`);
  mkdirSync(group);
  const limited = memoryLimitBytes !== undefined && enableMemory(root);
  if (limited) memoryTrees++;
  // True while the group holds only what the program began. Never kill it otherwise.
  let filled = false;
  // True when the last search ended with nothing left.
  let clean = false;
  let way: Tree["way"] = searchable ? "cgroup" : "cgroup-only";
  // Without the program's entry there is nothing to search from. The group still holds the program.
  const began = (pid: number | undefined) => {
    if (!searchable) return;
    try {
      search.began(pid);
    } catch {
      way = "cgroup-only";
    }
  };
  const kill = () => {
    if (filled) {
      attempt(() => {
        writeFileSync(join(group, "cgroup.kill"), "1");
        const events = join(group, "cgroup.events");
        for (const deadline = performance.now() + STOP_MS; performance.now() < deadline; pause(1)) {
          if (!/^populated 1$/m.test(read(events))) break;
        }
      });
    }
    clean = search.kill(true);
  };
  // The way back is closed: another process has turned a controller on for the groups
  // below `root`. Viper-TS is still in the program's group, so that is never killed. The
  // program is, and Viper-TS moves to a group of its own and makes no more of them.
  function abandon(pid: number | undefined): void {
    if (pid !== undefined) {
      began(pid);
      search.kill();
      attempt(() => void sendSignal(pid, "SIGKILL", true));
    }
    const own = join(root, `viper-ts-${process.pid}-self`);
    attempt(() => mkdirSync(own));
    attempt(() => {
      enter(own);
      home = own;
    });
    base = null;
  }
  // Set only once Viper-TS is not in the group, where the limit would count for it.
  function setLimit(): void {
    if (!limited) return;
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
  return {
    memory: limited,
    get way() {
      return way;
    },
    adopt(pid) {
      setLimit();
      writeFileSync(join(group, "cgroup.procs"), String(pid));
      filled = true;
      began(pid);
    },
    spawn(start) {
      // A child process starts in the group of its parent. So Viper-TS enters the group,
      // starts the program and leaves again, all before anything else of it can run.
      enter(group);
      let child: ReturnType<typeof start> | undefined;
      const release = () => {
        const gate = child?.stdio?.[3] as { end?: () => void; destroy?: () => void } | undefined;
        attempt(() => gate?.end?.());
        attempt(() => gate?.destroy?.());
      };
      try {
        child = start(search.env, limited);
      } finally {
        try {
          enter(home);
          filled = true;
        } catch (error) {
          abandon(child?.pid);
          if (limited) release();
          // Without a process ID nothing started, and the caller learns why from the child.
          if (child === undefined || child.pid !== undefined) throw error;
        }
      }
      began(child.pid);
      try {
        setLimit();
      } catch (error) {
        kill();
        if (limited) release();
        throw error;
      }
      if (limited) release();
      return child;
    },
    ended: search.ended,
    kill,
    close(heldOpen) {
      if (heldOpen || !clean) kill();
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
  // The kernel shows no address of an environment: not yet, while the process starts a program file.
  noEnvironment: boolean;
  // Nothing but the run's variable shows that the process belongs to the tree.
  byIdOnly?: boolean;
  // Nothing but the program's session shows it.
  bySession?: boolean;
}

// Throws where the entry cannot be read, also where there is no such process.
function readEntry(pid: number): Entry {
  const stat = read(`/proc/${pid}/stat`);
  // The name, which can hold anything, is in parentheses. The fields follow the last one.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return {
    pid,
    parent: Number(fields[1]),
    session: Number(fields[3]),
    start: Number(fields[19]),
    ended: fields[0] === "Z" || fields[0] === "X",
    // env_end, the 51st field of the line. Also 0 where the environment is refused.
    noEnvironment: fields[48] === "0",
  };
}

function entry(pid: number): Entry | undefined {
  try {
    return readEntry(pid);
  } catch {
    return undefined;
  }
}

// The process ID that was given out last, in the PID namespace of Viper-TS, or 0 when unknown.
const newestId = () => {
  try {
    return Number(read("/proc/loadavg").trim().split(" ").at(-1)) || 0;
  } catch {
    return 0;
  }
};

// The process that a thread belongs to.
const threadGroup = (pid: number) => {
  try {
    return Number(/^Tgid:\s*(\d+)$/m.exec(read(`/proc/${pid}/status`))?.[1]);
  } catch {
    return undefined;
  }
};

// The processes in /proc, the newest first. The kernel gives out IDs upwards and begins again at
// the end, so an ID above the last one given out is older than all IDs up to it. Listing takes
// longer than a link of a fast chain of forks lives, and the list lacks a process that started
// after the list had passed its ID: the last IDs given out are looked up, too.
function newestFirst(): number[] {
  const listed = readdirSync("/proc").map(Number).filter(Number.isInteger).sort((a, b) => b - a);
  const newest = newestId();
  const recent = listed.filter((pid) => pid <= newest);
  const pids: number[] = [];
  for (let pid = newest; pid > Math.max(recent[0] ?? 0, newest - NEW_IDS); pid--) {
    // The ID of a thread can be looked up too, and is not a process.
    if (ownUser(pid) && threadGroup(pid) === pid) pids.push(pid);
  }
  return [...pids, ...recent, ...listed.filter((pid) => pid > newest)];
}

// undefined when there is no such process any more.
const owner = (pid: number) => statSync(`/proc/${pid}`, { throwIfNoEntry: false })?.uid;
const ownUser = (pid: number) => owner(pid) === process.getuid!();

function procSearch() {
  const id = randomUUID();
  const mark = `\0${RUN_VARIABLE}=${id}\0`;
  // undefined when there is no such process any more, or its environment is refused.
  const environment = (pid: number) => {
    try {
      return read(`/proc/${pid}/environ`);
    } catch {
      return undefined;
    }
  };
  const holdsMark = (text: string | undefined) => text !== undefined && `\0${text}`.includes(mark);
  const marked = (pid: number) => holdsMark(environment(pid));
  // The processes that have been waited for, by ID and start time, and how long the search that
  // runs has waited.
  const waited = new Set<string>();
  let spent = 0;
  // When the search that runs began, and the processes, by ID and start time, that were there by then and that
  // its scan has seen still starting a program file: their environment does not say yet whether they are of the tree.
  let searchStart = Infinity;
  const starting = new Set<string>();
  // Those that did so from the first scan of a search to the end of its time. A later search does not wait for
  // them: a start that does not end would make every one take all its time.
  const stuck = new Set<string>();
  // marked(), after a wait while the environment is empty: the kernel shows it so while a process
  // starts a program file. A kernel thread and a zombie always show it so, and some processes keep
  // it. Each process is waited for once. No process of the tree has session 0, as kernel threads do.
  function markedAfterStart(one: Entry): boolean {
    // Looked at before the environment is read: an empty one that is read after this says nothing yet.
    const unset = one.start <= searchStart && entry(one.pid)?.noEnvironment === true;
    let text = environment(one.pid);
    const key = `${one.pid} ${one.start}`;
    if (text === "" && !one.ended && one.session !== 0 && !waited.has(key) && spent < WAIT_MS) {
      waited.add(key);
      const from = performance.now();
      // Until a read that began after the limit: during a read the search may wait for a processor.
      for (let began = from; text === "" && began <= from + EXEC_MS; ) {
        began = performance.now();
        text = environment(one.pid);
      }
      spent += performance.now() - from;
    }
    if (unset && text === "" && !one.ended && one.session !== 0 && !stuck.has(key)) starting.add(key);
    return holdsMark(text);
  }
  let leader: { pid: number; start: number } | undefined;
  // The program's ID, which names its session, for as long as it is certain to be the
  // program's: the kernel uses it again only once the session has no process left.
  let session: number | undefined;
  // When the program ended. What started later is not taken by its session.
  let end: number | undefined;

  // The session number, while no other process has the program's ID.
  function ownSession(): number | undefined {
    const current = entry(leader!.pid);
    if (current !== undefined && current.start !== leader!.start) session = undefined;
    return session;
  }

  // One scan of /proc: the processes of the tree that have not ended, each of them
  // stopped. `known` holds those stopped before. `found` counts those stopped now, and
  // `complete` says that no process came or went while the scan went on.
  function scan(known: Map<number, number>): { left: Entry[]; found: number; complete: boolean } {
    starting.clear();
    const current = entry(leader!.pid);
    let inSession = false;
    const tree = new Map<number, Entry>();
    let found = 0;
    const add = (one: Entry) => {
      if (one.bySession && ownSession() === undefined) return;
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
      const listed = newestFirst().filter((pid) => !seen.has(pid));
      if (again && listed.length > 0) complete = false;
      // Looked at after the list: the program's ID can have been taken by then.
      ownSession();
      for (const pid of listed) {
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
        // Another process that has the program's ID by now.
        if (pid === leader!.pid && one.start !== leader!.start) continue;
        inSession ||= one.session === session;
        // What was stopped before is not looked at again, so that none stays stopped.
        if (known.get(one.pid) === one.start) add(one);
        else if (marked(one.pid)) add({ ...one, byIdOnly: true });
        else if (one.session === session && (end === undefined || one.start <= end)) add({ ...one, bySession: true });
        else if (markedAfterStart(one)) add({ ...one, byIdOnly: true });
        else others.push(one);
      }
    }
    for (let grown = true; grown; ) {
      grown = false;
      for (const one of others) {
        const parent = tree.get(one.parent);
        if (parent === undefined || tree.has(one.pid) || one.start < parent.start) continue;
        // The parent can have ended since it was read, and its ID be another process's:
        // both are read again, the child first.
        if (entry(one.pid)?.parent !== parent.pid || entry(parent.pid)?.start !== parent.start) continue;
        add(one);
        grown = true;
      }
    }
    // The program has ended and nothing is in its session: the number can be given out.
    if (current === undefined && complete && !inSession) session = undefined;
    return { left: [...tree.values()].filter((one) => !one.ended), found, complete };
  }

  // User, start time, run ID and the program's ID are looked at again right before the
  // signal: a process ID can have gone to another process. False when nothing was signalled.
  function signal(one: Pick<Entry, "pid" | "start" | "byIdOnly" | "bySession">, name: "SIGSTOP" | "SIGKILL"): boolean {
    if (!ownUser(one.pid) || entry(one.pid)?.start !== one.start || (one.byIdOnly && !marked(one.pid))) return false;
    if (one.bySession && ownSession() === undefined) return false;
    try {
      return sendSignal(one.pid, name);
    } catch {
      return false; // It has ended.
    }
  }

  // True when it ended with nothing left. `once`: after one scan that finds nothing, which
  // is enough where a group has stopped everything that did not leave it.
  function search(once: boolean): boolean {
    const stopped = new Map<number, number>();
    const deadline = performance.now() + STOP_MS;
    let empty = 0;
    let quiet = 0;
    spent = 0;
    searchStart = Infinity;
    // Where the time cannot be read, every process counts as one that was there.
    attempt(() => (searchStart = now()));
    // What every scan so far has seen starting.
    let throughout: string[] | undefined;
    try {
      for (let round = 0; leader !== undefined && performance.now() < deadline; round++) {
        // First all are stopped, so that none starts another one or loses its parent
        // while the search goes on. Then all are killed.
        const { left, found, complete } = scan(stopped);
        throughout = throughout?.filter((key) => starting.has(key)) ?? [...starting];
        if (found > 0 && round < STOP_ROUNDS) continue;
        for (const one of left) signal(one, "SIGKILL");
        // A process that is still starting a program file can turn out to be one of the tree: it is waited for by
        // scans, however long it takes, up to the time of the search.
        const nothing = left.length === 0 && starting.size === 0;
        empty = nothing ? empty + 1 : 0;
        quiet = nothing && complete ? quiet + 1 : 0;
        if ((once && empty === 1) || quiet === QUIET_SCANS || empty === EMPTY_SCANS) break;
        pause(1);
      }
    } finally {
      // None stays stopped, however the search ends: its time can be up after a scan that stopped
      // processes, and a scan can fail.
      // Each by itself: one whose owner cannot be asked must not leave the others stopped.
      for (const [pid, start] of stopped) attempt(() => signal({ pid, start }, "SIGKILL"));
    }
    if (performance.now() >= deadline) for (const key of throughout ?? []) stuck.add(key);
    // The same after the whole search, which killed what was in the session.
    if (leader !== undefined && entry(leader.pid) === undefined) session = undefined;
    return empty > 0;
  }

  // Without the program's start and session: what has the run's variable, and its descendants.
  const byMark = (pid: number) => {
    leader = { pid, start: 0 };
  };

  return {
    env: { [RUN_VARIABLE]: id } as Record<string, string>,
    byMark,
    // Right after the start: it can have ended already, but Node has not collected it,
    // so it is still listed.
    // Throws where the entry of a program that is there cannot be read.
    began(pid: number | undefined): void {
      if (pid === undefined) return;
      try {
        leader = { pid, start: readEntry(pid).start };
        session = pid;
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        // It has ended and been collected. What it has started can still be there.
        if (code === "ENOENT" || code === "ESRCH") return byMark(pid);
        throw new Error(`the entry of the program in proc cannot be read (${code}), so its processes cannot be searched for`);
      }
    },
    ended(): void {
      // Where the time cannot be read, nothing is taken by its session from now on.
      end = 0;
      attempt(() => (end = now()));
    },
    // Never throws. See search().
    kill(once = false): boolean {
      let clean = false;
      attempt(() => (clean = search(once)));
      return clean;
    },
  };
}

function procTree(): Tree {
  const search = procSearch();
  return {
    way: "proc",
    memory: false,
    spawn(start) {
      const child = start(search.env);
      try {
        search.began(child.pid);
      } catch (error) {
        // What run() was asked for cannot be done. The program's ID is one of this PID namespace, and names
        // its group until Node has collected it, which it cannot have done yet.
        search.byMark(child.pid!);
        search.kill();
        attempt(() => void sendSignal(child.pid, "SIGKILL", true));
        throw error;
      }
      return child;
    },
    adopt: search.began,
    ended: search.ended,
    kill: () => void search.kill(),
    close() {
      search.kill();
      return {};
    },
  };
}

// `memoryLimitBytes` is a hard limit for the whole tree. It holds only when close()
// returns memoryLimitReached: false or true, and not when it leaves that out.
// Throws where the processes of a program could not be stopped.
export function createTree(way?: "proc", memoryLimitBytes?: number): Tree {
  const searchable = procIsOwn();
  const root = way === "proc" ? null : find();
  if (root !== null) {
    try {
      return cgroupTree(root, memoryLimitBytes, searchable);
    } catch {
      // Such as the limit on the number of groups.
    }
  }
  // No absolute path in the message: a receipt cuts its text off there.
  if (!searchable) {
    throw new Error("the mounted proc file system does not show the PID namespace of Viper-TS, and no cgroup can be made, so the processes of a program could not be stopped");
  }
  return procTree();
}
