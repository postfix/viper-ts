# Viper-TS M4: reviews

The reviews that `doc/viper-ts-m4-design.md` asks for under "The conditions of a v1 release". Each reviewer wrote none of the code.

## Soundness review

**Result: PASS, no findings.** The code reviewed is commit bf60a39. The reviewer looked for a way to a false `PROVED`.

| What was tried | Scope | Result |
|---|---|---|
| The emitted program against Node, on random functions | 7,680 functions with 12,583 loops and 19,872 calls, 34.4 million clause checks | 0 differences |
| False claims given to the real prover | 1,284 claims about 140 functions | 1,215 rejected, 69 without an answer, 0 proved |
| Whole runs of `verify` | 98 targets, 32 with a false claim | 20 `VIOLATION`, each confirmed in Node |
| Clause shapes that might fail the tool | 172 | 0 tool errors |
| Forged answers of the prover | 60 | never `PROVED` |
| Planted faults, to test the test programs themselves | 2 | both found |

**Not covered:**

*   Functions with `number` got less prover time than those with `bigint`.
*   Large functions were compared with Node but not proved.
*   Calls through imports were attacked separately: more than 3,000 accepted random projects. One finding, two projects with one output file, is fixed in ee58416.

**Changed after this review.** A loop now also gets the permission line of a record variable whose name an inner block hides. Before, a true contract of such a function ended `TOOL_ERROR`; no false contract was proved by it. A change outside `doc/` that a review asks for, or that follows one, is part of the content of the recorded runs.

**A later review**, of the commit that added those lines (c7ad951), found that the frame line of a local or copy was not inductive when an earlier record that the loop assigns can be the same object: a true contract ended `NOT_PROVED`, also for a record that no inner block hides. The line now compares such a variable with the record parameters and the writers only. No false claim was proved by the old line or the new one.

**Two more changes followed.** The replay test of the memory limit now gives the large input last (7d93a38): behind it, the other input had its turn only when the memory did not fill within 250 ms. The report schema now accepts commit names of 40 and of 64 hexadecimal digits (ea30064), because this repository uses SHA-256, and `tests/report.ts` fails when the report has a problem.

## Walk-through of the installation guide

At commit 086c693 an agent that wrote neither the code nor the guide followed `doc/toolchain.md`, `README.md` and `doc/support.md` with an empty home folder, on the computer that built Viper-TS. It built the tools and the runner JAR as the guide says, got the pinned hash, and ran the example with Podman, with and without a network. It had 12 findings, and all are fixed. The table groups the main ones.

| Finding | What was done |
|---|---|
| `verify` answered `MISSING_INVARIANT` with no message on standard output, though both documents promise the position of the loop | Each target in the printed output now has the diagnostics of its receipt entry |
| The runner build set `JAVA_HOME` only; sbt takes `java` from `PATH` | The command sets both, and the text says which version `java` must print |
| The project needs a `tsconfig.json` and its own TypeScript 7.1.2 | `README.md` and `doc/support.md` give the install command |
| No way to install Viper-TS as a command was described | `doc/toolchain.md`, "Build Viper-TS", describes `npm pack` and the installation |
| `check-env` answers `ready` also when replay is unavailable | `doc/support.md` says so and has a table of `replayReason` |
| The witness of a function with records was shown without its file | The whole witness file is shown |
| `sudo`, `git`, the paths in the host configuration and the output of a successful runner build | `doc/toolchain.md` says when `sudo` is needed, lists `git`, says that paths are written out, and says what counts in the build output |

CI now also runs the example of `doc/support.md` from the package of `npm pack`, without network, with Podman and with Docker (`.github/offline-example.sh`). `tests/unit/docs.test.ts` holds the other places that show the same text to it.

**Second walk,** at commit 6573bc4: the same agent ran every block of the corrected guide and the commands of `README.md` and `doc/support.md` as written, without `java`, `node` or `npm` on `PATH` before. The 12 corrections hold. One new error: `npm install` in a folder without a `package.json` installs into a parent folder that has one, and changes it. The commands now have `--prefix .`. `check-env` stood before the configuration existed, and now comes after it. Without a network, Docker ran only in CI.

## Review of the last changes

Another reviewer read the changes from c7ad951 to ac10bb2: the frame line of a local or copy, the printed diagnostics, the report and the offline script. The reasoning for the frame line is right, and nothing blocks. Three small findings, fixed after M4 because each changes tested content:

- When `verify` ends without a receipt, its own messages print the full path of the home folder instead of `~`.
- `offline-example.sh` without an engine name checks nothing and succeeds. CI always names both.
- The script does not work with a space in `PATH` or `HOME`.

## Security review

The review checked the sandbox, the worker, the table of modules, the names of callees and the checks of the receipt against section 9 of the spec. It had three findings of medium and three of low severity. All six are fixed, in 98f9730, 6b5f96e and 8276b53.

## Known limits

*   `while (true)` proves `ensures` `false`, because the claim holds only for a run that ends. The receipt lists the loop under the assumption `loops-may-not-end`.
*   A function with three records of three or four fields can be slow to prove, and then ends `INCONCLUSIVE`.
*   A loop that passes new objects through 8 variables runs out of time.
*   A loop that swaps objects, in a function with a record parameter whose fields `effects` does not list, ends `NOT_PROVED`. This is fixed on the next branch, not in M4.
*   `i++` and `+=` are refused. They are built on the next branch, not in M4.
