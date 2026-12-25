# Viper-TS M4: report on the v1 release conditions

This report has one section for each row of "The conditions of a v1 release" in [viper-ts-m4-design.md](viper-ts-m4-design.md). **There is no release:** no tag, no published package and no published runner JAR.

## Summary

| Condition | State |
|---|---|
| 1. Environment | Shown, except GitHub's run of the final commit |
| 1. Profile and offline instructions | Not fully shown |
| 2. Semantic fidelity | Shown |
| 3. Proof validity | Shown |
| 4. Domain, permissions and coverage | Shown |
| 5. Evidence | Waits for the report and its repetition |
| 6. Security | Shown, with the limits under it |
| 7. Usability | Not fully shown |

## Recorded runs

**Campaign** at commit 211b6ab, 2026-12-25, with the pinned tools:

| Command | Result |
|---|---|
| `npm run test:unit` | 1886 of 1886 passed |
| `npm run test:backend` | 239 of 239 passed |
| `npm run test:corpus` | 375 of 375 passed |
| `npm run test:replay` | 120 of 121 passed, 1 skipped: it needs a real Docker |

With these runs all 46 rules pass. Commit bb693b8 records this and opens the gates of the six capabilities; it changes only `semantics/qualification.json`. An earlier campaign at 7d93a38 also passed. The first campaign failed in one test of the memory limit that depended on time, which 7d93a38 corrected.

**GitHub** at commit ac10bb2, 2026-12-25, run 51771835632: the job "Build the runner and run the proof tests" passed in 50 minutes. It ran the backend, corpus and replay tests, the replay tests with Podman and with a real Docker, and the example of `doc/support.md` from the package in a network namespace with both engines. The job "Build and unit tests" failed only on the hash of the recorded runs, as expected for a commit before the campaign.

**GITHUB:** the run of the final commit is still to come.

**Report** at commit bb693b8: `node tests/report.ts`, then `node tests/report.ts --check`.

**REPORT:** result and date are still to come.

**Repetition** of the report: the same commands, by a second agent, in another clone without a network.

**REPETITION:** result and date are still to come.

At the earlier commit 086c693, the report and its repetition both had 341 of 341 cases as expected, with equal content except the hashes of the receipts. That repetition ran in `podman unshare unshare --net`, with a wrapper that restores three Podman variables, on the same computer and with the same tools.

## 1. Environment

*Pins, real probes, no weaker or mocked verifier.*

