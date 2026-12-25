# Confinement of the TypeScript compiler (R-SEC-03)

**Status:** built. Baseline: 400662a. Every number below was measured on 2026-12-25 on one host (Debian 13, kernel 7.1.13, x64) with a probe launcher that is not part of this repository.

## The problem

Replay already ran project code in a container. The TypeScript compiler ran on the host with the rights of the user. It is started in three places: `src/frontend/project.ts` (the project), `src/frontend/contracts.ts` (the clauses) and `src/evidence/replay.ts` (the compiled text). All three are behind one confinement.

The Java runner and Z3 are not in scope: they are pinned tools that read the program Viper-TS wrote, not repository code.

## Threat

The compiler is the approved, hash-checked build, but it reads text that the project's author controls. Treat it as untrusted: assume that a fault in it, or a feature that starts programs, lets that text run code in its process. That code must not be able to:

1. open a network connection or a socket of the host;
2. read a file, an environment variable or another process's data;
3. write, create, rename or remove anything, or change a mode, an owner or a time;
4. start a process, signal another process or trace one;
5. use memory, time or output without a limit.

Confinement does not protect the answers of the compiler. A compiler under the control of hostile text can still send a wrong syntax tree, and a proof would be of that tree. The pinned build and the checks of the frontend are the only guard there.

## Mechanism: a seccomp filter set by a small launcher

`viper-confine` is one static C program. The TypeScript API client starts it as its `tsserverPath`, and it replaces itself with the compiler:

1. Take the compiler's path from `VIPER_TS_COMPILER`. Without it, exit 103.
2. Close every descriptor above 2 (`close_range`, or a loop where the kernel has none). Point descriptor 2 at `/dev/null`, so that nothing of the compiler reaches the user's terminal (R-SEC-01).
3. `prctl(PR_SET_NO_NEW_PRIVS)`, `prctl(PR_SET_PDEATHSIG, SIGKILL)`, `setrlimit` for the limits under "Limits".
4. Where the kernel has Landlock, allow `execute` for the compiler's file only.
5. Set a seccomp filter. Another architecture or an x32 call kills the process. Every system call that is not listed returns `EPERM`.
6. `execve` the compiler with an empty environment. Any failure of steps 2 to 5 ends the launcher with its own exit code before this step.

