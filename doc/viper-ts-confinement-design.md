# Confinement of the TypeScript compiler (R-SEC-03)

**Status:** design, not built. Baseline: 400662a. Every number below was measured on 2026-12-25 on one host (Debian 13, kernel 7.1.13, x64) with a probe launcher that is not part of this repository.

## What is left to build

Replay already runs project code in a container. The TypeScript compiler runs on the host with the rights of the user. It is started in three places: `src/frontend/project.ts` (the project), `src/frontend/contracts.ts` (the clauses) and `src/evidence/replay.ts` (the compiled text). All three go behind one confinement.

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
2. Close every descriptor above 2 (`close_range`, or a loop where the kernel has none).
3. `prctl(PR_SET_NO_NEW_PRIVS)`, `prctl(PR_SET_PDEATHSIG, SIGKILL)`, `setrlimit(RLIMIT_DATA, 4 GiB)`.
4. Set a seccomp filter. Another architecture or an x32 call kills the process. Every system call that is not listed returns `EPERM`.
5. `execve` the compiler with an empty environment. Any failure of steps 2 to 4 ends the launcher with its own exit code before this step.

A seccomp filter needs no privilege, no user namespace and no service manager, only `no_new_privs` ([kernel documentation](https://docs.kernel.org/userspace-api/seccomp_filter.html)). It stays in force across `execve`.

The list can be this narrow because the compiler gets every file through callbacks over its standard streams (`src/frontend/snapshot.ts`), and because its binary is pinned. A trace of the unconfined compiler showed only these file accesses: two kernel settings files, which it does without, and `stat` calls.

| Allowed | Condition |
|---|---|
| `read`, `readv`, `pread64`, `preadv`, `preadv2` | Not on descriptor 1 or 2, so a terminal on standard error cannot be read |
| `write`, `writev`, `close`, `fcntl` | |
| `fstat`, `newfstatat`, `statx`, `readlinkat`, `getcwd` | Without `newfstatat` and `getcwd` the compiler panics at its start |
| `mmap`, `munmap`, `mprotect`, `mremap`, `madvise`, `mincore`, `brk` | |
| `futex`, `nanosleep`, `clock_nanosleep`, `clock_gettime`, `sched_yield`, `sched_getaffinity`, `setitimer`, `timer_create`, `timer_settime`, `timer_delete`, `restart_syscall` | |
| `epoll_create1`, `epoll_ctl`, `epoll_wait`, `epoll_pwait`, `eventfd2`, `pipe2` | |
| `rt_sigaction`, `rt_sigprocmask`, `rt_sigreturn`, `sigaltstack`, `gettid`, `getpid`, `arch_prctl`, `set_tid_address`, `set_robust_list`, `rseq`, `getrandom`, `exit`, `exit_group` | |
| `clone` | Only with `CLONE_THREAD`. `clone3` returns `ENOSYS`, so that the caller uses `clone` |
| `tgkill` | Only for the own process |
| `prlimit64` | Only to read |
| `prctl` | Only `PR_SET_VMA` |
| `execve` | See "What stays open" |

So `open`, `openat`, `socket`, `connect`, `fork`, `kill`, `ptrace`, `ioctl`, `io_uring_setup` and every call that changes the file system are refused.

Under the probe filter, all 358 folders of `corpus/cases` gave the same targets, spans, errors and compiled JavaScript as without it (one digest over all), and all tests of `project.test.ts` and `contracts.test.ts` passed. The only refused calls were the two settings files and `fanotify_init`.

### Rejected

| Mechanism | Reason |
|---|---|
| bubblewrap, `unshare` | Need unprivileged user namespaces, which Ubuntu 24.04 restricts by AppArmor by default. Not on every host. |
| `systemd-run --user` with sandbox properties | The file system settings need user namespaces in a user service, and systemd turns off some settings where the kernel lacks them ([systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)). Needs a user service manager, which containers and many WSL and CI set-ups lack. |
| Landlock | Needs Linux 5.13 and an enabled LSM. It controls no sockets except TCP from 6.7. With `openat` refused it adds nothing but a limit on `execve`. |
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
| Writes | Its standard output (the protocol) and standard error (the terminal or file of Viper-TS). The `writeFile` callback does nothing. No temporary or output folder exists for it. |
| Reaches | Viper-TS over those streams. No network, no socket, no other process. |
| Environment | Empty. |

### What stays open

* **File metadata.** A hostile compiler can learn whether a path exists and report it in a diagnostic, which ends up in the receipt.
* **`execve`.** A filter cannot read a path. Another program that is started this way keeps the filter: it can open no file, so a dynamically linked program does not start, and it has no network and no new process.
* **Threads.** Their number has no limit of its own. Their memory counts against the memory limit.
* **Standard error.** The compiler can write any bytes to the user's terminal, as today.

## Limits

| Limit | How |
|---|---|
| Processes | One: the filter refuses a new one. |
| Memory | The cgroup limit of 4 GiB as today (`src/cgroup.ts`), and `RLIMIT_DATA` 4 GiB where no cgroup exists. |
| Time | The analysis limit of the run, as today. `PR_SET_PDEATHSIG` ends the compiler when Viper-TS is killed. |
| Output | New: `watch()` counts the bytes on the client's `process.stdout` and ends the compiler above 1 GiB with `COMPILER_FAILED`. The client library sets no bound. |

## Observed confinement and hosts that cannot confine

A flag that was passed shows nothing. Before the first compiler start, each `verify`, `reproduce` and `check-env` runs `viper-confine --probe`: it sets the same filter by the same code, then tries to open a TCP and a Unix socket, read a file, create a file, start a process, signal its parent, make a folder and change a mode. It prints one JSON object. Confinement holds only when the launcher exits 0 and every attempt was refused.

| Case | Result |
|---|---|
| Wrong hash of `viper-confine` | `TOOL_HASH_MISMATCH`, also with the consent below |
| `confinePath` not configured, file missing, filter refused by the kernel, or an attempt succeeded | Confinement is unavailable |
| Unavailable, no consent | The run ends `TOOL_ERROR` / `CONFINEMENT_FAILED` with scope `run`, before the compiler starts |
| Unavailable, consent | The compiler runs as today, and the run records it |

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

**`check-env`.** `confinement.mode`, `engine`, `version` and `imageDigest` keep their meaning (replay). `confinement.compiler` becomes `confined`, `unconfined` (consent in use) or `unavailable`. `tools` gets the entry `confine`. `ready` is `false`, exit code 3, when the compiler is `unavailable`.

## `reproduce`

The repeat confines under the rule of the computer that repeats. The sender's consent is never taken over. A repeat cannot show how the sender's compiler ran: `mode` in a received bundle is the sender's statement.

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

* Source `confine/confine.c`, built with one `zig` release: `zig cc -target x86_64-linux-musl -static -O2 -s -o viper-confine confine/confine.c`. Two builds from two folders gave the same bytes with the local development build of zig; repeat this with the pinned release before its hash goes into the lock file.
* `toolchain.lock.json`: `tools.confine` with `version` and `sha256`. Host configuration: `confinePath`, optional, outside the project like the other tools.
* Like the runner JAR it is not published: users build it, and CI builds it. A binary is not committed, because nobody could review it.

## Files

| File | Change |
|---|---|
| `confine/confine.c` | New: launcher and probe |
| `src/confine.ts` | New: probe, decision (`confined`, `unconfined` or failure), path and environment for the client |
| `src/frontend/project.ts`, `src/frontend/contracts.ts`, `src/evidence/replay.ts`, `src/analysis.ts` | Take the decision as a required argument, so that no caller confines by default or forgets to; output bound |
| `src/toolchain.ts`, `toolchain.lock.json`, `schemas/toolchain.schema.json`, `schemas/host-config.schema.json`, `schemas/command-output.schema.json` | Tool, settings, `check-env` |
| `src/verify.ts`, `src/reproduce.ts`, `src/evidence/receipt.ts`, `schemas/receipt.schema.json` | Decision, report, comparison |
| `.github/workflows/ci.yml` | Build the launcher, install the pinned zig by hash |
| `doc/toolchain.md`, `doc/support.md`, `doc/viper-ts-design.md`, `README.md`, `semantics/traceability.json` | Text |

A host that verifies today needs one new setting after this change: `confinePath`, or the consent.

**Meeting points with the parallel work.** With next/evidence: `src/evidence/receipt.ts`, `schemas/receipt.schema.json`, `src/reproduce.ts`, `src/analysis.ts`, `src/verify.ts`, and the tests `receipt.test.ts` and `reproduce.test.ts`. With next/strings: `src/analysis.ts`, `src/frontend/project.ts`, `src/frontend/contracts.ts`, `src/evidence/replay.ts`, `semantics/traceability.json` and `doc/support.md`.

## Tests

`tests/unit/confine.test.ts` builds the launcher, or takes the one in the host configuration. It fails, and does not skip, where neither works. Each denial is tried from inside: the probe takes the targets as arguments, and the test checks from outside that nothing happened.

| Denial | Test | Outside check |
|---|---|---|
| Network | Connect to a TCP listener of the test on 127.0.0.1 | The listener got no connection |
| Host socket | Connect to a Unix socket of the test | No connection |
| Home folder | Read a marker file under a temporary `HOME` | The output does not hold the marker |
| Write to the project | Create, overwrite, rename, remove and `chmod` in a project folder | Bytes, names and mode unchanged |
| Process count | `fork`, `vfork`, `clone` without `CLONE_THREAD`, `clone3` | No new process; a thread can be made |
| Other processes | `kill` and `tgkill` of a sleeper, `ptrace`, `open` of `/proc/<pid>/environ` | The sleeper lives |
| Environment, descriptors | A host variable and an open descriptor of the parent | Neither is there |

One control runs the same attempts with `--probe-off`, which sets no filter, and must see each succeed. Without it, a probe that never tries would pass. Verify that the launcher refuses `--probe-off` together with a compiler start.

Further tests: a wrong launcher that allows `openat`, built from a changed copy, is reported as unavailable; no consent gives `CONFINEMENT_FAILED` and starts no compiler; consent gives `mode: unconfined`; consent beside a working launcher gives `confined`; another hash gives `TOOL_HASH_MISMATCH` also with consent; a compiler stand-in that writes without end is ended at the output bound; the rows of the `reproduce` table; the compiler gives the same JavaScript and spans for a corpus case confined and unconfined.

## Order of work

Before step 1, merge commit 7d17bab of next/evidence. Each step has a failing test first and ends with the unit tests passing.

1. Launcher and probe with `confine.test.ts`; pinned zig, reproducible hash, lock and host configuration.
2. `src/confine.ts`, the three compiler starts, the output bound.
3. Fail-closed decision and consent in `verify`.
4. Receipt (version 3), `check-env`, `reproduce`.
5. CI, documents, `traceability.json` (`open` of R-SEC-03).
6. Unit, backend, corpus and replay suites; timing on a quiet computer.
