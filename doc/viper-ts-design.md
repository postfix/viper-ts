# Viper-TS

*   **Author:** Janis Vizulis
*   **Status:** Draft
*   **Date:** 2026-12-22
*   **Baseline:** [README.md](../README.md). Where it conflicts with [doc/SPEC-DRAFT.md](SPEC-DRAFT.md), the README applies (author decision, 2026-12-22). The spec applies to everything the README does not decide. Section and rule numbers (for example §4.2, R-SRC-02) refer to the spec.

--------------------------------------------------------------------------------

## Overview

Viper-TS is a command-line tool that tries to prove that a TypeScript function meets a written contract. The user keeps the TypeScript source unchanged and writes the contract in a separate `contracts.json` file. Viper-TS translates the function and the contract into Viper, a language made for verification. The existing tools Silicon and Z3 then check the translated program.

A run writes a JSON receipt, unless its command line is wrong, it is interrupted or it cannot write the bundle. The receipt states what was proved, for which inputs, under which assumptions and with which tool versions. If the tool cannot support a language construct or finish a proof, the receipt says so and the run does not count as a proof.

The tool runs offline and on its own. It needs no hosted service and no LLM. M0 to M4 are implemented: `check-env`, `verify` and `reproduce`, for functions on `boolean`, `bigint` and `number` values and on records of them, with loops that have written invariants and calls between verified functions. Of M5, strings and tagged values are in the code, and so are `Math`, module constants and result types that are not written ([M5 rest design](viper-ts-m5-rest-design.md)); function values, bitwise operators, shifts, remainder, bigint powers and the `Number` and `Object` built-ins are also in the code. Of M6, arrays of plain values are being built ([M6 design](viper-ts-m6-design.md)). The merged content has no current qualification run. The capabilities `scalar.bool`, `scalar.bigint`, `scalar.number`, `scalar.string`, `scalar.tagged`, `heap.record`, `control.loop`, `call.closed`, `function.inferred-result`, `scalar.math`, `module.constant`, `function.value`, `scalar.number-bits`, `scalar.number-shift`, `scalar.bigint-bits`, `scalar.number-remainder`, `scalar.bigint-power`, `scalar.builtins`, `heap.array` and `contract.quantifier` are closed in this version. There is no release and no published runner JAR.

## The Problem

TypeScript developers have two common ways to check that a function is right, and both leave a gap:

*   **Type checking** finds many mistakes, but a type cannot state most functional rules. The type `(x: bigint) => bigint` does not say that the result is never negative. Types are also not checked at run time.
*   **Testing**, including property-based testing, runs a function on selected inputs. It can find a failing input. For most functions it cannot show that no failing input exists.

Two kinds of mistake are easy to miss with both methods:

*   **Shared objects.** A function that takes two records can behave differently when a caller passes the same record twice. Both calls have the same types.
*   **Number behavior.** JavaScript numbers round, overflow to infinity, and include `NaN` and negative zero. Reasoning about them as ordinary real numbers gives wrong answers.

Viper already provides a way to reason about shared, changeable memory, and Silicon and Z3 already do the proof search. The missing part is a translator from TypeScript that keeps JavaScript's actual behavior. Viper-TS is that translator, plus the evidence needed to check its results.

The main risk is in the translator. If it represents JavaScript incorrectly, the tool can report a proof for a function that is wrong. A false proof is worse than no proof, because a user may stop looking for the bug. Rejecting code is therefore the required behavior whenever the translation rule for a construct has not been tested and approved.

## Goals

1.  **Prove contracts for all admitted inputs.** For a supported function, show that whenever it starts in a state allowed by its preconditions and returns normally, its result and its changes to memory satisfy the contract. Success: every case with expected status `PROVED` in the test corpus is accepted by the real Silicon and Z3 tools.
2.  **Report no false proofs on the corpus.** Success: no case with a known false contract or an unsupported construct returns `PROVED`. This is evidence about the tested cases. It does not prove the translator itself.
3.  **Follow JavaScript behavior.** Success: every enabled translation rule names its ECMAScript rule and passes comparison tests against Node, including `NaN`, negative zero, rounding, evaluation order and shared objects.
4.  **Separate a real bug from an incomplete proof.** Success: `VIOLATION` appears only after the original function was run on a concrete input and broke the contract. A failed proof without such a run is `NOT_PROVED` or `INCONCLUSIVE`.
5.  **Make results repeatable.** Success: `viper-ts reproduce` regenerates the Viper program from a saved bundle, runs Silicon again and reaches the same decisions, with the same source, contract and tool versions.
6.  **Ship a first release with a stated scope.** The first release (v1) covers milestones M1–M4: booleans and `bigint`, `number`, records with fixed fields, and loops with calls between verified functions. Success: at least 80 source-based corpus cases, with the category minimums in §11, and all v1 release conditions in §12. `doc/m4-report.md` has the evidence that M4 gives for these conditions, and says which are not fully shown. The tag and the publishing are a separate decision.
7.  **Use one TypeScript compiler.** One exact, qualified TypeScript 7.1 release does both the analysis and the JavaScript output. Syntax, types, symbols and module resolution all come from its native API. Success: the tool contains no TypeScript 6 fallback and no TypeScript parser of its own, and a project with any other compiler version gets status `UNSUPPORTED` with reason code `UNSUPPORTED_COMPILER_VERSION`. The tool never silently replaces the project's compiler with its own.
8.  **Reuse small parts of Gobra where they fit.** The adapted parts are the Silicon runner and the signed integer helper. The [audit](gobra-audit.md) rejects Gobra's error dispatch. Success: each adapted part names its source commit, carries the required license notice and passes Viper-TS's own tests.

## Non-Goals

*   **Proving that a function ends.** An accepted proof covers normal returns only. A function that loops forever can satisfy it.
*   **Supporting all of TypeScript.** `any`, type assertions that change the effective type, classes beyond simple fixed shapes, closures over changeable state, recursion, exceptions, `async` code and I/O are rejected. §2.1 has the full list.
*   **Supporting several TypeScript versions in v1.** Correct proofs take priority over wider use (author decision, 2026-12-22). A new compiler version is added only after the full test corpus passes with it.
*   **Projects that need files outside their own folder.** The project root is the folder of the given `tsconfig.json`. A base `tsconfig.json`, source file or linked package outside it is not read, except for `node_modules` folders and `package.json` files in parent folders, and except for the folders that the host approved as `externalRoots` (R-SEC-02; see "Host configuration"). The result names the missing path. A project for which the compiler asks for such a path is refused as a whole with `INVALID_PROJECT`, or with `TYPE_ERROR` when it does not compile without the path. It is refused also when it compiles without an error: the compiler is told that the path is missing and can silently take another file, with other types, other options or another module format than in the user's own build. This also holds for the listing of a folder outside, and for a `package.json` or `tsconfig.json` that is a link to a file that Viper-TS does not read. A path that exists but is neither a file nor a folder, and a listed name that is not valid UTF-8, count as such paths too when the compiler needs them. A listed link to a file outside whose name has no source or configuration extension, such as `README.md`, does not: it is left out of the listing, and it counts only when the compiler asks for it by name. The questions that Viper-TS itself asks about a target do not count either; they give a result for that target only. One of them does count: the search for the nearest `package.json` of a target in `node_modules`, where a refused file looks missing and the search goes on. A folder that the user may not read does not count: the user's own build cannot read it either. A file of the project that exists but cannot be read ends the run with `INVALID_PROJECT`, because it would be missing from the program without a diagnostic. An ordinary npm or pnpm project has no such path. The check is made after the last use of the compiler, so that no target is `PROVED` before it.
*   **Strings, tagged unions and arrays in v1.** They are milestones M5 and M6 and stay unsupported until each passes its own tests.
*   **Protecting against untyped callers.** A TypeScript type does not stop JavaScript code from passing another value. The receipt records input types as assumptions about the caller.
*   **Building a solver, or changing Viper, Silicon or Z3.** Viper-TS uses them unmodified.
*   **Forking Gobra, or translating TypeScript to Go.** Gobra's float, string, struct and slice rules describe Go and are not used unchanged.
*   **Replacing tests.** Tests still find concrete failures and cover code outside the supported subset.
*   **Requiring Plumb or any other host tool.** Plumb can call the command line and read receipts, but Viper-TS does not depend on it.
*   **A server, plugin system or result cache in v1.**

## Open Questions

*   **Does the TypeScript 7.1 API cover real projects?** Answered in M0: yes, for version 7.1.2. `tests/backend/typescript-api.test.ts` covers symbols, types, packages, path mappings, project references, a byte order mark, Windows line endings and the JavaScript output. Two results changed this design: options that are not written are not reported, and errors in a referenced project appear only when that project is opened. The [release announcement](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/) does not say whether the API is stable, so a new compiler version must pass this test first.
*   **Do the Gobra candidates pass our tests?** Answered in M0: [doc/gobra-audit.md](gobra-audit.md) records for a pinned Gobra commit what is reused and what is rejected, and which tests cover the reused parts. The error dispatch is rejected. The shared-array code was read and is not decided; M6 needs its own design.
*   **Do the pinned tool versions pass all M0 checks together?** The versions are listed under "Fixed choices", with the rule for replacing one that does not work. The early trials used a prebuilt JAR that contains the same Silicon commit. CI and `doc/toolchain.md` now build Silicon from the pinned source. M2 built the `number` mapping: its rules are compared with Node in `number-prelude.test.ts` and `number-values.test.ts`. The gate `scalar.number` decides whether `number` is enabled, see "Capability gates and qualification".
*   **Are the notices for adapted Gobra code complete?** The repository uses the MIT license, and adapted files keep MPL-2.0. The owner reviews the notices before the first public release. Also open before that release: the npm package carries `viper-confine`, which links musl and zig's compiler runtime statically (both MIT). Their texts lie beside it in the package, and `NOTICE` does not name it; the owner decides whether it must.

## Critical User Journeys (CUJs)

### CUJ 1: Prove a function

*   **Given**: `src/abs.ts` exports `abs(x: bigint): bigint`, which returns `x < 0n ? -x : x`. `contracts.json` requires `result >= 0n` and `result === x || result === -x`. The project has `typescript` 7.1.2 installed, and its options meet the rules under "Compiler options and errors". `viper-ts check-env --json` reports a tested set of tools.
*   **When**: The user runs `viper-ts verify --project ./tsconfig.json --contracts ./contracts.json --out ./verification/run --timeout-ms 60000`.
*   **Then**: The command exits with code 0. The receipt for `abs` has status `PROVED` and lists each checked obligation, the input assumptions and the tool versions.

### CUJ 2: Find a shared-object bug

*   **Given**: `update(a, b)` adds one to `a.value` and returns `b.value`. Its contract declares a write to `a.value` and a read of `b.value`, and claims `result === old(b.value)`.
*   **When**: The user runs `viper-ts verify` with that contract.
*   **Then**: The contract is not proved, because it is false when `a` and `b` are the same object. The command exits with code 1. If the tool finds and runs a concrete failing input, the status is `VIOLATION` and the bundle contains that input. Otherwise the status is `NOT_PROVED`.

### CUJ 3: Reject unsupported code

*   **Given**: A contract targets a function that contains `await`.
*   **When**: The user runs `viper-ts verify`.
*   **Then**: The status is `UNSUPPORTED`, the receipt gives the source location of the construct, and the command exits with code 2. No proof is reported.

### CUJ 4: Check someone else's result

*   **Given**: A reviewer has a complete proof bundle and the same tool versions.
*   **When**: The reviewer runs `viper-ts reproduce --bundle ./verification/run`.
*   **Then**: The tool regenerates the Viper program, confirms that it matches the bundle, runs Silicon again and reports whether the decisions match. A changed input or a missing tool version cannot produce a match.

## Technical Plan (Architecture)

### Decisions

| Topic | Decision | Source |
|---|---|---|
| Compiler | One exact, qualified TypeScript 7.1 release for analysis and JavaScript output. Other versions are rejected. | Author, 2026-12-22 |
| Proof tools | Unmodified Silicon and Z3, started by a small JVM runner adapted from Gobra. | README |
| Shared objects | Conditional permissions, checked with Silicon option `--exhaleMode=1`. Quantified permissions wait until M6. | Author, 2026-12-22 |
| Series of `if` statements | Silicon option `--moreJoins=2` for every run. See "Branch joining". | Author, 2026-12-22 |
| Running project code | A container with a pinned image, started by Viper-TS. | Author, 2026-12-22 |
| Contracts | A separate `contracts.json`; the source is not edited. | README, §4.2 |

These decisions replace the following parts of the spec:

| Spec text | Replacement |
|---|---|
| R-SRC-02 and §13: TypeScript 6 as a possible parser | No fallback. Status `UNSUPPORTED`, reason `UNSUPPORTED_COMPILER_VERSION`. |
| §3: JVM adapter only if the Silicon command line is not enough | The JVM runner is always used. |
| R-HEAP-01: conditional permissions or separate proofs for each alias case; §12, M3: all alias cases enumerated | Conditional permissions only. One proof covers every alias case. |
| §1: the caller controls the sandbox | Viper-TS starts the container. The caller still controls scheduling and time limits. |
| R-SEM-02: division rule based on operand signs | The Gobra-derived rule under "Values" below, if it passes the tests. |

Nothing else in the spec is replaced. Where the code still does less than the spec, the spec is right and the code will follow. These parts are not built as the spec says yet:

| Spec text | The code today |
|---|---|
| §5: separate capability IDs for token, operand representation, typing and effect combinations | Each rule ID is one token or operation with one operand representation, see `rules.json` under "Lowering". The capabilities are eight of §2, `scalar.bool`, `scalar.bigint`, `scalar.number`, `scalar.string`, `scalar.tagged`, `heap.record`, `control.loop` and `call.closed`, and three that the [M5 rest design](viper-ts-m5-rest-design.md) adds, `function.inferred-result`, `scalar.math` and `module.constant`, two for the bit operators on `number`, `scalar.number-bits` and `scalar.number-shift`, one for those on `bigint`, `scalar.bigint-bits`, one for `%` on `number`, `scalar.number-remainder`, and one for `**` on `bigint`, `scalar.bigint-power`. |
| §8: `UNSUPPORTED` lists exact diagnostic spans | A refused option and a closed capability have one. A refused option has it only when the search finds the place for certain: in the configuration file, or in a base that `extends` reaches by relative or absolute paths. `span` is `null` when a referenced project, the kind of the target's file or a `package.json` refuses a target, and for the compiler's version and the platform. It is also `null` for a refused option when the search reaches an `extends` entry that is a package name, has a backslash or is not a string, when a file that it reads is not one JSON object (such as an array at its root, or JSON text with a `.ts` name, which the search parses as TypeScript) or writes `compilerOptions` or `extends` twice, when the value at the place is not the refused one, and when the search fails, such as on a number on which the compiler crashes. The message states the cause. |
| §8: `INCONCLUSIVE` when the solver answers "unknown" | Only for the reasons with which Z3 says that it stopped looking, `(incomplete (theory arithmetic))` and `canceled`: `INCONCLUSIVE` / `SOLVER_UNKNOWN`. Every other reason gives `NOT_PROVED`, as plainly false claims get it too ("How a status is chosen"). |
| §11: at least 5 independently sourced real-world functions in the pilot corpus | 15 functions of 8 projects, in nine cases: 8 are accepted and proved, and 7 are refused. None of the accepted ones has a loop or a call. `corpus/real-world.md` has the search. |

### Components and data flow

```text
 TypeScript source + tsconfig + contracts.json
                     |
        1. Snapshot and compiler check -----> UNSUPPORTED / INPUT_ERROR
                     |
        2. Frontend (TypeScript 7.1 API)
           symbols, types, contracts,
           supported-subset check ----------> UNSUPPORTED / INPUT_ERROR
                     |
        3. Lowering to a small typed form
                     |
        4. Viper program + obligation map
                     |
        5. Search for a valid input,
           then the main proof:
           JVM runner -> Silicon -> Z3 -----> INPUT_ERROR / TOOL_ERROR /
                     |                        INCONCLUSIVE
                     |
        6. Decision <-----> 7. Replay in a container (Node)
                     |
        8. Receipt and proof bundle
```

Everything except step 7 runs on the host with approved tools. The project's code runs only in step 7. Two components are not written in TypeScript: the runner (Scala) and the small replay harness (JavaScript).

1.  **Snapshot and compiler check.** Reads each file once, when the compiler first asks for it, and records its SHA-256 hash. Every later read gets the same saved bytes. It finds the compiler that the project resolves to and compares its version and content hash with the qualified release. Only an exact match continues. Viper-TS then runs its own approved copy, which has the same bytes, so it never executes a compiler from the project directory.
2.  **Frontend.** Loads the snapshot through the 7.1 API's filesystem support and gets syntax trees, symbols and types. It finds each target function and every function that it calls, reads the contract expressions, and rejects any construct without an enabled rule. Contract text is parsed as a restricted TypeScript expression and is never executed.
3.  **Lowering.** Turns the function into a small typed form, and each operation of the body into one assignment to a typed temporary (see "Lowering and Viper output"). Contract clauses stay expressions. Each part keeps its source location. Names that Viper reserves, such as `result`, are renamed.
4.  **Viper program and obligation map.** Writes a readable `.vpr` file for each target and a list of everything that must be proved. Each list entry links a place in the `.vpr` file to a source location or contract clause. Rules come only from a versioned rule library. Contracts cannot add raw Viper code or assumptions.
5.  **Valid input, then main proof.** Looks for an input that satisfies the preconditions, so that a contract nobody can use is not reported as proved. If no candidate fits, Silicon checks whether the preconditions are impossible. Then the JVM runner reads the `.vpr` file, calls Silicon and writes a JSON result.
6.  **Decision.** Combines the known input, the runner result, the obligation list and the replay result into one status.
7.  **Replay.** Runs the original compiled function on a concrete input in a container.
8.  **Receipt and bundle.** Writes all files to a staging directory and moves it into place only when complete. An interrupted run leaves no receipt that looks finished.

### Compiler versions

`toolchain.lock.json` pins one qualified compiler release, because v1 has one. To qualify another release:

1.  Run `tests/backend/typescript-api.test.ts`.
2.  Run the full test corpus with the new release, with no changed expected results.
3.  Put its version and content hash into the lock file in a new Viper-TS release. To hold several releases at once, the lock file format must change first.

A project cannot add an entry through its own files.

### Values

*   **`boolean`** becomes Viper `Bool`. The right side of `&&` and `||` is evaluated only when JavaScript would evaluate it.
*   **`bigint`** becomes Viper `Int`, which has no size limit. Node throws an error for a `bigint` above its own very large limit; the receipt lists this as an assumption. JavaScript rounds `bigint` division toward zero. The candidate rule from Gobra is `0 <= l ? l \ r : -((-l) \ r)`, with proof that `r` is not zero. Its remainder rule is `(0 <= l || l % r == 0) ? l % r : l % r - (0 <= r ? r : -r)`, with the same proof about `r`. Tests must cover all four sign combinations and exact division before either rule is enabled.
*   **`number`** becomes a 64-bit floating-point value in Z3, as `doc/viper-ts-m2-design.md` describes. `===` uses floating-point equality, so `NaN` is not equal to itself and `0` equals `-0`. If the pinned tools do not support this mapping, `number` stays disabled.

### Records and shared objects

The rules for records are in `doc/viper-ts-m3-design.md`. In short: a record becomes a Viper reference, and each property becomes a Viper field. Two parameters may refer to the same object. For `update(a, b)`, which writes `a.value` and reads `b.value`, the permissions are:

```viper
requires a != null && b != null
requires acc(a.value)
requires b != a ==> acc(b.value)

ensures acc(a.value)
ensures b != a ==> acc(b.value)
```

When `a` and `b` are the same object, the method holds one permission. When they differ, it holds two. Both cases are part of the same proof.

Rules:

1.  **Identify a location by object and property name.** For parameters that use the same property, each parameter's permission is conditional on it differing from every earlier parameter. For a third parameter `p2`, the condition is `(p2 != p0 && p2 != p1) ==> acc(p2.value)`.
2.  **Use a fixed order.** Parameters appear in declaration order and properties in alphabetical order, so the same input always gives the same program.
3.  **Use exclusive permissions for all fields, including read-only fields.** Viper alone will therefore not stop a write to a field declared `read`. Rules 4 and 5 do that.
4.  **Check every write.** Before a write to `x.f`, prove that `x` is an object created inside the function or is the same object as a root with a declared write to `f`. Before a read, the same for any declared effect on `f`. A write through a `read` parameter is allowed only when it refers to a declared write location.
5.  **Check that other fields did not change.** For each declared `read` location, prove that its final value equals its initial value unless it is also a declared write location. This check compares exact stored values, not JavaScript `===`, because `NaN === NaN` is false.
6.  **Never assume that two parameters differ.** Only a user precondition or a proved fact can establish it. A user precondition appears in the receipt.
7.  **Never weaken a check after a timeout.** The status is `INCONCLUSIVE`.
8.  **Always use `--exhaleMode=1`.** The option is part of the pinned Silicon configuration and is recorded in the receipt of each target that has a main proof, in its `backend` part. The tool never switches the encoding or the solver mode on its own. With Silicon's default mode, true contracts with three or more parameters that use the same property are rejected.

**Cost.** The M3 design has the alias benchmark for two to seven parameters and the sizes that ran out of time. `--conditionalizePermissions` did not help enough and is not used.

### Loops and calls

*   Each loop needs a written invariant. The tool proves that it holds at the start and after each iteration. A missing invariant is reported and is never replaced by checking a fixed number of iterations.
*   A caller may rely on a function's contract only when that function is verified in the same run. Recursion and calls to unverified code are rejected.

The rules for loops and calls are in `doc/viper-ts-m4-design.md` ("the M4 design").

### JVM runner

The runner follows the pattern of Gobra's `backend/Silicon.scala`: create Silicon, initialize it, verify the program and stop it. It differs in these ways:

*   It reads a `.vpr` file. The Silicon interface that Gobra uses accepts only an already parsed program, so the runner first calls Silver's `ViperAstProvider`, with plugins turned off, and then runs Silicon's `SiliconFrontend` with Silver's `ViperFrontendAPI`. This is what `SiliconFrontendAPI` does, but with a logger that writes nothing. Any `ParseError`, `TypecheckerError` or `ConsistencyError` from the first step gives `input_error`.
*   It reports the names of the methods and functions it checked. Only members with a body are listed. Silicon also reports success for a method or function without a body, although it only assumes its postcondition, and for predicates. A `Reporter` of its own collects them from Silver's `EntitySuccessMessage` and `EntityFailureMessage`. The decision step compares them with the expected list.
*   It returns each error with its type, reason and position in the `.vpr` file.
*   It does not rely on Silicon's exit code. In a trial, a syntax error and a failed proof both returned 1.
*   It classifies failures by error type; the first matching rule applies. Silicon also returns its own crashes and consistency errors as failures.
    *   There are no errors, or one is not a Silver `VerificationError`, a `TimeoutOccurred` or an out-of-memory error: `internal_error`. Gobra's version returns an empty list when the Z3 Java library is missing.
    *   An out-of-memory error is present: `out_of_memory`. This is a `prover.interaction.failed` error, or an error for an exception that Silicon did not expect (`exceptional.error`), whose message contains `(error "out of memory")`. The second form appears at `assert false`, which ends every precondition program. Silicon ignores the answer to its saturation checks, so when Z3 runs out of memory there, the text is lost and the outcome is `internal_error`. In a trial, Z3 reached its memory limit with this message, while a killed Z3 gave another message with the same ID.
    *   A `TimeoutOccurred` is present: `timeout`.
    *   Otherwise: `verification_failure`.
*   It turns off Silicon's log output before it starts, by setting the level of Logback's root logger to `OFF`. Called in this way, Silicon writes debug messages to standard output, which could reach the output limit.
*   It always stops Silicon, also after an error, and then ends the Java process explicitly. The exit code is 0 when the result file was written, otherwise 1.

These calls worked in a trial: a true program, a false one, and one each with a syntax, type and consistency error gave the expected classes and positions.