A seccomp filter needs no privilege, no user namespace and no service manager, only `no_new_privs` ([kernel documentation](https://docs.kernel.org/userspace-api/seccomp_filter.html)). It stays in force across `execve`.

The list can be this narrow because the compiler gets every file through callbacks over its standard streams (`src/frontend/snapshot.ts`), and because its binary is pinned. A trace of the unconfined compiler showed these file accesses only: two kernel settings files, which it does without, and `stat` calls.

For each allowed call, the question is: which argument reaches another process, a file or the network? A condition on an argument checks all its bits that the kernel reads.

| Allowed | Condition | What an argument could reach |
|---|---|---|
| `read`, `readv`, `pread64`, `preadv`, `preadv2` | Not descriptor 1 or 2 | Only open descriptors: the two protocol streams, `/dev/null` and those the process makes itself. None can be opened on a file |
| `write`, `writev`, `close` | | The same descriptors. Descriptor 0 and 1 lead to Viper-TS, which is meant |
| `fcntl` | Only `F_GETFD`, `F_SETFD`, `F_GETFL`, and `F_SETFL` without `O_ASYNC` | Refused: `F_SETOWN`, `F_SETOWN_EX`, `F_SETSIG` and `O_ASYNC`, which make the kernel send any signal to another process of the user; `F_NOTIFY`, leases and locks |
| `fstat`, `newfstatat`, `statx`, `readlinkat`, `getcwd` | | Metadata of files, also below `/proc/<pid>`; see "What stays open". Without `newfstatat` and `getcwd` the compiler panics at its start |
| `mmap` | Protection within `PROT_READ` and `PROT_WRITE`; `MAP_PRIVATE` and `MAP_ANONYMOUS`, with `MAP_FIXED` or without | Own memory. Refused: shared mappings, `MAP_GROWSDOWN`, `MAP_LOCKED`, `MAP_HUGETLB`, file mappings and executable memory. A trace of the compiler showed `PROT_NONE` and read-write mappings with these three flags only |
| `munmap`, `madvise`, `mincore` | | The own address space |
| `futex` | Only `FUTEX_WAIT_PRIVATE` and `FUTEX_WAKE_PRIVATE` | Refused: the priority inheritance operations, which act on a thread ID read from memory |
| `nanosleep`, `sched_yield`, `restart_syscall` | | The own thread |
| `clock_gettime`, `clock_nanosleep` | Clock ID below 16 | Refused: the negative IDs, which name the CPU clock of another process |
| `sched_getaffinity` | Process ID 0 | Refused: other processes |
| `epoll_create1`, `epoll_ctl`, `epoll_wait`, `epoll_pwait`, `eventfd2`, `pipe2` | | Own descriptors; a new pipe or event counter has no other end outside the process |
| `rt_sigaction`, `rt_sigprocmask`, `rt_sigreturn`, `sigaltstack`, `gettid`, `getpid`, `arch_prctl`, `set_tid_address`, `set_robust_list`, `rseq`, `getrandom`, `exit`, `exit_group` | | The own process |
| `clone` | Flags exactly `CLONE_VM`, `CLONE_FS`, `CLONE_FILES`, `CLONE_SIGHAND`, `CLONE_THREAD`, `CLONE_SYSVSEM` and `CLONE_SETTLS`, which Go uses | A thread of the own process. So no `CLONE_NEW*`, `CLONE_UNTRACED`, `CLONE_PARENT` or new process. `clone3` returns `ENOSYS`, because a filter cannot read its arguments |
| `tgkill` | Thread group is the own process | The kernel refuses a thread of another group |
| `prlimit64` | Process ID 0 and no new limit | Refused: other processes, and any change |
| `prctl` | Only `PR_SET_VMA` | A name for own memory |
| `execve` | See "`execve`" | |

So `open`, `openat`, `socket`, `connect`, `sendto`, `sendmsg`, `fork`, `kill`, `tkill`, `ptrace`, `ioctl` (`FIOSETOWN`, `FIOASYNC`, `TIOCSTI`), `timer_create`, `setitimer`, `io_uring_setup` and every call that changes the file system are refused, and so are `mprotect` and `mremap`, which the compiler does not use.

### `execve`

The launcher needs one `execve` after the filter, and a filter cannot read a path or tell the first call from a later one: an absolute path is used whatever the other arguments are, and memory at any address can be mapped again. So the filter allows `execve`, and Landlock narrows it where the kernel has it (Linux 5.13 and an enabled LSM): the compiler's own file is the only one that can be executed, which gives a second compiler under the same filter and nothing more.

Without Landlock any executable file of the user can be started. It keeps the filter, the empty environment and the limits: it can open no file, so a dynamically linked program fails in its loader; a static program runs, and has no network, no file, no signal to another process and no new process. The test starts a static program from inside and runs every attempt again from there.

Under the probe filter, all 358 folders of `corpus/cases` gave the same targets, spans, errors and compiled JavaScript as without it (one digest over all), and all tests of `project.test.ts` and `contracts.test.ts` passed. The only refused calls were the two settings files and `fanotify_init`.

### Rejected

| Mechanism | Reason |
|---|---|
| bubblewrap, `unshare` | Need unprivileged user namespaces, which Ubuntu 24.04 restricts by AppArmor by default. Not on every host. |
| `systemd-run --user` with sandbox properties | The file system settings need user namespaces in a user service, and systemd turns off some settings where the kernel lacks them ([systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)). Needs a user service manager, which containers and many WSL and CI set-ups lack. |
| Landlock alone | Needs Linux 5.13 and an enabled LSM, and controls no sockets except TCP from 6.7. It is used for `execve` only, where it is present. |
| `setpriv --seccomp-filter` or `--landlock-access` | Needs util-linux newer than Ubuntu 24.04 ships. The filter cannot name the own process ID for `tgkill`. |
| A container | Verifying must work where no container engine is installed (author). |
| Node's permission model | Does not apply to a child process that is not Node. |
| The compiler as WebAssembly in Node | Not an operating system confinement, which R-SEC-03 asks for. |
| The launcher in Java, in the runner JAR | Needs a preview API in Java 21 and one JVM start per compiler start (`java -version` alone took 43 ms here), and changes the pinned JAR. |

## What the compiler can read, write and reach

| | |
|---|---|
| Reads | Its standard input. The names, sizes, times and link targets of files (`stat`, `readlink`), not their contents and no listing. |
| Through the callbacks | What `SourceSnapshot` gives today: source and JSON files of the project, of the approved roots, of the `node_modules` folders and `package.json` files above them, and the compiler's library. Everything else is refused and recorded. |
| Writes | Its standard output (the protocol). Standard error is `/dev/null`. The `writeFile` callback does nothing. No temporary or output folder exists for it. |
| Reaches | Viper-TS over those streams. No network, no socket, no other process. |
| Environment | Empty. |

### What stays open

* **File metadata.** A hostile compiler can learn whether a path exists and report it in a diagnostic, which ends up in the receipt.
* **`execve`.** Without Landlock, as described above.
* **Memory between two looks.** Without a cgroup, a hostile compiler can hold more than 4 GiB until Viper-TS looks at it, 100 ms later at most while Viper-TS is not busy, and never more than the address space of 6 GiB.
* **No kernel limit without a cgroup.** There the bound of 4 GiB rests on Viper-TS reading the `proc` file system, for root as for any user, and the bound of the kernel is the address space of 6 GiB.
* **Threads as root.** The kernel does not apply the limit of tasks to root. Viper-TS still ends a compiler with more than 4096 threads.
* **Crash text.** With standard error dropped, a compiler that crashes says only that its process ended.

## Limits

| Limit | How |
|---|---|
| Processes | One: the filter refuses a new one. |
| Memory | 4 GiB: the cgroup limit as today (`src/cgroup.ts`), and where no cgroup exists, `watch()` reads the compiler's `VmRSS` and `VmSwap` every 100 ms and ends it above the limit. |
| Address space | `RLIMIT_AS` 6 GiB: no mapping of any kind goes beyond it. The compiler reserves about 1.2 GiB that it does not use, so a heap of 4 GiB still fits. |
| Data | `RLIMIT_DATA` 4 GiB, which refuses one large mapping with `ENOMEM`. It is no bound by itself, see below. |
| Stack | `RLIMIT_STACK` 8 MiB; the compiler uses 140 KiB. |
| Descriptors | `RLIMIT_NOFILE` 1024. |
| Threads | `RLIMIT_NPROC`: the tasks of the computer at the start and 4096 more, because the kernel counts all tasks of the user. `watch()` ends a compiler with more than 4096 threads. |
| Time | The analysis limit of the run, as today. `PR_SET_PDEATHSIG` ends the compiler when Viper-TS is killed. |
| Output | New: `watch()` counts the bytes on the client's `process.stdout` and ends the compiler above 1 GiB with `COMPILER_FAILED`. The client library sets no bound. |

**Where the watch cannot see.** Without a cgroup with a memory limit, no compiler starts where the `proc` file system cannot be read, shows another PID namespace, or lacks `VmRSS`, `VmSwap` or `Threads`: `TOOL_ERROR` / `COMPILER_FAILED` names the cause. While a compiler runs, a status that cannot be read, that lacks these fields, or that is a zombie with other threads (only the main thread has ended, and the others hold the memory) ends it, once it has stayed so for 50 ms. A compiler that has ended is a zombie with one thread, or gone. The kernel does not apply `RLIMIT_NPROC` to root, so for root without a cgroup the watch is also all that bounds the threads.

**Why `RLIMIT_DATA` is not enough.** It counts private writable mappings, not shared ones and not stacks. A `MAP_FIXED` mapping over a reservation also passes it (measured on kernel 7.1.13: 1 GiB mapped under a limit of 256 MiB), which is how the Go runtime takes its heap. The kernel counts only the growth of the address space there, and lets `mprotect` pass where the address space limit is reached too. So the bound that the kernel holds is `RLIMIT_AS`, and the bound of 4 GiB without a cgroup is that of `watch()`. A limit of 4 GiB on the address space would hold 4 GiB without it, and would refuse projects whose compiler now needs between 2.8 GiB and 4 GiB of heap.

**Threads and memory of the kernel.** A thread can share a stack with every other one, so no memory limit of the process bounds their number, and each holds about 25 KiB of kernel memory (measured: 5043 threads, 128 MB, then `EAGAIN` from the limit of tasks).

## Observed confinement and hosts that cannot confine

A flag that was passed shows nothing. Before the first compiler start, each `verify`, `reproduce` and `check-env` runs `viper-confine --probe` once. It confines itself by the code that confines the compiler, with its own file in the compiler's place, and starts itself again with `--attack`, which tries to open a TCP and a Unix socket, read a file, create a file, start a process, signal its parent with `kill` and with `fcntl`, make a folder, change a mode, and take memory that the filter or a limit refuses. It prints one JSON object. Confinement holds only when the launcher exits 0, every attempt was refused and every limit is set. A private mapping of 4 GiB and one of the address space limit must fail with `ENOMEM`, which also shows a kernel that only warns (`vm.ignore_rlimit_data`), and a shared one with `EPERM`.

| Case | Result |
|---|---|
| Wrong hash of `viper-confine` | `TOOL_HASH_MISMATCH`, also with the consent below |
| No file at `confinePath` or, without that setting, in the package; not executable; filter refused by the kernel; or an attempt succeeded | Confinement is unavailable |
| Unavailable, no consent | The run ends `TOOL_ERROR` / `CONFINEMENT_FAILED` with scope `run`, before the compiler starts |
| Unavailable, consent | The compiler runs as today, and the run records it |

**Unconfined.** By consent the compiler is started by a two-line shell script, written by the run into its own temporary folder, that does `exec "$VIPER_TS_COMPILER" "$@" 2>/dev/null`: standard error must not reach the terminal there either.

**Consent.** R-SEC-03: "unconfined project execution requires explicit, separate host-local user consent, records risk and is not an equivalent security mode". It is the field `"allowUnconfinedCompiler": true` of the host configuration, its own field, never a command line option, a contract or a project setting. It does nothing where confinement works, so it cannot turn confinement off. A status such as `PROVED` and the exit codes are the same in both modes; the receipt tells them apart.

**Hosts.** The filter needs Linux x64 with seccomp filtering. Seen working: the host above. Expected, not verified: Ubuntu 22.04 and 24.04 (the filter needs no user namespace), GitHub runners, WSL 2 and a Docker or Podman container. Expected to be unavailable: WSL 1. The probe decides on each host, so an expectation that is wrong fails closed.

## Report

**Receipt.** The existing field `confinement` (`mode`, `mechanism`) describes the compiler. Replay stays where it is (`toolchain.containerEngine`, `replay`).

| Run | `mode` | `mechanism` |
|---|---|---|
| Confined | `confined` | `TypeScript compiler: seccomp filter of viper-confine <version>, sha256 <hash>` |
| By consent | `unconfined` | `TypeScript compiler: none; allowUnconfinedCompiler in the host configuration. It ran with all rights of the user.` |
| Ended before the decision | absent | `absent.confinement`: `the run ended before the compiler's confinement was decided` |

The report is part of receipt version 3 (next/evidence, commit 7d17bab, design corrections in f2209c0). This work adds no receipt version. `validateReceipt` refuses `PROVED` without `confinement` in version 3; version 2 is still read and repeated, so its `absent.confinement` text and its missing field stay valid.

`invocations.json` of that branch is made from the argument list that each call returns, with placeholders for local paths. A launcher around the compiler appears there by itself.

**`check-env`.** `confinement.mode`, `engine`, `version` and `imageDigest` keep their meaning (replay). `confinement.compiler` becomes `confined`, `unconfined` (consent in use) or `unavailable`. `tools` gets the entry `confine`, whose `source` is `configured` (`confinePath`) or `packaged`. Where the compiler is `unavailable` because of the launcher, `compilerFailure` gives the reason. `ready` is `false`, exit code 3, when the compiler is `unavailable`. Where the tools are in order, `check-env` also starts the compiler on a file of its own, by the function that `verify` uses, by the one answer of the launcher that `confinement.compiler` reports, with a limit of 30 seconds, and before anything of replay runs. A compiler that does not start, or is ended, gives `ready: false`, exit code 3, with `verify`'s message in `compilerFailure`. Where the hashes of the proof tools are right, it starts Java with the runner JAR and no arguments, with the options of a run, and expects the usage line and exit code 1; and `z3 --version`, and expects exit code 0; 30 seconds each. A tool that does not do this gives `ready: false` with the cause in `toolFailure`. It also gives `INVALID_HOST_CONFIG` for an approved root that `verify` refuses for every project.

## `reproduce`

The repeat confines under the rule of the computer that repeats. The sender's consent is never taken over. A repeat cannot show how the sender's compiler ran: `mode` in a received bundle is the sender's statement, and an edit of `unconfined` to `confined` is not found. `doc/support.md` says so under what a receipt proves.

| Recorded | Repeated | Difference |
|---|---|---|
| `confined` | `confined`, same `mechanism` | None |
| `unconfined` | `confined` | None |
| `confined` | `unconfined` | `confinement`, result `undecided` |
| Same `mode`, other `mechanism` | | `confinement`, result `undecided` |
| Any | Unavailable without consent | `TOOL_ERROR`, as for another failed run |

This replaces the plain equality of `confinement` in `differences()`, and the sentence in `doc/viper-ts-design.md` that an edited `confinement` is found.

## Cost

21 alternating pairs of one project opened and its clauses parsed, on a loaded computer (load average 84):

| Median | Unconfined | Confined |
|---|---|---|
| Open the project, one target | 458 ms | 444 ms |
| The same and parse one clause (two compiler starts) | 515 ms | 497 ms |

The difference is below the noise of the measurement. The probe run is below 1 ms. The whole corpus took 105 s unconfined and 136 s confined in one run each under changing load; measure it again in step 6 on a quiet computer.

## Tool, pin and build

* Source `confine/confine.c`, built with zig 0.17.1 (`zig-x86_64-linux-0.17.1.tar.xz`, SHA-256 `3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a`): `zig cc -target x86_64-linux-musl -static -O2 -s -o viper-confine confine/confine.c`. The bytes must be the same from two folders before the hash goes into the lock file.
* The program links musl and zig's compiler runtime statically, both under the MIT licence. Their licence texts lie beside the built program; `doc/toolchain.md` names them. `NOTICE` does not change: nothing is published.
* `toolchain.lock.json`: `tools.confine` with `version` and `sha256`. Host configuration: `confinePath`, optional, outside the project like the other tools.
* Like the runner JAR it is not published: users build it, and CI builds it. A binary is not committed, because nobody could review it.
* So that a user of the npm package needs no C toolchain, `npm run build:launcher` puts the launcher and the two licence texts into `prebuilt/linux-x64/` of the package (`confine/package.sh`, with the zig that `VIPER_TS_ZIG` names; it keeps nothing with another hash). `npm pack` runs it (`prepack`), so no package is packed without it; `npm run build` needs no zig. Where the host configuration has no `confinePath`, that file is used, and it is accepted only with the hash of `toolchain.lock.json`, as any other. An explicit `confinePath` wins, also where it leads to nothing.

## Files

| File | Change |
|---|---|
| `confine/confine.c` | New: launcher and probe |
| `src/confine.ts` | New: probe, decision (`confined`, `unconfined` or failure), path and environment for the client |
| `src/frontend/project.ts`, `src/frontend/contracts.ts`, `src/evidence/replay.ts`, `src/analysis.ts` | Take the program to start as a required argument (`CompilerStart`), so that no caller confines by default or forgets to; output bound |
| `src/toolchain.ts`, `toolchain.lock.json`, `schemas/toolchain.schema.json`, `schemas/host-config.schema.json`, `schemas/command-output.schema.json` | Tool, settings, `check-env` |
| `src/verify.ts`, `src/reproduce.ts`, `src/evidence/receipt.ts`, `schemas/receipt.schema.json` | Decision, report, comparison |
| `.github/workflows/ci.yml` | Build the launcher, install the pinned zig by hash |
| `doc/toolchain.md`, `doc/support.md`, `doc/viper-ts-design.md`, `README.md`, `semantics/traceability.json` | Text |

A host that verifies today needs one new setting after this change: `confinePath`, or the consent.

**Meeting points with the parallel work.** With next/evidence: `src/evidence/receipt.ts`, `schemas/receipt.schema.json`, `src/reproduce.ts`, `src/analysis.ts`, `src/verify.ts`, and the tests `receipt.test.ts` and `reproduce.test.ts`. With next/strings: `src/analysis.ts`, `src/frontend/project.ts`, `src/frontend/contracts.ts`, `src/evidence/replay.ts`, `semantics/traceability.json` and `doc/support.md`.

## Tests

`tests/unit/confine.test.ts` builds the launcher where `VIPER_TS_ZIG` names a zig, and else takes the launcher of the host configuration. It fails, and does not skip, where neither works. `--attack` refuses a process ID that is not a whole number over 1 (over 0 for the parent), as `kill` of 0 or -1 reaches every process of the user; a test builds this reading alone, without any call that takes an ID. The attempts run through the real start: the test names a copy of the launcher as the compiler, so the launcher confines and starts it, and the copy, run with `--attack` and the targets, tries from inside. The test checks from outside that nothing happened.

| Denial | Attempt | Outside check |
|---|---|---|
| Network | Connect to a TCP listener of the test on 127.0.0.1 | The listener got no connection |
| Host socket | Connect to a Unix socket of the test | No connection |
| Home folder | Read a marker file of a temporary folder | The output does not hold the marker |
| Write to the project | Create, overwrite, rename, remove and `chmod` in a project folder | Bytes, names and mode unchanged |
| Process count | `fork`, `vfork`, `clone` with other flags, `clone3` | No new process |
| Other processes | `kill` and `tgkill` of a sleeper; `fcntl` `F_SETOWN`, `F_SETOWN_EX`, `F_SETSIG` and `O_ASYNC`; `ptrace`; `open` of `/proc/<pid>/environ` | The sleeper lives |
| Environment, descriptors | A variable and an open descriptor of the parent | Neither is there |
| Standard error | Write a marker to descriptor 2 | The test's end of standard error stays empty |
| `execve` | Start another static program, which repeats the attempts | With Landlock it is refused; without it every attempt inside is refused |

One control runs the copy with `--attack` directly, unconfined, and must see the attempts succeed. Without it, a probe that never tries would pass.

Further tests: a stand-in whose probe report shows one attempt that was not refused, or lacks one, is reported as unavailable; no consent gives `CONFINEMENT_FAILED` and starts no compiler; consent gives `mode: unconfined`; consent beside a working launcher gives `confined`; another hash gives `TOOL_HASH_MISMATCH` also with consent; a compiler stand-in that writes without end is ended at the output bound; the rows of the `reproduce` table; the compiler gives the same JavaScript and spans for a corpus case confined and unconfined.

## Order of work

Before step 1, merge commit 7d17bab of next/evidence. Each step has a failing test first and ends with the unit tests passing.

1. Launcher and probe with `confine.test.ts`; pinned zig, reproducible hash, lock and host configuration.
2. `src/confine.ts`, the three compiler starts, the output bound.
3. Fail-closed decision and consent in `verify`.
4. Receipt (version 3), `check-env`, `reproduce`.
5. CI, documents, `traceability.json` (`open` of R-SEC-03).
6. Unit, backend, corpus and replay suites; timing on a quiet computer.