- **Commands:** `npm run test:unit` (`toolchain.test.ts` refuses each tool with another hash) and `npm run test:backend` (`number-prelude.test.ts` and `rules.test.ts` probe the solver's numbers).
- **Commit, date, result:** the campaign and GitHub's run at ac10bb2 passed; see "Recorded runs". The run of the final commit is still to come; see "Recorded runs".

## 1. Compiler and runtime profile, offline instructions

- **Profile:** `doc/support.md` names it: Linux x64, the tools of `toolchain.lock.json`.
- **Walk-through:** at commit 086c693, 2026-12-25, an agent that wrote neither the code nor the guide followed `doc/toolchain.md` with an empty home folder. It built the tools and the runner JAR as the guide says, got the pinned hash, and ran `check-env`, `verify` and `reproduce` with Podman, with and without a network. It had 12 findings. All are fixed; see [m4-review.md](m4-review.md).
- **Commands without a network:** `.github/offline-example.sh <work folder> podman docker`, in CI, passed at ac10bb2.

**Not shown:**

- The corrected guide was not followed again from the start. Only the CI step and single commands ran after the corrections.
- Without a network, Docker ran only in CI.
- Agents did the walk-through and its offline run, not persons, and on the computer that built Viper-TS.

## 2. Semantic fidelity

- **Command:** `npm run test:unit`, `qualification.test.ts`: each of the 46 rules has its section of ECMAScript, a true and a false case, a comparison with Node, a wrong translation that is caught and a refused neighbour.
- **Commit, date, result:** 46 of 46 rules at bb693b8, 2026-12-25.
- **Soundness review:** passed on bf60a39. A follow-up review of c7ad951 found lost proofs, not false ones; 785cd59 fixes them in the form that the reviewer gave, and the reviewer's scripts were run again. No false `PROVED` was found. See [m4-review.md](m4-review.md).
- **Not reviewed:** 5a7c1fc, made after both reviews, adds the diagnostics of each target to the printed output of `verify`. It changes no status.

## 3. Proof validity

- **Command:** `npm run test:corpus`.
- **Commit, date, result:** 375 of 375 tests at 211b6ab, 2026-12-25. They include the 341 cases of the corpus: each `true` case is `PROVED` with the real backend, each `false` case is a `VIOLATION` with a witness that ran in the container, and no `false`, `open` or `rejected` case is `PROVED`, except the two whose `allowed` permits it: `open-number-commutative` and `open-short-time-limit`.

## 4. Domain, permissions and coverage

- **Commands:** `npm run test:corpus` (`validateReceipt` on the receipt of each case) and `npm run test:unit` (`receipt.test.ts`, `decision.test.ts`, `snapshot.test.ts`: lost obligations and changed inputs).
- **Commit, date, result:** passed at 211b6ab, 2026-12-25.

## 5. Evidence

- **Frozen corpus:** 341 cases, `corpus/frozen.json`, since c92c225.
- **Traceability:** `semantics/traceability.json` has the 26 requirements of the spec; `traceability.test.ts` passed at 211b6ab.
- **Report and repetition:** still to come; see "Recorded runs". The bundles of the first run stay on the author's computer; the report names them by their hashes.

Six requirements are not built in full. Their `open` texts in `semantics/traceability.json`:

| Requirement | Not built |
|---|---|
| R-SEM-03 | `===` on strings and on tagged values. These types are refused. |
| R-SEM-05 | Origin metadata on every emitted statement. Only the obligations of the proof are mapped, and the program has no node IDs. |
| R-HEAP-01 | A record of the chosen permission policy, conditional full permissions for one proof of every alias case. The receipt lists the effects and no policy; only the design states it. |
| R-VIP-02 | Node IDs; obligations for contract checks and for completeness of the closure. |
| R-EVD-01 | The resolved contract and the invocation manifest in the bundle. A redacted report: Viper-TS makes none, so nothing labels one as not independently reproducible. |
| R-SEC-03 | Confinement of the compiler, which runs on the host without it and without a separate consent of the user; a report of the confinement in the receipt. |

## 6. Security

- **Commands:** `npm run test:unit` (`json`, `contracts`, `snapshot`, `bundle`, `cli`) and `npm run test:replay` (`container.test.ts`, `reproduce.test.ts`).
- **Commit, date, result:** passed at 211b6ab, 2026-12-25; Docker's replay tests passed in GitHub's run at ac10bb2.
- **Security review:** three findings of medium and three of low severity, all fixed (98f9730, 6b5f96e, 8276b53).
- **Limits that stay:** the compiler runs on the host without confinement (R-SEC-03). The other known limits are in [m4-review.md](m4-review.md).

## 7. Usability

- **Run from the package:** the commands of the example of `doc/support.md`, with `check-env` and `reproduce`, from the package of `npm pack` installed outside the checkout. CI passed at ac10bb2 with Podman and Docker (`.github/offline-example.sh`).
- **Run on their own, 2026-12-25:** the two `node -e` commands of `doc/support.md` printed `3fb999999999999a` and `7`.
- **Support and claims:** `doc/support.md` has the table of what is supported. Neither it nor `README.md` claims all of TypeScript or termination. `cli.test.ts` tells the seven statuses apart and passed in the campaign. Plumb is not needed.

**Not shown:** not every command of `README.md` and `doc/support.md` was run as written against the package.

- `README.md` writes its three commands as `node "$VIPER_TS/dist/cli.js" …`, and `verify` with `--timeout-ms 60000`. CI runs the installed `viper-ts` without that option.
- The `npm pack` and `npm install` lines of `doc/toolchain.md`, to which `README.md` refers, were not run as written. CI packs and installs with other folder arguments.