The runner contains no proof logic. Files adapted from Gobra stay under the Mozilla Public License 2.0 and keep their notices. The rest of the repository uses the MIT license.

### How a status is chosen

Each target gets its own status. Checks that fail before a proof starts give `UNSUPPORTED` or `INPUT_ERROR` and end that target. Otherwise the tool first looks for an input that satisfies the preconditions. If Silicon proves that none exists, the target ends there. Then the tool runs the main proof, then replays inputs if an obligation was rejected or the proof ran out of time or memory. The first matching row decides:

| Order | Condition | Status |
|---|---|---|
| 1 | A tool crashed, gave no valid result, rejected the generated Viper program as malformed, reported success without checking every expected method, or returned an error that Viper-TS cannot assign. Running out of time or memory is not such a failure. | `TOOL_ERROR` |
| 2 | Silicon proved that no input satisfies the preconditions | `INPUT_ERROR` |
| 2a | A replay was due, and the configured container program could not run it confined (see "Replay container") | `TOOL_ERROR` |
| 3 | Replay found an input that satisfies the preconditions and breaks the contract, divides by zero or uses a field that `effects` does not allow | `VIOLATION` |
| 4 | An obligation was rejected | `NOT_PROVED` |
| 4a | No obligation was rejected, and one is `UNKNOWN` because Z3 gave up (see below) | `INCONCLUSIVE` |
| 5 | The main proof ran out of time or memory | `INCONCLUSIVE` |
| 6 | No input that satisfies the preconditions is known | `INCONCLUSIVE` |
| 7 | Every obligation belongs to a checked method; there is one for each `ensures` clause, for each effect, for each field read and write and for each `bigint` division and remainder of the body and the clauses; the runner reported success, and every rule used is in `semantics/rules.json` | `PROVED` |
| 8 | Anything else | `TOOL_ERROR` |

*   Success is read from the runner's JSON result. An exit code or log text is not enough.
*   Silicon gives the same message when an assertion is false and when Z3 gives up on it, and Z3 answers `unknown` in both cases, as the program has quantifiers. With `--reportReasonUnknown` the result has the reason of that answer. `(incomplete (theory arithmetic))` and `canceled` say that Z3 stopped looking: it has no method for the arithmetic, or it used up its resources. An obligation whose errors all have one of these two reasons is `UNKNOWN` and has `gaveUp: true`, a field that only version 3 has and only such an obligation; no rule reads its diagnostic; one error with another reason or without one makes it `REJECTED`. A target with a rejected obligation has the status of row 4; a target whose failed obligations are all `UNKNOWN` is `INCONCLUSIVE` / `SOLVER_UNKNOWN`, and a caller of it is `INCONCLUSIVE` / `CALLEE_INCONCLUSIVE`. Both reasons appear for false claims too, so this status says nothing about the claim. Every other reason, above all `(incomplete quantifiers)`, and an error without a reason give `NOT_PROVED`: plainly false claims get that reason, so a claim on which Z3 gives up with it cannot be told apart from them. The runner leaves the reason out for a missing permission, which Silicon can report without asking Z3. Replay runs for such an obligation as for a rejected one, so a failing input still gives `VIOLATION`, and a clause that the trace finds false still gives its `NOT_PROVED`. Receipt version 2 has no such judgement: the repeat of a version 2 bundle judges as before, and `validateReceipt` refuses `SOLVER_UNKNOWN` in version 2. A run sets no limit on a single query (`--assertTimeout`), so Z3 often does not give up at all on nonlinear arithmetic and runs into the time limit of the run, `INCONCLUSIVE` / `TIMEOUT`; `canceled` is listed for a limit that Z3 sets itself or that a later version of the options sets.
*   If replay is unavailable, or fails in a working container, row 4 or 5 still applies, and the receipt records the replay problem.
*   A clause that divides by zero for some input is a fault in the contract, not in the function. It never gives `VIOLATION`.
*   When one obligation is rejected, the others are recorded as `UNKNOWN` unless Silicon rejected them too. In a trial, Silicon did not report every false clause.

The receipt fields and exit codes are defined under "Interfaces".

### Replay container

Replay starts a new container for each run, using Podman or Docker at a path the user approved outside the project. Each of the two is accepted only after all of `container.test.ts` passes with it. CI runs that test with both. The image contains the pinned Node version and is selected by content hash. Viper-TS never downloads it during a run.

Each container has no network, a read-only root filesystem, no added privileges, a non-root user, and the limits listed under "Limits". It can read the compiled JavaScript and the test input. It cannot see the receipt, the contracts, the Viper program or the host's credentials. Results return through size-limited output, which the host validates before use.

The test harness and the project's code share one Node process, so hostile code could fake a result. Replay is therefore allowed only when the target, the functions it calls and all code that runs when its modules load are in the supported subset.

If no container program or image is available, proofs can still finish. Replay is marked unavailable, `VIOLATION` cannot be reported, and `check-env` shows the missing part.

A container program that is configured and there, and cannot start a container or cannot confine one, ends each target that needs a replay with `TOOL_ERROR` / `CONFINEMENT_FAILED`. That is: its `--version` output does not name the engine, it can neither inspect the image nor list its containers, the test run fails or sees from inside that it is not confined, the program cannot be started for the replay, or the engine ends or stops answering before a container is known to have run (exit code 125, 126 or 127, or no exit code). Project code that runs out of time or gives no usable result in a working container leaves replay `failed`.

**Observed confinement.** A flag that was passed shows nothing, so the test run observes it from inside: the process has user and group 65534, sees only internal network addresses and no route, cannot write to `/tmp` or `/work` because the file system is read-only, does not see a file that the host made beside the work folder, and runs under the memory limit of 536,870,912 bytes and the limit of 64 processes that its cgroup states. From `/proc/self/status` it requires that `CapPrm`, `CapEff` and `CapBnd` are zero, `NoNewPrivs` is 1 and `Seccomp` is 2 (a filter). Of its environment variables it accepts only these, with these values, because the container must hold no secret (R-SEC-03): `PATH`, `NODE_VERSION` and `YARN_VERSION` as the pinned image sets them; `container` as `podman`; `HOME` as the home folder that the container's `/etc/passwd` gives user 65534; `HOSTNAME` as the host name of the container; and the proxy variables with an empty value. From `/proc/self/mountinfo` it requires that every mount point is on the list `MOUNTS` in `src/evidence/container.ts`: `/`, `/work`, what Podman and Docker always mount, mask or make read-only under `/proc`, `/sys` and `/dev`, and the engine's `/etc/hostname`, `/etc/hosts`, `/etc/resolv.conf` and `/run/.containerenv`. So a folder or socket of the host that the user's engine configuration mounts into every container is refused, and so is `/dev/shm`, which `--ipc=none` removes.

**Masked folders.** An engine can hide some folders under `/proc` and `/sys`, such as `/sys/firmware` and `/proc/acpi`: moby lists them in `oci/defaults.go`, Podman takes them from `containers/common`. Not every engine hides every listed one: Podman 5.4.2 and moby 28.0.4 leave `/sys/dev/block` as it is. So a mount at such a folder may be a volume of the user, and it counts as the engine's only when it is empty, read-only and what a runtime mounts to hide a folder: the root of a `tmpfs` (runc and crun), or a root in `/proc/self/mountinfo` that ends in `/.empty-directory` (the folder of crun 1.24 and later, on whatever file system its state folder is). A folder that cannot be listed counts as not empty. Of several mounts at one point, only the one that no other covers is judged. Podman shows `/proc/asound` read-only instead of hiding it, so there the read-only folder `asound` of a `proc` file system is accepted too. Podman 4.9 and 5.4 and moby 28 all hide `/proc/acpi`, `/proc/scsi` and `/sys/firmware`, so these must be absent or empty also without a mount: an engine that was told to show them, for example with `unmask=ALL`, is refused. A volume over a folder that the engine does hide is covered by the engine's own mount and cannot be reached. `/dev/mqueue` must be of the type `mqueue`: moby and Podman mount it also with `--ipc=none`. Every other listed point under `/proc`, `/sys` or `/dev` must have a file system of the kernel: `tmpfs`, `proc`, `sysfs`, `devtmpfs`, `devpts`, `cgroup` or `cgroup2`.

**Limits of these checks.** A file of the host that is mounted over `/etc/hostname`, `/etc/hosts`, `/etc/resolv.conf` or `/run/.containerenv` is not noticed, and one over a hidden file, such as `/proc/kcore`, only when its file system is not on the list above. A folder of the host of a type on the list above, such as a `tmpfs`, over a point that is not a masked folder is not noticed. At a masked folder, an empty `tmpfs` of the host that is mounted whole and read-only is not noticed, nor is an empty read-only folder named `.empty-directory`: the host could put files into either later. The other listed folders, unlike `/proc/acpi`, `/proc/scsi` and `/sys/firmware`, are not checked when nothing is mounted on them. A text that an engine setting puts into the host name or into the home folder of `/etc/passwd` is not noticed, because `HOSTNAME` and `HOME` are compared with those. An image or engine version that adds a variable or a mount, or changes a value, gives `not_confined` until the lists have it; an engine that mounts `/run/secrets` by itself, as on Fedora and RHEL, is refused on purpose. A variable, mount or folder that is refused is named, never with a value: `verify` puts the name into the diagnostic, and `check-env` into `replayDetail`. In each of these cases `check-env` reports `not_confined`.

**What was tried.** At commit aa4155f GitHub's run 51601299258 on ubuntu-24.04 ran the replay tests with Podman (89 passed, 1 skipped) and with Docker (88 passed, 2 skipped). The checks of the variable values, of the masked folders and of `/dev/mqueue` came after that run. GitHub's run 51614553951 at commit f948a93 (on `main` as 21a8b20) ran them again and passed, with Podman (90 passed, 1 skipped) and with Docker (89 passed, 2 skipped). They were also tried with Podman 5.4.2, with crun 1.21 and with runc 1.3.4, on one computer; what they accept of Docker and of crun 1.24 comes from the sources named above.

### Capability gates and qualification

A backend pass is not enough to enable a rule (spec §2 and §11). `semantics/rules.json` gives each rule one capability, `scalar.bool`, `scalar.bigint`, `scalar.number`, `scalar.string`, `scalar.tagged`, `heap.record`, `control.loop`, `call.closed`, `function.inferred-result`, `scalar.math` or `module.constant`, and a digest of its definition: the rule without its links to cases, and the hash of the Viper file that its forms call, if any. A rule belongs to the capability of its representation, `scalar.bigint`, `scalar.bool` for `boolean`, `scalar.number`, `scalar.string` or `scalar.tagged`, or to that of its construct: `heap.record` for records and fields, `control.loop` for loops, `call.closed` for calls and arguments, `function.inferred-result` for a result type that is not written, `scalar.math` for `Math`, `module.constant` for module constants, `scalar.number-bits` for `&`, `|`, `^` and `~` on `number` and `scalar.number-shift` for the shifts. `scalar.number-bits` and `scalar.number-shift` are closed in this version. `~`, masks and shifts on `bigint` belong to `scalar.bigint-bits`. `scalar.bigint-bits` is closed in this version. `%` on `number` belongs to `scalar.number-remainder`. `scalar.number-remainder` is closed in this version. `**` on `bigint` belongs to `scalar.bigint-power`. `scalar.bigint-power` is closed in this version. `block` and `if` have no representation and belong to `scalar.bool`. The types of the values ask for their own capability.

`semantics/qualification.json` holds, for each capability, a gate, `open` or `closed`, and for each rule:

*   the evidence for (a) to (e) of §11: the true cases, the false cases, the tests that compare with Node, the tests in which a wrong translation could pass, and the rejected neighbor;
*   the Test262 folders that are about the rule, and their files that a case of the rule uses;
*   the digest of the present definition of the rule;
*   `qualified`, and in `missing` what it lacks.

It also holds what the evidence was obtained with: the commit, the tool versions and hashes, the test runs and the corpus totals with their counts.

A function is read only when every capability that it needs is open: that of each type of its parameters and result, and that of each rule that it or a clause uses. Otherwise its target is `UNSUPPORTED`, with `UNSUPPORTED_TYPE` when a type needs the closed capability and `UNSUPPORTED_SYNTAX` when only a rule does, and the message names the capability. No option, environment variable or project file opens a gate. A test opens one through an internal parameter of `verify` and `reproduce`, or in its own copy of the program, as the corpus harness does: the cases are part of what qualifies a rule.

A rule is qualified when all of this holds:

*   Every corpus case that uses it has a review record. A record holds the role of the reviewer, the claim, the witness and a SHA-256 of what was reviewed: the files of the case folder and `origin`, `mark`, `allowed`, `group`, `rules`, `expected`, `args` and `compilerVersion` of the manifest. A record with another hash counts as none. `node tests/review.ts <reviews.json>` writes the records.
*   Every Test262 folder about it has been looked at.
*   The five required runs are recorded, and they tested the present content. `tests/record.ts` runs them on a clean commit and alone writes `evidence`; it needs `VIPER_TS_ZIG`, without which the test of a real pack would be skipped. It records a hash of `.github/`, `corpus/` without the review records, `runner/`, `schemas/`, `semantics/` without `qualification.json`, `src/`, `tests/`, `package.json`, `package-lock.json`, `toolchain.lock.json` and the `tsconfig` files. Of these, the hash covers the files that git does not ignore, committed or not, so build output and crash logs do not count and `git` is needed to compute it. The review records have their own hashes, so a new record needs no new runs. The hash of the runner JAR is recorded with the tools.
*   Each test run has tests, its counts add up, nothing failed, and only the three replay tests that need a certain container engine or system setting may be skipped. The counts come from the reporter `tests/reporter.ts`.
*   The corpus totals by mark, status and origin are those that the manifest expects. A case with `allowed` may have any status of its set.
*   Each linked test passed in these runs, and none of the tests behind its link was skipped.

`tests/unit/qualification.test.ts` computes this, and fails when the file says otherwise, when a digest does not fit the present definition, when a linked test or case does not exist, when a pinned tool differs from the recorded one, when a gate is open with a rule that is not qualified, or when a gate is open and any case has no review record. `node tests/qualify.ts` writes the rule entries again, and does not change `evidence`. A gate is then opened by hand.

After a change to the hashed content, run `node tests/qualify.ts` and commit before `tests/record.ts`. The entries must fit the present content, or the unit run fails.

The `commit` of the evidence is the one that the runs started from. `semantics/qualification.json` changes after it, because it cannot name its own commit.

The digest of a rule covers its definition, not the code of the translator. A change to `src/` or to a test leaves a rule unqualified until the runs are recorded again. The program itself reads only the gates, so the test is what refuses a gate that stays open after such a change.

### Milestones

| Milestone | Adds | Must be shown before moving on |
|---|---|---|
| M0 | Pinned tools, source snapshot, runner, container, receipt format | The 7.1 API returns the symbols, types and resolved modules for sample projects. The runner tells success, failure, timeout and crash apart. The container blocks network and file access. The Gobra audit is written. |
| M1 | `boolean`, `bigint`, branches, returns | CUJ 1 works from source to receipt and can be reproduced. |
| M2 | `number` | All special values match Node. Every number case of the corpus has its expected result. |
| M3 | Records | CUJ 2 works for the same object and for different objects. The alias benchmark is recorded. |
| M4 | Loops and calls | The corpus is frozen and the v1 release conditions in §12 are met. |
| M5, M6 | Strings and unions; arrays | Separate approval for each. |

If the M0 test shows that the 7.1 API lacks needed information, work on the frontend stops and the compiler decision returns to the author.

## Risks and Mitigations

| Risk | Effect | Mitigation | What remains |
|---|---|---|---|
| A translation rule is wrong | False proof | List of allowed syntax, Node comparison tests, false contracts in the corpus, deliberately wrong rules before M1 ends | Tests cannot prove the translator. |
| The TypeScript compiler, Silicon, Silver, Z3, the runner or Node has a bug | False proof or wrong replay | Exact versions and hashes; the full corpus runs again for each change | These tools are trusted. Each receipt lists those that the run reached. |
| The 7.1 API changes or lacks something | Frontend work stops | One pinned version; API test before other frontend work | A new compiler version needs new qualification work. |
| The runner JAR does not match its source | False proof | CI builds the release JAR and publishes a signed record of the commit it used | Users trust GitHub's build service. |
| Silicon has no releases | Hard to build or update | Source pinned as a submodule | Updates need the full corpus. |
| Z3 is slow or gives up, for example on multiplied variables | True contracts are not proved | Time limits; `INCONCLUSIVE` or `NOT_PROVED`, never a weaker check | Some valid functions stay unproved. |
| Many `if` statements follow each other | Paths double with each one, and the proof times out | `--moreJoins=2`, which joins the paths after each `if` | Long chains still time out: with the finished `verify` about 300 in a row on `bigint` were proved in the default time. For `number` see `doc/support.md`. `doc/support.md` gives the measured limit. |
| Many parameters share a property (M3) | Proof time grows quickly | `--exhaleMode=1`, and the benchmark in the M3 design | Large functions may time out. |
| Project code is hostile | Host access or a faked replay | TypeScript may not start programs from the project; container limits; replay only for fully supported modules | A kernel or container flaw is outside the design. |
| A project is very slow to analyze | The run takes long | Snapshot size limit, and 10 minutes for TypeScript analysis | A larger project may need a higher limit in a later version. |
| Z3 uses too much memory | The proof ends without a result | Z3's own limit of 4 GiB for each process | A proof that needs more ends as `INCONCLUSIVE`. |
| TypeScript uses too much memory | The computer runs short of memory | Source size limit, 10 minutes for the analysis, and 4 GiB of memory for the compiler: a cgroup of its own holds it, and elsewhere Viper-TS looks every 100 ms ([confinement design](viper-ts-confinement-design.md#limits)) | Without a cgroup the compiler can pass 4 GiB between two looks, up to the 6 GiB of address space that `viper-confine` allows. |
| A shared bundle reveals private code | The receiver sees source code, including dependencies | This document and `doc/support.md` say that a bundle holds every project and dependency file that the compiler read | A bundle without the source cannot be used with `reproduce`. |

## Alternatives Considered

Alternatives A to H were rejected by the author during drafting on 2026-12-22. The author is the person named at the top of this document. For A, G and H the author chose between the listed trade-offs without adding a reason, so those entries mark the reason as inferred. Alternatives I to L were already rejected in the README or the spec. Alternative M follows from the README, which requires a JVM runner.

### Alternative A: TypeScript Compiler API with a TypeScript 6 fallback

*   **Pros**: The older API is documented and widely used. The design would not depend on an API released on 2026-12-17.
*   **Cons**: The fallback parser and the project's compiler can read the same code differently. TypeScript 6 cannot parse syntax added later.
*   **Reason for Rejection**: Rejected by author. Inferred reason: the fallback parser could read code differently from the project's compiler, and the proof would then describe another program. The README also excludes it.

### Alternative B: Accept any project compiler and limit the claim to the source

*   **Pros**: Works with the most projects.
*   **Cons**: The proof would describe the source as TypeScript 7.1 reads it, not the JavaScript that the project runs. Users could overlook that limit.
*   **Reason for Rejection**: Rejected by author: correct proofs take priority over adoption in v1, and one compiler must do both analysis and JavaScript output.

### Alternative C: Accept other compilers after comparing their output

*   **Pros**: Keeps the claim about the code that runs and supports more projects.
*   **Cons**: Harmless output differences would cause rejections. The tool would also have to run a second compiler safely.
*   **Reason for Rejection**: Rejected by author: same reason as Alternative B. New compiler versions are added through qualification instead.

### Alternative D: A separate proof for each way parameters can be the same object

*   **Pros**: An error names the exact case that failed.
*   **Cons**: The number of proofs is 2 for two parameters, 15 for four and 52 for five. Callers must also select the matching case.
*   **Reason for Rejection**: Rejected by author: the number of cases grows too fast, and conditional permissions are simpler. It can be reconsidered if the M3 benchmark shows that conditional permissions are a significant bottleneck. The benchmark found one such case, many branches that write one of two records. Conditional permissions stay for v1, and `doc/support.md` names the limit.

### Alternative E: Permissions over a set of objects

*   **Pros**: Duplicate objects merge automatically, and arrays need the same Viper feature later.
*   **Cons**: Proofs that use quantified permissions can be slow or unstable in Z3.
*   **Reason for Rejection**: Rejected by author: it adds complexity that records do not need. It is deferred to M6, where changeable arrays require it.

### Alternative F: Nest the permission conditions

*   **Pros**: Works with Silicon's default mode. Each path is one exact case, which helps error reports.
*   **Cons**: In the trial, Silicon explored 52 paths for five parameters and 877 for seven.
*   **Reason for Rejection**: Rejected by author: Silicon's own option should solve this, not a more complicated translation.

### Alternative G: Run project code with bubblewrap

*   **Pros**: Small, and needs no container image.
*   **Cons**: Works only on Linux, and fails on Linux hosts that block unprivileged user namespaces.
*   **Reason for Rejection**: Rejected by author. Inferred reason: it works only on Linux and fails on hosts that block unprivileged user namespaces. M0 and M1 run only on Linux x64, so the first part matters mainly for later platforms. Podman without root needs user namespaces too, so the second part favors only Docker. In M1, a container also gives a pinned Node image and built-in memory and process limits.

### Alternative H: Let the caller provide the sandbox

*   **Pros**: Least code in Viper-TS, and works on any platform.
*   **Cons**: Users without a sandbox could not confirm failures. Viper-TS could not detect every gap in another setup.
*   **Reason for Rejection**: Rejected by author. Inferred reason: standalone users would have no sandbox, and Viper-TS cannot detect every gap in someone else's.

### Alternative I: Fork Gobra, or translate TypeScript to Go

*   **Pros**: Gobra already has a working path from source code to Silicon.
*   **Cons**: Gobra's float, string, struct and slice rules describe Go. JavaScript behaves differently.
*   **Reason for Rejection**: Rejected in the README: only small parts are adapted, and each is tested separately.

### Alternative J: Build a new solver or memory model

*   **Pros**: Full control over behavior and error messages.
*   **Cons**: Repeats work that Viper, Silicon and Z3 already do, and adds more code that must be trusted.
*   **Reason for Rejection**: Rejected in §1 of the spec: Viper already provides permission-based reasoning about memory.

### Alternative K: Treat `number` as an integer or real number

*   **Pros**: Z3 usually solves such problems faster than floating-point ones.
*   **Cons**: Ignores rounding, overflow, `NaN` and negative zero, so it can prove false statements.
*   **Reason for Rejection**: Rejected in §1 of the spec: the tool must follow JavaScript behavior. If the floating-point rules fail their tests, `number` stays disabled.

### Alternative L: Write contracts as comments in the source

*   **Pros**: The contract sits next to the code and is easier to keep up to date.
*   **Cons**: Requires source edits and ties the tool to one comment format.
*   **Reason for Rejection**: Rejected in §1 and §4.2 of the spec: contracts use a separate, versioned file that does not depend on any annotation format. A host tool can convert its own annotations into that file.

### Alternative M: Call the Silicon command line, or use ViperServer

*   **Pros**: No Scala code, no second build and no file under MPL-2.0. ViperServer publishes prebuilt nightly JARs that include Silicon.
*   **Cons**: In a trial, the Silicon command line returned 1 for both a syntax error and a failed proof. Errors, positions and checked methods would have to be read from log text. ViperServer adds a long-running server and a network interface.
*   **Reason for Rejection**: A receipt needs a dependable list of checked methods and errors, and a format meant for people can change or be misread. The README also says that Viper-TS must not require a ViperServer service.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Scope

This plan covers M0 (tools and evidence) and M1 (`boolean` and `bigint` functions from source to receipt). The design of M2 is `doc/viper-ts-m2-design.md`; it changes some rules below. The design of M3 is `doc/viper-ts-m3-design.md`. M4 to M6 each need their own design (author decision, 2026-12-22).

**M1 accepts** function declarations, with or without `export`, with `boolean` and `bigint` parameters and results; `const` and `let` with an initial value for each variable, also several in one statement; assignment as a statement; blocks; `if`/`else`; `return` with a value, including early return; expressions in parentheses; the conditional operator; `!`, `&&`, `||`; unary `-`; `+`, `-`, `*`, `/`, `%`; `<`, `<=`, `>`, `>=`, `===`, `!==`; and `bigint` and `boolean` literals.

**Files.** A target must be in a `.ts` or `.mts` file that is not a declaration file (`.d.ts`, `.d.mts`). Other kinds, such as `.js`, `.jsx` and `.tsx`, give `UNSUPPORTED_SYNTAX`; for `.cts`, see "Compiler options and errors". In a trial, TypeScript 7.1.2 reported no error for a `.js` function whose comments promise a `bigint` but that returns text. A function declaration without a body also gives `UNSUPPORTED_SYNTAX`.

**Types.** A parameter, a result or a variable with a written type must have exactly the type `bigint`, `boolean` or `number`, or, except for a result, a record type as the M3 design describes. An alias of one of them is accepted, also an alias of an alias and an imported one: a name whose symbol has exactly one declaration, a type alias without type parameters, at most 100 in a row. This is decided from the syntax tree and the symbols, and Viper-TS never asks the compiler for the type itself, because the client would convert a literal type with millions of digits on the main thread. So a type that is only computed to be `bigint`, such as `typeof x` or `NonNullable<bigint>`, gives `UNSUPPORTED_TYPE`. A literal type such as `0n`, a union such as `1n | 2n`, or an optional parameter gives `UNSUPPORTED_TYPE`. A variable without a written type takes the type of its value, so `const c = 0n` is a `bigint`. The function's result type must be written.

Operands must also have the types listed for the operator in `semantics/rules.json`, and a condition must be `boolean`. JavaScript allows `!x` or `x && y` on `bigint` values; Viper-TS rejects them, and the same on `number`, with `UNSUPPORTED_TYPE`. For this check, a literal type is first converted to its base type, so `0n` counts as `bigint`, and a variable always has its declared type, also where the compiler has narrowed it.

**M1 rejects everything else** with status `UNSUPPORTED`, including `export default`, `declare`, `async` and generator functions, type parameters, default or rest parameters, `this`, `arguments`, `await` as a name, `**`, bitwise operators, compound assignment, assignment inside an expression, and loose equality. The check is a list of allowed syntax kinds, declaration keywords, modifiers and operators. Anything that is not on the list is rejected, for example `var`, `using` and unary `+`, which share a syntax kind with accepted code. The loops and calls that are accepted are in the M4 design. TypeScript 7.1.2 reports nothing for a parameter or variable named `await`, but Node cannot load a module that has one.

**Order of checks.** The first check that fails gives the reason code.

1.  For the whole run: arguments and `--out`, tools, format of `contracts.json`, format of the witness file, path of `--project`, compiler version, presence and format of `tsconfig.json`, the option rules below, option errors from the compiler, type errors.
2.  For each target: file path, target lookup, kind and module format of the file, hidden type errors, syntax, names and calls, types, returns, effects, invariants, contract clauses, and the values in the witness file.

The syntax check does not look at type annotations or at the `?` of an optional parameter. Those are judged by the type check and give `UNSUPPORTED_TYPE`.

Five rules go beyond the syntax list:

*   **Every path must return.** A statement list returns if it contains a `return`, an `if` whose two branches both return, or a block whose own list returns. A function that can reach its end is rejected with `MISSING_RETURN`. This check does not rely on the compiler. TypeScript 7.1.2 reports most missing returns but accepts, for example, `if (true) { return x; }` as a whole body. In a trial, Silicon proved a contract for a function that can end without returning, where JavaScript gives `undefined`. That would be a false proof.
*   **The function under the name must be the body that is proved.** A function is refused with `UNSUPPORTED_SYNTAX` when its file assigns its name (in any form, also through brackets, `as`, `satisfies`, `<T>`, `!` or a pattern; an assignment counts unless a declaration around it that the compiler writes into the JavaScript has the name, so `declare let g` hides nothing), calls `eval` directly, or exports another value under its name, as `then` or as `"module.exports"`, and when the compiled file has no `import` or `export` and Node would run it as a script. It is also refused when an `export *`, followed from file to file, reaches a module that the compiler has no file for, one that only a `declare module` or a declaration file of the project describes (also through a package path), or CommonJS, which includes a package whose `package.json` has no `"type": "module"`, unless its types are `.d.mts`; another package's own type files are trusted. Known limit: where `paths` leads to a `.ts` file of the project while Node loads another package, the file that the compiler finds is proved. `src/frontend/replaced.ts` checks this, for a target and, from M4 on, for each function that a target calls; TypeScript reports `g = evil`, but not `(g as any) = evil`.
*   **Names must be local.** A function may use only its own parameters and local variables, not globals, and a module constant only as the [M5 rest design](viper-ts-m5-rest-design.md) says.
*   **Variables must be declared before use.** A variable may be read or assigned only after the end of its declaration, and a `const` may not be assigned. This check does not rely on the compiler. JavaScript throws an error in these cases, but the Viper program would continue with some value, which could give a false proof.
*   **Type errors must be visible.** The project must use `strict: true` and must not turn off any option that `strict` includes, such as `strictNullChecks`. `noCheck` is refused: in a trial, TypeScript 7.1.2 with this option reported no error for a variable used before its declaration. A file that contains `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` is rejected if it holds a target.

### Fixed choices

| Topic | Choice |
|---|---|
| Platform | Linux x64 only. Other platforms fail `check-env`. |
| Language and tests | TypeScript modules on Node 24, tested with Node's built-in test runner. |
| Packages | Runtime: Node 24.24.0 (official Linux x64 build), `typescript` 7.1.2 and `ajv` 8.20.0 (JSON schema checks, with schemas in draft-07, its default). Development only: `@types/node` 24.9.2. No others. |
| Node scripts | `build` checks the types of `src` and `tests` with `tsc -p tsconfig.test.json`, then runs `tsc -p tsconfig.json` and copies the `.mjs` files of `src/evidence/` to `dist/evidence/`. Each `test:*` script runs `node --test` on the TypeScript files in its test directory. The code uses only syntax that Node 24 can run without compiling. |
| JVM runner | Scala 2.13.18 (Silver's version), `spray-json` 1.3.6 (already used by Silicon) for JSON, sbt 1.13.2, `sbt-assembly` 2.5.0 and `sbt-buildinfo` 0.11.0 (needed by Silicon), on Eclipse Temurin JDK 21.0.13.1+2. Silicon is a git submodule at commit `0ca1f3f262b8501cd31179cf82f9a72108b75fc9`, with the Silver commit that it pins. |
| Z3 | 4.13.3, the file `bin/z3` from the official release archive `z3-4.13.3-x64-glibc-2.35.zip`. All trials were repeated with it. All but the largest gave the same result at once. That one, with nested conditions for seven parameters, reached its 50-second limit while eight trials ran at the same time. Run alone with a longer limit, it was proved in 51 seconds, compared with 46 seconds with the Z3 used first. |
| Silicon options | `--exhaleMode=1`, `--moreJoins=2`, `--numberOfParallelVerifiers=1`, `--numberOfErrorsToReport=0` (report all errors), `--counterexample=variables`, `--z3Exe=<path>`, `--timeout=<seconds>`, `--tempDirectory=<path>`, `--proverArgs=-memory:4096`, `--disableDefaultPlugins`, `--reportReasonUnknown` and `--proverConfigArgs=smt.relevancy=0`, in this order. M1 needs no Silver plugin. One true and one false trial case gave the expected results without them. The last option came with `number`; see "Solver options" in the M2 design. The same options are used for every run. See "Branch joining". |
| Counterexamples | Silicon's `variables` format, which lists the value of each Viper variable. Negative `bigint` values appear as `(- 5)`. The forms of `number` are in the M2 design. Silicon calls it a legacy format. In the trial it returned usable `bigint` and `boolean` inputs. It also shows which references are equal. The values of fields come from variables that the program sets, see the M3 design. |
| Impossible preconditions | A separate Viper program assumes the preconditions and asserts `false`. If Silicon proves it, no input satisfies them. |
| Replay image | The official `node:24.24.0-bookworm-slim` image, selected by content hash. The harness is mounted read-only, so no custom image is built. |
| Early return | Assign the result, then `goto` one label at the end of the Viper method. Local variables are declared at the start of the method. Every jump goes forward, also out of a loop. |

If M0 shows that a pinned version does not work, choose another version, rerun all M0 checks and record the reason in `doc/toolchain.md`.

### Limits

These are constants, not settings, except the proof time.

| Limit | Value | When exceeded |
|---|---|---|
| Proof time, for each Silicon run | `--timeout-ms`, default 60,000, allowed 1,000 to 3,600,000. Rounded up to whole seconds for Silicon's `--timeout`. | `INCONCLUSIVE` / `TIMEOUT` |
| Memory for the compiler | 4 GiB for each TypeScript process: the limit of its own cgroup, or else what Viper-TS sees every 100 ms. The message of the failure names the limit. | `TOOL_ERROR` / `COMPILER_FAILED` |
| TypeScript analysis, for the whole run | 10 minutes (reading the JavaScript of one replay may take as long as is left, and this is not deducted), then the client is closed, which ends the compiler process. In a test, a request stayed open forever after the compiler process had died, so Viper-TS also checks once a second that this process still exists, and stops waiting when it does not. | `TOOL_ERROR` / `COMPILER_FAILED` |
| Runner process | Proof time plus 30 seconds, then the runner and its processes are stopped, as "Stopping a program" describes | `INCONCLUSIVE` / `TIMEOUT` |
| Memory for a proof | 4 GiB Java heap, and 4 GiB for each Z3 process with `-memory:4096`. Silicon starts two Z3 processes, so the most a proof can use is about 12 GiB. `doc/toolchain.md` states this. Java runs with `-XX:+ExitOnOutOfMemoryError`, which ends it with exit code 3. | `INCONCLUSIVE` / `OUT_OF_MEMORY` |
| `contracts.json`, witness file | 1 MiB each | `INPUT_ERROR` / `INPUT_TOO_LARGE` |
| Host configuration, lock file | 1 MiB each | `TOOL_ERROR` / `INVALID_HOST_CONFIG` or `INVALID_LOCK_FILE` |
| The TypeScript packages of the project, which are hashed | 512 MiB and 20,000 files, folders and links together. A link in the project could otherwise make Viper-TS read the whole home folder. | `UNSUPPORTED` / `UNSUPPORTED_COMPILER_VERSION` |
| A `package.json` that is read in the search for the project's compiler | 1 MiB | `UNSUPPORTED` / `UNSUPPORTED_COMPILER_VERSION` |
| Source files in the snapshot | 64 MiB in total. A file read under two paths counts twice, because it is saved twice. | `INPUT_ERROR` / `INPUT_TOO_LARGE` |
| Each file of a bundle, and the runner's result | 64 MiB; 192 MiB for a `.vpr` file and for `map.json`, whose node comments and lines have their own room ([evidence design](viper-ts-evidence-design.md#limits)); 4 MiB for `invocations.json`; 200 MiB for `receipt.json`, which holds the values of up to 100 targets. Checked also before a bundle is written. | `verify`: `EVIDENCE_WRITE_FAILED`. `reproduce`: a `bundle` difference. Runner result: `TOOL_ERROR` / `RUNNER_FAILED` |
| Values of the JSON files of a bundle (`{`, `[`, `,` and `:` outside strings), and different key names of each file added up | 8,500,000 values in `receipt.json`, 20,000,000 in a `map.json`, 16,000,000 in another file, 120,000,000 together, 3,000,000 names (M3 design, "Sizes of a receipt"). Counted before a file is parsed and before a bundle is written. | As for the sizes |
| All files of a bundle together | 512 MiB for what a bundle without node IDs has, and 1,792 MiB with the node comments, the maps and the other new files of receipt version 3 ([evidence design](viper-ts-evidence-design.md#limits)). Checked before a bundle is written, and before its files are read, so `verify` never writes a bundle that `reproduce` refuses for its size. `verify` first leaves out runs of `replay.json`, the middle of long logs and errors of failed results (M3 design, "What a run writes and keeps"). | `TOOL_ERROR` / `EVIDENCE_WRITE_FAILED`; `bundle` difference |
| Candidate inputs, for the witness search and for replay | The first 1,000 combinations in the defined order; the rest are never generated | The search or replay ends |
| Evaluation work, for each source of inputs of one target | 50,000,000 units, see "Work of evaluation" | That source ends |
| Evaluation work, for the postconditions of one result | 500,000 units | The result is marked in `replay.json`; no clause counts as broken |
| Text of one input, counted as in the row for all replay inputs | 128 KiB. An input that was found is written into the receipt, once from the search and once from replay, for up to 100 targets. | A generated input, or one from Silicon, is skipped, and in replay a diagnostic says so. An input in the witness file ends its target with `INPUT_ERROR` / `INVALID_WITNESS_FILE` |
| Paths in a bundle (`source/` and `links.json`) | 100,000 files; each path at most 4,096 bytes; `inputs.projectPath` at most 100 parts; all paths together at most 500,000 parts. They are counted before anything is built from them, because each parent folder of each path is kept in memory. | `verify`: `EVIDENCE_WRITE_FAILED`. `reproduce`: a `bundle` difference |
| Length of the target's file, for replay | 1,048,576 UTF-16 units. The checks before replay walk the whole file on the main thread without a pause, and at this length they take seconds. | Replay is `unavailable`; the proof is not affected |
| Text of a value that a replayed function returns, and of all fields after the call together | 128 KiB. It is written into the receipt when it breaks a clause. | The input counts as one without a usable result. If no other input breaks the contract, replay is `failed` and the status stays `NOT_PROVED` or `INCONCLUSIVE` |
| Text of all replay inputs of one target together | 8 MiB, where each value counts its text plus 100 bytes. Without this limit, a function with 1,000 parameters could fill the memory or make `replay.json` too large to save, which would remove the results of all targets. | No further inputs are added. Inputs from Silicon, the witness and the user come first. A diagnostic says that inputs were left out |
| Size of an intermediate value when a clause is evaluated | 1,048,576 bits | The clause is undefined for that input |
| Nesting of expressions and statements | 200 levels in a target function or a clause. A level is one operator, conditional expression, block or `if` inside another; an `else if` counts as an `if` inside the `else`. Parentheses do not count. In a trial of nesting only, Silicon handled generated programs with 200 levels in about 3 seconds or less. | `UNSUPPORTED` / `UNSUPPORTED_SYNTAX` for the function, `INPUT_ERROR` / `INVALID_CONTRACT` for a clause |
| Length of a clause | 10,000 UTF-16 units. Checked before the compiler sees the clause, together with a check for unpaired surrogates such as `\ud800`. In a test, 500,000 nested parentheses or an unpaired surrogate crashed the compiler. | `INPUT_ERROR` / `INVALID_CONTRACT` |
| Referenced projects | 1,000 in all, counted with repetitions and before any of them is looked up | `INVALID_PROJECT` for the run |
| Paths that were not read, kept for one run | 10,000 paths, each at most 4,096 bytes. More ends the analysis at once, so that a project cannot fill the memory; a later error of the compiler is then not reported. Messages name a path with at most 100 characters | `INPUT_ERROR` / `INVALID_PROJECT` |
| Length of a target function | 262,144 UTF-16 units, from its first word to its last brace. The checks run on the main thread without a pause, and at this length they take seconds. | `UNSUPPORTED` / `UNSUPPORTED_SYNTAX` for the target |
| Rejections listed for one target, and compiler errors and paths that were not read, listed for a run | 100 each: rejections in the order of the checks, errors in the order in which the compiler gives them. There could be hundreds of thousands, which would not fit into a receipt. | A last message says how many more there are. The reason code is not affected |
| Length of a `bigint` literal in a target function | 10,000 UTF-16 units, with its prefix, separators and `n`. The time to convert a number between text and value grows faster than its length: one conversion of 10 million digits blocked the main thread for 2.5 to 5.6 seconds. | `UNSUPPORTED` / `UNSUPPORTED_SYNTAX` for the target |
| Length of a `bigint` value in the witness file | 10,000 characters, with its sign. In a test, one clause with 900 remainders took 0.1 seconds on numbers of this size and 16 seconds on numbers of 300,000 digits. | `INPUT_ERROR` / `INVALID_WITNESS_FILE` for the run |
| Targets in one run | 100 | `INPUT_ERROR` / `INPUT_TOO_LARGE` |
| Output of a child process | 16 MiB; 1 MiB for the `--version` call of the container program | `TOOL_ERROR` / `RUNNER_FAILED`, or replay `failed`. For `--version`: replay `unavailable`, `wrong_engine` |
| Output after a child process has ended | Read for 1 more second. Only a process that was not stopped can hold the output open longer. | The output is cut, the run counts as a normal end and nothing marks the missing part |
| Replay container | 30 seconds for the program, counted from the moment the container runs, 512 MiB memory, 64 processes | The container is removed by name. Replay `failed`; the status stays `NOT_PROVED` or `INCONCLUSIVE` |
| Creating, starting and removing a replay container | 120 seconds for the `run` command in addition to the program's 30, so 150 in all; 120 seconds for `rm` | The client is stopped and the container is removed by name. Replay `failed`. One run of a container takes at most 270 seconds |
| Other calls of the container program: `--version`, `image inspect`, and `inspect` of a container | 120 seconds each | For `--version`: replay `unavailable`, `engine_timeout`; `reproduce` takes such an engine for none. For `image inspect`: the same. For a container: it is asked again |

**Branch joining.** By default, Silicon follows every path through a series of `if` statements separately. With `--moreJoins=2` it joins them again. Trial with `if (p) { v = v + 1n; }` repeated, a 25-second limit and a true contract:

| Number of `if` statements | Default | `--moreJoins=2` |
|---|---|---|
| 10 | 1.9 s | 1.1 s |
| 12 | 3.6 s | 1.2 s |
| 14 | 10.0 s | 1.2 s |
| 16 | Timeout | 1.9 s |
| 20 | Not run | Timeout |

This table is from an early trial with programs written by hand. The finished `verify`, measured on 2026-12-22 with the default time of 60 seconds on a busy computer, does much better with joining: 325 statements `if (x > 7n) { r = r + 1n; }`, each with another number, were proved in three of three runs, and 328 timed out; with `r = x` in the branch, 1,024 were proved. Why the early trial was so much slower is not known.

For a false contract with 10 statements, the default reported the same error 1,024 times, and joining reported it once. On 51 trial programs, with 92 true and 36 false methods or functions, both settings gave the same results, and counterexamples still listed every parameter. If a backend test in M0 or M1 gives a wrong result with this option, it is removed and the lower limit is documented.

Targets run one after another, the functions that a target calls before it. There is no limit for the whole run; a caller that needs one stops the process.

**Stopping a program.** Viper-TS stops a program and the processes that it started at the time limit, at the output limit, when the program ends, and on SIGINT, SIGTERM or SIGHUP (R-SEC-03). `src/cgroup.ts` does this in one of two ways, and the result of `run()` names the way:

*   `cgroup`, where Viper-TS can make a cgroup v2 group below its own, with `cgroup.kill` (Linux 5.14 or later). The program starts in a group of its own. Viper-TS writes `cgroup.kill`, waits until the group is empty and searches `/proc` once for processes that have left the group. It searches again only when it found one, or when something still holds the output open after the program has ended.
*   `proc`, everywhere else. Viper-TS searches `/proc` until several searches in a row find nothing.

**The `/proc` of another PID namespace.** `process.kill()` takes the IDs of the PID namespace of Viper-TS, and `/proc` shows those of the namespace that it was mounted for. So Viper-TS searches `/proc` only when the `NSpid` line of `/proc/self/status` has one number and that number is its own process ID. Where the line is missing, as under gVisor, or on Linux before 4.1 or without PID namespaces, both the `Pid` line of that file and the target of the link `/proc/self` must be its own process ID. There an equal number in two PID namespaces would pass, which the `NSpid` line would have shown. A file that cannot be read counts as not so. It is not so after `unshare --pid --fork` without `--mount-proc`, or in a container that is given the host's `/proc`; a container with a `/proc` of its own passes. When it is not so, Viper-TS signals no ID that it read in `/proc`:

*   With a cgroup the program runs, and `cgroup.kill` stops its group. Processes that have left the group are not searched for, and the result of `run()` names the way `cgroup-only`.
*   Without a cgroup no program starts. The command ends with a tool error whose message names this cause: `COMPILER_FAILED` for the TypeScript compiler, which starts first, and `RUNNER_FAILED` for the runner. `check-env` applies the same test and reports this as not ready.

A search also needs the program's own entry in `/proc`. Where that cannot be read, the way is `cgroup-only` with a cgroup. Without one, the program is killed and `run()` fails. An entry that is gone, because the program has ended, is not such a failure: the search then takes what has the run's variable, and the descendants.

Each program gets a random value in the variable `VIPER_TS_RUN`. A search takes the processes that have this value in their environment, those in the program's session, and the descendants of both. A descendant is taken only while its parent's ID is still that parent's: both are read again before it is signalled, because an ID is used again. Never signalling a foreign process comes before finding every process of the program. So, once the program has ended, its process group is signalled once, before any search, and never again. By its session alone a process is taken only while no other process has the program's ID, and only if it started no later than the program ended.

A search reads the newest process first, to stop a chain of forks at its newest link. The kernel gives out IDs upwards and begins again at the end, so the search takes the last ID given out from `/proc/loadavg`. The IDs up to that one are the newer ones. It also looks up directly those of the last 256 IDs that are above the highest of them in the list of `/proc`, because a process can start after the list has passed its ID. Where `/proc/loadavg` cannot be read, the highest ID is read first. While a process starts a program file, the kernel shows its environment as empty. So, when a process shows an empty environment and its session does not take it, a search reads the environment again for up to 2 ms. It does this once for each process, and never for a zombie or a process of session 0, such as a kernel thread. All these waits of one search together take at most about 100 ms, so that they cannot use up the 10 seconds of the search. On a busy machine a program file takes longer to start. The kernel then shows that the process has no environment yet, so a search does not end while a process that started before it did shows both this and an empty environment: it goes on, up to its 10 seconds. A process that shows it from the first scan of a search to the end of its time is not waited for again by a later search of the same program, so that a start which never ends costs the 10 seconds once. A search that ends, also because its time is up, kills every process that it has stopped.

Neither way finds these:

*   A process that has left the program's session, shows no `VIPER_TS_RUN` and has lost its parent before a search has taken it as a descendant, which includes a parent that ends while the search reads it. It shows none when its environment is empty, when starting a program file takes longer than the 10 seconds of the search, when the search has no time left to wait because many processes show an empty environment, or when the environment cannot be read, as with a program file of mode 0111. In the `cgroup` way it must also have left the group, and a parent that was still in the group is gone by the time of the search. In the `proc` way a parent in the program's process group is gone too, when the program has ended.
*   A chain of forks whose newest link has always moved on between the moment a search looks its ID up and the moment it reads it. In the `cgroup` way this is a very fast chain that has left the group.
*   A process that another service of the host starts at the program's request, such as `systemd-run`.

For the container program only the process group is stopped, because it starts helpers that must outlive it; the container is removed by name. The TypeScript process is started by the TypeScript API client, and closing the client ends it.

**Interruption.** On SIGINT, SIGTERM or SIGHUP (the terminal was closed), every command stops its child processes as described above, removes the running container by name, deletes its temporary and staging folders, prints no JSON, writes no bundle, and exits with 130, 143 or 129. It does not end with `process.exit()`: in Node 24.24.0 that waits for V8's background threads, and one of them can wait for a garbage collection by the main thread, so that neither goes on. In a trial, 3 of 128 interrupted commands hung this way after all cleanups were done. `process.execve()` replaces the process with `/bin/sh -c "exit <code>"` instead. The same holds for the end after an unexpected error. Node reports a signal only when its event loop turns, so directly before the bundle is moved into place and before the JSON is printed, the command lets the loop turn twice and asks whether a signal has arrived. A signal that arrives after that moment has no effect on what is saved. It can cut off printed JSON of more than 64 KiB when the reader is slow, so a caller uses the output only when the exit code is not 129, 130 or 143. After an unexpected error, with exit code 3, the output can be cut off too, and is then not valid JSON. A second signal in the last milliseconds can end the shell itself; the caller then sees the signal instead of the exit code, after all cleanups. Each cleanup step may take 30 seconds. After that the next one starts, so a step that hangs cannot keep the process alive. On a busy machine, removing a container took longer than 10 seconds. If it takes longer than 30, the time limit inside the container still ends it. This needs a main thread that is never blocked, so Viper-TS uses the asynchronous clients of TypeScript and Node. In a trial with TypeScript 7.1.2 and a large file, the synchronous client ignored SIGTERM until the analysis had finished. With the asynchronous client the handler ran at once, and no compiler process remained. Some steps on inputs at the size limits still run in one piece. On a very busy machine, reading the paths of the largest allowed bundle took up to 7.4 seconds, and one long clause on an input of 130,000 digits took 8.4. Stopping a program runs in one piece too. It waits for the group to empty, searches `/proc` and removes the group. Each of these ends after at most 10 seconds, the search only once the scan that runs then has ended. The waits for empty environments are part of the search. A signal waits that long; this is accepted.

After SIGKILL Viper-TS cannot clean up, so two other rules limit what remains:

*   The runner exits when its standard input closes, which happens when Viper-TS ends. In a trial, Java and Z3 were both gone within 2.5 seconds after their parent was killed.
*   The replay container runs Node under `timeout` with 40 seconds, 10 seconds longer than the program's limit in the table. Code in the container can stop that program; Podman then still ends the container with `--timeout`, 160 seconds after it created it. `container.ts` takes the program's limit and the one for the container program as optional parameters and calculates the other two from them, so that its tests do not depend on how fast the machine starts a container. The commands always use the limits in the table. In a trial with Podman and a shorter limit, the container ended and was removed after its client was killed.

Only the temporary and staging folders, and the group of a program, can then remain.

Silicon's own `--timeout` starts only after Java and Z3 have started. The process limit covers the whole runner.

The time limit for the precondition program is separate from the one for the main proof. If the precondition program runs out of time or memory, no input is known, and the main proof still runs. If it ends with a `TOOL_ERROR`, the target ends there: its obligations are `NOT_RUN` and it has no `backend` part.

### Lowering and Viper output

The small typed form has these nodes. Every node has a source location, and every expression has type `boolean`, `bigint` or `number`.

*   **Function**: parameters, local variables, `requires`, `ensures`, body.
*   **Statements**: `Assign` (variable, value), `If` (condition, then, else), `Return` (value).
*   **Expressions**: `Literal`, `Variable`, `Unary` (operator, operand), `Binary` (operator, left, right), `Conditional` (condition, then, else).

| TypeScript | Viper |
|---|---|
| `(e)` | The form of `e`. Parentheses from the source are dropped, because the output adds its own. |
| Parameter or variable `x` | `v<n>_x`, where `<n>` counts variables in source order. Characters outside `A-Z`, `a-z`, `0-9` and `_` become `_`. |
| Function `f` | Method `m_f`, with the same character replacement |
| Parameter that the function assigns | An extra local variable `c<n>_x`, with the parameter's number, set from the parameter first. The body uses the copy. Contracts still use the parameter. |
| `bigint` literal | Its value in decimal digits, without separators or `n`. Hexadecimal, octal and binary forms are converted. |
| `true`, `false` | `true`, `false` |
| `const`, `let`, assignment | `v<n>_x := value`, one line for each variable from left to right. In the body, `value` is a variable, a literal or a temporary `t<n>`. |
| `return e` | `r_result := e`, then `goto l_end` |
| `if`/`else` | `if`/`else` |
| `c ? a : b` | `(c ? a : b)`. In the body it is an `if` where `a` or `b` has a division, see "Temporaries". |
| `!`, `&&`, `\|\|` | The same operators. In a clause, Viper checks a division on the right side only when the left side requires it. In the body, `&&` and `\|\|` are an `if` where the right side has a division, see "Temporaries". |
| `===`, `!==` | `==`, `!=` |
| `<`, `<=`, `>`, `>=`, `+`, binary `-`, `*`, unary `-` | The same operators |
| `a / b`, `a % b` | `js_bigint_div(a, b)`, `js_bigint_mod(a, b)`. Both require that `b` is not zero. |
| `result` in a contract | `r_result` |
| `old(e)` in a contract | `e`. M1 has no memory, and contracts already use the entry values of parameters. |

The nodes and statements for records are in the M3 design.

**Parentheses.** Every unary, binary and conditional expression is written in its own parentheses, including at the top level. Without them, `!(a && b)` would become `!a && b`, which has another meaning.

**Temporaries** (spec R-SEM-04). `temporaries.ts` turns each operation of the body, that is each unary, binary and conditional expression, into one assignment to a typed variable `t<n>`. No value in one of them is read after its statement, so each statement takes the variables of the statements before it again, the first of each type first; a new one, numbered on from 0, is declared only when all of its type are taken. With a new variable for every operation, the proof of 1,024 `if` statements in a row took about twice as long. The operands come first, the left one before the right one, as JavaScript evaluates them. Variables and literals are not operations and stay where they stand. The condition of an `if` and a returned value are computed before the `if` or the assignment to `r_result`. Contract clauses stay expressions.

JavaScript reads one of the two sides of `c ? a : b`, and the right side of `&&` and `||` only when the left side requires it. Where such a side has a `/` or `%` on `bigint`, the only operations that can throw, the expression is an `if` whose branches compute one side each into the same temporary: `a && b` as `a ? b : false`, `a || b` as `a ? true : b`. Elsewhere computing a side that JavaScript does not read cannot be observed, so it stays one operation, and the number of paths does not grow. An `if` for every `?:`, `&&` and `||` would add paths, see "Branch joining".

`emit.ts` reads the forms of expressions from `semantics/rules.json` and has no copy of them. Three entries, as examples:

```json
{ "schemaVersion": 1, "ecmascriptEdition": "2026", "rules": [
{ "id": "equal", "syntax": "===", "ecmascript": "sec-equality-operators",
  "signatures": [ { "operands": ["bigint", "bigint"], "result": "boolean" } ],
  "viper": "({0} == {1})", "helper": null,
  "cases": { "true": ["true-shadow"], "false": ["false-assigned-parameter"] } },
{ "id": "divide", "syntax": "/", "ecmascript": "sec-multiplicative-operators",
  "signatures": [ { "operands": ["bigint", "bigint"], "result": "bigint" } ],
  "viper": "js_bigint_div({0}, {1})", "helper": "js_bigint_div",
  "cases": { "true": ["true-negative-divisor"], "false": ["false-division-floor"] } },
{ "id": "literal-bigint", "syntax": null, "ecmascript": "sec-literals-numeric-literals",
  "signatures": [ { "operands": [], "result": "bigint" } ],
  "viper": "{0}", "helper": null,
  "cases": { "true": ["true-sign"], "false": ["false-remainder-sign"] } }
] }
```

*   `{0}`, `{1}` and `{2}` stand for the operands in source order. For a literal, `{0}` is its converted value.
*   `signatures` lists the accepted types.
*   A rule ID has one operand representation, `representation` (spec §5): the type of the value that it works on. Where a construct works on more than one type, the bare ID is that of `bigint` and the others end in `-boolean`, `-number` or `-record`, such as `conditional` and `conditional-boolean`. A rule that works on no value of its own (`block`, `if`, `while`, `for`, `import-function`) has `null`. Passing an argument (`argument`) and setting the initial value of a field (`initial-field`) are operations of their own, so `call` names the type of the result alone and `allocate-record` none of its fields.
*   `helper` is `null` or the function from `semantics/bigint.vpr` that the form needs.
*   A rule is enabled when it is in this file and the gate of its capability is open, see "Capability gates and qualification". The file is qualified only for the versions in `toolchain.lock.json`.
*   `capability` and `digest`, which the examples above leave out, are those of "Capability gates and qualification".

For `abs` in CUJ 1, the output is:

```viper
method m_abs(v0_x: Int) returns (r_result: Int)
  ensures (r_result >= 0)
  ensures ((r_result == v0_x) || (r_result == (-v0_x)))
{
  var t0: Bool
  var t1: Int
  var t2: Int
  t0 := (v0_x < 0)
  t1 := (-v0_x)
  t2 := (t0 ? t1 : v0_x)
  r_result := t2
  goto l_end
  label l_end
}
```

`js_bigint_div` and `js_bigint_mod` come from `semantics/bigint.vpr`. Each is written before the method, in that order, and only when the program uses it. The text of `semantics/number.vpr` comes before them when the program contains a number. In a trial, Silicon gave the expected result for a Viper version of every proof case in the corpus.

The precondition program for a target has one method with the same name, parameters and `requires` clauses, no result, no `ensures`, and the body `assert false`. In a trial, Silicon accepted the `abs` program above, and rejected it when the first clause was changed to `(r_result > 0)`.

### Input and evidence rules

#### Compiler options and errors

These rules apply to the options that the 7.1 API reports, after `extends`. The API leaves out options that are not written. Such an option has the default of the pinned compiler version. The defaults of 7.1.2 meet all rules below, so an option that is not written is accepted.

The project must have `strict: true`, no `noCheck`, a compile target of ES2020 or later, and `module` set to `es2020`, `es2022`, `esnext` or `preserve`. `node16`, `node18`, `node20` and `nodenext` are accepted only for an `.mts` file, or for a `.ts` file whose nearest `package.json` has `"type": "module"`. A `.cts` file is always refused. So is a file inside a `node_modules` folder whose nearest `package.json` has `"type": "commonjs"`, because 7.1.2 then writes CommonJS also under `es2022` and `esnext`. In a trial it did not do so under `preserve`, but such a file is refused there too. A path in the contract can be a link inside the project: the rules for the kind of file apply to the name in the contract, to the name that the compiler uses and to the real path. The rule for `node_modules` holds when any of these is in such a folder, and then the file is refused when the nearest `package.json` of the compiler's name or that of the real path has `"type": "commonjs"`: the compiler reads the first one, and it can be another file.

These API calls must return no diagnostic of category error:

| Call | Reason code |
|---|---|
| `getConfigFileParsingDiagnostics`, `getProgramDiagnostics` | `INVALID_PROJECT` |
| `getSyntacticDiagnostics`, `getBindDiagnostics`, `getSemanticDiagnostics`, `getGlobalDiagnostics` | `TYPE_ERROR` |

A project can list `contentMappers` in `tsconfig.json`, which are programs that TypeScript starts. In a trial with 7.1.2, such a program ran on the host when `runExternalCode` was `true`. With `false`, it did not run, and `getProgramDiagnostics` returned error 18068. Viper-TS always sets `false`, so such a project gives `INVALID_PROJECT`.

The program of a project reports no semantic errors for the files of a project that it references. A test with 7.1.2 found the error only after opening the referenced project itself. So Viper-TS also opens every project reached through `references`, directly or indirectly, and applies the option rules and the calls above to each one. An error in any of them ends the run with the same reason code as an error in the main project.

When a referenced project lists the target's file, the target is judged and compiled with that project's options and types, also when the main project lists the file too, as it does with the default `include`. When several referenced projects list it, the target is refused with `UNSUPPORTED_COMPILER_OPTIONS`, because the types in it can differ between them. A project can list one file under several names, through a link. The types and the module format can differ between the names. So only an entry with exactly the name that the main project uses for the file is accepted. If a referenced project lists the file only under other names, the target is refused with the same reason code. So is a target whose path in the contract is another name than the one that the main project uses, when the referenced project lists that path too: the types under the two names can differ, and nobody would notice which were used. In a trial with the default `include`, TypeScript listed only the name through a linked folder, and there a parameter was `bigint` that is `boolean` under the file's own name.

`getDeclarationDiagnostics` and `getSuggestionDiagnostics` are not used, because they do not affect the function's behavior.

#### Contract clauses

**Parsing.** Each clause is saved with 24 spaces in front, otherwise unchanged and without added parentheses, as its own file in an in-memory project that contains only the clauses. A clause is accepted when all of these hold:

*   `getSyntacticDiagnostics` returns nothing for its file.
*   The file has exactly one statement, and it is an expression statement.
*   Only whitespace comes before and after the expression. A final `;` or comment is refused.
*   A clause that starts with a byte order mark is refused, although JavaScript counts the mark as whitespace: the compiler would count positions from after the mark.

In a trial, TypeScript 7.1.2 built a normal expression covering the whole text for the broken clause `(x > 0n`. Only the diagnostics showed the error. `a) || (b` gave four errors, and adding parentheses around it would have hidden them.

**Content.** A clause may use the expressions, operators and literals that are accepted in functions, plus `result` and `old`. Types are checked by rule: both sides of an operator must have the same type, and the operator must accept it. Any failure gives `INVALID_CONTRACT`. Names may refer only to parameters, `result` (in `ensures`) and `old(...)`. `old` is allowed only in `ensures`, takes one expression over parameters, and may not contain `result` or another `old`. Clauses must be `boolean`. A parameter named `result` or `old` gives `INVALID_CONTRACT`. The rules for fields and `effects` are in the M3 design. A target whose `invariants` is not empty gives `UNSUPPORTED_SYNTAX`; the file format itself allows them.

#### Witness search

The witness search looks for an input that satisfies the preconditions. It tries user witnesses first, then both booleans and `0`, `±1`, `±2`, `±(2^31)`, `±(2^53)`, `±(2^64)`, and each contract or source literal with its two neighbors, up to 1,000 combinations. User witnesses do not count toward the 1,000.

**Work of evaluation.** The number of inputs does not bound the time, because the clauses can be long, many and on long bigints. So the evaluation of clauses in the host is also bounded by a count of work. It is a count and no time: the same input is within it on every computer, so `reproduce` judges a result as `verify` did.

| What is evaluated | Units |
| --- | --- |
| Each argument of an input, and each field of its objects | 1 |
| Each clause | 50, for the turn of the event loop before it |
| Each evaluated node of a clause | 1 |
| `+`, `-`, unary `-` and comparisons on bigints | and the length of the longer operand in words of 64 bits, divided by 8 |
| `*` | and `m × √n / 8`, where `n` is the length of the shorter and `m` of the longer operand in words; near the 1,048,576-bit limit also `m + n` |
| `/`, `%` | and `a × √n / 4`, where `a` is the length of the dividend |

A length in words is rounded up to the next power of two, and every quotient and root down. The units are charged before the operation. The witness file, the candidates, Silicon's inputs and, in replay, the witness that the search found and the recorded witness each have 50,000,000 units of their own for the preconditions, so that what one of them uses up, such as Silicon's inputs, which can differ between runs, does not move the end of another. An input that two sources give is evaluated once and counted in both. The postconditions have 500,000 units for each result. So what replay says of a result depends on that result alone, not on the other inputs or their order, which differ between `verify` and `reproduce`. A bundle written before these limits existed can give `mismatch` when its witness needs more work; nothing was released then.

*   The witness search: a source that uses up its units ends, as one without more inputs. When no other source finds an input, the result is `PRECONDITION_INHABITATION_UNKNOWN`, and `limitReached` is `true` for the candidates. A diagnostic says that the search stopped at the limit, or names the input of the witness file that was too much work.
*   Replay: an input whose preconditions are past the limit does not run. A result whose postconditions are past it has `pastLimit: true` in `replay.json`. It counts as one that cannot be judged, but an access that the effects do not allow is still its violation, also when a clause that was not reached would be false. Without a violation, replay is then `failed`, never `no_violation_found`.

The largest amount that a case of the corpus uses is 66,360 units for a source and 356 for a result. On the development computer, inputs made to use up the limit end after 1 to 3 seconds for each source, and 1,000 results at the limit of a result are judged in up to about half a minute.

The order for `number` is in the M2 design, and the order for records in the M3 design. For each `bigint` parameter the order is literals from `requires`, literals from `ensures`, literals from the function body, then the fixed values as listed, without repeats. Within each group, clauses go by index and text from left to right. A literal `n` gives `n`, `n - 1`, `n + 1`. A unary minus whose operand is a literal belongs to that literal; the minus in `x - 1n` does not. `±n` means `n`, then `-n`. For `boolean` the order is `true`, `false`. Then the preconditions take out of each list what they rule out by themselves: a clause, or a part of a `&&` in one, that compares a parameter, or a field of a record parameter, with a literal by `===` or `!==`, or reads it as a condition or under `!`. A list that would be left empty stays whole, and one that loses nothing keeps its order. An input with a value so taken out does not satisfy the preconditions, so no input that does is left out, and `requires n === undefined` needs one combination and not the many in front of `undefined`. Then each other such part that reads exactly one parameter or field is computed for each value left in its list, and a value for which it is false goes too; a list that would be left empty stays as it was. This has 50,000,000 units of its own, as the sources of inputs have: what it does not reach keeps its values. The event loop gets its turns during it. Combinations are tried by the sum of their positions, lowest first; equal sums are ordered by the first parameter's position, then the second's, and so on. If none fits, it runs the precondition program. Proved means `VACUOUS_CONTRACT`. Otherwise it checks Silicon's counterexample as one more candidate, and if that also fails, the reason is `PRECONDITION_INHABITATION_UNKNOWN`. The receipt records which source gave the witness and whether the limit was reached.

#### Replay eligibility

Replay runs only if the target can be called from outside its file (the rules below), its file contains only function declarations, type declarations, `import type` declarations, export lists without `from` and `const` statements with literal initializers, in the source and in the compiled JavaScript, and the compiled JavaScript contains no import except those that the M4 design allows ("Replay across files"). In any other file, code could run at load time, so replay is `unavailable`. A target counts as exported when it has `export` or is in an export list of its own file. The harness uses the first exported name, which `as` can change. For a target that its file does not export, the module is the JavaScript that the compiler wrote, unchanged, and behind it one line of its own, `export { name };`, with the name of the function declaration, and the harness calls it by that name. The line is added only when that name is an identifier, the file exports no other value under it (the compiler is asked, so a type under the name does not count), the file does not run as a script, and no file that replay loads, the target's own included, imports or re-exports the name from the target's file: Node refuses to load such an import of a name that is not exported, and with the line it would load. The reason is then given also for a target without a loop and a call. A namespace import and `export *`, which would show the new name too, are in no file that replay loads; the other rules of this section hold for the JavaScript without the line, and the files that the target imports are not changed. The rules against a replaced function ("Scope") refuse such a target as they refuse an exported one, so the added export gives the function that was proved. The name comes from the syntax tree of the source file, and a file with `import(...)` or `import.meta` anywhere is not eligible. The compiled JavaScript is checked only for an import or load-time code that the compiler itself added. It is never used to choose the function: in a trial, valid JavaScript such as `a < b > /re/` was read as a call with type arguments, and text inside the regular expression then looked like an export of another function.

### Interfaces

Each JSON file below has a schema in `schemas/`, and every reader checks it. One exception: `verify` saves the result file of a runner that gave no usable result as it is. A runner that was stopped or crashed can leave a cut-off file, which is not JSON. `reproduce` checks each saved result file of the bundle before the repeat. It accepts a file that is not JSON only when the target's `backend.decision` is `timeout`, `out_of_memory` or `internal_error` (`runner-result.json`), or its `nonVacuity.status` is `unknown` (`precondition-result.json`). Nothing is read from such a file. Every other wrong form, including each complete JSON value that the schema refuses, that writes a key twice in one object or that is not valid UTF-8, is a `bundle` difference. `toolchain.json` is read just as strictly (R-SEC-01). Each file is an object with a `schemaVersion` of `1` and rejects unknown fields. Harness output lines and command output are checked in the same way but have no `schemaVersion`. A value is written as `{"type": "bigint", "value": "-7"}` , `{"type": "boolean", "value": true}` or `{"type": "number", "value": "3ff0000000000000"}`, the 64 bits of a number.

#### Project root

The folder that holds the configuration file given with `--project`. The file can have any name that ends in `.json`; otherwise the result is `INVALID_ARGUMENTS`. Paths in `contracts.json` and in the witness file are relative to it. They must use `/` and have no `.` or `..` part, so each file has one spelling. A target listed twice is a format error.

#### Host configuration

`$XDG_CONFIG_HOME/viper-ts/config.json`, or `~/.config/viper-ts/config.json` when that variable is not set. Fields: `javaPath`, `runnerJarPath`, `z3Path` and the optional `containerPath`, all absolute. `containerPath` and `containerEngine` (`podman` or `docker`) are given together; one without the other is refused. If the program's `--version` output does not name that engine, replay is `unavailable`. (Podman can be installed under the name `docker`.) The optional `externalRoots` lists at most 100 folders outside a project that Viper-TS may read, and never writes (R-SEC-02). Only this file can approve one: no contract, command line or project setting. A root must be a folder, not `/`, and one that is inside the project, or that is reached through a link in it, gives `INVALID_HOST_CONFIG`, as does a path that is no folder. `verify` makes this check, and refuses a tool path that leads through the project. `reproduce` has no project on disk, so it makes neither check, and the approved roots of a repeat are those of the receipt: a folder of this computer with the sender's project path changes nothing. A root is read as the project folder is, with the `node_modules` folders and `package.json` files above it, and the replay container does not get it. A target stays inside the project. The roots that the compiler asked about are recorded in `inputs.externalRoots`, relative to the project folder, and `reproduce` takes them from the bundle and not from this file. A path inside the verified project is refused, and so is one that passes through the project by a link, or through a link whose target is too long or not valid UTF-8 (`INVALID_HOST_CONFIG`). `XDG_CONFIG_HOME` counts as not set when it is empty. A relative value, or neither it nor `HOME`, gives `INVALID_HOST_CONFIG`: a relative folder would be read from the current folder, which can be the verified project.

#### Temporary files

Each run creates one private folder with `mkdtemp` in the system's temporary folder (`os.tmpdir()`, read before the environment is cleaned). Its subfolders are used for `TMPDIR`, Java's `java.io.tmpdir`, Silicon's `--tempDirectory` and the replay work folder. Java ignores `TMPDIR`, and without `-XX:-UsePerfData` it always writes a file to `/tmp`. It is deleted when the run ends, also after an error. A folder that cannot be removed stays; the command names it on standard error and keeps its result and exit code. It can hold generated programs and other data of the run. A temporary folder with a comma in its path cannot be mounted into the container, so replay cannot run: `check-env` reports `test_run_failed`, and `verify` reports `TOOL_ERROR` / `CONFINEMENT_FAILED` for a target that needs a replay. No output names the comma.

#### Tool checks

Each tool is compared with `toolchain.lock.json`:

| Tool | What is hashed (SHA-256) |
|---|---|
| Runner JAR, Z3 | The file |
| TypeScript | Every file in the `typescript` package and its Linux x64 package |
| Java | Every file in the Java folder. `javaPath` must be `<folder>/bin/java`, after links are resolved; any other path gives `INVALID_HOST_CONFIG`. The folder must contain the file `lib/modules`, which every Java 21 build has. Without that file the state is `mismatch` and nothing is hashed, so that a script in `~/bin/java` does not cause the whole home folder to be read. A file name with a line feed, or one that is not valid UTF-8, gives `mismatch`. A link inside the folder is not followed. It counts with the SHA-256 of the text `link:` followed by its target as written, because Java would run a library that an added link points to. The official build has 205 links, all to license files in the same folder. Anything that is not a file, folder or link, and a name with a line feed, gives a wrong hash. |
| Node | The program that runs Viper-TS |
| Replay image | Not hashed by Viper-TS. The image is named by its registry digest for Linux x64, `docker.io/library/node@sha256:<digest>`, and started with `--pull=never`. |

For TypeScript, each path in the hash starts with the package name. For Java, paths are relative to the Java folder. The lock file has this form:

```json
{ "schemaVersion": 1, "platform": "linux-x64",
  "tools": {
    "typescript": { "version": "7.1.2", "sha256": "..." },
    "node": { "version": "24.24.0", "sha256": "..." },
    "java": { "version": "21.0.13.1+2", "sha256": "..." },
    "runner": { "version": "0.1.0", "sha256": "..." },
    "z3": { "version": "4.13.3", "sha256": "...", "url": "https://..." } },
  "sources": { "silicon": "<commit>", "silver": "<commit>" },
  "replayImage": "docker.io/library/node@sha256:..." }
```

A hash mismatch gives `TOOL_HASH_MISMATCH`. `image inspect <image>` must return exit code 0; otherwise the image is missing and replay is `unavailable`. When this call, or any call of the test run below, is stopped at its time limit, the reason is `engine_timeout`: the computer was too slow, and neither the engine nor the image has failed. A test run that saw from inside that the container does not confine it stays `not_confined`, also when the limit then stops it. `reproduce` takes an engine with `engine_timeout` for none. It does the same with one that passes the test run and then runs out of time before the container of a replay has started: replay is `failed` and not an error of the target. A target that the recorded run ended because the container program failed is excepted from both. `check-env` also runs the harness once on the module `export function id(x) { return x; }`, a constant in `container.ts`, with the input `7n`. The run must return `7n`. The module of this test run also observes its confinement (see "Replay container"). If the run fails, for example because SELinux blocks the work folder, replay cannot be used: `check-env` reports it as `unavailable`, and `verify` as under "Replay container". At startup, the lock file and host configuration are read with strict `JSON.parse` and their schemas only. The duplicate-key check uses the TypeScript package, so it starts after that package has been checked, and applies to project input.

#### Runner JAR

Two builds from the same source give the same bytes, from any folder and in any time zone. The build writes UTC times, and it stops with another Java version or when the Silicon submodule is changed or on a branch. `toolchain.lock.json` holds the version and SHA-256 of the JAR. No JAR is published, so the entry has no `url` and users build the JAR themselves.

Each change to the JAR needs its new hash in the lock file, in the same pull request. `tests/unit/runner-jar.test.ts` records the hashes of the files from which the pinned JAR was built (`NOTICE`, `LICENSE`, the license texts, the runner's sources and build files), outside the JAR, and fails when one of them has other content. CI builds the runner from source, stops when the hash differs from the one in the lock file, and runs `test:backend`, `test:corpus` and `test:replay` with that JAR, the last with Podman and with Docker.

For a release, once the author decides on one:

1.  The change is committed and tagged `runner-v<version>`.
2.  A CI workflow builds the JAR from that tag, attaches it as `viper-ts-runner.jar` to a draft GitHub release and publishes a GitHub build attestation, a signed record of the commit that was built. The author approves the release by publishing the draft.
3.  A second commit adds the JAR's address to the lock file.

#### Runner

Called as `java -Xss128m -Xmx4g -XX:+ExitOnOutOfMemoryError -XX:-UsePerfData -Djava.io.tmpdir=<folder> -jar viper-ts-runner.jar --input <file.vpr> --config <config.json> --output <result.json>`. Both JSON files have `schemaVersion`. The configuration has one other field, `siliconOptions`: the complete list of options, which the runner passes on unchanged. Viper-TS keeps the runner's standard input open and sends nothing. A background thread in the runner reads it and stops the process when it closes. The result has these fields:

| Field | Meaning |
|---|---|
| `outcome` | `success`, `verification_failure`, `input_error`, `timeout`, `out_of_memory` or `internal_error` |
| `siliconVersion`, `options` | What was run, including `--exhaleMode=1` |
| `checkedMembers` | Names of methods and functions that Silicon reported as checked, with or without errors |
| `errors` | For each error: `kind` (Silver's error ID, such as `postcondition.violated`, or `runner.error` for a failure that Silver and Silicon do not describe), `reason` (the ID of Silver's reason, such as `assertion.false`, or `null`), `member`, `start` and `end` (line and column), `message`, `counterexample` when Silicon gives one (variable names and values as text), and `reasonUnknown`, the reason that Z3 gave when it did not prove the check, as text. The runner gives it only for `assertion.false` and `division.by.zero`, because for other kinds Silicon can keep the reason of an earlier check. It does not say whether the claim is false: plainly false claims also get one. No status depends on it. `member`, `start` and `end` are `null` when Silver gives none, for example for a timeout. A verification error without a position matches no obligation. |
| `elapsedMs` | Run time |

A missing or invalid result file, or one whose `options` are not the ones that were sent (unless the outcome is `internal_error`), is a `TOOL_ERROR`, unless Viper-TS stopped the runner at its time limit, or Java ran out of memory (exit code 3 without a result file, a code that the runner never uses itself).

#### Replay

The compiled module is always saved as `module.mjs`, and the harness loads it with a static `import * as`. A dynamic `import()` would call an exported function named `then` while loading. In a trial, such a function made a correct `abs` return `-1n`; with the static import it returned the right value. The input file has `export` (name) and `inputs` (a list of argument lists). The harness prints one JSON line for each input that ends, in the order in which they end: `index`, and either `returned` (a value) or `threw` (`name` and `message`). A returned value of any other type is written as `{"type": "other"}`. It conflicts with the type check, so that input counts as failed. Only a `RangeError` with the message `Division by zero` counts as a violation. For any other error, such as `Maximum BigInt size exceeded`, that input counts as failed, because the proof does not model it. The harness continues with the next input after any error. Viper-TS stops reading after 100 refused output lines, so that a flood of lines cannot block it.

`executionIdentity` names the image and the SHA-256 of the module and of the harness that the container ran (R-SEC-04). When the module has the added export of "Replay eligibility", `addedExport` is its name, which is the symbol of the target; the module without its last line is the compiler's JavaScript. The receipt has no source, so it cannot say whether a target needs the line: `reproduce` compiles the saved source again and compares `executionIdentity`, and a bundle that claims `addedExport` for an exported target, or omits it for one that is not, differs. For a target with profile `m4`, and for one whose replay loaded other files of the project, `files` names every other file that the container got, with its SHA-256. How long an input may run, and which other files the work folder holds, is in the M4 design.

A complete, valid output line counts even if a later input fails or the container is stopped. So `violation_found` wins over `failed`, and `failed` wins over `no_violation_found`.

The first failing input in run order is reported, with Silicon's counterexamples first, in the order of the runner's `errors`. If it breaks several clauses, the first one in `ensures` is named.

The container is started with these arguments, which are the same for Podman and Docker, except that `--read-only-tmpfs=false`, `--timeout` and `--no-hosts` are only for Podman, and the empty proxy variables described below only for Docker:

```text
run --rm --interactive --pull=never --name=viper-ts-<uuid> --network=none
  --read-only --read-only-tmpfs=false --cap-drop=ALL
  --security-opt=no-new-privileges --ipc=none --user=65534:65534 --memory=512m
  --memory-swap=512m --pids-limit=64 --log-driver=none
  --timeout=160 --no-hosts
  --mount=type=bind,src=<work folder>,dst=/work,readonly --workdir=/work
  --entrypoint=timeout <image> --signal=KILL 40 node /work/harness.mjs
```

The work folder holds only the harness, the compiled module, a `package.json` with `"type": "module"` and the files that the M4 design adds. Its files are readable by every user. The input file is sent through standard input. `--timeout` is enforced from outside the container. In a trial, code in the container used Perl and `ptrace` to stop the `timeout` program inside, and the container kept running after Viper-TS and the Podman client had been killed. Docker has no such option, so there this remains possible when Viper-TS is killed at that moment; the limits on memory, processes and network still hold. `--no-hosts` keeps the host's `/etc/hosts` out. Docker can copy proxy addresses, which may contain a password, from the user's `~/.docker/config.json` into every new container. So for Docker the arguments also set `HTTP_PROXY`, `HTTPS_PROXY`, `FTP_PROXY`, `ALL_PROXY` and `NO_PROXY`, each also in lower case, to an empty value with `--env`. The container can still read the addresses of the DNS servers and some host paths in `/proc/self/mountinfo`, but without a network it cannot send them anywhere. A busy computer can need longer than 30 seconds to create and start a container, so the program's time is not measured on the `run` command. While that command runs, Viper-TS asks once a second with `inspect --type=container --format={{.State.Status}} <name>`, and 30 seconds after the first answer `running` it removes the container. The answer comes from the container program, so code in the container can neither delay nor extend its time by what it prints. So when the container runs within the 120 seconds for its creation and start, the program gets at least 30 seconds, and more by as long as the answer took, up to the 40 seconds of the `timeout` program inside the container. Code that stops that program is ended by the removal, or at the latest at the limit of 150 seconds on the `run` command, after which the container is removed. Podman counts `--timeout` from the moment it creates the container, not from the start of the program, so this limit has to cover the start too: it is 160 seconds, 10 more than the limit on the `run` command, and matters only when Viper-TS can no longer end the container itself. In a trial with Podman 5.4.2 and `--timeout=40`, a start that was delayed by 45 seconds lost the result. After any of these limits, `rm --force --time=0 <name>` removes the container (`rm --force <name>` for Docker). `--ipc=none` removes `/dev/shm`, which Docker may otherwise leave writable. In a trial with Podman 5.4.2 and this image, network access failed, no mounted or common folder was writable except `/dev/mqueue`, which is private to the container and ends with it, new processes were refused at the limit, and stopping the Podman client alone did not stop Node. Docker was not tried. If the arguments do not pass `container.test.ts` with Docker, Docker is left out of M1 and `check-env` refuses it.

#### Witness file

`targets`, each with `file`, `symbol` and `inputs` (a list of argument lists). An entry for a target that is not in `contracts.json`, or a second entry for the same target, is a format error. An argument list with the wrong length, or a value that does not have the parameter's type, ends that target with `INVALID_WITNESS_FILE`. A valid input that does not satisfy the preconditions is skipped. When the preconditions need more than the work of this source, that input and those after it are not used, and a diagnostic names it.

#### Obligations

`obligations.json` has `schemaVersion` 2 and an `obligations` list, the same as in the receipt. Each entry has `id` (`<kind>:<n>`, counted from 0 for each kind in the order of `silverSpan` start positions, with the outer expression first when two start at the same place), `kind`, `clauseId` (for contract clauses), `sourceSpan`, `silverSpan`, `state`, `diagnostic`, `origin` (`contract` with a `clauseId`, otherwise `source`), `sourceSha256` (of the file that `sourceSpan` is in) and `absent`. In version 3, an obligation that Z3 gave up on also has `gaveUp` ("How a status is chosen"). The kinds are `postcondition`, `frame`, `permission_return`, `read_effect`, `write_effect`, `source_division` and `contract_division`. The M3 design describes the second to the fifth. The last one covers every `/` and `%` on `bigint` inside a `requires` or `ensures` clause. Dividing numbers gives no obligation. The list has the kinds in this order.

| What happened to the main proof | State of the obligations |
|---|---|
| Runner outcome `success` | All `PROVED` |
| `verification_failure` | Each one that Silicon rejected is `REJECTED`, the others `UNKNOWN`. One whose checks Z3 gave up on is `UNKNOWN` with `gaveUp` ("How a status is chosen") |
| `timeout`, `out_of_memory`, `internal_error`, `input_error` or no valid result | All `UNKNOWN` |
| Not run, for example after `VACUOUS_CONTRACT` | All `NOT_RUN`, and the receipt has no `backend` part. If the target was rejected before the Viper program was written, the list is empty. |

The fifth state of §8, `UNSUPPORTED`, is accepted by the receipt wherever a proof is not claimed. Nothing gives it now, because unsupported code is refused before the obligations are listed.

`REJECTED` and `UNKNOWN` (and `UNSUPPORTED`) need a `diagnostic`; `PROVED` and `NOT_RUN` have none. For `REJECTED` it names the kind and reason of Silicon's errors, without their message text, which could differ between runs.

#### Matching errors to obligations

The runner reports the position of the error itself, not of its reason. In the main proof, an error matches an obligation when the positions are equal and the kinds fit: `postcondition.violated` fits `postcondition` and `frame`, with the reason `insufficient.permission` it fits `permission_return`, `assert.failed` fits the two effect kinds, and `application.precondition` fits the two division kinds. The errors of loops and calls are in the M4 design. Several errors can match one obligation. In a trial, Silicon's position for a clause left out the outermost parentheses, and its position for a division was the whole `js_bigint_div(...)` call. When the clause's own operator is `+`, `-`, `*`, `<`, `<=`, `>` or `>=` on `bigint`, the position starts where the left operand starts without that operand's own parentheses, and so on down the left side: for `((r_result * 2) <= v0_a)` it starts at `r_result`. The reason is in Silver's parser, so a new Silver version must pass the proof tests for these forms. `silverSpan` is recorded in the same way.

The precondition program is read differently. `assert.failed` or `application.precondition` means only that Silicon did not show the preconditions to be impossible. Any other error is a `TOOL_ERROR`.

#### IDs, positions and hashes

*   A clause ID is its list and index, for example `ensures[0]`.
*   A source position has `file`, `startByte`, `endByte`, `startUtf16` and `endUtf16`, all counted from 0 with the end excluded. For an obligation from a clause, also a division inside it, `file` is `contracts.json` and the position covers the clause's whole JSON string, including the quotes. For a division in the source, it covers the division expression. Byte offsets count from the start of the file, including a byte order mark. UTF-16 offsets are those of TypeScript, which does not count the mark. The span of a function goes from its first keyword, such as `export`, to its closing brace, without comments before it.
*   A witness digest is the SHA-256 of the witness list as JSON with sorted keys and no spaces, in UTF-8.
*   A Viper position has `startLine`, `startColumn`, `endLine` and `endColumn`, counted from 1 with the end excluded.
*   A hash over several files is the SHA-256 of a UTF-8 text with one line per file, `<sha256> <path>` followed by a line feed, sorted by the bytes of the path. A path that contains a line feed would make this text ambiguous, so a project with such a file, folder or link that the compiler uses gives `INVALID_PROJECT`. The same holds for a path that the bundle cannot save or that cannot be read back: one with a folder whose name ends in `.saved`, a name longer than 249 bytes, or text that is not valid Unicode. A bundle of a project with such a path has no `source/` and no `links.json`, whatever the reason code is.

#### Receipt

One receipt per run, in receipt schema version 2, with these parts:

*   `status`, `reasonCode`, `diagnostics` and `requestId` for the whole run, `scope` (`run` when the reason code has scope "run" in that run, otherwise `targets`), `inputs`, `toolchain` and `artifacts` as in §8, `options` (`timeoutMs`; the project, contracts and witnesses are in the bundle itself), `confinement` (`mode` and `mechanism`; no run fills it) and `absent`.
*   `targets`: one entry for each target in `contracts.json`, in the same order. A run that ends before `contracts.json` is accepted, such as for a missing tool, still names them when the file can be read without a link, has the format and lists no target twice; it is read without the `typescript` package then. Otherwise the list is empty and `absent.targets` says so. Each has its own `target`, `status`, `reasonCode`, `diagnostics` (a list of `message` and `span`, a source position or `null`, in the same form as for the whole run; for a file outside the project root, `span` is `null` and `message` names the file; messages name every path relative to the project root, never by its absolute folder, and a file system error by its code, because a receipt is made to be passed on. The tools and the host configuration lie outside the project, so a message names the setting, such as `javaPath`, and the file as `viper-ts/config.json`. In the messages of TypeScript, a path below a folder above the project is written relative to the project root, a file of the compiler's library is written as its file name, and the path in `import("...")` in a printed type is written relative to the project root. Any other absolute path, and a file URL with any host, is written relative to the project root only in three places: a message whose TypeScript code is on the list of messages that name files and modules (`NAMES_PATHS` in `src/frontend/project.ts`; a message that also names a member is not on it), the paths that were not read, and the text of a failed request to the compiler. A file URL that the compiler has joined to a folder loses that folder there, and its host, if any, stays as a folder. In every other message of TypeScript, an absolute path that the project's code spells out can appear as the code writes it. A text that another program wrote, or an unexpected error, ends before its first absolute folder. In `backend.options`, `--z3Exe` and `--tempDirectory` hold `<z3Path>` and `<temporary folder>`. As a last guard, a home folder that a message still names is written as `~`), `claim`, `obligations`, `backend` (as in §8, plus `options`), `nonVacuity`, `replay` and `absent`.

The §8 fields that need a definition in M1:

| Field | Content |
|---|---|
| `requestId` | A random UUID |
| `artifacts[].mediaType` | `application/json` for `.json` files, `text/plain` for all others |
| `inputs` | `snapshotDigest`: hash over all files in `source/`. `contractDigest`: hash of the contract file. `effectiveConfigDigest`: hash of the compiler options that the 7.1 API reports, as JSON with sorted keys and no spaces. The API reports absolute paths for options such as `outDir` and `pathsBasePath`, so every absolute path is first made relative to the root of `source/`. The result is then the same in any folder. `dependencyDigests`: path and hash of each file from a `node_modules` folder. `projectPath`: see "Bundle". `projectFile`: the name of the configuration file in that folder, such as `tsconfig.json`. `externalRoots`: the approved roots outside the project that were asked about, relative to the project folder, often an empty list. |
| `toolchain` | `frontend` (the Viper-TS version), `parser` and `compiler` (the one TypeScript package, for both), `node`, `jvm`, `runner`, `z3` (each but `frontend` with `version` and `sha256`), `silicon` and `silver` (commits), `replayImage`, `containerEngine` (name and version, recorded but not compared, because it does not affect a proof), `semanticsDigest`, the hash over all files in `semantics/`, and `codeDigest`, the hash over the code of Viper-TS as it runs: the `.ts`, `.js` and `.mjs` files of `src/`, or of `dist/` in the built package, and the `.json` files of `schemas/`; a file whose name starts with a dot is not one of them. `silicon`, `silver` and `replayImage` are copied from the lock file whenever it was read, also when replay is unavailable. Tools that were not reached, or do not match the lock file, are left out. `toolchain.json` holds the same data. |
| `target` | As in §8: `relativePath`, `symbol`, `sourceSha256`, `utf16Span` and `byteSpan` (each with `start` and `end`). When the function was not found, only the first two. |
| `claim.kind` | `functional`, or `safety-only` when `ensures` is empty |
| `claim.profile`, `claim.features` | `m4` for a target with a loop or a call, `m3` for every other one (`m1` and `m2` in bundles of versions 0.1.0 and 0.2.0), and the IDs of all rules used in the function body and the clauses, for expressions and statements, together with the IDs of the capabilities that the target needs, such as `scalar.bigint`, sorted by name. The braces of a function body or of an `if` branch do not count as `block`. |
| `claim.inputDomain` | A list of `name` and `type`, one for each parameter, with `fields` for a record |
| `claim.assumptions` | Each with `id`, `text`, `source` (the file that states it, or `viper-ts`) and `origin` (`verifier`, `type-annotation` or `contract`). First the four of origin `verifier`: `typed-callers` (callers pass values of the declared types), `termination-not-proved`, `resource-limits-not-modeled` (running out of memory, and Node's `bigint` size limit) and `trusted-tools` (the Viper-TS translator and rules, with the conversion of number literals and the meaning of `semantics/number.vpr`; Z3's floating-point theory; Node's number arithmetic; the runner, TypeScript, Node, Java, Silicon, Silver, Z3 and, for replay, the container program). Then `domain[i]`, the type of each parameter, and `requires[i]`, each precondition. Records add the entries in the M3 design. |
| `claim.conditionalOn` | `external-callers`: only calls from other targets of the run are proved, so for every other call the claim holds only for callers that keep the assumptions (R-CON-01) |
| `claim.preconditions`, `claim.postconditions`, `claim.effects` | Lists of `id` and `text`, with the clause as written. `effects` has `id`, `root`, `field` and `mode`. |
| `obligations[]` | See "Obligations" |
| `backend` | `selectedMembers` (every method and function in the program, including the division helpers), `observedMembers` (the runner's `checkedMembers`), `decision` (the runner's `outcome`), `exitCode`, `elapsedMs` (always measured by Viper-TS, so it includes the start of Java), `budget` (seconds), `logDigests` and `options`. When the runner was stopped or wrote no valid result, `observedMembers` is empty, `decision` is `timeout`, `out_of_memory` or `internal_error`, and `exitCode` is `null` if a signal ended the process. |
| `nonVacuity` | `method`: `user`, `candidate`, `silicon` or `none`. `status`: `witness_found`, `impossible` or `unknown`. `witness`: the input, with `witnessDigest`. `limitReached`: whether the candidate search stopped at a limit: 1,000 candidates were tried, or its work was used up. |
| `replay` | `status`: `not_needed`, `violation_found`, `no_violation_found`, `unavailable` or `failed`. `unavailable` is checked first. If no input satisfies the preconditions, no container is started, there is no `replay.json`, and the status is `no_violation_found`. When a violation is found: `witness` with `witnessDigest`, `concreteOutcome` (`returned` or `threw`, as in the harness output) and `clauseId` (`null` for a division by zero). `executionIdentity` (`image`, `moduleSha256` and `harnessSha256`) is there when the container is known to have started: a line of the harness came, the engine said that the container runs, its program ran out of time, or the run ended well. Otherwise, as when the engine exits with code 125 before it creates a container, the status is `failed` without `executionIdentity` and without `replay.json`, and `absent` says that no container is confirmed. |

For `abs`, the target entry looks like this. Positions and hashes are shortened:

```json
{ "target": { "relativePath": "src/abs.ts", "symbol": "abs", "sourceSha256": "...",
    "utf16Span": { "start": 0, "end": 68 }, "byteSpan": { "start": 0, "end": 68 } },
  "status": "PROVED", "reasonCode": null, "diagnostics": [],
  "claim": { "kind": "functional", "profile": "m2",
    "features": ["conditional", "equal", "greater-equal", "less",
                 "literal-bigint", "negate", "or", "return", "scalar.bigint"],
    "inputDomain": [ { "name": "x", "type": "bigint" } ],
    "assumptions": [
      { "id": "typed-callers", "text": "...", "source": "viper-ts", "origin": "verifier" },
      "... termination-not-proved, resource-limits-not-modeled, trusted-tools",
      { "id": "domain[0]", "text": "x is a value of type bigint", "source": "src/abs.ts", "origin": "type-annotation" } ],
    "conditionalOn": "external-callers",
    "preconditions": [],
    "postconditions": [ { "id": "ensures[0]", "text": "result >= 0n" },
                        { "id": "ensures[1]", "text": "result === x || result === -x" } ],
    "effects": [] },
  "obligations": [
    { "id": "postcondition:0", "kind": "postcondition", "clauseId": "ensures[0]",
      "sourceSpan": { "file": "contracts.json", "...": 0 },
      "silverSpan": { "startLine": 2, "startColumn": 12, "endLine": 2, "endColumn": 25 },
      "state": "PROVED", "origin": "contract", "sourceSha256": "...",
      "absent": { "diagnostic": "nothing to report: the obligation is PROVED",
                  "nodeId": "the Viper program carries no node IDs yet" } },
    { "id": "postcondition:1", "...": "the same fields for ensures[1]" } ],
  "backend": { "selectedMembers": ["m_abs"], "observedMembers": ["m_abs"],
    "decision": "success", "exitCode": 0, "elapsedMs": 1450, "budget": 60,
    "logDigests": ["..."], "options": ["--exhaleMode=1", "..."] },
  "nonVacuity": { "method": "candidate", "status": "witness_found",
    "witness": [ { "type": "bigint", "value": "0" } ], "witnessDigest": "...", "limitReached": false },
  "replay": { "status": "not_needed" },
  "absent": { "replay.witnessDigest": "no violation to report: replay is not_needed", "...": "concreteOutcome, executionIdentity" } }
```

For `false-abs-positive`, the last part is:

```json
{ "replay": { "status": "violation_found",
    "witness": [ { "type": "bigint", "value": "0" } ], "witnessDigest": "...",
    "concreteOutcome": { "returned": { "type": "bigint", "value": "0" } },
    "clauseId": "ensures[0]",
    "executionIdentity": { "image": "docker.io/library/node@sha256:...",
                           "moduleSha256": "...", "harnessSha256": "..." } } }
```

`replay.json` has `schemaVersion` 2, `executionIdentity` and a `runs` list. Each run has `input`, one of `returned`, `threw` or `noResult: true`, and `violates` (a clause ID, `"division-by-zero"` or `null`). A run whose postconditions were past the limit of work also has `pastLimit: true`, and its `violates` is `null` or `"undeclared-access"` (see "Work of evaluation").

Unused §8 fields are left out, never filled with placeholder values. `absent` gives the reason for each one, by its path, such as `backend` or `replay.witnessDigest`: on the receipt for `inputs`, `toolchain` and `confinement`, on a target for its fields, and on an obligation for `clauseId`, `diagnostic` and `nodeId`. A field of an absent part needs no reason of its own. `toolchain.codeDigest` is the one field without a reason: `absent` is compared exactly, and a reason for it would make every bundle of a build before the field corrupt. With scope `run` the status and reason of each target are those of the run, so the reason for an absent position, `claim`, `obligations`, `nonVacuity`, `backend` or `replay` only says that the run's result replaced the target's own. It does not say that no program was written or no proof ran. The reasons and the witness digests follow from the other fields, and the receipt check accepts no other ones.

The receipt check (`validateReceipt`) holds the rules of §8 that link fields. `PROVED` needs every obligation `PROVED`, all inputs and tools, a proof log, a witness and no replay. `obligations.json` must be the receipt's list of obligations, byte for byte, so that none can be left out of the receipt alone. `assumptions` must be those of the claim's parameters and preconditions, and `sourceSha256` the hash of the obligation's file. A bundle whose receipt judges targets must judge each target of `contracts.json`. Reading a bundle also checks the receipt against the other files: the clauses of each `claim` must be those of `contracts.json`, and a `PROVED` target needs a `runner-result.json` with `success` and the observed members. An obligation that is removed from both lists, or a witness that breaks a precondition, is not seen there; only `reproduce` finds it.

Which parts a target has depends on where it ended:

| The target ended | `claim` | `nonVacuity` | `obligations` | `backend` | `replay` |
|---|---|---|---|---|---|
| At a check before the Viper program was written | No | No | Empty list | No | No |
| At the precondition program (`VACUOUS_CONTRACT` or `TOOL_ERROR`) | Yes | Yes | All `NOT_RUN` | No | No |
| After the main proof started | Yes | Yes | Yes | Yes | Yes |

`reasonCode` is `null` exactly when the status is `PROVED`.

Each target has its own Viper program and Silicon run. A rejected target stops only the targets that call it, directly or through others; see the M4 design. Reason codes with scope "run" give every target the same status and reason. If such a failure comes after some targets have finished, for example `SOURCE_CHANGED`, their obligations and other results stay in the receipt as a record. A target that had started but not finished keeps only its `target`, status, reason and diagnostics. When the format of `contracts.json` is wrong or was not checked yet, or it lists more targets than allowed, `targets` is empty. A contract file must list at least one target.

| Status | Reason code | Scope | When |
|---|---|---|---|
| `UNSUPPORTED` | `UNSUPPORTED_PLATFORM` | Run | The computer is not Linux x64 |
| | `UNSUPPORTED_COMPILER_VERSION` | Run | The project's `typescript` package is missing or does not match the lock file, or its files are not certain: Node and the system read a link to it differently, or a `package.json` in the search is over 1 MiB, unreadable or not a regular file |
| | `UNSUPPORTED_COMPILER_OPTIONS` | Run; target for the module format and the names of its file | `strict`, `noCheck`, compile target or module format does not meet the rules, the main project lists the target's file under several names and none is the contract's, or another source is compiled to the JavaScript file of the target's file |
| | `UNSUPPORTED_SYNTAX` | Target | The file is of another kind than `.ts` or `.mts`, a construct is not on the list, a name is not local, a variable is used before its declaration, a `const` is assigned, the file hides type errors, or the contract's name is a link, not listed by the project, to a file with another extension |
| | `UNSUPPORTED_TYPE` | Target | A type is not `bigint`, `boolean` or `number`, the result type is not written, or an operator does not accept its operand types |
| | `MISSING_RETURN` | Target | A path can reach the end without a value |
| | `UNSUPPORTED_CALL` | Target | A call that the M4 design refuses, such as recursion or a function that is no target, or the called function is `UNSUPPORTED` |
| `INPUT_ERROR` | `INVALID_ARGUMENTS` | Run | The command line is wrong |
| | `INVALID_PROJECT` | Run | `tsconfig.json` is missing or invalid, the compiler reports an error in the options, the compiler asked for a path that Viper-TS does not read, a file of the project cannot be read, or a source file is not valid UTF-8 |
| | `INVALID_CONTRACT` | Run for the file's format; target for its clauses and names | The contract file is missing or cannot be read, or the file or a clause breaks its format, name, syntax or type rules |
| | `INVALID_WITNESS_FILE` | Run for the file's format; target for its values | The witness file is missing or cannot be read, breaks its format, or a value has the wrong type |
| | `TARGET_NOT_FOUND` | Target | The file does not exist or is not part of the project, or no function declaration at its top level, or more than one, has the target's name, or a class or namespace with the same name merges with it. `declare module "name"` and `declare global` do not count: they add to something else |
| | `TYPE_ERROR` | Run | The compiler reports an error in the source files |
| | `VACUOUS_CONTRACT` | Target | Status table row 2 |
| | `MISSING_INVARIANT` | Target | A loop has no entry in `invariants`, or one without a clause |
| | `INVALID_CALLEE` | Target | A called function is an `INPUT_ERROR` |
| | `PATH_NOT_ALLOWED` | Run for `--project`; target for `file` | `--project`, or a `file` in the contract, leads outside the project root, also through a link |
| | `SOURCE_CHANGED` | Run | A file changed during the run |
| | `INPUT_TOO_LARGE`, `OUTPUT_EXISTS` | Run | A size limit is exceeded; the `--out` directory exists |
| `VIOLATION` | `RUNTIME_ERROR`, `POSTCONDITION_VIOLATED` | Target | Row 3: the function divided by zero; or it returned and a clause is false |
| `VIOLATION` | `EFFECT_VIOLATED` | Target | Replay saw a read or write of a field that `effects` does not allow |
| `NOT_PROVED` | `CONTRACT_NOT_WELL_DEFINED` | Target | Row 4, when only `contract_division` obligations were rejected. Viper wants a clause to have a value for every possible `result`, not only for the ones that the function returns. So `10n / result > 0n` is rejected also when the function never returns 0; write `result !== 0n && 10n / result > 0n` instead |
| | `INVARIANT_FALSE`, `CALL_PRECONDITION_FALSE` | Target | An input that was tried makes a clause of an invariant, or of `requires` of a called function, false; see the M4 design |
| | `CALLEE_NOT_PROVED` | Target | A called function is a `VIOLATION` or `NOT_PROVED` |
| | `OBLIGATION_REJECTED` | Target | Row 4, all other cases |
| `INCONCLUSIVE` | `TIMEOUT`, `OUT_OF_MEMORY`, `PRECONDITION_INHABITATION_UNKNOWN` | Target | Row 5, by the limit that was reached; row 6, also when the precondition program ran out of time or memory |
| | `SOLVER_UNKNOWN` | Target | Row 4a |
| | `CALLEE_INCONCLUSIVE` | Target | A called function is `INCONCLUSIVE` |
| `TOOL_ERROR` | `INVALID_HOST_CONFIG` | Run | The host configuration is missing or invalid, or names a tool inside the project (`verify` only) |
| | `INVALID_LOCK_FILE` | Run | `toolchain.lock.json` is missing or invalid |
| | `TOOL_MISSING`, `TOOL_HASH_MISMATCH` | Run | See "Tool checks" |
| | `COMPILER_FAILED` | Run | The TypeScript process crashed, closed its connection, returned an API error or reached its time limit |
| | `INTERNAL_ERROR` | Run | Viper-TS itself failed with an unexpected exception. The receipt holds the error's message; the stack, which names folders of this computer, goes only to standard error |
| | `RUNNER_FAILED` | Target | Row 1: no valid result file, or outcome `internal_error` |
| | `CONFINEMENT_FAILED` | Target | Row 2a |
| | `CALLEE_FAILED` | Target | A called function is a `TOOL_ERROR` |
| | `RESULT_INCONSISTENT` | Target | Row 1: outcome `input_error`, a missing method, an error in the main proof that matches no obligation, or an unexpected error in the precondition program; and row 8 |
| | `EVIDENCE_WRITE_FAILED` | Run | The bundle cannot be written, or passes a size limit. A contract file with very many targets that each have thousands of divisions or huge replay values can cause this, and then no target has a receipt |

#### Exit codes

A reason code with scope "run" sets the run's status and reason directly: exit code 3 for `TOOL_ERROR`, otherwise 2. In all other cases: 3 if any target is `TOOL_ERROR`; otherwise 2 if any is `UNSUPPORTED`, `INCONCLUSIVE` or `INPUT_ERROR`; otherwise 1 if any is `VIOLATION` or `NOT_PROVED`; otherwise 0. The run's own status and reason come from the first target with the deciding exit code.

#### Bundle

The `--out` directory must not exist yet. Its folders have mode 0700 and its files 0600, so only the account that ran `verify` can read it. For another account, `reproduce` gives a `bundle` difference. Missing parent folders are created first; if that fails, the result is `EVIDENCE_WRITE_FAILED`. The directory contains:

*   `receipt.json`, `contracts.json`, `toolchain.json`, and `witnesses.json` when one was given.
*   `source/`: every project and dependency file that the compiler read, each saved with `.saved` added to its name. In a trial, saved copies with their original names made the next TypeScript run in the same project fail with "Duplicate function implementation". All recorded paths leave out the suffix. A dependency can be in a `node_modules` folder above the project root. So `source/` stands for the lowest folder that contains all files read, and `inputs.projectPath` gives the project root inside it, or `.` when they are the same. The compiler itself is recorded by version and hash and is not copied.
*   `links.json`: a `links` list of `path` and `target`, one for each path where the compiler asked for the real path and got a different one. Package managers often link packages inside `node_modules`. In a trial, TypeScript used both paths, and the project failed to compile when only the files were saved. `reproduce` answers the compiler from this list and never creates a link on disk. The file also has `unreadFiles` and `unreadFolders`: paths that the compiler was told exist, but that no saved file shows. Only the paths are recorded, not the contents. In a trial, `import "./setup.js"` compiled in the project, but failed with error 2882 when `reproduce` did not know that `setup.js` exists. If the compiler asks `reproduce` for the contents of such a file, there is a `bundle` difference. All lists in the file are sorted by path, so equal runs give equal files. When the compiler lists a folder, `reproduce` marks the entries that are in the link list as links, as they were in the first run. A link whose real path the compiler never asked for is not in the list and appears as an ordinary file or folder. On a disk, a link and its target always have the same contents. A bundle can be forged, so `reproduce` checks this: all saved files that lead to the same real path, through recorded links and linked folders, must have the same bytes, also when no file is saved under the real path itself. Otherwise there is a `bundle` difference. A `target` is a real path, so one that itself leads through a recorded link is a `bundle` difference too. For a path inside a linked folder, `reproduce` answers the compiler with the real path that the folder's link gives. Without the check, a proof of one file could be shown as the proof of another. For the same reason, the bytes of the target's file under the name in the contract and under the name that the compiler uses must be equal in every run. A link that starts or ends in the compiler's own library folder is not recorded. A project that imports through such a link can be verified, but `reproduce` reports a difference for it.
*   `targets/<n>/`, numbered from 0 in contract order: `program.vpr`, `obligations.json`, `log.txt`, `runner-result.json` when the runner wrote one, and when used, `precondition.vpr`, `precondition-result.json`, `precondition-log.txt` and `replay.json`. Each log holds the standard output, then the standard error, of one runner process. `replay.json` lists every input that was run with its result, unless the bundle would be over its limit (M3 design, "What a run writes and keeps").

A run that stops early contains only the files of the steps it reached. An input file that was read is copied unchanged, even when its format is wrong. A missing or oversized input file is left out. The path of the contract file and of the witness file must not lead through a link, neither the file itself nor a folder on the way; a relative path starts at the real path of the current folder. Otherwise a project could contain a `contracts.json` that is a link to a private file of the user, and the bundle would hold a copy. Such a path gives `INVALID_CONTRACT` or `INVALID_WITNESS_FILE`, and nothing is read. A user whose own folder is behind a link must give the real path.

Every file except `receipt.json` is listed in the receipt with its hash. A bundle with any other file than those named above is refused when it is read, also when the receipt lists it: such a file could make a false statement that nobody has checked.

Recorded paths have one of three base folders:

| Base | Paths |
|---|---|
| The project root | `target.relativePath`, `file` in command output, and `file` in a source position. The one exception is the value `contracts.json`, which means the contract file in the bundle. |
| The folder that `source/` stands for | `dependencyDigests`, `links.json`, `inputs.projectPath` and compiler options |
| The bundle | `artifacts[].relativePath` |

#### Commands

*   `check-env` always prints JSON; `--json` is accepted and changes nothing. It returns 0 when proofs can run and 3 when they cannot: a proof tool is missing or has the wrong hash, or Viper-TS could stop no program that it starts, so that `verify` would start none ("Stopping a program"). The second case gives `{"ready": false, "reasonCode": "PROC_NOT_OWN_PID_NAMESPACE"}` and nothing is probed: `/proc` is not of the PID namespace of Viper-TS and no cgroup can be made. A missing container program or image does not change the exit code. Output: `{"ready": true, "profile": "m2", "confinement": {"mode": "confined", "compiler": "unconfined", "engine": "podman", "version": "5.4.2", "imageDigest": "sha256:..."}, "toolTrust": "pinned_hash", "capabilities": ["scalar.bigint", "scalar.bool", "scalar.number"], "replay": "available", "tools": [{"name": "z3", "state": "ok", "version": "4.13.3", "sha256": "..."}]}`. `confinement.mode` is `confined` when the test run observed the confinement, otherwise `unavailable`; `engine` and `version` are there when the program named itself. `toolTrust` says that each tool is accepted only with the pinned hash. `capabilities` lists those whose gates are open. `replay` is `available` or `unavailable`. When it is `unavailable`, `replayReason` is `not_configured`, `program_missing`, `wrong_engine`, `engine_timeout`, `engine_not_supported`, `image_missing`, `test_run_failed` or `not_confined`. With `not_confined`, `replayDetail` names up to five environment variables, mount points and folders that the test run did not expect, when that was the cause. `tools` always lists `typescript`, `node`, `java`, `runner` and `z3`, with `version` from the lock file. `state` is `ok`, `missing` or `mismatch`. `sha256` is the hash that was found, and is left out for `missing`. A host configuration or lock file over the size limit counts as invalid. `UNSUPPORTED_PLATFORM`, `INVALID_LOCK_FILE`, `INVALID_HOST_CONFIG` and `INTERNAL_ERROR` give, for example, `{"ready": false, "reasonCode": "INVALID_HOST_CONFIG"}` and exit code 3, but `UNSUPPORTED_PLATFORM` exit code 2. The runner has no `version` while the lock file has no entry for it. `sha256` is also left out for a `mismatch` when no hash could be computed, for example because a file cannot be read.
*   `verify` requires `--project <tsconfig.json>`, `--contracts <file>` and `--out <folder>`. Optional are `--witnesses <file>` and `--timeout-ms <n>`. All commands write the characters U+007F to U+009F and the characters that change the direction of text (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069) as `\uXXXX`, because project text in a message could otherwise control the terminal. The TypeScript client gives the compiler process its own standard error, so the program that starts the compiler drops it ([confinement design](viper-ts-confinement-design.md)). In a trial before that, what the compiler wrote there when it crashed was only the compiler's own stack trace, without project text. It prints one JSON object: `{"status": "PROVED", "reasonCode": null, "diagnostics": [], "receipt": "<path>", "targets": [{"file": "src/abs.ts", "symbol": "abs", "status": "PROVED", "reasonCode": null}]}`. A target that has diagnostics also has `diagnostics`, the list of its entry in the receipt: each `message` without the home folder and cut, each with its `span`, and within the same limits. A target without any has no such key. When no receipt can be written, for example with `OUTPUT_EXISTS`, `receipt` is `null` and this object is the only result. `INVALID_ARGUMENTS` is the exception: it gives the short object below and no bundle.
*   `reproduce` requires `--bundle <folder>`; `--timeout-ms <n>` is optional. It repeats a run, as described under "`reproduce`".
*   Invalid arguments, or a missing or unknown command, give `{"status": "INPUT_ERROR", "reasonCode": "INVALID_ARGUMENTS", "message": "..."}` and exit code 2, for every command.

#### `reproduce`

It uses the saved source, contracts, witnesses and options, and works in a temporary folder. The optional `--timeout-ms` replaces the saved time limit, because a slower computer may need longer. Any value in the allowed range is accepted.

**Output.** One JSON object: `{"result": "mismatch", "differences": [{"target": 0, "item": "status"}]}`. `item` is `bundle`, `toolchain`, `replay`, `resource_limit`, `program`, `obligations`, `status`, `reasonCode`, `receipt` or `confinement`. `target` is `null` for the first two, and for `receipt` when the difference is outside `targets`.

**Corrupt evidence.** A `bundle` difference means that the bundle cannot be read or that its own files contradict each other. The output then also has `"status": "TOOL_ERROR"` and `"reasonCode": "CORRUPT_EVIDENCE"` (§8 of the spec). Only `reproduce` has this reason: no receipt is made for it. One `bundle` difference comes without it, because it does not show that the bundle is damaged: a bundle whose `scope` is `run`, which has no proof to repeat. The output then has a `message` that says so and names the reason code of that run.

**Checks before a proof.** Any difference here ends the command:

*   A bundle can come from another person, so every path in it is checked before a file is written. Absolute paths, `..` parts and links give a `bundle` difference.
*   A bundle that cannot be read, or whose `scope` is `run`, gives a `bundle` difference, because there is no proof to repeat. So does a folder without a file, more than 101,000 entries, a file name that is not UTF-8, a path listed twice in `links.json`, and a saved runner result file or `toolchain.json` that does not have its form (see "Interfaces").
*   The recorded compiler and tools must match the lock file and the installed tools. This includes the Viper-TS version, `semanticsDigest`, `codeDigest`, the Silicon and Silver commits and the replay image. Otherwise there is a `toolchain` difference. A missing or invalid host configuration also gives one.
*   `codeDigest` tells apart two builds with one version. A run of other code can end otherwise for the same files, which says nothing about the evidence, so such a bundle is `undecided`, in both directions. A receipt without the field, as builds before it wrote, is read as before and also gives a `toolchain` difference: which code made it is not known, so its content can be neither confirmed nor refuted. A source checkout and a built package of one commit have different digests, and so has a `dist/` that still holds a module that was removed from `src/`. The digest is the sender's statement, as the rest of `toolchain` is: a changed one gives no more than a `toolchain` difference, and with the digest of this computer the whole bundle is compared as before. It does not cover `node_modules` other than the pinned TypeScript package, nor `viper-confine`. It is computed once by `verify` and twice by `reproduce`.
*   The added export ("Replay eligibility") changes the receipt. A bundle that a build before `codeDigest` wrote repeats as `undecided` with a `toolchain` difference, also one for a false claim about a target that its file does not export. An older build cannot read a bundle that has `addedExport` or `codeDigest`, because its schema refuses the field: it answers `CORRUPT_EVIDENCE`. No release exists, so no bundle of a released version is affected.
*   The saved source has no `typescript` package, so `reproduce` calls `verify.ts` with a parameter that skips the project compiler check.

**A target on which Z3 gave up in one of the two runs.** `SOLVER_UNKNOWN` needs no rule of its own: it is a finished proof, so what a proof says on either side is compared. A proof or a violation that changes is never hidden.

| The other run | `result` | Differences |
|---|---|---|
| `PROVED` | `mismatch` | `obligations`, `status`, `reasonCode`, `receipt` |
| `NOT_PROVED` | `mismatch` | `obligations`, `status`, `reasonCode`, `receipt` |
| `VIOLATION` | `mismatch` | `status`, `reasonCode`, and what else differs. When replay ran to its end in only one of the two runs, the `replay` rule applies as for every target |
| Out of time or memory | `undecided` when nothing that is compared without regard to time differs | `resource_limit` |

**A recorded `TOOL_ERROR`.** A bundle with a `TOOL_ERROR` proves nothing about that target. It gives `match` only when the tool fails in the same way again. Otherwise it gives `mismatch`, or `undecided` beside a `resource_limit` difference alone, and neither means that the bundle is false.

**Unsupported.** Another platform gives `{"status": "UNSUPPORTED", "reasonCode": "UNSUPPORTED_PLATFORM"}` and exit code 2. A bundle of receipt schema version 1 cannot be checked: it gives `status` `UNSUPPORTED`, `reasonCode` `UNSUPPORTED_RECEIPT_VERSION`, a `message` that says to repeat it with the version that made it, and exit code 2.

**Failures.** `INVALID_LOCK_FILE`, `COMPILER_FAILED` and `INTERNAL_ERROR`, a `TOOL_ERROR` for a target that has none in the bundle, a repeated run that fails as a whole with `TOOL_ERROR`, and a repeated run without a receipt (for example `EVIDENCE_WRITE_FAILED`), give, for example, `{"status": "TOOL_ERROR", "reasonCode": "INTERNAL_ERROR"}` and exit code 3.

**Result.**

| `result` | When | Exit code |
|---|---|---|
| `match` | Every program, obligation list, status and reason is the same, and so is the rest of the receipt, except for the fields named below that may differ. `match` says nothing about message texts, logs, Silicon's errors and counterexamples, or inputs in `replay.json` that only one of the two runs has. It holds for the saved files only: it does not show that the project of the sender, or yours, has no other file that the compiler would take first, or that a path which the bundle shows as an ordinary file or folder is not a link there | 0 |
| `mismatch` | There is a `bundle`, `program`, `obligations`, `status`, `reasonCode` or `receipt` difference | 3 |
| `undecided` | The only differences come from this computer: `toolchain`, `replay` (replay was `unavailable` or `failed` in only one of the two runs, and this changed the target's status or replay result; a container program that does not answer in time, when asked for its version or for the image or in the test run, leaves replay `unavailable` in the repeat, one that does not start the container of a replay in time leaves it `failed`, and `message` names the slow program; a target that the recorded run ended because the container program failed is judged as in `verify`: it fails again, which is a match) `resource_limit` (a proof ran out of time or memory in one of the two runs) and `confinement` (the compiler ran confined for the sender and not here, or with another mechanism) | 3 |

Only `match` confirms the evidence, so every other result has the exit code of an evidence error (§9 of the spec).

For a target with a `replay` difference, its status, reason and `replay` are not compared; everything else is, including the obligations. For a target with a `resource_limit` difference, only its `target`, `claim` and program are compared, and in `invocations.json` the proof starts that both runs have; which compiler and container starts exist is not compared, as replay follows a time limit. What the repeated run shows without regard to time is still compared, because the sender chooses the time limit. There are five such cases. `PROVED` on one side and `VIOLATION` on the other is always a `status` difference, and so is a recorded main proof that succeeded against a new `VIOLATION`, whatever the recorded status is. A recorded `nonVacuity` witness that is not found again is a `receipt` difference, because it is tried first in every run. So is a recorded `violation_found`, unless the new replay is the same, `unavailable` or `failed`, because its input is tried first too. So is a recorded `nonVacuity` of `impossible` when the new run finds an input or a `VIOLATION`. When both main proofs finished and only the precondition program ran out, the obligations are compared. A proof finished when its `decision` is `success` or `verification_failure`; a crashed runner did not finish. The reverse of the third case is not on this list: Silicon can suggest other inputs when a limit differs, so only the new run may find a violation. The precondition program counts here too: it ran out when it has no result file, or one whose outcome is `timeout` or `out_of_memory`. It counts only for a run whose `nonVacuity` is `unknown`, because it always leaves that behind when it runs out. When it ran out in both runs, in either way, there is no difference. Silicon can stop at its own limit, with a result file, or at the process limit, without one, and this depends on the computer. So when the main proof reached the same limit in both runs, there is no difference, but `exitCode`, `observedMembers` and `runner-result.json` are not compared. In the same way, an input in `replay.json` whose run gave no result in one of the two is not compared, and neither is the presence of `replay.json` when both replays are `unavailable` or `failed`. The run's own `status` and `reasonCode` are not compared with the new run when any target has one of these differences. Instead, they must follow from the recorded target results by the rule under "Exit codes"; otherwise the receipt is not valid, and there is a `bundle` difference.

The receipt is compared field by field with a newly made one, so an edited precondition, assumption or `scope` is found. `confinement` is compared by its own rule ([confinement design](viper-ts-confinement-design.md#reproduce)): an edit of `unconfined` to `confined` is not found. A `receipt.json` whose `assumptions`, witness digests or `absent` reasons do not follow from its other fields is not valid at all, and there is a `bundle` difference. These fields may differ: `requestId`, `artifacts`, `toolchain.containerEngine`, `options.timeoutMs`, message texts in `diagnostics`, and in `backend` the values `elapsedMs`, `budget`, `logDigests` and the time limit and paths in `options`. A recorded witness does not have to be found again. It is tried first instead. A `nonVacuity` witness that satisfies the preconditions counts as the known input, and `method` and `limitReached` are then not compared. A `replay` witness must cause the same violation: the same clause, a division by zero, or the same undeclared access. A recorded witness that fails its check is a `receipt` difference. `replay.executionIdentity` of a recorded receipt must be that of its `replay.json`, and be absent without the file; otherwise there is a `bundle` difference. There is one too when the bundle has a `replay.json` that does not have the schema's form, is not valid UTF-8 or writes a key twice in one object. When the recorded and the repeated receipt both have one, they must be equal, also for a replay that is `failed`.

Two things do not show in saved files, so `links.json` records them, and both bundles of the comparison must record the same. `absoluteBase` always names the folder that `source/` stands for. A project can depend on its place in ways that no search of its files finds: an absolute path to an approved root, a path written with escapes, or an `include` that climbs out of the project folder and back by its name. The compiler's questions do not show it either, because it asks for every path as an absolute one. `reproduce` answers the compiler as at that folder, where nothing has to exist and nothing but the compiler's library is read from disk. A bundle without the field gives a `bundle` difference. So every bundle tells where the project was on the sender's computer, which can include a user name. The receipt has no `absoluteBase`, but `projectPath`, `externalRoots` and the artifact paths in it can hold the same folder names, when the compiler found something above the project or read an approved root elsewhere. `outside` lists the paths of the project that the contract or the command line names and that lead outside it (`PATH_NOT_ALLOWED`), so that the repeat refuses them too. The repeat counts a recorded path only when it asks about it, so a path added to the list is a `receipt` difference.

### Target Files to Create/Modify

#### Repository setup (M0)

| File | Action | What and why |
|---|---|---|
| `package.json` | Create | Package name, `"type": "module"`, the `viper-ts` command, exact dependencies, and the `build`, `test:unit`, `test:backend`, `test:replay` and `test:corpus` scripts. |
| `package-lock.json` | Create | Fixes every package version. |
| `tsconfig.json` | Create | Settings for the tool's own code: `strict`, `target` ES2024, `module` NodeNext, `rootDir` `src`, `outDir` `dist`, `include` `["src"]`, `types` `["node"]`, `erasableSyntaxOnly`, `verbatimModuleSyntax` and `rewriteRelativeImportExtensions`, so the same files run in Node and compile. |
| `tsconfig.test.json` | Create | Extends `tsconfig.json`, includes `src` and `tests`, and sets `noEmit` and `rootDir` `.`. |
| `toolchain.lock.json` | Create | Versions and hashes for TypeScript, Silicon, Silver, the runner JAR, Z3, Java, Node and the replay image. One place for all pins. |
| `.gitmodules` | Create | Registers the Silicon submodule at `runner/silicon`. |
| `runner/silicon` | Create | The submodule itself, at the commit under "Fixed choices". Its own Silver submodule must be initialized too. |
| `.gitignore` | Modify | Adds `node_modules/`, `dist/`, `target/` and `.bsp/`. |
| `.npmrc` | Create | Keeps registry addresses out of `package-lock.json`. |
| `.github/install-tools.sh` | Create | Installs the proof tools and the built runner JAR for CI, and writes the host configuration. |
| `.github/workflows/ci.yml` | Create | On Linux x64: downloads the pinned tools and runs the test scripts. Each script is added in the step that creates its first test, because a pattern that matches no file runs no test and still passes. A second job builds the runner from source, runs `sbt test` with the pinned Z3, named by `Z3_EXE` (the tests that need Z3 fail without it), and, while no JAR is published, runs the tests that need the JAR with the one that it built. Checkouts with submodules fetch the full history: Git cannot fetch an older SHA-1 submodule commit by name into this SHA-256 repository. |
| `.github/workflows/runner-release.yml` | Create | Builds, attests and publishes the runner JAR from a tag, as described under "Runner JAR". |
| `NOTICE` | Create | Lists adapted Gobra files, their source commit and the MPL-2.0 license. The runner JAR contains this file, so a change to it changes the hash that `toolchain.lock.json` pins. The notice for the Test262 cases is therefore in `README.md`. |

#### JVM runner (M0)

| File | Action | What and why |
|---|---|---|
| `runner/build.sbt` | Create | Builds `viper-ts-runner.jar` with `sbt-assembly`. The runner depends on the `silicon` project of the build in `runner/silicon` (a `ProjectRef`). Main class: `viperts.runner.Main`. When files collide, `module-info.class` and Silicon's Logback configuration files are left out, the files under `viper-ts/` and `dafny_axioms/LICENSE.txt` take the first copy, because the default rule would rename license and notice files, and the default rule applies to the rest, as in Gobra. The build also puts the notices and license texts into the JAR and checks the SHA-256 of every library against `runner/licenses/LIBRARIES`. |
| `runner/project/build.properties` | Create | Pins sbt 1.13.2. |
| `runner/project/plugins.sbt` | Create | Adds `sbt-assembly`, which builds a single JAR, and `sbt-buildinfo`. |
| `runner/src/main/scala/viperts/runner/Main.scala` | Create | Reads the arguments, runs one verification and always tries to write a result file. Exits when its standard input closes. |
| `runner/src/main/scala/viperts/runner/SiliconRun.scala` | Create | Parses and type-checks the `.vpr` file with Silver, then verifies it with Silicon. Adapted from Gobra's `backend/Silicon.scala`, so it stays under MPL-2.0. |
| `runner/src/main/scala/viperts/runner/ResultJson.scala` | Create | Turns Silver results and per-method messages into the result format, using the failure rules under "JVM runner". |
| `runner/src/test/scala/viperts/runner/ResultJsonTest.scala` | Create | Calls `ResultJson` directly with an empty error list, an error that is not a `VerificationError`, a timeout error, an out-of-memory error, a crash of Z3, and each mix of them, with the outcome from those rules. Uses the ScalaTest version that Silver already brings in. |
| `runner/LICENSE` | Create | MPL-2.0 text for the adapted file. |
| `runner/licenses/` | Create | License texts and the list of libraries with their hashes. |
| `runner/src/test/scala/viperts/runner/MainTest.scala` | Create | Runs `Main` in a process of its own. |
| `runner/src/test/scala/viperts/runner/SiliconRunTest.scala` | Create | Runs `SiliconRun` on `.vpr` files. |
| `runner/src/test/scala/viperts/runner/PinnedZ3.scala` | Create | Takes the pinned Z3 from `Z3_EXE` and fails without it. |

#### Schemas and rules

| File | Action | What and why |
|---|---|---|
| `schemas/contracts.schema.json` | Create (M1) | Contract format from §4.2. All six fields of a target are required; an empty list is written as `[]`. Unknown fields are errors. |
| `schemas/receipt.schema.json` | Create (M0) | Receipt parts, statuses and reason codes, with one entry for each target. Requires complete evidence for `PROVED`. |
| `schemas/runner-result.schema.json` | Create (M0) | Checks the runner's output before use. |
| `schemas/toolchain.schema.json` | Create (M0) | Format of `toolchain.lock.json`. |
| `schemas/toolchain-used.schema.json` | Create (M0) | Format of `toolchain.json`. The receipt's `toolchain` part has the same fields without `schemaVersion`, and `receipt.schema.json` refers to the definitions in this file. |
| `schemas/host-config.schema.json` | Create (M0) | Format of the host configuration. |
| `schemas/runner-config.schema.json` | Create (M0) | Format of the runner configuration. |
| `schemas/replay.schema.json` | Create (M0) | Replay input, harness output lines and `replay.json`. |
| `schemas/obligations.schema.json` | Create (M1) | Format of `obligations.json`. |
| `schemas/command-output.schema.json` | Create (M0) | Output of `check-env`, `verify` and `reproduce`. |
| `schemas/rules.schema.json` | Create (M1) | Format of `semantics/rules.json`. |
| `schemas/qualification.schema.json` | Create (M2) | Format of `semantics/qualification.json`. |
| `schemas/corpus.schema.json` | Create (M1) | Format of `corpus/manifest.json`. |
| `schemas/links.schema.json` | Create (M0) | Format of `links.json`. |
| `schemas/witnesses.schema.json` | Create (M1) | Format of `--witnesses`. `bigint` values are decimal strings. |
| `semantics/rules.json` | Create (M1) | One entry for each rule in the table under "Rule coverage", in the format shown under "Lowering and Viper output". |
| `semantics/qualification.json` | Create (M2) | The gates and the evidence for each rule, see "Capability gates and qualification". |
| `semantics/bigint.vpr` | Create (M0) | Division and remainder functions adapted from Gobra, with their notice. Both require a divisor other than zero. |

#### Tool source

| File | Action | What and why |
|---|---|---|
| `src/cli.ts` | Create (M0) | Reads the command line, runs a command and sets the exit code. M0 has `check-env`; M1 adds `verify` and `reproduce`. |
| `src/hash.ts` | Create (M0) | SHA-256 of bytes and of a list of files. |
| `src/frontend/links.ts` | Create (M1) | Gives the real path of a path from the recorded links of a bundle. |
| `src/json.ts` | Create (M0) | Reads untrusted JSON: size limit, strict UTF-8, strict `JSON.parse`, then a duplicate-key check, because `JSON.parse` silently keeps the last duplicate: when the text has more keys than the value, the TypeScript scanner finds the one written twice. Then applies the schema. A second form of the duplicate-key check needs no package, to name the targets of a run whose tools did not pass their check. |
| `src/process.ts` | Create (M0) | Starts a program without a shell, with a clean environment, a time limit and an output limit. `cli.ts` first saves `HOME`, `XDG_CONFIG_HOME`, `XDG_RUNTIME_DIR` and `DOCKER_HOST` for `toolchain.ts` and `container.ts`. Then it removes all variables from its own environment except the three below, so the TypeScript process, which the API client starts itself, has the same limits. Every program gets only `PATH=/usr/bin:/bin`, `LANG=C.UTF-8` and `TMPDIR`, and `VIPER_TS_RUN` unless only its process group is stopped. Podman and Docker also get `HOME` and `XDG_RUNTIME_DIR`, and Docker also `DOCKER_HOST`, when the host has them. Waits for a program without blocking the main thread; stopping it does block, as "Stopping a program" and "Interruption" say. Stops it at the time and output limits, at its end, and on SIGINT, SIGTERM or SIGHUP. Can ask for a memory limit for all processes of a program; no command does so yet. |
| `src/cgroup.ts` | Create (M1) | Stops the processes of a program, as "Stopping a program" describes. Sets the memory limit of the program's group where the memory controller can be turned on, and says whether the limit was reached. |
| `src/toolchain.ts` | Create (M0) | Loads the host configuration and lock file, checks paths, versions and hashes, and produces the `check-env` report. |
| `src/backend/runner.ts` | Create (M0) | Writes the runner configuration, calls the JAR and validates the result. The only place that sets Silicon options. |
| `src/evidence/receipt.ts` | Create (M0) | Receipt types and checks across fields. |
| `src/evidence/bundle.ts` | Create (M0) | Writes to a staging directory next to `--out`, hashes each file, and renames the directory as the last step. |
| `src/evidence/container.ts` | Create (M0) | Starts Podman or Docker with the rules under "Replay container", the values under "Limits" and no image download. Each container has a unique name and is removed by that name after success, timeout, error, SIGINT, SIGTERM or SIGHUP, because stopping the Docker client does not stop the container. |
| `src/evidence/harness.mjs` | Create (M0) | Runs inside the container. Imports `module.mjs` with a static import, calls one export for each input and prints one JSON line per call. It receives no contract text. |
| `src/frontend/read.ts` | Create (M2) | Reads one file that was checked under its real path: not through a link, not from a pipe, and within a size limit. It loads nothing of the `typescript` package. |
| `src/frontend/snapshot.ts` | Create (M0) | Gives the 7.1 API its file functions, including `realpath`, and records the answers for `links.json`. Converts a TypeScript range in a file to a source position. Each file is read once, on first request, then kept with its hash. It is opened without following a link and without waiting, and the open file must be the regular file that was checked, so that a file which is exchanged between the check and the read is not used. Files must be valid UTF-8, with or without a byte order mark; invalid bytes are never replaced. It may read the project root and the approved external roots, `node_modules` folders and `package.json` files in their parent folders, and the approved compiler's library files. It gives the contents only of files whose real name, after links are resolved, ends in an extension that the compiler reads as source or configuration (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs` or `.json`), and that has the same extension as the path the compiler asked for. Otherwise a project could contain a link such as `src/x.ts` to `../.env`, or `"extends": "./.env"`, and the bundle would then hold the user's secrets. Every other path, also one reached through a link, is reported to the compiler as not found and listed in `diagnostics`. If the project needs that file, the result is `TYPE_ERROR` or `INVALID_PROJECT`. After the last target, every file is hashed again on disk and every recorded link and unread path is looked up again. A difference gives `SOURCE_CHANGED`. |
| `src/frontend/compiler.ts` | Create (M1) | Finds the project's `typescript` package and its platform package, including in a parent directory as Node does. Hashes their files and compares them with the lock file. These packages are only hashed, so the rule about paths outside the project does not apply to them. |
| `src/frontend/project.ts` | Create (M1) | Opens the snapshot with the approved compiler, using the asynchronous client `typescript/async` with `runExternalCode` set to `false`, so the project cannot start programs through its configuration. Stops on type errors, finds each target and returns its syntax tree, symbols and JavaScript output. The output comes from `Program.getJavaScriptEmit`, which works even when the project sets `noEmit` or `emitDeclarationOnly`; both are accepted. Applies the rules under "Compiler options and errors". |
| `src/frontend/contracts.ts` | Create (M1) | Parses each clause as one expression. Applies the rules under "Contract clauses". |
| `src/frontend/subset.ts` | Create (M1) | The list of allowed syntax and the five extra checks under "Scope". Returns every rejected location, not only the first, up to the limit of 100 per target. |
| `src/frontend/capabilities.ts` | Create (M2) | Reads the gates and says which capabilities a target needs. |
| `src/lower/ir.ts` | Create (M1) | Types for the nodes under "Lowering and Viper output". |
| `src/lower/lower.ts` | Create (M1) | Turns a checked function and its contract into that form. Variables are identified by symbol, so shadowed names stay separate. Assigned parameters get a copy, so contracts still see the original value. |
| `src/lower/temporaries.ts` | Create (M1) | Turns each operation of the body into one assignment to a typed temporary. `emit.ts` calls it for the main proof, see "Temporaries". |
| `src/silver/emit.ts` | Create (M1) | Writes one Viper program per target, and the separate precondition program when it is needed, using the table under "Lowering and Viper output". The name prefixes cannot match a Viper reserved word. Except for the unchanged text of `semantics/number.vpr`, the program never contains a domain. It never contains `assume`, `inhale`, a method or function without a body, or a call to the method being checked: with any of these, Silicon can report success for a false contract, and the result does not show it. The same input always gives the same bytes. |
| `src/silver/obligations.ts` | Create (M1) | Links positions in the `.vpr` file to source locations and clause IDs, and matches runner errors to obligations. Lists one obligation per `ensures` clause and per division or remainder, in the source or in a clause. |
| `src/evaluate.ts` | Create (M1) | Evaluates contract clauses on concrete values without `eval`. Division by zero makes the clause undefined for that input: an undefined `requires` rejects the input, and an undefined `ensures` is skipped. The same applies when a value goes over the size under "Limits", so evaluation cannot run without limit or fail with Node's size error. Used for precondition witnesses and replay. |
| `src/evidence/model.ts` | Create (M1) | Reads the parameter values from a Silicon counterexample as `bigint`, `boolean` or `number`. Each parameter must have exactly one readable value, or the counterexample is discarded. Other variables are ignored. The values are only a suggestion and prove nothing. |
| `src/evidence/witness.ts` | Create (M1) | Finds an input that satisfies the preconditions, using `src/evaluate.ts` to check each candidate. Searches as described under "Witness search". |
| `src/evidence/replay.ts` | Create (M1) | After a rejected obligation or when the main proof ran out of time or memory, runs these inputs in one container: Silicon's counterexamples from the main proof, the input that the witness search found, user witnesses, then the first 1,000 candidates in the order of `witness.ts`, also those after the point where the witness search stopped. An input that appears twice runs once. Only inputs that satisfy the preconditions are used. The host evaluates the contract on each result. Applies the rules under "Replay eligibility". |
| `src/decision.ts` | Create (M1) | Applies the table under "How a status is chosen" to one target, then finds the status of the whole run. A pure function, so every row can be unit tested. |
| `src/terminal.ts` | Create (M1) | Escapes control and direction characters in output, removes a temporary folder, and cuts the absolute folders out of a text for the receipt. The text of a stack goes only to standard error. |
| `src/analysis.ts` | Create (M1) | The part of `verify` after the tool check: input files, project and targets. It is a file of its own, loaded with `import()` after the check, because it imports the `typescript` package, and nothing of that package may run before its hash is checked. |
| `src/verify.ts` | Create (M1) | Exports a function that runs the steps in order and always produces a receipt when the arguments are valid and the output directory can be written. The function also takes the paths of the lock file, the host configuration and the compiler program. `cli.ts` always passes the normal ones; only tests pass others, and no option or environment variable can change them. |
| `src/reproduce.ts` | Create (M1) | Takes the same internal paths as `verify.ts`. Checks the hashes in a bundle, repeats the run from its saved source, and compares the results and the receipt as described under "`reproduce`". |

#### Tests

| File | Action | What and why |
|---|---|---|
| `tests/unit/json.test.ts` | Create (M0) | Duplicate keys, unknown fields, comments, oversized input, invalid UTF-8. |
| `tests/unit/process.test.ts` | Create (M0) | Time limit and output limit; the processes of a program stopped in both ways, also after SIGINT, SIGTERM or SIGHUP to the parent, which is a small script in the test; what each way does not find; no signal to a process that got an ID of the program; memory limit; a variable outside the list is not passed on. Tests that need a cgroup, `systemd-run` or `unshare` skip themselves where that is not possible. |
| `tests/unit/toolchain.test.ts` | Create (M0) | Wrong hash, missing tool, tool path inside the project, and the output and exit code of `check-env`: ready, a missing proof tool, only the container missing, an invalid host configuration, an invalid lock file and another platform. |
| `tests/unit/snapshot.test.ts` | Create (M0) | Exact bytes and hashes kept, positions in a file with a byte order mark and characters outside ASCII, invalid UTF-8 and UTF-16 files refused, a file changed during the run, a `package.json` in a parent folder, a linked package inside `node_modules`, links, imports and `extends` that lead outside the project, and a link and an `extends` that lead to `.env` inside it. |
| `tests/unit/receipt.test.ts` | Create (M0) | `PROVED` is refused when any required part is missing, unknown or inconsistent. |
| `tests/unit/bundle.test.ts` | Create (M0) | An interrupted write leaves no final directory. A missing parent folder is created. A changed file is detected. |
| `tests/backend/typescript-api.test.ts` | Create (M0) | Symbols, shadowed names, imports, path mappings, packages, project references, byte order mark, Windows line endings, in-memory output with and without `noEmit`, the diagnostics for broken contract clauses, and a project with a content mapper, whose program must not run. |
| `tests/backend/runner.test.ts` | Create (M0) | Success, failed proof, syntax error, type error, stopped process, missing Z3, a Z3 memory limit of 16 MB (outcome `out_of_memory`), counterexample values for a failed proof, and 16 `if` statements in a row, with a true contract and a false one that gives one error. Timeouts use two stand-ins for Z3. One never answers, which reaches the process limit. The other passes everything to the real Z3 until the first check after startup and then stops answering, which reaches Silicon's own limit. The test writes both to a temporary directory. |
| `tests/backend/rules.test.ts` | Create (M0) | Runs `bigint-division.vpr`, `number-mapping.vpr` and the `alias-*.vpr` files: each true contract is accepted and each false one rejected. Also checks `semantics/bigint.vpr` against results computed by Node for all four sign combinations and exact division, with several divisors, and that `bigint-division.vpr` contains the same two functions as `semantics/bigint.vpr`. |
| `tests/backend/fixtures/` | Create (M0) | `ok.vpr`, `rejected.vpr`, `syntax-error.vpr`, `type-error.vpr`, `counterexample.vpr`, `branches-16.vpr`, `bigint-division.vpr`, `number-mapping.vpr`, and `alias-2.vpr` to `alias-7.vpr`, each with one method that has a true contract and one that has a false contract. `ok.vpr` has only the true one, because the runner needs a program that succeeds; `syntax-error.vpr` and `type-error.vpr` have a faulty method instead of a false one. In `bigint-division`, the true claims are `-7 / 2 = -3`, `7 / -2 = -3`, `-7 % 2 = -1` and `7 % -2 = 1`, and the false one is `-7 / 2 = -4`. In `counterexample`, the false method returns `x`, requires `x > 1000` and claims `result != 123456789`, so the reported `x` must be `123456789`. In `alias-<n>`, the method adds one to `p0.value` and returns the last parameter's `value`. The true contract says that the result is the old value, plus one if the last parameter is `p0`, and that the other objects keep their values. The false one leaves out "plus one". In `number-mapping`, the true claims are `0.1 + 0.2 = 0.30000000000000004`, `0.1 + 0.2` is not `0.3`, `NaN` is not equal to itself, and `0` equals `-0`. The false one is that `NaN` equals itself. |
| `tests/replay/container.test.ts` | Create (M0) | Network access, every file write, reads of host files and too many processes all fail. Missing image is reported. No container remains after a timeout, after SIGTERM to a small script that uses `container.ts`, or 45 seconds after its client is killed. Node in the image has the version in the lock file. A quick test with a stand-in engine shows that SIGTERM removes the container by name before the exit. |
| `tests/unit/compiler.test.ts` | Create (M1) | Exact match, other version, same version with a changed file, no compiler. |
| `tests/unit/contracts.test.ts` | Create (M1) | Unknown names, calls, `result` in `requires`, a parameter named `result`, `old` in `requires`, `old(result)`, nested `old`, `effects` that are not empty, the texts `(x > 0n`, `a) \|\| (b`, `a; b`, `a;`, `a // c` and an empty clause, a clause with 201 nested levels, a target listed twice, `./src/abs.ts` as a path, a clause with escaped characters and its position, text that tries to add Viper code. |
| `tests/unit/project.test.ts` | Create (M1) | The span of a function with a comment before it, missing target, missing file, a file that `tsconfig.json` does not include, a match only inside another function, two matching targets, type error, each refused compiler option including `noCheck`, a `.cts`, `.js`, `.tsx` and `.d.ts` file, a missing `strict`, `target` and `module`, one error for each API call that is checked, a compiler that fails, a project with `noEmit`, a type error and a refused option in a project that is referenced directly and indirectly, missing `tsconfig.json`. |
| `tests/unit/witness-order.test.ts` | Create (M5) | The first candidate satisfies preconditions that fix or exclude single values, and no input that satisfies them is left out. |
| `tests/unit/witness.test.ts` | Create (M1) | Candidate order, repeats, the 1,000 limit with eight parameters, a user witness that fails the preconditions, has the wrong length or type, or names an unknown target, and the Silicon fallback with a stand-in runner. |
| `tests/backend/helpers/tools.ts` | Create (M0) | Tool paths and stand-in scripts for the backend tests. See "Stand-in tools". |
| `tests/corpus/harness.ts` | Create (M1) | Runs one corpus case and lists what is not as expected. |
| `tests/unit/hash.test.ts` | Create (M0) | The two hashes of `src/hash.ts`. |
| `tests/unit/install-tools.test.ts` | Create (M0) | `install-tools.sh` and the lock file step of `ci.yml`. |
| `tests/unit/verify.test.ts` | Create (M1) | `verify` with stand-in tools. |
| `tests/unit/replay.test.ts` | Create (M1) | Replay eligibility and the order of the inputs. |
| `tests/unit/reproduce.test.ts` | Create (M1) | `reproduce` and its comparison with stand-in tools. |
| `tests/unit/cli.test.ts` | Create (M0) | M0: `check-env` and invalid command lines as a program: output, exit codes, an unexpected error, and SIGTERM during a check. M1 adds: Bad arguments, an unreadable contract file, an empty `targets` list, `--timeout-ms` outside its range, an existing `--out` directory, a source file that changes after the first target has finished (with a stand-in runner), printed output and exit codes. SIGTERM to a script that runs `verify` with a hanging stand-in compiler gives exit code 143 and leaves no process or temporary folder. |
| `tests/unit/subset.test.ts` | Create (M1) | One rejected example for each construct and check listed under "Scope", and accepted examples: one for each supported construct, one for a narrowed variable, and one for `const a = 1n, b = a;`. Includes 201 nested levels, a function without a body, `var`, `using`, unary `+`, a variable used before its declaration (also `const x = x` in an inner block), assignment to a `const`, and the rejected neighbors under "Rule coverage". |
| `tests/unit/qualification.test.ts` | Create (M2) | Compares `semantics/qualification.json` with the rules, the corpus, the tests and the lock file, and refuses an open gate with a rule that is not qualified. `tests/unit/helpers/qualification.ts` computes the entries, `tests/unit/helpers/content.ts` the hashes of what was tested and reviewed. `tests/qualify.ts` writes the entries, `tests/record.ts` runs the five runs and writes their evidence with the reporter `tests/reporter.ts`, which `tests/unit/record.test.ts` tests, and `tests/review.ts` writes review records. |
| `tests/unit/test262.test.ts` | Create (M2) | Runs the contract of each `t262-` case in the pinned Node: a true one holds for every candidate input, a false one is broken by one. |
| `tests/unit/emit.test.ts` | Create (M1) | Same input gives the same bytes; reserved words; function names with other characters; `!(a && b)`, `(a \|\| b) && c` and `(a === b) === c`; shadowing; early return; obligation positions as described under "Matching errors to obligations"; an `if` with an empty branch, which gets the statement `r_result := r_result`, because Silicon crashed with `--moreJoins=2` on an empty branch whose condition starts with `!`. No program for any accepted example contains a construct that `emit.ts` must never write. |
| `tests/unit/evaluate.test.ts` | Create (M1) | Compares the evaluator with Node for each operator and sign combination. Includes a clause that goes over the size limit. |
| `tests/unit/model.test.ts` | Create (M1) | Negative and very large values, missing or extra variables, and text that is not a value. |
| `tests/unit/lower.test.ts` | Create (M1) | One case for each row of the lowering table, and `abs` compared with the program shown there. |
| `tests/unit/temporaries.test.ts` | Create (M1) | The body in temporaries gives, for a grid of inputs, what Node gives for the source, and throws where Node throws. |
| `tests/backend/proof.test.ts` | Create (M1) | Silicon accepts the generated `abs` program and a guarded division with early return, and rejects a false version of each. Each error matches the expected obligation, for a clause in parentheses, a division in the body and a division in a clause. |
| `tests/backend/rule-values.test.ts` | Create (M1) | Compares every expression rule in `rules.json` without `number` with Node. The others are in `number-values.test.ts`. See "Verification Plan". |
| `tests/backend/statement-values.test.ts` | Create (M1) | Compares every statement rule with Node. See "Verification Plan". |
| `tests/replay/replay.test.ts` | Create (M1) | A false `abs` contract, the `123456789n` case, an input that breaks two clauses, a `bigint` that exceeds Node's size limit before and after a violating input, a function exported under another name, an impossible precondition, a false contract whose proof times out, a module that exports a function named `then`, and modules that are not eligible for replay: a module variable, `export ... from`, and `import { type T }`. |
| `tests/replay/reproduce.test.ts` | Create (M1) | A failing compiler process, a `NOT_PROVED` bundle made without a container program, an invalid lock file, a project file named `tsconfig.build.json` next to a `tsconfig.json`, a bundle for `strict: false` (scope "run") and one for a `.cts` file (scope "targets"), a match, a match that needs the saved witness file, a dependency in a `node_modules` folder above the project, a linked package, an import of a file that the compiler does not read, a `VIOLATION` bundle without a container program, a single `PROVED` target whose proof times out in the repeat (`undecided`), an edited run status, a changed source file, a changed `.vpr` file, a changed tool hash, an edited precondition and an edited witness in `receipt.json`, a witness that came from Silicon, a project with `outDir`, `rootDir` and `paths` in another folder, a second `verify` in a project that contains an earlier bundle, and a bundle with a `..` path. |
| `tests/unit/decision.test.ts` | Create (M1) | Every row of the status table, several rows at once, a proof that ran out of memory, mixed targets, a violation together with a failed input, and every status and reason code. No incomplete input gives `PROVED`. A success whose `checkedMembers` lacks an expected member gives `RESULT_INCONSISTENT`. |
| `tests/corpus/corpus.test.ts` | Create (M1) | Runs each corpus case with the real tools, compares the status and reason, and reproduces one `PROVED` and one `VIOLATION` bundle. Each case is copied to a temporary directory whose parent holds a copy of the pinned `typescript` packages. |
| `corpus/manifest.json` | Create (M1) | `ecmascriptEdition`, `test262Commit` and a `cases` list. For each case: `id`, `origin`, `mark` (`prove`, `counterexample`, `not_proved` or the reason code of a refused case), `group`, `rules`, `expected` (status and reason for the run and for each target), and optionally `allowed` (statuses of a case that depends on the environment), `review` (who reviewed the claim and the witness), `categories` (such as `floating-point`), `args` (extra command options) and `compilerVersion`, which makes the test place a stub `typescript` package with that version in the copy. `group` is `true`, `false`, `rejected` or `open`, as in the tables below; `origin` is `written`, a review finding or the Test262 commit and files. Written before the first run. |
| `corpus/cases/<id>/` | Create (M1) | `tsconfig.json`, `contracts.json` and `src.ts`, and `witnesses.json` where needed, for each case ID below. |

The M1 corpus has these 47 cases. The cases of M2 are in its design. More can be added. Parameters are `bigint` unless stated.

**True contracts, expected `PROVED`:**

| ID | Function | Contract |
|---|---|---|
| `true-abs` | `return x < 0n ? -x : x` | `result >= 0n`; `result === x \|\| result === -x` |
| `true-min` | `return a < b ? a : b` | `result <= a && result <= b`; `result === a \|\| result === b` |
| `true-clamp` | `if (x < lo) { return lo; } else { if (x > hi) { return hi; } else { return x; } }` | requires `lo <= hi`; `result >= lo && result <= hi`; `x < lo \|\| x > hi \|\| result === x` |
| `true-sign` | Returns `1n`, `-1n` or `0n`, with early returns | `(x > 0n) === (result === 1n)`; `(x < 0n) === (result === -1n)` |
| `true-shadow` | `let r = x`, an inner block that declares and changes another `r`, `return r` | `result === x` |
| `true-assigned-parameter` | `x = x + 1n; return x` | `result === old(x) + 1n` |
| `true-guarded-division` | Returns `0n` if `b === 0n`, else `a / b` | `b === 0n \|\| result === a / b`; `b !== 0n \|\| result === 0n` |
| `true-division-signs` | `return a / 2n` | `a >= 0n \|\| result * 2n >= a`; `a < 0n \|\| result * 2n <= a` |
| `true-remainder-signs` | `return a % 3n` | `a < 0n \|\| (result >= 0n && result < 3n)`; `a > 0n \|\| (result <= 0n && result > -3n)`; `result === a - (a / 3n) * 3n` |
| `true-short-circuit` | `return b !== 0n && a / b > 0n` (returns `boolean`) | `result === (b !== 0n && a / b > 0n)`; `b !== 0n \|\| !result` |
| `true-negated-and` | `return !(a && b)` (all `boolean`) | `result === (!a \|\| !b)` |
| `true-boolean-literal` | `return a ? b : false` (all `boolean`) | `result === (a && b)` |
| `true-negative-divisor` | `return a / -2n` | `a < 0n \|\| (result <= 0n && result * -2n <= a && a - result * -2n < 2n)`; `a > 0n \|\| (result >= 0n && result * -2n >= a && result * -2n - a < 2n)` |
| `true-negative-divisor-remainder` | `return a % -3n` | `a < 0n \|\| (result >= 0n && result < 3n)`; `a > 0n \|\| (result <= 0n && result > -3n)` |
| `true-safety-only` | Returns `0n` if `b === 0n`, else `a / b` | None: `ensures` is empty, so `claim.kind` is `safety-only` |

**False contracts, expected `VIOLATION`:** the reason is `POSTCONDITION_VIOLATED`, except for `false-unguarded-division`, which is `RUNTIME_ERROR`.

| ID | Function | Contract |
|---|---|---|
| `false-abs-positive` | As `true-abs` | `result > 0n` |
| `false-division-floor` | `return a / 2n` | `result * 2n <= a` |
| `false-remainder-sign` | `return a % 3n` | `result >= 0n` |
| `false-unguarded-division` | `return a / b` | `b === 0n \|\| result === a / b` |
| `false-one-branch` | `return x < -1n ? -x : x` | `result >= 0n` |
| `false-unusual-value` | `return x * 2n === 246913578n ? 0n : x` (fails only at `123456789n`) | `result === x` |
| `false-min-swapped` | `return a < b ? b : a` | `result <= a` |
| `false-clamp-unordered` | As `true-clamp` | No `requires`; `result >= lo && result <= hi` |
| `false-assigned-parameter` | `x = x + 1n; return x` | `result === x` |
| `false-or-as-and` | `return a \|\| b` (all `boolean`) | `result === (a && b)` |
| `false-negated-and` | `return !(a && b)` (all `boolean`) | `result === (!a && b)` |
| `false-not-equal` | `return a !== b` (returns `boolean`) | `result === (a < b)` |
| `false-subtract` | `return a - b` | `result >= 0n` |
| `false-dropped-assignment` | `let y = x; y = y + 1n; return y` | `result === x` |
| `false-inner-variable` | `let r = x`, an inner block that declares another `r` with the value `5n`, `return r` | `result === 5n` |
| `false-early-return` | `if (x > 0n) { return 1n; } return 0n` | `result === 0n` |
| `false-boolean-literal` | `return x > 0n ? true : false` (returns `boolean`) | `result === true` |

**Unsupported or invalid.** Each uses `true-abs` with the one change shown:

| ID | Change | Expected |
|---|---|---|
| `reject-await` | `async` function with result type `Promise<bigint>` that uses `await` | `UNSUPPORTED_SYNTAX` |
| `reject-call` | Calls a function that is no target | `UNSUPPORTED_CALL` |
| `reject-loop` | Contains a `while` loop without an invariant | `MISSING_INVARIANT` |
| `reject-number` | Parameter and result are `number`, and the literal stays `0n` | `UNSUPPORTED_TYPE` |
| `reject-any` | Body is `return x` and the parameter is `any` | `UNSUPPORTED_TYPE` |
| `reject-compiler-version` | Stub `typescript` package, version 7.0.0 | `UNSUPPORTED_COMPILER_VERSION` |
| `reject-strict-off` | `strict` is `false` | `UNSUPPORTED_COMPILER_OPTIONS` |
| `reject-hidden-type-error` | A type error under `@ts-ignore` | `UNSUPPORTED_SYNTAX` |
| `reject-missing-return` | Body is `if (true) { return x; }`, which the compiler accepts | `MISSING_RETURN` |
| `reject-type-error` | Returns a `string` | `TYPE_ERROR` |
| `reject-duplicate-key` | `ensures` appears twice in one target | `INVALID_CONTRACT` |
| `reject-vacuous` | requires `x > 0n` and `x < 0n` | `VACUOUS_CONTRACT` |
| `mixed-targets` | A second target that contains a loop without an invariant | `PROVED` for the first, `MISSING_INVARIANT` for the second |

**Not proved or inconclusive:**

| ID | Function | Contract | Expected |
|---|---|---|---|
| `open-clause-division` | `return x` | `10n / x === 10n / x` | `CONTRACT_NOT_WELL_DEFINED` |
| `open-undecided-precondition` | `return x` with parameters `x`, `y`, `z` | requires `x > 0n && y > 0n && z > 0n` and `x * x * x + y * y * y === z * z * z`; `result === x` | `PRECONDITION_INHABITATION_UNKNOWN` |

#### Stand-in tools

Tests that need a failing or slow tool call the functions in `verify.ts` and `reproduce.ts` directly:

| Case | Stand-in |
|---|---|
| A proof times out | A script that starts the real Z3, or only waits when a file named `hang` is next to it. A test lock file holds the script's hash, so the tool check passes. The hash stays the same when the test adds or removes `hang`, so `reproduce` can time out where `verify` did not. |
| The compiler fails or hangs | A script as the compiler program, which exits or waits |
| Invalid lock file, changed tool hash | A test lock file with that change |
| A unit test needs a runner result | A function that returns a chosen result. `verify.ts` and `witness.ts` take the runner function as a parameter. |

The test files make their own scripts and lock files in a temporary folder. The backend tests share `tests/backend/helpers/tools.ts`.

#### Rule coverage

Each rule has at least one true and one false corpus case, and one rejected neighbor: similar code that must not be accepted. `rules.json` holds the same links to corpus cases, and `corpus.test.ts` fails if a case is missing or does not use its rule. Each neighbor is a case in `tests/unit/subset.test.ts`, named `<rule ID>-neighbor`. For the rules in the table below, the expected reason is `UNSUPPORTED_TYPE` for `not`, `and`, `or`, `conditional`, `literal-bigint`, `less`, `less-equal`, `greater` and `greater-equal`, and `UNSUPPORTED_SYNTAX` for the others. The rules of `number`, with their reasons, are in the M2 design. The unit test fails if a rule has no neighbor.

In `rules.json`, `syntax` is the operator for unary and binary operators and `null` for all other rules. The operator and the types of the operands select the rule. Statement rules have the same fields, except that `signatures` is empty and `viper` is `null`. Their Viper form has several lines, so it is written in `emit.ts`, following the lowering table.

| Rule ID | Syntax | True case | False case | Rejected neighbor |
|---|---|---|---|---|
| `literal-bigint` | `5n` | `true-sign` | `false-remainder-sign` | `5` |
| `literal-boolean` | `true` | `true-boolean-literal` | `false-boolean-literal` | `null` |
| `not` | `!a` | `true-negated-and` | `false-negated-and` | `!x` on a `bigint` |
| `and` | `a && b` | `true-clamp` | `false-negated-and` | `x && y` on `bigint` |
| `or` | `a \|\| b` | `true-clamp` | `false-or-as-and` | `x \|\| y` on `bigint` |
| `conditional` | `c ? x : y` | `true-abs` | `false-abs-positive` | A `bigint` condition |
| `negate` | `-x` | `true-abs` | `false-one-branch` | `~x` |
| `add` | `x + y` | `true-assigned-parameter` | `false-assigned-parameter` | `x += y` |
| `subtract` | `x - y` | `true-negative-divisor` | `false-subtract` | `x--` |
| `multiply` | `x * y` | `true-division-signs` | `false-division-floor` | `x ** y` |
| `divide` | `x / y` | `true-negative-divisor` | `false-division-floor` | `x /= y` |
| `remainder` | `x % y` | `true-remainder-signs` | `false-remainder-sign` | `x %= y` |
| `less` | `x < y` | `true-min` | `false-min-swapped` | `x < 5` |
| `less-equal` | `x <= y` | `true-min` | `false-min-swapped` | `x <= 5` |
| `greater` | `x > y` | `true-sign` | `false-abs-positive` | `x > 5` |
| `greater-equal` | `x >= y` | `true-abs` | `false-subtract` | `x >= 5` |
| `equal` | `x === y` | `true-shadow` | `false-assigned-parameter` | `x == y` |
| `not-equal` | `x !== y` | `true-short-circuit` | `false-not-equal` | `x != y` |
| `declare` | `const y = x;`, `let y = x;` | `true-shadow` | `false-dropped-assignment` | `let y: bigint;` |
| `assign` | `y = x;` | `true-assigned-parameter` | `false-dropped-assignment` | `y = z = x;` |
| `block` | `{ ... }` | `true-shadow` | `false-inner-variable` | A labeled block |
| `if` | `if (c) { ... } else { ... }` | `true-clamp` | `false-clamp-unordered` | `switch` |
| `return` | `return x;` | `true-sign` | `false-early-return` | `return;` |

The table has the rules of M1. `conditional`, `equal`, `not-equal`, `declare`, `assign` and `return` have a second ID for `boolean` since then, with the suffix `-boolean`. `rules.json` has the cases of every rule.

#### Documents

| File | Action | What and why |
|---|---|---|
| `README.md` | Modify | Point both `SPEC.md` links to `doc/SPEC-DRAFT.md`, remove the claim about section 3.1, link to the Gobra audit, remove the plan to adapt Gobra's error dispatch, which the audit rejects, and link to `doc/toolchain.md` for versions and installation commands. At the end of M1, add working setup steps. |
| `doc/SPEC-DRAFT.md` | Modify | Apply the replacements listed under "Decisions", so the two documents agree. |
| `doc/gobra-audit.md` | Create (M0) | For each reused part: commit, file, license, what is kept, what is rejected and which tests cover it. |
| `doc/toolchain.md` | Create (M0) | How to install the pinned tools, get the replay image, allow user namespaces for Podman without root, and write the host configuration. |
| `doc/support.md` | Create (M1) | Supported syntax, assumptions, known limits, how many `if` statements in a row were proved in the default time, and a warning that a bundle contains source code. Also says what a bundle reveals: the full content of every source file that was read, the names (not the contents) of other files in folders that the compiler listed, such as `.env`, the contents of `.json` files that the project names or links to, which must therefore hold no secrets, and the names of folders above the project when the compiler found something there. Also says that closing the terminal stops a run, even when it was started with `nohup`, because Node resets ignored signals. |

### Order of work

1.  **Repository setup.** The lock file is created without the `runner` entry; its schema allows that until step 4. Includes a `src/cli.ts` that only reports `INVALID_ARGUMENTS`. Done when the build passes. Step 5 adds the harness and its copy step to the build.
2.  **TypeScript API test.** Done when `typescript-api.test.ts` passes. If the API lacks needed information, stop and return to the author.
3.  **JSON, processes and tool paths.** Includes `src/toolchain.ts`, so later tests find the tools through the host configuration. Done when `json.test.ts`, `process.test.ts` and the cases in `toolchain.test.ts` for hashes, missing tools and tool paths pass.
4.  **JVM runner.** The first published JAR is added to the lock file here, the entry becomes required, and CI downloads it from then on; until then CI tests the JAR that it builds. Done when `sbt test`, `runner.test.ts` and `rules.test.ts` pass with the pinned Silicon and Z3.
5.  **Snapshot, receipt, bundle and container.** Done when `snapshot.test.ts`, `receipt.test.ts`, `bundle.test.ts` and `container.test.ts` pass.
6.  **`check-env`.** Done when the `check-env` cases in `toolchain.test.ts` pass and `check-env --json` reports the pinned tools.
7.  **Gobra audit and document fixes.** Done when every adapted file has an audit entry and a notice, `doc/toolchain.md` is written, and the M0 changes to `README.md` and `doc/SPEC-DRAFT.md` are made. M0 ends here.
8.  **Compiler check, project, contracts and supported syntax.** Includes `semantics/rules.json`, which these checks read. Done when `compiler.test.ts`, `project.test.ts`, `contracts.test.ts` and `subset.test.ts` pass.
9.  **Lowering, Viper output and obligations.** Done when `lower.test.ts`, `emit.test.ts`, `proof.test.ts`, `rule-values.test.ts` and `statement-values.test.ts` pass.
10. **Witnesses, replay, status and `verify`.** Done when `evaluate.test.ts`, `model.test.ts`, `witness.test.ts`, `decision.test.ts`, `cli.test.ts` and `replay.test.ts` pass.
11. **`reproduce` and corpus.** Done when `reproduce.test.ts` passes, every corpus case gives its expected result, the checks under "Verification Plan" pass, and `doc/support.md` and the setup steps in `README.md` are written. M1 ends here.

Each schema is written in the step that first reads its format. Steps 4 and 5 can run in parallel. The other steps run in order.

### Verification Plan

*   **Build**: `npm run build`, `npm run build:launcher` with `VIPER_TS_ZIG` naming zig 0.17.1 ([confinement design](viper-ts-confinement-design.md#tool-pin-and-build)), and `sbt "Compile / managedResources" test assembly` in `runner/`.
*   **Fast tests**: `npm run test:unit`.
*   **Tests with real tools**: `npm run test:backend`, `npm run test:replay` and `npm run test:corpus`. A missing tool fails these tests; it does not skip them. One Podman test, for code that stops the time limit inside the container, skips itself unless `kernel.yama.ptrace_scope` is 0. CI sets that value; Ubuntu's default is 1.
*   **No false proofs**: no corpus case with a false contract or unsupported code may return `PROVED`. One such result blocks M1.
*   **Rules match Node**: `number-values.test.ts` covers the rules with `number`, as the M2 design says. `rule-values.test.ts` fills every other expression rule with concrete values: `-7`, `-3`, `-1`, `0`, `1`, `2`, `3` and `7`, and both booleans. Node computes each result. Silicon must prove that the Viper form gives the same result, except for division by zero.
*   **Statements match Node**: `statement-values.test.ts` does the same for whole functions. For each statement rule it has one small function that uses the rule. Node runs it with each of the values above. A generated contract fixes the input and claims Node's result, and Silicon must prove it. The test then repeats this with one fault, made by editing the text of the generated program, and at least one result must be `verification_failure`; a malformed program does not count:

    | Rule | Function body | Fault |
    |---|---|---|
    | `declare` | `let y = x; return y;` | The first value is `0` |
    | `assign` | `let y = 0n; y = x; return y;` | The assignment is removed |
    | `block` | `let y = x; { let y = 5n; } return y;` | The inner variable's declaration is removed, and its other uses get the outer variable's name |
    | `if` | `if (x > 0n) { return 1n; } else { return 2n; }` | The branches are swapped |
    | `return` | `if (x > 0n) { return 1n; } return 2n;` | The first `goto` is removed |

*   **Wrong rules are caught**: `rule-values.test.ts` also replaces each expression rule with a wrong one, one at a time, and Silicon must reject at least one result. When the rule or its replacement is `/` or `%`, inputs with a zero divisor are left out, so the rejection comes from a wrong value. The wrong rule is chosen for each signature separately: the next rule in `rules.json` with that signature, and after the last one, the first. For `-` and `!` it is the unchanged operand, for `conditional` the swapped branches, for a `bigint` literal the value plus one, and for a `boolean` literal the opposite value. In a trial of the operator rules, all 834 true results were proved in 10 seconds and all 18 wrong ones were rejected.
*   **Rule coverage**: every enabled rule has the cases listed under "Rule coverage".
*   **CUJs**: CUJ 1, 3 and 4 pass in M1. CUJ 2 needs records and passes in M3.

--------------------------------------------------------------------------------

*Drafted with EGM*
