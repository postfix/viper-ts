# Goldfish Annotated Review Report

**Target:** `doc/viper-ts-design.md` (full file)

## Round 1

Status: resolved

Reviewers: design (completed, 7 findings), readiness (completed, 14 findings), codebase (completed, 11 findings), structural (completed, 5 findings)

### [design-1-1] A function that falls off its end can get a false PROVED [`design`] - Severity: Major
*   **Affected Scope:** Lines 350-350 as of round 1 (Fixed choices (Early return); also line 444 (project.ts) and lines 485-490 (corpus))
*   **Discrepancy Description:** The early-return lowering assigns a Viper result variable and jumps to an end label. Nothing in the plan requires every reachable path of the TypeScript function to return. The only gate named is that project.ts 'stops on type errors' and checks the compile target and module format. TypeScript does not report a missing return as an error when strictNullChecks and noImplicitReturns are off, and `// @ts-ignore` or `// @ts-nocheck` hides the error in a strict project. Example: `function f(x: bigint): bigint { if (x > 0n) { return x; } }`. For x <= 0n JavaScript returns `undefined`, but the Viper result is an unconstrained Int.
*   **Rationale:** A postcondition that holds for every Int, such as `result >= 0n || result < 0n`, would be proved although both comparisons are false for `undefined`. That is a false proof, which the design calls worse than no proof and which Goal 2 forbids. R-SEM-05 in the spec forbids implicit fallthrough, but this plan names no check, reason code, unit test or corpus case for it, and the type checker cannot be relied on to supply it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Make lower.ts or subset.ts check independently that no reachable path falls through, and return UNSUPPORTED with the source location if one does. Require `strictNullChecks` (or `strict`) under UNSUPPORTED_COMPILER_OPTIONS, and reject files in the target closure that contain `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`. Add corpus cases for a missing return with strict checks off and with a suppressed error.

### [design-1-2] Results for a contracts file with several targets are undefined [`design`] - Severity: Major
*   **Affected Scope:** Lines 371-382 as of round 1 (Interfaces: Receipt and Bundle; also lines 207-224)
*   **Discrepancy Description:** The contract format has a `targets[]` array and emit.ts writes 'one Viper method per target', so one run can verify several functions. The bundle holds a single `receipt.json`, 'Receipt' adopts the §8 fields unchanged, and §8 defines one `target` object with one `status`, one `reasonCode`, one `nonVacuity` and one `replay`. The bundle also names a single `precondition.vpr` and `replay.json`. The design never says how a run with one PROVED and one UNSUPPORTED target is recorded, or whether an unsupported target stops the others.
*   **Rationale:** §8 also requires that all targets have a result, and §9 calls the JSON authoritative for per-target classification. The adopted field list cannot express that. The receipt schema is created in M0 and is a public interface, and `verify`, `reproduce`, decision.ts and the exit codes all depend on it, so an implementer would have to guess.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Either limit M1 to exactly one target and reject more with a named reason code, or define the receipt as a request header plus `targets[]`, each with its own status, reason, obligations, non-vacuity and replay. In the second case also define per-target artifact names and the aggregate exit code rule, and add a mixed-result corpus case.

### [design-1-3] The JVM runner decision has no alternative evaluated [`design`] - Severity: Major
*   **Affected Scope:** Lines 98-108 as of round 1 (Decisions; Alternatives Considered (lines 249-323))
*   **Discrepancy Description:** The design replaces the spec's rule 'JVM adapter only if the Silicon command line is not enough' with 'The JVM runner is always used'. Alternatives A to L do not include calling the Silicon command line directly. The table gives only 'README' as the source. The nearest reasoning is one sentence at line 202 about exit codes, and it does not discuss other ways to obtain structured results.
*   **Rationale:** The target standard's Alternatives Rule fails a specification that proposes a single path without showing that viable designs were considered and rejected for concrete reasons. This choice adds a second language, an sbt build, a Silicon source submodule and MPL-2.0 files to the project, so it is one of the most expensive decisions in the plan.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add an alternative for the plain Silicon command line, with its benefits (no Scala code, no MPL-derived file) and the concrete reasons it is not enough, for example that a syntax error and a failed proof both return 1 and that checked members and error positions would have to be parsed from text. Mention ViperServer in the same entry if it was considered.

### [readiness-1-1] Receipt and bundle layout for several targets is undefined [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 371-382 as of round 1 (Interfaces: Receipt, Bundle)
*   **Discrepancy Description:** contracts.json holds a `targets` array and emit.ts writes one Viper method per target. The bundle, however, has one receipt.json, one precondition.vpr and one replay.json. The receipt 'uses the fields in §8', and §8 has a single `target`, `status`, `claim`, `nonVacuity` and `replay`, while also saying there is one receipt per request and all targets have a result. The plan does not resolve this.
*   **Rationale:** The implementer must choose between a per-target array, a receipt per target or some other shape. They must also decide whether one unsupported target stops the others from being verified. This affects the receipt schema, bundle, decision, verify and reproduce.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the shape, for example a top-level `targets[]` in receipt.json with per-target status, reasonCode, claim, obligations, nonVacuity and replay. Say how precondition and replay files are named per target, and whether supported targets still run when another is rejected.

### [readiness-1-2] The time limit is not mapped to Silicon or to the run's stages, and a host timeout conflicts with TOOL_ERROR [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 346-369 as of round 1 (Fixed choices; Interfaces: Runner)
*   **Discrepancy Description:** The CLI takes `--timeout-ms`, but the pinned Silicon `--timeout` option is in whole seconds and 0 means no timeout. The plan gives no conversion or rounding rule. It does not say whether the limit covers the whole command, each target or each Silicon run, or how it is shared with the precondition program and replay. process.ts also kills the process group at a time limit. A killed runner leaves no result file, which line 369 makes `TOOL_ERROR`, although the same paragraph says the overall time limit gives `INCONCLUSIVE`.
*   **Rationale:** A sub-second value rounded down to 0 would disable Silicon's limit. The M1 corpus requires a 'time limit that is too short' case in the inconclusive group, and its result depends on which timeout fires first.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the scope of `--timeout-ms`, the rounding (up, minimum 1 second), the budget for each stage and the host grace period. State that a runner killed by the host deadline gives `INCONCLUSIVE`/`TIMEOUT`, as an exception to the missing-result rule.

### [readiness-1-3] Status precedence is missing when several conditions hold [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 216-222 as of round 1 (How a status is chosen; src/decision.ts (line 455))
*   **Discrepancy Description:** The rules overlap. If an obligation is rejected and no input satisfying the preconditions is known, one rule gives `NOT_PROVED` and another gives `INCONCLUSIVE`. The plan also gives no order for a rejected obligation combined with a precondition-program timeout, or with a replay container failure, which could be `TOOL_ERROR` or `NOT_PROVED`.
*   **Rationale:** decision.ts is specified as a pure function with a test for every status, but its result for these inputs is not determined. The choice changes both the receipt and the exit code (1 or 2).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add an ordered decision table that takes the runner outcome, obligation states, witness result and replay result, with the first matching row winning.

### [readiness-1-4] Lowering form and Viper output are not specified [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 447-450 as of round 1 (Tool source: ir.ts, lower.ts, emit.ts, obligations.ts)
*   **Discrepancy Description:** ir.ts is described only as 'Types for the small typed form', with no node list. No Viper form is given for `&&`/`||`, the conditional operator, assignment, assigned-parameter copies, `old(...)` or contract clauses. The prefix for generated names is not given. There is no sample M1 output, not even for `abs`. The plan does not say whether emit.ts takes the operator forms from semantics/rules.json or hard-codes them.
*   **Rationale:** This is the core of M1 and the part the design calls the main soundness risk. Short-circuit evaluation combined with division checks needs one stated translation. The verification step at line 522 mutates rules.json, and it tests nothing if the emitter does not read that file.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the IR node kinds with their fields, add a table mapping each accepted construct to its Viper form, give the name prefix, include the complete expected program for `abs` and one guarded-division example, and state that emit.ts reads its forms from rules.json.

### [readiness-1-5] No rule for functions that can end without returning a value [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 333-350 as of round 1 (Scope; Fixed choices; project.ts (line 444))
*   **Discrepancy Description:** M1 accepts `if` with early return, but the plan does not say what happens when a path reaches the end of the function without a `return`. The only compiler options it requires are ES2020 or later and an ES module format; `strictNullChecks` is not required. Without that option, TypeScript does not reliably report a missing return as an error, so the type check does not cover this case. The spec (R-SEM-05) requires a result on every reachable normal exit.
*   **Rationale:** JavaScript returns `undefined` on such a path, while the Viper result variable is just an unconstrained Int or Bool. A weak contract could then be proved for a function that returns a value outside its declared type, which is a false proof.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Reject any target with a reachable end or a bare `return`, with a named reason code, or require `strictNullChecks` and add an explicit check. List every required compiler option for `UNSUPPORTED_COMPILER_OPTIONS`, and add a subset test and a corpus case.

### [readiness-1-6] Several data formats exchanged between components have no fields [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 354-388 as of round 1 (Interfaces)
*   **Discrepancy Description:** The runner result has a field table, but these do not: the runner's `--config` file, which also has no schema file in the plan; the host configuration keys; the replay harness input and its JSON output lines, including how `bigint`, exceptions and the export name are encoded; obligations.json, including the obligation `kind` values; and the witness file beyond 'decimal strings'. For the receipt, §8 gives names only, without types or allowed values for fields such as `claim.kind`, `claim.profile` and `nonVacuity.method`.
*   **Rationale:** These are contracts between separately written files, some in different languages. The standard requires API and schema design to be decided in the plan.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a field table or a short JSON example for each format, including value encoding and allowed values. Add a schema or validation step for the runner configuration and the harness output.

### [readiness-1-7] Witness file is not saved in the bundle [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 382-387 as of round 1 (Interfaces: Bundle, Commands)
*   **Discrepancy Description:** `verify` accepts `--witnesses <file>`, and user witnesses are tried first. The bundle file list does not include that file, and reproduce.ts repeats the run only from the saved source and bundle.
*   **Rationale:** When only a user witness satisfies the preconditions, reproduction cannot find it and may end as `INCONCLUSIVE` instead of `PROVED`. That breaks goal 5 and CUJ 4. The spec (R-CON-02) also requires the witness file in the input evidence.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `witnesses.json` (when supplied) and the run options, including the time limit, to the bundle. State that `reproduce` uses them, and add a reproduction test with a user witness.

### [readiness-1-8] Dependency and build-tool versions are left to the implementer [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 342-344 as of round 1 (Fixed choices; Repository setup; JVM runner (lines 396, 409-411))
*   **Discrepancy Description:** `ajv` is said to be at an exact version, but no version is given. The sbt version is 'one that supports Java 21', and the assembly plugin is neither named nor versioned. Development packages, such as Node type definitions, are not listed. The contents of the `build` and `test:*` scripts are also missing, including whether tests run from compiled output or directly from TypeScript, and how the non-TypeScript file `src/evidence/harness.mjs` reaches the build output.
*   **Rationale:** The standard names dependency selection as a decision that must not be left open and forbids unapproved dependency additions. The first step in the order of work depends on these choices.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Give exact versions for ajv, sbt, the assembly plugin and every development package. Give the command for each npm script and how harness.mjs is packaged.

### [readiness-1-9] Resource limits have no values [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 230-230 as of round 1 (Replay container; json.ts, process.ts, container.ts (lines 434, 435, 440))
*   **Discrepancy Description:** The container has 'limits on memory, processes and time', json.ts has a size limit, and process.ts has an output limit. No values are given, and the plan does not say which status or reason code applies when a limit is reached, for example when replay runs out of time or output is too large.
*   **Rationale:** The M0 tests assert these limits (oversized input, output limit, too many processes), so the implementer would have to invent both the values and the error handling.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a table with each limit, its value and the status and reason code when it is exceeded.

### [readiness-1-10] Corpus layout cannot express some required cases [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 480-490 as of round 1 (Tests: corpus)
*   **Discrepancy Description:** Each case directory contains only tsconfig.json, contracts.json and src.ts, and the manifest records ID, origin, group, rule IDs and expected result. The 'another compiler version' case needs a different installed `typescript` package, but no fixture file for it is listed. The short time limit case needs a per-case time limit, but the manifest has no field for one. The plan also does not say how a case directory resolves the qualified `typescript` package, given that snapshot.ts refuses paths outside the project and its packages.
*   **Rationale:** The implementer must invent files outside the listed boundary and extra manifest fields before the required 31 cases can run.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add manifest fields for command options such as the time limit and witnesses. State where a case finds its compiler, and list the fixture used for the wrong-version case.

### [readiness-1-11] Steps 7 and 8 have no tests for their completion conditions [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 510-512 as of round 1 (Order of work; Tests)
*   **Discrepancy Description:** Step 7 is done when Silicon accepts the `abs` program, and step 8 when named cases give `VIOLATION` or `VACUOUS_CONTRACT`. No listed test file covers either condition. There are no tests for lower.ts, witness.ts, replay.ts or reproduce.ts apart from the corpus test, and the corpus and src/verify.ts are created only in step 9. The corpus test reproduces only two successful bundles, so CUJ 4's requirement that a changed input or missing tool cannot match is not tested.
*   **Rationale:** The standard requires each phase to be testable and the test plan to include edge cases. As written, step 8 cannot be checked at the point where it is supposed to end.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add test files for lowering, witness search and replay that call the modules directly with the named cases, and add a reproduce test with a changed source file, a changed .vpr file and a different tool version. Alternatively, move `verify` ahead of the step 8 check.

### [readiness-1-12] Undefined contract expressions are not handled [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 445-451 as of round 1 (Tool source: contracts.ts, obligations.ts, evaluate.ts)
*   **Discrepancy Description:** M1 contracts may use `/` and `%`, so a clause can divide by zero. The plan lists 'one obligation per `ensures` clause and per division or remainder' without saying whether divisions inside contract clauses count. It gives no status for a clause that is undefined, either when Silicon reports it or when evaluate.ts meets a zero divisor on a concrete input.
*   **Rationale:** The spec (R-CON-02, R-VIP-02) requires contract well-definedness checks. Without a rule, an ill-defined contract could be reported as `VIOLATION` with `RUNTIME_ERROR`, although the source function is not at fault.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a contract well-definedness obligation kind for divisions in `requires` and `ensures`. State its status and reason code, and state that a contract evaluation error never produces `VIOLATION`. Add a test for it.

### [codebase-1-1] Multi-target runs have no defined receipt or bundle shape [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 371-382 as of round 1 (Interfaces: Receipt and Bundle)
*   **Discrepancy Description:** `contracts.json` has a `targets` array, and line 449 writes one Viper method per target. The bundle, however, names one `receipt.json`, one `precondition.vpr` and one `replay.json`. The receipt uses the fields in spec §8, where `status`, `reasonCode`, `target`, `claim`, `nonVacuity` and `replay` are each single values. The plan does not say how two targets with different statuses are stored.
*   **Rationale:** Spec §8 requires one receipt per request in which every target has a result, but its field list has no per-target container. The implementer would have to design the receipt schema, the per-target file names and the aggregate status. That breaks the Zero-Decision Rule for a public format created in M0.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the multi-target shape, for example a top-level aggregate plus `targets[]` with per-target status, reason, claim, nonVacuity and replay, and per-target file names for precondition and replay output. Alternatively, limit M1 to one target per request and name the reason code for more. Add a mixed-status test.

### [codebase-1-2] The bundle omits run inputs that reproduction needs [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 382-388 as of round 1 (Interfaces: Bundle and Commands)
*   **Discrepancy Description:** The bundle list has no place for the `--witnesses` file. It also does not say what `source/` contains beyond source, in particular whether dependencies and the project's `typescript` package are saved. `src/reproduce.ts` (line 457) repeats the run from the saved source alone.
*   **Rationale:** The witness step tries user witnesses first, and `PROVED` requires a witness. A target proved only because of a user witness can become `INCONCLUSIVE` with `PRECONDITION_INHABITATION_UNKNOWN` on reproduction. Spec R-CON-02 says the witness file is included in the input evidence. The compiler check also looks up the project's package, so it has no defined input when it runs on a saved snapshot.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the witness file and the invocation settings (including `--timeout-ms`) to the bundle and have `reproduce` use them. State which dependency files `source/` holds and how the compiler check runs during reproduction, for example against the recorded compiler hash. Add a reproduction test for a case that needs a user witness.

### [codebase-1-3] The meaning of --timeout-ms is not specified [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 346-346 as of round 1 (Fixed choices: Silicon options)
*   **Discrepancy Description:** The CLI takes `--timeout-ms`, and the plan passes `--timeout` to Silicon. The plan does not say which steps the budget covers (main proof, precondition program, replay, JVM start), how it is divided, what the default is, or how milliseconds are converted. In the supplied `silicon-Config.scala`, `--timeout` is an integer number of seconds for the whole verification, and 0 means no timeout.
*   **Rationale:** A simple integer conversion of any value below 1000 ms gives 0, which disables Silicon's timeout. The corpus requires a case with a time limit that is too short, so this path will be used. The scope of the budget also decides between `INCONCLUSIVE`/`TIMEOUT` and `TOOL_ERROR` when the process limit in `src/process.ts` fires first.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the default, the minimum, the rounding rule (round up, never 0), which steps share the budget, and the extra time the process limit allows over Silicon's own timeout. State the status when the outer limit fires.

### [codebase-1-4] Security and resource limits have no values [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 434-440 as of round 1 (Target Files: Tool source)
*   **Discrepancy Description:** The plan requires a JSON size limit, a process output limit, and container limits on memory, processes and time (line 230), but gives no number for any of them. It also does not say whether they are constants or settings.
*   **Rationale:** The tests for oversized input, the output limit and too many processes (lines 463, 464 and 471) cannot be written without these values. The limits also affect results, because a large counterexample or runner result over the limit would become a `TOOL_ERROR`. The standard forbids leaving such choices to the implementer.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a small table under "Fixed choices" with each limit, its value and the status and reason code when it is exceeded.

### [codebase-1-5] Steps 2, 3 and 4 are not independent [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 504-514 as of round 1 (Order of work)
*   **Discrepancy Description:** Line 514 says steps 2, 3 and 4 do not depend on each other. `src/backend/runner.ts` starts the JAR and validates its result, which needs `src/process.ts` and `src/json.ts` from step 4. Step 4 is done only when `check-env --json` reports the pinned tools, which include the runner JAR and its hash from step 3. `src/json.ts` and `src/frontend/snapshot.ts` in step 4 also rely on the 7.1 API that step 2 is meant to approve.
*   **Rationale:** Steps 3 and 4 need parts of each other, so neither can meet its done condition alone. If step 2 fails, work stops, and the step 4 code built on that API may be lost.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move `json.ts` and `process.ts` into an earlier step after the TypeScript API test. Then do the runner, then the tool checks and `check-env`. Name the parts that can really run in parallel, such as the container work.

### [codebase-1-6] Functions that can end without returning a value are not handled [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 333-335 as of round 1 (Scope)
*   **Discrepancy Description:** The accepted subset is a list of syntax kinds and the only listed compiler option checks are the compile target and module format (line 444). Neither rejects a `bigint` function with a path that reaches the end without `return`. When `strictNullChecks` is off, TypeScript does not report that path as a type error. The early-return rule only describes assigning the result and jumping to the end label.
*   **Rationale:** JavaScript returns `undefined` on that path, but the Viper result variable is an unconstrained `Int`. A clause that holds for every integer, such as `result >= 0n || result < 0n`, would be proved although it is false for `undefined`. That is a false proof. Spec R-SEM-05 forbids implicit fallthrough, but the plan has no check, reason code or test for it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Require `strict` (or at least `strictNullChecks`) and report `UNSUPPORTED_COMPILER_OPTIONS` otherwise. Also have the subset check or lowering reject any target where the end of the body is reachable. Add a unit test and a corpus case.

### [codebase-1-7] Common input failures have no reason code [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 373-380 as of round 1 (Interfaces: Receipt reason codes)
*   **Discrepancy Description:** The table has no code for a missing or invalid `tsconfig.json`, a path outside the project, or a project file that changes during the run. `src/frontend/snapshot.ts` refuses outside paths, and `snapshot.test.ts` covers both outside paths and a file changed during the run, but no expected status is given for either.
*   **Rationale:** The receipt schema restricts reason codes to this list, and `decision.test.ts` must cover every status and reason. The implementer would have to invent codes or misuse ones such as `INVALID_CONTRACT`. Spec §8 names stale hashes and malformed requests as `INPUT_ERROR`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add codes such as `INVALID_PROJECT`, `PATH_NOT_ALLOWED` and `SOURCE_CHANGED`. Also state the result for a missing or invalid host configuration file.

### [codebase-1-8] The claim that solver give-ups cannot be recognized ignores a Silicon option [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 369-369 as of round 1 (Interfaces: Runner)
*   **Discrepancy Description:** The text says the runner cannot tell a false assertion from one that Z3 gives up on. The supplied `silicon-Config.scala` (lines 178-182) has `--reportReasonUnknown`, described as "For every verification error, include the reason the SMT solver reported unknown." The plan does not mention or rule out this option.
*   **Rationale:** Spec §8 assigns solver unknown to `INCONCLUSIVE`, and line 220 gives that status for "an unknown answer that Silicon reports as such". The plan instead maps every such error to `NOT_PROVED` because of a limit that the cited source may not have. I checked only the option's description, not its output.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Same as design-1-5: tested, recorded and the two rules aligned.
*   ***Proposed Edit:*** Test the option in M0. If its output is reliable, add it to the fixed options and carry the reason in the `errors` field. If not, say that it was tested and why it is not used.

### [codebase-1-9] The corpus layout cannot hold the other-compiler-version case [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 481-489 as of round 1 (Tests: corpus)
*   **Discrepancy Description:** Each case directory contains only `tsconfig.json`, `contracts.json` and `src.ts`. The required "another compiler version" case needs a different `typescript` package that the case project resolves to. Line 401 also adds `node_modules/` to `.gitignore`, so such a package placed in the case directory would not be committed.
*   **Rationale:** With the listed files, every case under the repository resolves to the repository's own TypeScript 7.1.2, so this required case cannot give `UNSUPPORTED_COMPILER_VERSION`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State how the case gets its compiler. For example, the test can create a stub `node_modules/typescript` with another version in a temporary copy, or the repository can include a fixture with an ignore exception. Also add per-case command options, such as the time limit, to the manifest fields.

### [structural-1-1] No Risks & Mitigations section [`structural`] - Severity: Major
*   **Affected Scope:** Lines 236-249 as of round 1 (Between Technical Plan (Milestones) and Alternatives Considered)
*   **Discrepancy Description:** The document has no section for risks, limits and mitigations. The material is scattered: false proofs from a wrong translator (line 32), new-API uncertainty (line 60), tool compatibility (line 62), quadratic alias cost (line 188), hostile code faking a replay result (line 232), missing container (line 234), and Silicon not separating false assertions from solver give-ups (line 369). The word 'risk' appears only once, at line 32.
*   **Rationale:** The Target Standard lists 'Risks & Mitigations' as a required area and says the specification 'must explicitly call out its own constraints', including failure modes, security implications, scalability limits and how each is mitigated. A reader cannot confirm coverage without assembling the list from seven places.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add an H2 'Risks & Mitigations' before 'Alternatives Considered', with a short table (risk, effect, mitigation, remaining limit) built from the points already in the text. Cover false proofs, security of replay, scalability of aliasing and solver time, and dependency on the new TypeScript API and unreleased Silicon. Refer to the existing sections instead of repeating them.

### [design-1-4] No status is defined for a contract clause that is itself undefined [`design`] - Severity: Nit
*   **Affected Scope:** Lines 445-451 as of round 1 (Tool source: contracts.ts, obligations.ts, evaluate.ts; also lines 373-380)
*   **Discrepancy Description:** Contract clauses can contain division, for example `ensures: ["10n / x > 0n"]` with no precondition on x. The plan does not say what happens when Silicon rejects the clause as not well defined, or when evaluate.ts divides by zero while checking a witness or a replayed result. No reason code covers it, and the corpus has no such case.
*   **Rationale:** R-CON-02 requires contract evaluation to be well defined, and §11 lists an undefined contract expression as a compulsory adversarial case. Without a rule, replay could report RUNTIME_ERROR or POSTCONDITION_VIOLATED for a correct function whose contract is faulty, which conflicts with Goal 4.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that a clause that cannot be evaluated never gives VIOLATION. Choose a status and reason code for it, make division inside clauses its own obligation kind, and add one corpus case for `requires` and one for `ensures`.

### [design-1-5] 'The runner cannot tell these apart' ignores a Silicon option [`design`] - Severity: Nit
*   **Affected Scope:** Lines 369-369 as of round 1 (Interfaces: Runner; also line 220)
*   **Discrepancy Description:** The text states as fact that the runner cannot distinguish a false assertion from one that Z3 gave up on. The pinned Silicon's Config.scala (lines 178-182) has `--reportReasonUnknown`, described as 'For every verification error, include the reason the SMT solver reported unknown'. The design does not mention it or report trying it. Line 220 meanwhile promises INCONCLUSIVE for 'an unknown answer that Silicon reports as such', while line 369 allows INCONCLUSIVE from the runner only for the overall time limit.
*   **Rationale:** §8 of the spec classifies solver unknowns as INCONCLUSIVE, and the choice changes the exit code from 2 to 1. The departure rests on an assertion that the supplied source calls into question. It does not risk a false proof, so the impact is limited.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Tested: --reportReasonUnknown also prints a reason for plainly false assertions, so it does not separate the cases. The document now records that and the conflicting rule was removed.
*   ***Proposed Edit:*** Try `--reportReasonUnknown` in the M0 runner tests. If it separates the cases, use it. If not, record that result, and align lines 220 and 369.

### [design-1-6] No section collects the risks and their mitigations [`design`] - Severity: Nit
*   **Affected Scope:** Lines 58-63 as of round 1 (Open Questions (no Risks & Mitigations section exists))
*   **Discrepancy Description:** The target standard lists Risks & Mitigations as a required area. The design covers risks in several places (the translator at line 32, the API at line 60, permission cost at line 188, replay at line 232), but no section brings them together. Trust in Silicon, Z3 and the runner is not named as a risk or a limit of the PROVED claim, although §1.1 of the spec lists them in the trusted computing base.
*   **Rationale:** A fresh reader cannot confirm that every major risk has a mitigation without rebuilding the list from the whole document.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a short table of risk, effect and mitigation that links to the existing text. Include the trusted computing base, a 7.1 API change, solver timeouts, nonlinear bigint arithmetic and hostile project code.

### [design-1-7] Step 3 depends on files that are built in step 4 [`design`] - Severity: Nit
*   **Affected Scope:** Lines 504-514 as of round 1 (Order of work)
*   **Discrepancy Description:** Line 514 says steps 2, 3 and 4 do not depend on each other. Step 3 is done when `runner.test.ts` passes. `src/backend/runner.ts` calls the JAR and validates its result, which needs the process launcher in `src/process.ts` and the JSON reader in `src/json.ts`. Step 4 creates both.
*   **Rationale:** Someone who runs the steps in parallel would be blocked in step 3 or would write the process and JSON code twice.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move the JSON and process work ahead of step 3, or say that step 3 needs those two files from step 4 and that only the remaining parts are parallel.

### [readiness-1-13] Expected result for a parameter named `result` is not stated [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 473-473 as of round 1 (Tests: contracts.test.ts)
*   **Discrepancy Description:** The test covers 'a parameter named `result`' but gives no expected outcome. The spec (§4.2) allows either rejection or renaming, and line 139 describes only the renaming of names that Viper reserves.
*   **Rationale:** A contract clause that uses `result` would be ambiguous between the parameter and the return value, so the implementer must pick a behavior.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the behavior, for example reject with `INPUT_ERROR`/`INVALID_CONTRACT`, and do the same for a parameter named `old`.

### [readiness-1-14] Output when no receipt can be written is not described [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 376-388 as of round 1 (Interfaces: Receipt, Commands)
*   **Discrepancy Description:** `OUTPUT_EXISTS` and `EVIDENCE_WRITE_FAILED` are receipt reason codes, but in both cases the receipt cannot be placed in `--out`. The plan does not say what `verify` and `reproduce` print or where these codes appear. The exit code for invalid command-line arguments is also missing.
*   **Rationale:** Scripts that call the tool need a defined way to read these results.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that the result is printed as JSON to standard output or standard error in these cases, and give the exit code for invalid arguments.

### [codebase-1-10] The license is described as both open and decided [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 63-63 as of round 1 (Open Questions)
*   **Discrepancy Description:** Line 63 lists the license as an open owner decision. Line 205 states that the rest of the repository uses the MIT license, and the repository already has an MIT `LICENSE` file.
*   **Rationale:** A reader cannot tell whether MIT is settled.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Limit the open question to what is undecided, such as the notices for adapted Gobra code, and mention the existing MIT license.

### [codebase-1-11] Use of module-level constants is not decided [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 333-335 as of round 1 (Scope)
*   **Discrepancy Description:** The scope accepts `const` with an initial value but does not say whether a target may read a `const` declared outside the function. Spec R-SRC-04 rejects outside names unless they are qualified immutable constants, and the plan does not define which constants qualify.
*   **Rationale:** An identifier is an allowed syntax kind, so a check based only on syntax kinds would not settle this.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that M1 accepts only parameters and local variables, or define the allowed module constants and how they are lowered. Add one test in `subset.test.ts`.

### [structural-1-2] Alternatives G and H give no rejection rationale [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 289-299 as of round 1 (Alternatives G and H)
*   **Discrepancy Description:** Both 'Reason for Rejection' entries end with 'No reason was given.' The trade-offs are present in the Cons bullets, but the rejection entry does not connect to them.
*   **Rationale:** The Target Standard's Alternatives Rule says rejection rationales must state concrete technical or scope trade-offs. Lines 251 and the entries are honest about the missing author reason, so this is a gap in the entry rather than missing analysis.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Keep the statement that the author gave no reason, and add the design's own trade-off separately, for example 'The trade-off that supports this choice is the Linux-only limit listed under Cons.' Do not attribute it to the author.

### [structural-1-3] Work steps 2, 3 and 4 are called independent, but their completion conditions overlap [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 505-514 as of round 1 (Order of work)
*   **Discrepancy Description:** Line 514 says steps 2, 3 and 4 do not depend on each other. Step 4 is done only when 'the M0 tests pass' and check-env reports the pinned tools. The M0 tests include typescript-api.test.ts (step 2) and runner.test.ts (step 3), and check-env verifies the runner JAR built in step 3.
*   **Rationale:** As written, step 4 cannot be completed before steps 2 and 3, which contradicts the statement about parallel work.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the specific test files in step 4's completion condition (json, process, toolchain, snapshot, bundle, container), and move the check-env check to the end of M0 in step 5. Alternatively, say that the work can start in parallel but step 4 finishes last.

### [structural-1-4] Replacement table misstates R-HEAP-01 [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 109-109 as of round 1 (Decisions, replacement table)
*   **Discrepancy Description:** The 'Spec text' column describes R-HEAP-01 as 'separate proofs for each alias case'. The spec (SPEC-DRAFT.md line 222) allows 'guarded permissions or exhaustively verified alias partitions with a configured cap'.
*   **Rationale:** The column is meant to show the text being replaced. Here the design selects one of two options that R-HEAP-01 already allows. Only the M3 row's 'alias partition exhaustiveness' condition is really replaced.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Reword the row to say that R-HEAP-01 allows guarded permissions or alias partitions and that the design selects guarded (conditional) permissions, replacing the partition condition in the M3 row.

### [structural-1-5] Milestone labels are missing from some Create entries [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 392-403 as of round 1 (Target Files to Create/Modify, Repository setup)
*   **Discrepancy Description:** The schema, source, test and new-document tables label entries 'Create (M0)' or 'Create (M1)', and the runner section puts M0 in its heading. The Repository setup table uses plain 'Create' and its heading gives no milestone.
*   **Rationale:** The file tables use three conventions for the same information, so a reader has to infer the milestone of the setup files from step 1 of the work order.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change the heading to 'Repository setup (M0)', matching 'JVM runner (M0)'.

## Round 2

Status: resolved

Reviewers: design (completed, 9 findings), readiness (completed, 14 findings), codebase (completed, 6 findings), structural (completed, 5 findings)

### [design-2-1] Status table row 1 shadows the timeout row [`design`] - Severity: Major
*   **Affected Scope:** Lines 211-217 as of round 2 (Technical Plan / How a status is chosen)
*   **Discrepancy Description:** The first matching row decides. Row 1 gives TOOL_ERROR when a tool 'gave no valid result' or 'did not check every expected method'. A proof that times out has normally not finished checking its method, and a runner killed at its limit leaves no result file. Row 1 therefore matches before row 5 ('The proof ran out of time' -> INCONCLUSIVE). Line 452 exempts only a missing or invalid result file when Viper-TS stopped the runner. It does not exempt an incomplete checked-method list when Silicon itself reports `outcome: timeout`.
*   **Rationale:** Read literally, the table contradicts the Limits table (lines 387-388, INCONCLUSIVE / TIMEOUT), rule 7 at line 185, and the required M1 corpus case 'a proof that passes its time limit' (line 604). `src/decision.ts` is specified as a direct implementation of this table, with a unit test for every row. Exit code 3 instead of 2 would tell users that their tools are broken.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Exclude timeouts from row 1, for example 'except when the runner reported a timeout or was stopped at its time limit', or put the timeout condition ahead of the completeness check. State whether the same rule applies to the precondition program, and add a decision test with `outcome: timeout` and an empty `checkedMembers`.

### [design-2-2] Internal Silicon exceptions are not separated from rejected proofs [`design`] - Severity: Major
*   **Affected Scope:** Lines 197-203 as of round 2 (Technical Plan / JVM runner)
*   **Discrepancy Description:** The design names only one failure result that must become TOOL_ERROR: a failure with an empty error list (line 203, repeated at line 519). In the pinned Silicon source, `Silicon.verify` catches exceptions thrown during verification and returns the converted failure, with the comment 'Return exceptions as regular verification failures'. It also returns consistency errors as `SilFailure(consistencyErrors)`. Both are failures with a non-empty error list that are not verification errors. The design gives no rule for classifying them.
*   **Rationale:** An implementer who follows the text would map an internal Silicon crash to `verification_failure`, and then to NOT_PROVED with exit code 1. That breaks row 1 of the status table and the M0 condition that the runner tells failure and crash apart (line 244). Gobra's `convertVerificationResult` partitions errors by `VerificationError` for this reason, and the design does not mention keeping that part.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Specify that `verification_failure` is returned only when every error is a Silver `VerificationError`, that `TimeoutOccurred` maps to `timeout`, and that any other error type maps to `internal_error` or `input_error`. Add a runner test for a non-empty failure that contains a non-verification error.

### [design-2-3] Runner JAR is pinned by hash, but no distribution or reproducible build is described [`design`] - Severity: Major
*   **Affected Scope:** Lines 442-442 as of round 2 (Detailed Implementation Plan / Interfaces (Host configuration))
*   **Discrepancy Description:** The runner JAR must match the hash in `toolchain.lock.json` (also line 504). The only described source of the JAR is a local `sbt assembly` from the Silicon submodule (lines 514 and 634). The plan does not say who publishes the JAR, or how a locally built or CI-built JAR gets the same bytes as the pinned one.
*   **Rationale:** Silicon embeds build information, including git revision and git branch (`BuildInfo.gitRevision` and `BuildInfo.gitBranch` in Silicon.scala), so the JAR content can depend on the checkout state as well as the source commit. If the bytes differ, `check-env` reports a wrong hash and exits with 3, and `verify` cannot run. This affects every new user, the CI job, and the reviewer in CUJ 4, who needs the same tool versions.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Choose one approach and state it: publish one JAR as a release artifact with its hash, or make the build reproducible and add an M0 test that two clean builds give the same hash. Describe how the lock file is updated when the runner source changes.

### [design-2-4] Rejection reasons do not meet the Alternatives Rule [`design`] - Severity: Major
*   **Affected Scope:** Lines 267-315 as of round 2 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H are recorded as 'Rejected by author'. No issue, discussion or PR is linked. For G and H the entry says 'No reason was given', and A says 'No further reason was given'.
*   **Rationale:** The target standard requires rejection rationales to state concrete technical or scope trade-offs, and forbids attributing a rejection to a maintainer without linking their issue, discussion or PR. A fresh reader cannot check these attributions. In G and H the trade-off is offered as support after the fact, not as the reason.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Entries A, G and H now state the technical trade-off, and G addresses the Linux-only scope. The author attribution stays; see structural-2-1.
*   ***Proposed Edit:*** State the technical trade-off as the reason in each entry. For G, use the Linux-only limit and the hosts that block unprivileged user namespaces. For H, use the gaps in the caller's setup that Viper-TS cannot detect. Remove the author attribution or link a recorded decision. For G, also address that M0 and M1 support Linux x64 only (line 367), which weakens the portability argument.

### [readiness-2-1] Contract expression grammar and type checking are not specified [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 555-555 as of round 2 (Tool source: src/frontend/contracts.ts)
*   **Discrepancy Description:** The row says each clause is parsed as one expression, limits which names it may use and requires a boolean clause. It does not list the operators and literals allowed in a clause (for example the conditional operator, `/`, `%`), and does not say how operand types are checked. Clauses are not part of the project program, so the project type check does not cover them. It also does not say whether a disallowed operator in a clause gives `INVALID_CONTRACT` or `UNSUPPORTED_SYNTAX`.
*   **Rationale:** The implementer must choose between a synthetic in-memory file checked by the compiler and a hand-written type rule, and must choose the grammar. Spec §4.2 only says 'necessary arithmetic', so it does not settle this. A mistake here affects what is being proved.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the allowed clause syntax (for example, exactly the M1 expression list plus `result` and `old`), the type-checking method, and the reason code for each kind of failure.

### [readiness-2-2] Accepted types are not defined for literal types and aliases [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 355-357 as of round 2 (Scope / Lowering)
*   **Discrepancy Description:** The plan accepts `boolean` and `bigint` parameters and results, and says every lowered expression has one of those types. It does not say how to treat literal types such as `0n` or `true`, unions such as `1n | 2n`, or aliases such as `type N = bigint`. In TypeScript, `const c = 0n` has the literal type `0n`, so local variables reach this question even in ordinary code.
*   **Rationale:** Rejecting every literal type would reject supported code. Widening a literal-typed parameter to `bigint` would let witness search and replay use inputs outside the declared type, which could produce a wrong `VIOLATION`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the type rule separately for declared parameter and result types and for inferred local and expression types, with the reason code for rejection. Add an accepted and a rejected case to `subset.test.ts`.

### [readiness-2-3] Replay eligibility for module-level code has no concrete rule [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 564-564 as of round 2 (Tool source: src/evidence/replay.ts)
*   **Discrepancy Description:** Replay is skipped unless 'all code that runs at module load is in the supported subset'. The M1 subset is described for function bodies. The plan does not list which top-level statements are eligible, such as imports, module constants, exported classes or re-exports, or say how imported modules are followed.
*   **Rationale:** This check is the safeguard at line 236 against project code faking a replay result. The implementer would have to design a security rule. `replay.test.ts` requires a 'module that is not eligible for replay', but the plan does not define one.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the allowed top-level statement kinds for M1 and state the rule for imports, including type-only and side-effect imports. The simplest option is to allow only function declarations and type-only declarations and imports, and mark replay `unavailable` for anything else.

### [readiness-2-4] Snapshot contents and the SOURCE_CHANGED trigger are undefined [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 552-552 as of round 2 (Tool source: src/frontend/snapshot.ts)
*   **Discrepancy Description:** The row says 'reads each project file once', but does not say how the file set is found. The bundle section (line 483) describes 'every project and dependency file that the compiler read', which is known only after the compiler resolves modules. The snapshot is described as completed before the frontend runs. The plan also has a `SOURCE_CHANGED` code and a test for 'a file changed during the run', but does not say when files are compared again if each is read only once.
*   **Rationale:** Reading everything first could include all of `node_modules` and exceed the 64 MiB limit. Reading on demand gives a different design, with the filesystem callbacks recording files. The implementer must choose, and the expected result of the change test is not stated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Choose one approach, for example lazy reads through the API filesystem callbacks, cached on first read and frozen after project load. State the exact point at which files are hashed again and `SOURCE_CHANGED` is returned.

### [readiness-2-5] Stopping the container client may leave the container running [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 545-550 as of round 2 (Tool source: src/process.ts and src/evidence/container.ts)
*   **Discrepancy Description:** The 30-second replay limit (line 394) relies on `process.ts`, which stops the process group of the program it started. With Docker, the container is run by the daemon and is not in that process group. The plan gives no container name, stop command or cleanup step.
*   **Rationale:** If the Docker client is killed, project code can keep running after the limit. The implementer must design the cleanup, and `container.test.ts` has no case for it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Specify a unique container name, automatic removal, and an explicit `kill` or `rm -f` by name after a timeout or output overflow. Add a test that no container remains after a timeout, for each supported runtime.

### [readiness-2-6] No process for producing and matching the runner JAR hash [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 504-504 as of round 2 (Repository setup: toolchain.lock.json)
*   **Discrepancy Description:** The lock file pins a hash for the runner JAR, and line 440 requires the JAR to match it. The JAR is built locally and in CI by `sbt assembly`. The plan does not say who builds the reference JAR, when its hash is written, or how a separate build gets the same bytes. Silicon's version text uses `BuildInfo.gitRevision` and `BuildInfo.gitBranch`, so the checkout state can change the contents. The plan also does not say what is hashed or compared for Java and Node.
*   **Rationale:** A fresh build with different bytes makes `check-env` return 3 and every `verify` run end in `TOOL_HASH_MISMATCH`, including in CI.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Either define a reproducible build and check it in CI, or publish one JAR and have users and CI download it before the run. State the lock file fields for each tool, and exactly which check applies to Java and Node.

### [readiness-2-7] Several receipt fields have no defined content [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 460-465 as of round 2 (Interfaces: Receipt)
*   **Discrepancy Description:** The receipt refers to §8 for `claim`, `backend`, `inputs`, `toolchain` and other parts, but defines values only for `claim.kind`, `claim.profile`, `nonVacuity.method` and `replay.status`. §8 lists only names for `requestId`, `claim.features`, `claim.inputDomain`, `claim.assumptions`, `nonVacuity.status`, `backend.decision`, `replay.concreteOutcome` and `replay.executionIdentity`. The bundle's `toolchain.json` (line 482) has no described format or schema either.
*   **Rationale:** `receipt.schema.json` is an M0 deliverable that rejects unknown fields, so its author must invent types and allowed values. CUJ 1 depends on the receipt listing the input assumptions, but no assumption text or identifiers are given.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a field table or a complete example receipt for `abs`, including the exact M1 assumptions, and say which §8 fields are omitted or renamed. State whether `toolchain.json` is a copy of the lock file.

### [readiness-2-8] Many conditions are not mapped to a reason code [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 469-476 as of round 2 (Interfaces: Status and reason codes)
*   **Discrepancy Description:** The table lists the codes for each status but often not when to use them. The 'Names must be local' and 'Type errors must be visible' checks (lines 360 and 361) name no code for a module constant or `@ts-ignore`. The status table does not say which `TOOL_ERROR` cases give `RUNNER_FAILED` and which give `RESULT_INCONSISTENT`, for example for a malformed Viper program, a missing method or row 8.
*   **Rationale:** The corpus compares the exact status and reason, and its expected results are written before the first run. The implementer would have to choose these codes.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one trigger condition for each reason code, and a code for each row of the status table and each check under 'Scope'.

### [readiness-2-9] Order of the 1,000 candidate inputs is not specified [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 563-563 as of round 2 (Tool source: src/evidence/witness.ts)
*   **Discrepancy Description:** The row gives the values to try and a limit of 1,000 combinations, but no order. The fixed values alone give 13 `bigint` candidates, so three `bigint` parameters already have 2,197 combinations.
*   **Rationale:** Above the limit, the order decides which inputs are tried. That can change a result between `PROVED` and `INCONCLUSIVE`, or between `VIOLATION` and `NOT_PROVED`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the value order, duplicate removal and combination order. Consider placing contract and source literals before the large fixed values.

### [readiness-2-10] Corpus cases and fixtures are not fully listed [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 594-604 as of round 2 (Tests: M1 corpus)
*   **Discrepancy Description:** The 'False contracts' group needs at least 10 cases, but only six are named. The file entry `corpus/cases/<id>/` refers to 'each case listed below', but no case IDs or paths are given. `tests/backend/fixtures/*.vpr` (line 580) also uses a glob for hand-written files. The cases for a precondition that Z3 cannot decide and a proof that passes its limit have no example program.
*   **Rationale:** The standard asks for exact file paths and allows globs only for generated output with unknown names. The implementer must also invent four false contracts, which are the main evidence for the 'no false proofs' goal.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List every case ID with its function, contract and expected status and reason, and name each fixture file. Give the exact programs for the undecided and timeout cases.

### [readiness-2-11] Witness, project and command-line behavior lack direct tests [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 582-593 as of round 2 (Tests)
*   **Discrepancy Description:** No test file is planned for `witness.ts`, `project.ts` or `cli.ts`. The planned tests do not describe source runs for user witnesses that fail the preconditions, the 1,000-combination limit, a missing target, a compile target below ES2020, a non-ES module format, an existing `--out` directory, or an out-of-range `--timeout-ms`. `decision.test.ts` covers the reason codes only as inputs to a pure function.
*   **Rationale:** Witness selection is what stops a vacuous contract from being reported as proved. The other cases are defined input errors that could be missed without failing any step in the order of work.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `witness.test.ts`, `project.test.ts` and `cli.test.ts` with these cases, and name them in the completion conditions of steps 8 and 10.

### [codebase-2-1] A timeout matches the TOOL_ERROR row before the INCONCLUSIVE row [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 209-220 as of round 2 (How a status is chosen)
*   **Discrepancy Description:** The table says the first matching row decides. Row 1 gives TOOL_ERROR when a tool 'gave no valid result' or 'did not check every expected method'. Row 5 gives INCONCLUSIVE when the proof ran out of time. A Silicon timeout normally leaves the target method unchecked, and a runner stopped at its time limit leaves no valid result, so row 1 matches first in both cases. This contradicts the Limits table (lines 387-388), which requires INCONCLUSIVE / TIMEOUT, and line 452, which exempts a runner stopped at its limit.
*   **Rationale:** The pinned Silicon.scala returns only a TimeoutOccurred failure when its deadline passes, and the trial output r-fermat1.co shows that single error ('Timeout occurred after 1 second(s)'). src/decision.ts is specified as a direct application of this table, so a literal implementation returns TOOL_ERROR and exit code 3 instead of INCONCLUSIVE and exit code 2. The required corpus case 'a proof that passes its time limit' would then fail, or the implementer must choose which statement wins.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Exclude timeouts from row 1 explicitly: outcome `timeout`, or a runner stopped by Viper-TS at its limit, is not a missing result or a missing method. Also state which reason code applies when only the precondition program times out: TIMEOUT (line 387) or PRECONDITION_INHABITATION_UNKNOWN (lines 396 and 563).

### [codebase-2-2] The 'extra value' rule discards every normal Silicon counterexample [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 562-562 as of round 2 (Tool source: src/evidence/model.ts)
*   **Discrepancy Description:** The row says that a missing, extra or unreadable value discards the whole counterexample. Silicon's `variables` format lists every Viper variable, as line 374 states, so it also contains `r_result`, local variables and the copies of assigned parameters. Read literally, those are extra values and every counterexample is discarded.
*   **Rationale:** In ce-variables.co each counterexample contains the result variable, and the one for v_odd also contains the local: `v_x -> 123456788`, `v_b -> true`, `v_res -> 123456789`, `v_t -> 123456789`. The module's test (line 587) also asks for an 'extra variables' case, so the wrong reading would be fixed in a test. Replay would lose Silicon's failing inputs and could report NOT_PROVED where a VIOLATION was available.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the rule against the emitted program: require exactly one readable value of the right type for each entry parameter, ignore the known result, local and copy variables, and discard the counterexample only for a name that is not declared in the generated method.

### [codebase-2-3] Several specified rejections have no assigned reason code [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 469-476 as of round 2 (Interfaces: status and reason codes)
*   **Discrepancy Description:** The table lists the allowed codes but does not say when most of them apply. Only a few rejections are tied to a code elsewhere, for example MISSING_RETURN and a parameter named `result`. Not assigned: use of a module constant or global (line 360); a target file containing `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` (line 361); a project with no `typescript` package (tested at line 582); an unsupported operator or call inside a contract clause (INVALID_CONTRACT or UNSUPPORTED_SYNTAX); and a tool path inside the project (INVALID_HOST_CONFIG or PATH_NOT_ALLOWED).
*   **Rationale:** The corpus manifest must record the expected status and reason for each case before the first run (line 594), and corpus.test.ts compares both (line 593). The 'type error hidden by `@ts-ignore`' case is mandatory (line 603). The implementer would have to choose these public codes, which the Zero-Decision Rule does not allow.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one line per reason code that gives its trigger, and cover each rejection listed above.

### [codebase-2-4] The list of spec replacements omits the receipt change [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 103-111 as of round 2 (Decisions)
*   **Discrepancy Description:** The replacement table does not include the change to the receipt. Spec §8 defines a receipt with one top-level `target`, `claim`, `obligations`, `backend`, `nonVacuity` and `replay`. The design moves these into a `targets` array with a status and reason for each target (lines 460-463), adds `options`, and renames `silverSpan` to `viperSpan` (line 458).
*   **Rationale:** Line 6 says the spec applies to everything the README does not decide, and the README does not define receipt fields. The spec shape therefore still formally applies and conflicts with the design. Line 611 tells the implementer to apply only the replacements listed under 'Decisions' and expects the two documents to agree afterwards. They would not.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a row for spec §8 that names the per-target receipt structure, the added `options` field and the `viperSpan` name. Check the other interface sections for further differences and list them in the same table.

### [codebase-2-5] The lowering table leaves parts of the generated program undefined [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 406-432 as of round 2 (Lowering and Viper output)
*   **Discrepancy Description:** Three outputs are not specified. (1) There is no row for `bigint` or `boolean` literals, although hexadecimal, octal, binary and separated `bigint` literals are not excluded and need a defined Viper form. (2) The extra local for an assigned parameter has no naming rule: `<n>` counts source variables, but the copy is not one. (3) The plan does not say when the functions from `semantics/bigint.vpr` are written into a program: always, or only when used, and before or after the method.
*   **Rationale:** The output must be byte-stable and `reproduce` compares programs, so these choices are visible. The trial file sample.vpr made its own choices: it names the copy `v3_a` after the local `v2_q`, and puts `js_bigint_div` before the methods. The `abs` listing in the design contains no helper functions, which suggests 'only when used', but no text says so. Included functions also affect the expected list that is compared with `checkedMembers`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a literal row (for example, decimal digits without separators or the `n` suffix, and `true`/`false`), a naming rule for parameter copies, and a rule for which helper functions are emitted and where.

### [structural-2-1] Rejections are attributed to the author without a linked record [`structural`] - Severity: Major
*   **Affected Scope:** Lines 267-315 as of round 2 (Alternatives Considered (intro and Alternatives A to H))
*   **Discrepancy Description:** All eight entries A to H use the form 'Rejected by author: ...' or 'Rejected by author in favor of a container' (lines 273, 279, 285, 291, 297, 303, 309, 315). None links an issue, discussion or PR. The intro on line 267 gives only a drafting date.
*   **Rationale:** The Alternatives Rule in the Target Standard says a rejection rationale must not attribute a rejection to a maintainer without linking their issue, discussion, or PR. This assumes the author is the project's maintainer, which the document does not state separately. A fresh reader cannot check the attributions.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** The feature-spec standard forbids attributing a rejection to a maintainer without a link. These entries name the document's author, who is given in the header, and the introduction to the section gives the date. The missing technical reasons were fixed under structural-2-2 and design-2-4.
*   ***Proposed Edit:*** None

### [structural-2-2] Alternative A gives no concrete trade-off as its rejection reason [`structural`] - Severity: Major
*   **Affected Scope:** Lines 273-273 as of round 2 (Alternative A: TypeScript Compiler API with a TypeScript 6 fallback)
*   **Discrepancy Description:** The 'Reason for Rejection' says only that the README is the baseline and excludes a TypeScript 6 fallback, then 'No further reason was given.' Unlike Alternatives G and H, it does not name a trade-off that supports the choice.
*   **Rationale:** The Target Standard requires rejection rationales to state concrete technical or scope trade-offs. An appeal to another document is not one. The usable reasons are already in the Cons on line 272: two parsers can read the same code differently, and TypeScript 6 cannot parse later syntax.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the trade-off from line 272 in the Reason for Rejection.

### [structural-2-3] The table of spec replacements omits the changed receipt structure [`structural`] - Severity: Major
*   **Affected Scope:** Lines 103-111 as of round 2 (Technical Plan (Architecture) > Decisions)
*   **Discrepancy Description:** The replacement table does not list the receipt changes made on lines 458 to 463. Spec section 8 defines a receipt with a single top-level `target`, `claim`, `obligations`, `backend`, `nonVacuity` and `replay`, and an obligation field named `silverSpan`. The design moves those parts into a per-target `targets` list and names the obligation field `viperSpan`.
*   **Rationale:** Line 6 says the spec applies to everything the README does not decide, and the README does not decide this structure. By the document's own precedence rule the spec's receipt would therefore apply. Line 611 also limits the SPEC-DRAFT.md edit to the replacements listed under 'Decisions', so the two documents would still disagree after that edit.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a row for spec section 8 that covers the `targets` list and the `viperSpan` field, or use the spec's structure and name.

### [design-2-5] `strict: true` does not guarantee strict null checks [`design`] - Severity: Nit
*   **Affected Scope:** Lines 361-361 as of round 2 (Detailed Implementation Plan / Scope)
*   **Discrepancy Description:** The check requires only that the project uses `strict: true` (also line 554). TypeScript lets a project set `strict: true` and still turn off a member option, for example `strictNullChecks: false`.
*   **Rationale:** With `strictNullChecks` off, `null` and `undefined` are assignable to a `bigint` parameter type, so call sites that break the recorded input assumption produce no type error. That defeats the stated purpose, 'Type errors must be visible'. The M1 syntax list limits the effect inside the target function.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Check the effective compiler options and reject a project in which any strict-family option is explicitly disabled, with `UNSUPPORTED_COMPILER_OPTIONS`. Add this as a test case next to '`strict` turned off'.

### [design-2-6] Counterexample rule can be read as discarding every counterexample [`design`] - Severity: Nit
*   **Affected Scope:** Lines 562-562 as of round 2 (Target Files / Tool source (`src/evidence/model.ts`))
*   **Discrepancy Description:** The file reads parameter values, and 'a missing, extra or unreadable value discards the whole counterexample'. Silicon's `variables` format lists every Viper variable, not only the parameters. In the trial output `ce-variables.co`, the entries include the result variable `v_res` and the local variable `v_t`.
*   **Rationale:** If 'extra' means any variable that is not a parameter, every counterexample is discarded, and the `123456789n` replay case (lines 590 and 602) would then depend only on the literal-based candidates.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define 'extra' as a name that is not a parameter, local variable or result of the generated method. Say that known non-parameter entries are ignored.

### [design-2-7] Java and Node are pinned, but no check for them is specified [`design`] - Severity: Nit
*   **Affected Scope:** Lines 442-442 as of round 2 (Detailed Implementation Plan / Interfaces (Host configuration))
*   **Discrepancy Description:** `toolchain.lock.json` holds versions and hashes for Java and Node (line 504), but the host configuration section says only that the JAR and Z3 must match the lock file. It does not say what happens when `javaPath` points to another Java build, or when the tool runs on another Node version.
*   **Rationale:** The receipt and `reproduce` depend on matching tool versions (lines 89 and 492). Without a rule, one implementation may reject a different Java patch release and another may accept it silently.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the check for each lock entry: exact hash, exact version or major version. State the reason code used on a mismatch.

### [design-2-8] No bound or schedule for the whole run [`design`] - Severity: Nit
*   **Affected Scope:** Lines 383-396 as of round 2 (Detailed Implementation Plan / Limits)
*   **Discrepancy Description:** The time limit applies to each Silicon run, and one request may have 100 targets, each with a main proof and possibly a precondition program. The document sets no limit for the whole run and does not say whether targets run one after another or in parallel.
*   **Rationale:** At the default 60 seconds, 100 targets with two runs each can take more than three hours if run in sequence. If they run in parallel, each runner may use a 4 GiB heap. The standard asks for scalability limits to be stated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that targets run in sequence in M1, or give a parallelism limit. Note the worst-case run time, and say that the caller is responsible for an overall deadline if that is the intent.

### [design-2-9] Receipt checks have no test or completion condition in M0 [`design`] - Severity: Nit
*   **Affected Scope:** Lines 548-548 as of round 2 (Target Files / Tool source and Order of work)
*   **Discrepancy Description:** The receipt format is an M0 deliverable (line 244), and `src/evidence/receipt.ts` holds the checks across fields. No listed test file covers it, and none of the M0 steps (lines 618-624) names the receipt.
*   **Rationale:** These checks and the receipt schema are meant to stop a `PROVED` receipt that lacks evidence (line 527). `decision.test.ts` tests how a status is chosen, not whether an inconsistent receipt is refused.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `tests/unit/receipt.test.ts` with at least one `PROVED` receipt that is refused for each missing piece of required evidence, and add it to step 5.

### [readiness-2-12] reproduce has no defined output or work directory [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 492-492 as of round 2 (Interfaces: Commands)
*   **Discrepancy Description:** The plan gives exit codes 0 and 3 for `reproduce`, but not what it prints, where it writes the regenerated files, or how it reports which item differs.
*   **Rationale:** CUJ 4 says the tool 'reports whether the decisions match', so the implementer must invent that report.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define a small JSON result, for example `match` and a list of differences, and state that the rerun uses a temporary directory that is then deleted.

### [readiness-2-13] No reason value is defined for PROVED [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 469-476 as of round 2 (Interfaces: Status and reason codes)
*   **Discrepancy Description:** The receipt has a `reasonCode` for each target and for the run, and the corpus manifest expects a status and reason for each target. The reason table has no row for `PROVED`.
*   **Rationale:** The receipt schema, the manifest schema and the comparison in the corpus test need the same choice: a code, `null` or an absent field.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State one rule, for example that `reasonCode` is `null` exactly when the status is `PROVED`.

### [readiness-2-14] tsconfig.json does not state the settings the build depends on [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 503-503 as of round 2 (Repository setup: tsconfig.json)
*   **Discrepancy Description:** The same source must run directly in Node 24 as `.ts` and also be built to `dist/` by `tsc` (line 370). The row only says 'strict settings'. It does not mention `.ts` import paths and their rewriting to `.js`, or a check that only erasable syntax is used.
*   **Rationale:** Node needs `.ts` in relative imports when it runs the source, while the built files need `.js`. Without the matching compiler settings, one of the two will fail.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the required options, such as `rewriteRelativeImportExtensions`, `erasableSyntaxOnly`, `rootDir`, `outDir` and the module setting.

### [codebase-2-6] receipt.ts and witness.ts have no direct tests, and receipt.ts has no build step [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 571-628 as of round 2 (Tests and Order of work)
*   **Discrepancy Description:** `src/evidence/receipt.ts` (line 548) contains checks across fields, but no test file covers them and no step under 'Order of work' names the receipt module. `src/evidence/witness.ts` (line 563) defines a candidate order, a limit of 1,000 combinations and a fallback to Silicon's counterexample, but no listed test covers the order or the limit.
*   **Rationale:** The standard asks for specific tests of happy paths and edge cases. The receipt checks are part of what prevents an incomplete PROVED receipt. The witness limit is recorded in the receipt, so an error there would be visible to users. The replay and corpus tests exercise these modules only indirectly.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `tests/unit/receipt.test.ts` (for example, PROVED with a missing or unknown obligation is refused) and `tests/unit/witness.test.ts` (candidate order, the limit and the fallback), and name both in the matching steps.

### [structural-2-4] The schemaVersion rule conflicts with formats defined below it [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 438-458 as of round 2 (Detailed Implementation Plan > Interfaces)
*   **Discrepancy Description:** Line 438 says all formats have a `schemaVersion` of `1`. Line 458 defines `obligations.json` as a list, which has no top-level object to hold that field. Line 454 defines each harness output line as `index` plus either `returned` or `threw`, with no `schemaVersion`.
*   **Rationale:** The schemas also reject unknown fields, so a schema author must guess whether these two formats carry the version field and where.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Wrap the obligations list in an object with `schemaVersion`, and state whether harness output lines carry the field or are exempt.

### [structural-2-5] Some JSON outputs have no defined format or schema [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 482-491 as of round 2 (Detailed Implementation Plan > Interfaces (Bundle, Commands))
*   **Discrepancy Description:** Line 438 says each JSON format below it has a schema. The bundle file `toolchain.json` (line 482) is mentioned nowhere else, and `schemas/toolchain.schema.json` is described on line 529 as the format of `toolchain.lock.json`. The `check-env --json` report (line 490) and the object printed by `verify` (line 491) also have no matching entry in the schema table on lines 526 to 535.
*   **Rationale:** The statement on line 438 does not match the schema table, and a reader cannot tell whether `toolchain.json` is a copy of the lock file or a separate record of the tools used.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say what `toolchain.json` contains and which schema applies. Add schemas for the two command outputs, or limit the statement on line 438 to the formats that have one.

## Round 3

Status: resolved

Reviewers: design (completed, 8 findings), readiness (completed, 10 findings), codebase (completed, 9 findings), structural (completed, 3 findings)

### [design-3-1] Parenthesization rule is incomplete and contradicts the reference output [`design`] - Severity: Major
*   **Affected Scope:** Lines 423-442 as of round 3 (Lowering and Viper output)
*   **Discrepancy Description:** The lowering table says `<`, `<=`, `>`, `>=`, `+`, binary `-`, `*` and unary `-` are emitted 'always in parentheses'. The rows for `!`, `&&`, `||`, `===` and `!==` say nothing about parentheses. The reference `abs` program breaks the stated rule: it has `ensures r_result >= 0` and `(v0_x < 0 ? ...)`, where the comparisons have no parentheses of their own. Line 650 requires `lower.test.ts` to compare `abs` with this program.
*   **Rationale:** The typed form is a tree, so source parentheses are lost unless the emitter adds them back. If the table is followed literally, `!(a && b)` becomes `!a && b`, and `(a || b) && c` becomes `a || b && c`. Both change the meaning, in the translator, which the document names as its main false-proof risk. No listed corpus case negates a compound expression. An implementer also cannot satisfy both the table and the sample program.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State one rule for all operators, for example that every unary, binary and conditional expression is parenthesized, with an explicit exception for the top level of a clause if wanted. Regenerate the `abs` sample from that rule. Add `emit.test.ts` cases for `!(a && b)`, `(a || b) && c` and `(a === b) === c`.

### [design-3-2] Java and Node are not pinned as the risk table claims [`design`] - Severity: Major
*   **Affected Scope:** Lines 454-461 as of round 3 (Interfaces / Tool checks)
*   **Discrepancy Description:** The tool check compares Java only by its version text and the Node that runs Viper-TS only by major version 24. The risk table (line 262) gives 'Exact versions and hashes; the full corpus runs again for each change' as the mitigation for bugs in the trusted tools, including Node. Spec section 3 requires backend dependencies, including the JVM, to be pinned by version and content digest. The replacement table at lines 105-112 does not list this relaxation.
*   **Rationale:** Any Node 24.x update is accepted without a corpus run, although that Node runs the translator, the contract evaluator and the decision step. A different JVM build that reports the same version text is also accepted. The stated mitigation therefore does not hold for two trusted components.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Either check the exact Node version and record and compare content hashes for Node and Java, or narrow the claim at line 262, explain why the weaker checks are acceptable, and add the relaxation to the list of spec replacements.

### [design-3-3] Bundle layout is undefined for dependency files outside the project [`design`] - Severity: Major
*   **Affected Scope:** Lines 538-550 as of round 3 (Interfaces / Bundle and reproduce)
*   **Discrepancy Description:** The snapshot may read `node_modules` folders in parents of the project (line 610). The bundle stores 'every project and dependency file that the compiler read, with its path' under `source/`. The design does not say how a path outside the project root is represented there, or how `reproduce` rebuilds that layout in its temporary directory. It also does not say that `reproduce` checks saved paths before it writes files; line 625 mentions only checking hashes.
*   **Rationale:** With a hoisted dependency, a root-relative path would contain `..`, which conflicts with the spec section 8 rule that artifact paths stay root-relative and cannot escape. An absolute path ties the bundle to one machine, which undermines CUJ 4. That journey also takes a bundle from another person, so its paths are untrusted input. Hashes listed in the same bundle do not protect against a crafted path.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define a canonical layout, for example a common virtual root with the project directory recorded inside it, and use the same form for `dependencyDigests` and `snapshotDigest`. Require `reproduce` to reject absolute paths, `..` segments and links before writing. Add tests for a dependency in a parent `node_modules` and for a bundle with a traversal path.

### [readiness-3-1] No listed test checks the Viper division and remainder rules for negative divisors, and several M0 fixtures have no assigned test [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 638-639 as of round 3 (Target Files to Create/Modify > Tests)
*   **Discrepancy Description:** Line 160 requires tests for all four sign combinations and exact division before either rule is enabled. No listed test does this for the Viper functions. `runner.test.ts` (638) lists runner outcomes only. It does not say what to do with `bigint-division.vpr`, `number-mapping.vpr` or `alias-2.vpr` to `alias-7.vpr`, although line 639 creates them. `evaluate.test.ts` (648) compares the TypeScript evaluator with Node, not the Viper rule. In the corpus, `true-division-signs` divides only by `2n` and `true-remainder-signs` only by `3n`. The cases with a variable divisor (`true-guarded-division`, `true-short-circuit`) use the same division on both sides of the contract, so they also pass with a wrong rule.
*   **Rationale:** An implementer can finish every step and still enable a division rule that is wrong for negative divisors, which is the false-proof risk the design ranks first. The implementer must also invent the content, expected outcome and owning test file for eight fixtures.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the test that runs each fixture and its expected result. State that a backend test checks `js_bigint_div` and `js_bigint_mod` from `semantics/bigint.vpr` against values computed by Node for all four sign combinations and exact division (the assertions in the trial's `div.vpr` are a ready source). Add a corpus case with a negative literal divisor and a contract that does not repeat the division.

### [readiness-3-2] The listed corpus cannot satisfy the plan's own rule-coverage gate [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 749-749 as of round 3 (Verification Plan)
*   **Discrepancy Description:** The gate requires at least one true, one false and one rejected neighboring case for every enabled rule. In the false-contract table (676-689), no function or contract uses `!`, `!==` or binary `-`. The rejected cases (691-707) have no neighbor for most operators, for example `/`, `%`, `*` or `&&`. The boolean literals `true` and `false` appear in no corpus case. Lines 659 and 738 make 35 fixed cases the M1 corpus and the exit condition, with only the remark that more can be added.
*   **Rationale:** The implementer must decide which cases to add and what counts as a neighboring case. Alternatively, M1 is declared finished with the gate unmet, because step 11 checks only that the listed cases pass.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a table that maps each rule ID to its true, false and rejected case IDs, and add the missing cases. If unit tests may supply the rejected neighbors, say so. Make the coverage check part of the step 11 exit condition.

### [readiness-3-3] The format of `semantics/rules.json` is not defined and it has no schema [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 594-594 as of round 3 (Target Files to Create/Modify > Schemas and rules)
*   **Discrepancy Description:** `emit.ts` must read every operator form from this file and keep no copy (431). The entry lists 'Viper form' as a field but does not define its notation: how operands are substituted, how parentheses are represented, or how the `js_bigint_*` helpers are referenced. It also does not list the rule IDs, although receipts record them in `claim.features` (496) and corpus cases record them in `rules` (656). Line 450 says each JSON file below has a schema in `schemas/`, but no schema for this file appears in lines 584-593.
*   **Rationale:** This file is the interface between the rule library, the emitter, the receipt and the mutation check at line 748. The implementer would have to design the template language and the ID scheme.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Show one complete example entry, define the placeholder syntax, list the M1 rule IDs, and add `schemas/rules.schema.json` to the file list.

### [readiness-3-4] Command JSON output has no defined shape or schema [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 546-550 as of round 3 (Interfaces > Commands)
*   **Discrepancy Description:** Line 450 says command output is checked against a schema, but the schema list (584-593) contains none for command output. For `check-env --json`, only `replay: "unavailable"` is given. The fields for each tool, its status, version, hash and reason code are not defined. For `verify` and `reproduce`, the text describes the contents in prose but does not name the receipt-path field or the possible values of an item in `differences`.
*   **Rationale:** This is the public interface that other tools read, and `check-env` is an M0 deliverable whose exit condition is that it reports the pinned tools (733). The implementer would have to design a public API.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one example object with exact field names for each of the three commands, and add a schema file for command output to the file list.

### [readiness-3-5] The project root and the storage of files outside it are undefined [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 541-541 as of round 3 (Interfaces > Bundle)
*   **Discrepancy Description:** The snapshot may read `node_modules` folders in parents of the project (610), so a file it reads can lie outside the project directory. The bundle stores each file under `source/` 'with its path', but the plan does not say how a parent path such as `../node_modules/...` is written. Spec §8 requires artifact paths to stay root-relative and not escape by traversal. 'The project' is also never defined as the directory of `tsconfig.json` or any other directory, yet it decides `PATH_NOT_ALLOWED`, the check for tools inside the project, and the base for the contract's `file` field. For `reproduce` (550), the plan does not say how the saved tree is mapped back so that module resolution gives the same result.
*   **Rationale:** A bundle from a common monorepo layout either breaks the spec's path rule or cannot be reproduced, and the implementer must invent the layout. It affects the bundle format, snapshot, receipt digests and `reproduce`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the project root. Define the exact bundle path for project files and for files from parent `node_modules` folders, and how `reproduce` presents them to the compiler. Add a `reproduce.test.ts` case with a dependency in a parent directory.

### [readiness-3-6] Receipt digests, IDs and spans are named but not defined [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 481-494 as of round 3 (Interfaces > Obligations and Receipt)
*   **Discrepancy Description:** `effectiveConfigDigest` has no definition of its input. `snapshotDigest` is the hash of a 'sorted list of paths and file hashes' without a byte encoding. The format of `clauseId` and of an obligation's `id` is not given, although contract clauses carry no ID in `contracts.json`. The fields and units of `sourceSpan` are not given, while §8 uses separate UTF-16 and byte spans for the target. The `semanticsDigest` that §8 lists under `toolchain` is neither defined nor listed as removed.
*   **Rationale:** Spec §8 requires hashes over exact bytes or a documented canonical serialization. `reproduce` compares obligation lists, and receipts link violations to clauses by ID, so these formats must be fixed before the M0 receipt schema is written.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the serialization of both digests, the ID patterns (for example `ensures[0]`), and the exact span fields. State whether `semanticsDigest` is kept and which files it covers.

### [codebase-3-1] The planned Silicon-timeout test cannot reach Silicon's own time limit [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 638-638 as of round 3 (Target Files / Tests (tests/backend/runner.test.ts))
*   **Discrepancy Description:** The plan tests timeouts with 'a stand-in Z3 program that never answers, both with Silicon's own limit and with the process limit'. In the pinned Silicon, `--timeout` only wraps `future.get(config.timeout(), SECONDS)` inside `Silicon.verify`. Z3 is started earlier, in `Silicon.start()`, which `ViperFrontendAPI.initialize` triggers through `configureVerifier`. A stand-in that never answers would therefore be expected to block during initialization, before the Silicon limit applies.
*   **Rationale:** Checked in silicon-Silicon.scala (start at 129-140, verify at 198-207, configureVerifier at 335-347) and silver-ViperFrontendAPI.scala (26-35). The trial logs agree: 'Starting prover' and 'Using Z3 4.13.3' are logged on the main thread before 'Silicon started' (r-sample.co lines 2-6). In r-fermat1.co a 1-second timeout run took 4.77 s in total, so startup is outside the limit. Z3ProverStdIO.scala was not supplied, so the blocking version query is inferred from the logs. As written, the test would exercise only the process limit, and the implementer would have to redesign the fixture to finish step 4.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Specify two stand-ins: one that never answers at all, for the process limit, and one that answers the startup handshake (including the version query) and then hangs on a later check, for Silicon's `TimeoutOccurred`. Alternatively, wrap the real Z3 and stop forwarding after startup. Also state in the Limits section that Silicon's `--timeout` excludes JVM and Z3 startup, which only the process limit covers.

### [codebase-3-2] The listed 35-case corpus does not meet the plan's own rule-coverage gate [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 749-749 as of round 3 (Verification Plan (Rule coverage), against the corpus at lines 659-714)
*   **Discrepancy Description:** The gate requires every enabled rule to have at least one true, one false and one rejected neighboring case. None of the ten false cases (lines 680-689) uses `!`, `!==` or binary `-` in its function or contract. These operators appear only in true cases, for example `!` in `true-short-circuit` and binary `-` in `true-remainder-signs`. The plan also does not say which rejected case is the 'neighbor' of which rule.
*   **Rationale:** I checked each row of the false-contract table. M1 step 11 is done when 'every corpus case gives its expected result', so an implementer can finish the listed corpus and still fail the coverage gate. 'More can be added' (line 659) leaves the choice of the missing cases to the implementer, which the Zero-Decision Rule forbids.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add named false cases for `!`, `!==` and binary `-`, and update the count of 35. Add a small table that maps each rule ID to its true, false and rejected case IDs. Otherwise, relax the gate to what the listed corpus covers.

### [codebase-3-3] Command output is said to be schema-checked, but no format or schema is defined [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 546-551 as of round 3 (Interfaces / Commands)
*   **Discrepancy Description:** Line 450 says that 'Harness output lines and command output are checked in the same way'. The schema file list (lines 584-593) contains no schema for the output of `check-env`, `verify` or `reproduce`. The text gives only loose contents: `verify` prints 'the run's status, reason and receipt path' without field names. For `check-env --json`, only `replay: "unavailable"` is specified, with no fields for the per-tool results. In `reproduce`, the names allowed for the 'item' in each `differences` entry are not listed.
*   **Rationale:** The CLI output is a public interface that the README calls a 'stable CLI and machine-readable result schema'. `cli.test.ts` and `toolchain.test.ts` must assert on it. The implementer would have to invent the field names and structure, so the plan fails the Zero-Decision Rule here.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the exact JSON fields for all three commands, including the per-tool entries of `check-env` and the allowed `differences` items. Add `schemas/command-output.schema.json` (or equivalent) to the file table.

### [codebase-3-4] IDs, spans and digests in the receipt have no defined construction [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 481-503 as of round 3 (Interfaces / Obligations and Receipt)
*   **Discrepancy Description:** The table introduced as 'The §8 fields that need a definition in M1' names `contractDigest` and `effectiveConfigDigest` but does not say what bytes they cover. `snapshotDigest` is 'the SHA-256 of the sorted list of paths and file hashes', with no encoding, separator or path base. The formats of the obligation `id`, `clauseId` and rule IDs are not given. The shape of `sourceSpan` and `viperSpan` (UTF-16 offsets, bytes, or line and column) is not given either, nor what `sourceSpan` refers to for a contract clause.
*   **Rationale:** The spec (§8, line 281) requires hashes over exact bytes or a documented canonical serialization, and its `target` entry has separate UTF-16 and byte spans. `reproduce` compares obligation lists, and receipts are meant for other tools to read, so these formats are part of the interface. An implementer must currently design them.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a definition for each item: for example `ensures[0]` for clause IDs, a deterministic scheme for obligation IDs, one span object format, and the exact byte serialization for each digest. State which options `effectiveConfigDigest` covers.

### [codebase-3-5] The bundle does not say how to store or restore files read from outside the project root [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 541-550 as of round 3 (Interfaces / Bundle and `reproduce`)
*   **Discrepancy Description:** `source/` holds 'every project and dependency file that the compiler read, with its path'. The snapshot rule on line 610 allows `node_modules` folders in the project's parents, so some files have paths above the project root, such as `../node_modules/x/index.d.ts`. The plan does not say how such a path is written under `source/`, or how `reproduce` recreates the layout in its temporary directory so that module resolution gives the same result.
*   **Rationale:** Parent `node_modules` is an explicitly supported case. The spec (§8, line 281) says artifact paths must stay root-relative and must not escape by traversal, so the original relative path cannot be used unchanged. The implementer would have to design the mapping. An inconsistent choice would break the hash comparison or the resolution in `reproduce`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the mapping, for example `source/` rooted at the highest allowed folder with the project directory's relative location recorded in the receipt. State how `reproduce` serves the files to the compiler, and add a case with a parent `node_modules` dependency to `reproduce.test.ts`.

### [design-3-4] Receipt assumptions omit the translator, rule library and runner [`design`] - Severity: Nit
*   **Affected Scope:** Lines 498-498 as of round 3 (Interfaces / Receipt)
*   **Discrepancy Description:** `claim.assumptions` always contains exactly three entries, and the trust entry names only the compiler, Node, Silicon and Z3. It omits the Viper-TS translator, its rule library, Silver and the JVM runner.
*   **Rationale:** The document says the main risk is in the translator (line 32) and that tests cannot prove it (line 261). The README says the translator and semantics library are part of the trusted computing base. A reader of a `PROVED` receipt would not see the largest assumption stated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the Viper-TS translator and rule library, Silver and the runner to the fixed trust assumption, and record their versions.

### [design-3-5] The listed corpus does not meet the plan's own rule coverage requirement [`design`] - Severity: Nit
*   **Affected Scope:** Lines 747-749 as of round 3 (Verification Plan)
*   **Discrepancy Description:** The plan requires at least one true, one false and one rejected neighboring case for every enabled rule. None of the ten false-contract cases (lines 680-689) uses `!`, `!==` or binary `-`, in either the function or the contract. The completion condition for step 11 does not mention rule coverage.
*   **Rationale:** M1 can be declared finished under step 11 while the coverage requirement is not met. 'More can be added' does not tell the implementer that more cases are needed.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add false cases that use `!`, `!==` and binary `-`, and make rule coverage and the wrong-rule check part of the completion condition for step 11. A test can derive coverage from the `rules` field in `corpus/manifest.json`.

### [design-3-6] The first work step cannot pass as described [`design`] - Severity: Nit
*   **Affected Scope:** Lines 728-732 as of round 3 (Order of work)
*   **Discrepancy Description:** Step 1 is done when the build passes. The build runs `tsc` on `src` and copies `harness.mjs` to `dist/evidence/` (line 376). No step 1 file is under `src`; the first source files come in step 3, and `harness.mjs` belongs with the container work in step 5.
*   **Rationale:** `tsc` reports an error when a project has no input files, and the copy fails when the harness is missing. The step's completion condition therefore cannot be met in the stated order.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Create a minimal `src/cli.ts` in step 1 and add the harness copy to the build in step 5, or change the completion condition for step 1.

### [design-3-7] No time or memory limit for the TypeScript compiler [`design`] - Severity: Nit
*   **Affected Scope:** Lines 387-404 as of round 3 (Limits)
*   **Discrepancy Description:** The limits cover the runner, the replay container, input sizes and child process output. No time or memory limit is given for the TypeScript 7.1 analysis, which runs on the host over project files. Line 402 says there is no limit for the whole run.
*   **Rationale:** The risk table treats project code as possibly hostile, and types can be written to make checking extremely slow or memory-hungry. A small source file could then hang `verify` with no receipt, while the snapshot size limit would not help. Spec R-SEC-01 asks for resource budgets on untrusted input.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** The risk table now says that analysis has no time limit of its own and that the caller stops the process.
*   ***Proposed Edit:*** Add a time limit, and a memory limit where possible, for the frontend, with a reason code. If this is left to the caller on purpose, say so in the risk table.

### [design-3-8] Some receipt changes are missing from the list of spec replacements [`design`] - Severity: Nit
*   **Affected Scope:** Lines 112-112 as of round 3 (Decisions)
*   **Discrepancy Description:** The section 8 replacement row lists the `targets` list, `viperSpan` and `options`. The receipt defined later also stores the full `witness` in `nonVacuity` and `replay`, where the spec has `witnessDigest`, and adds `limitReached`, a `clauseId` in `replay` and a per-target `diagnostics` list.
*   **Rationale:** Line 6 says the spec applies wherever it has not been replaced, and line 721 updates the spec from this table. The two documents would still disagree on the receipt format after that update.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add these field changes to the section 8 row, and say whether `witnessDigest` is dropped or kept beside `witness`.

### [readiness-3-7] `json.ts` depends on the TypeScript package before that package has been verified [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 602-604 as of round 3 (Target Files to Create/Modify > Tool source)
*   **Discrepancy Description:** `json.ts` finds duplicate keys using a TypeScript JSON syntax tree. `toolchain.ts` needs JSON reading for the host configuration and lock file, which hold the paths and hashes used to verify the TypeScript packages. If both use `json.ts`, the compiler runs before its hash is checked. If the package is missing or damaged, the tool fails while reading JSON instead of returning `TOOL_MISSING` or `TOOL_HASH_MISMATCH`.
*   **Rationale:** The implementer must choose a startup order or a separate reader for the two files, and the plan does not mention the dependency.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the startup order. For example, read the lock file and host configuration with strict `JSON.parse` and the schema only, verify the TypeScript hashes, and only then use the duplicate-key check for project input.

### [readiness-3-8] Witness candidate order is not fully specified, although a test asserts it [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 621-621 as of round 3 (Target Files to Create/Modify > Tool source)
*   **Discrepancy Description:** The order within a group is open: whether `true` comes before `false`, whether `+1` comes before `-1`, and whether a literal comes before its lower and upper neighbors. `witness.test.ts` (644) tests the candidate order, and the search stops after 1,000 combinations.
*   **Rationale:** With a cap, the order can decide whether a witness is found, so two correct implementations could give different statuses.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Give the exact sequence, for example `true, false`; `0, 1, -1, 2, -2, ...`; and `n, n-1, n+1`.

### [readiness-3-9] The runner configuration does not say who adds the Silicon options that have their own fields [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 465-465 as of round 3 (Interfaces > Runner)
*   **Discrepancy Description:** The fixed Silicon options (379) include `--z3Exe` and `--timeout`. The runner configuration also has separate `z3Path` and `timeoutSeconds` fields beside `siliconOptions`, plus `tempDirectory`, which has no matching entry in the fixed list. Line 605 says `runner.ts` is the only place that sets Silicon options.
*   **Rationale:** The TypeScript and Scala implementers could both add an option, or neither could. An omitted `--timeout` means Silicon runs without its own limit.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the exact content of `siliconOptions` and which fields, if any, `Main.scala` turns into options. Alternatively, remove the duplicate fields.

### [readiness-3-10] Accepted module settings are not listed [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 612-612 as of round 3 (Target Files to Create/Modify > Tool source)
*   **Discrepancy Description:** The project must use 'an ES module format', but the accepted `module` values are not listed. With `node16` or `nodenext`, the output format depends on the file extension and the nearest `package.json`, and the plan does not say whether to accept these settings or check the format of each target file.
*   **Rationale:** The choice decides which projects get `UNSUPPORTED_COMPILER_OPTIONS`, and `project.test.ts` must test each refused option.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the accepted `module` values and state the rule for `node16` and `nodenext`.

### [codebase-3-6] The candidate order is not fully determined [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 621-621 as of round 3 (Target Files / src/evidence/witness.ts)
*   **Discrepancy Description:** The order is given as contract literals, source literals, then the fixed values. The plan does not state the order of a literal and its 'two neighbors' (value, then -1, then +1, or another order), the order of the two booleans, or whether `±1` means 1 before -1. It also does not say whether `-1n` contributes the literal 1 or -1. 'Then from left to right' does not clearly define the tie-break between combinations with an equal position sum.
*   **Rationale:** `witness.test.ts` tests 'Candidate order' and 'the 1,000 limit', and the chosen witness is recorded in the receipt. Two correct readings of the text would give different witnesses.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the order explicitly, for example: `n, n-1, n+1`; `false, true`; positive before negative; ties resolved by the lexicographic order of the position tuples. Say how a unary minus on a literal is treated.

### [codebase-3-7] The lowering table has no rule for the method name [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 414-434 as of round 3 (Lowering and Viper output)
*   **Discrepancy Description:** The table replaces characters outside `A-Z`, `a-z`, `0-9` and `_` only for a 'Parameter or variable `x`'. The example shows that the function name becomes `m_abs`, but no row defines the `m_` prefix or how the function name is cleaned.
*   **Rationale:** TypeScript allows function names with Unicode letters. If the name is copied unchanged, the generated program may not parse, which the status table reports as `TOOL_ERROR` for valid input. The method name is also compared with `checkedMembers`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a row: function `f` becomes `m_f` with the same character replacement as variables. Add a case with a non-ASCII function name to `emit.test.ts` or `lower.test.ts`.

### [codebase-3-8] The list of replaced spec parts omits some receipt changes [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 112-112 as of round 3 (Decisions (table of replaced spec text))
*   **Discrepancy Description:** The §8 row lists the per-target copies, the rename to `viperSpan` and the added `options`. The Interfaces section makes further changes: `nonVacuity` and `replay` use `witness` where §8 has `witnessDigest`, `nonVacuity` gains `limitReached`, `replay` gains `clauseId`, and the obligation state `UNSUPPORTED` is dropped.
*   **Rationale:** Line 721 updates `doc/SPEC-DRAFT.md` by applying 'the replacements listed under "Decisions", so the two documents agree'. With an incomplete list, they will still disagree after that step.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Extend the §8 row with these field and state changes.

### [codebase-3-9] The submodule path is missing from the file list [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 563-563 as of round 3 (Target Files / Repository setup (M0))
*   **Discrepancy Description:** The table lists `.gitmodules` as Create, but not the submodule entry `runner/silicon` itself, which the same commit must add.
*   **Rationale:** The standard asks for an explicit list of exact paths that can serve as a write allowlist. An allowlist built from this table would block the submodule entry that pins the Silicon commit.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a row for `runner/silicon` (Create, git submodule at commit `0ca1f3f262b8501cd31179cf82f9a72108b75fc9`) and note that its nested Silver submodule must be initialized too.

### [structural-3-1] The spec replacement table omits receipt field changes [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 103-112 as of round 3 (Technical Plan (Architecture) > Decisions)
*   **Discrepancy Description:** The §8 row lists the targets list, the silverSpan rename and the added options field. The receipt definition at lines 502-503 also replaces nonVacuity.witnessDigest and replay.witnessDigest with an inline witness, and adds limitReached and replay.clauseId. These changes are not in the table.
*   **Rationale:** Line 721 says SPEC-DRAFT.md is updated by applying the replacements listed under Decisions, so that the two documents agree. With an incomplete list, §8 (spec lines 276-277) would still say witnessDigest after that edit. Line 505 covers omitted fields only, not renamed or added ones.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Extend the §8 row: witnessDigest becomes witness in nonVacuity and replay; limitReached and replay.clauseId are added.

### [structural-3-2] Rejections are attributed to the author without a link [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 271-319 as of round 3 (Alternatives Considered (A to H))
*   **Discrepancy Description:** Alternatives A to H each say 'Rejected by author:' with no issue, discussion or PR link. Line 271 also states that for A, G and H the author gave no reason and the entry supplies the deciding trade-off, yet those entries are worded as the author's own rationale.
*   **Rationale:** The Alternatives Rule says a rationale must not attribute a rejection to a maintainer without linking their issue, discussion or PR. The document discloses that this person is its own author, and every entry does state a concrete trade-off, so this is a wording gap and not a missing evaluation.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [structural-3-3] Step 1 completion depends on a file created in step 5 [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 728-732 as of round 3 (Detailed Implementation Plan > Order of work)
*   **Discrepancy Description:** Step 1 is done when the build passes. Line 376 defines build as running tsc and copying harness.mjs to dist/evidence/. The harness belongs to the container work in step 5, so neither it nor any TypeScript source is assigned to step 1.
*   **Rationale:** Followed literally, the build in step 1 has no harness.mjs to copy and no source file is named for it to compile, so its completion condition cannot be met as written.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that step 1 creates a minimal src/cli.ts and that the harness copy is added to the build script in step 5, or create the harness file in step 1.

## Round 4

Status: resolved

Reviewers: design (completed, 8 findings), readiness (completed, 8 findings), codebase (completed, 9 findings), structural (completed, 6 findings)

### [design-4-1] Exit code and run status are undefined for an empty target list, and the written rule falls through to 0 [`design`] - Severity: Major
*   **Affected Scope:** Lines 534-563 as of round 4 (Interfaces: Receipt / Exit codes)
*   **Discrepancy Description:** Line 534 says that `targets` is empty when the contract file cannot be read. Line 563 derives the exit code only from the targets: 3 if any target is TOOL_ERROR, otherwise 2 if any is UNSUPPORTED/INCONCLUSIVE/INPUT_ERROR, otherwise 1, otherwise 0. The run's status and reason also come from 'the first target with the deciding exit code'. With no targets, the rule as written gives exit code 0 and no source for the run status. The document also does not say whether a readable contract file with `"targets": []` is rejected.
*   **Rationale:** Exit code 0 means every target was proved. An unreadable or empty contract file would look like success to CI, which conflicts with the rule that incomplete input never counts as a proof. A literal implementation of `decision.ts` would contain this defect.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that a request-level failure sets the run status, reason and exit code directly, before the per-target rule is applied. Require at least one target in the contract schema. Add both cases (unreadable contract file, empty `targets`) to `decision.test.ts` or `cli.test.ts` with expected INPUT_ERROR / INVALID_CONTRACT and exit code 2.

### [design-4-2] No planned M1 test compares most translation rules with Node, although Goal 3 requires it for every enabled rule [`design`] - Severity: Major
*   **Affected Scope:** Lines 669-679 as of round 4 (Target Files: Tests (also Goal 3, line 38, and Risks, line 261))
*   **Discrepancy Description:** Goal 3 defines success as every enabled translation rule passing comparison tests against Node. In the test plan, `rules.test.ts` compares only `semantics/bigint.vpr` (division and remainder) with Node results. `evaluate.test.ts` compares `src/evaluate.ts` with Node, but that evaluator is a separate implementation and does not use the Viper forms in `semantics/rules.json`. The corpus checks prove/refute outcomes, and only rejected cases are replayed. So the Viper forms for `+`, `-`, `*`, the comparisons, `===`, `!==`, `!`, `&&`, `||`, unary `-` and the conditional have no direct comparison with Node.
*   **Rationale:** A wrong translation rule is the design's main stated risk, and 'Node comparison tests' is its listed mitigation. As planned, M1 could finish with its own success criterion unmet for most rules, and a passing evaluator test could be mistaken for evidence about the translation.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Extend `rules.test.ts`, or add an M1 backend test, so that each entry in `rules.json` is instantiated with concrete operands, the expected value is computed by Node, and Silicon must accept the equality and reject a wrong value. Otherwise narrow Goal 3 and the risk table to what is actually tested.

### [design-4-3] The fixed assumption list omits resource limits, including the engine's maximum BigInt size [`design`] - Severity: Major
*   **Affected Scope:** Lines 525-525 as of round 4 (Interfaces: Receipt fields (`claim.assumptions`))
*   **Discrepancy Description:** `claim.assumptions` is defined as 'Always these three': caller types, no termination proof, and trusted tools. `bigint` is modeled as an unbounded Viper `Int` (line 160), but a JavaScript engine throws a RangeError when a BigInt result exceeds its implementation limit, and evaluation can also run out of memory. Spec §1.1 says resource failures are outside the model and must be recorded in assumptions. The replacement table under 'Decisions' does not override that requirement.
*   **Rationale:** The Overview promises that the receipt states the assumptions behind a result. A `PROVED` receipt for a function using `*` or `+` would not disclose that a possible runtime throw was excluded from the model. The fixed wording also stops an implementer from adding it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a fourth fixed assumption: resource failures, including the engine's BigInt size limit and memory exhaustion, are not modeled. Mention it in the 'Values' section and in `doc/support.md`.

### [readiness-4-1] No rule for matching a Silicon error position to an obligation [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 501-507 as of round 4 (Interfaces: Obligations; IDs, positions and hashes (also lines 492, 560, 648))
*   **Discrepancy Description:** An error "at a position that matches no obligation" gives TOOL_ERROR / RESULT_INCONSISTENT, but the plan never defines a match. It does not say whether spans must be equal or contained, whether viperSpan includes the outer parentheses that emit.ts always writes, whether the end column is excluded (stated only for source positions), or whether the runner reports the position of the error or of its reason.
*   **Rationale:** The trial output shows this matters. For `ensures (r_result == true)` in vpr/d/f_lit.vpr, Silicon reports 10.12--10.28, which starts after the outer parenthesis at column 11. If the emitter records the parenthesized text and compares for equality, every rejected postcondition becomes TOOL_ERROR instead of NOT_PROVED or VIOLATION. If it uses containment, a division error inside an `ensures` clause (vpr/c/n01.co: 8.11--8.31) matches both the postcondition and the contract_division obligation, which changes the choice between CONTRACT_NOT_WELL_DEFINED and OBLIGATION_REJECTED.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the rule. For example: viperSpan is the expression without its outermost parentheses, with the end column excluded; the runner reports the offending node's position, not the reason's; a match needs equal spans and an error kind that fits the obligation kind (postcondition error to postcondition, function precondition error to a division kind). Add a test for it to emit.test.ts or proof.test.ts.

### [readiness-4-2] The rules.json entry format cannot express several listed rules [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 437-444 as of round 4 (Lowering and Viper output (also lines 624, 757-778))
*   **Discrepancy Description:** The only format definition is one example with a single fixed `operands` list and one `result`. Rule coverage lists one ID each for `equal`, `not-equal` and `conditional`. The first two must accept two bigints or two booleans, and `conditional` returns either type. The format has no way to say this. It is also undefined what `syntax` and `viper` contain for `literal-bigint` and `literal-boolean`, and which values `helper` takes for `divide` and `remainder`.
*   **Rationale:** `true-sign` uses `===` both on bigints and on booleans: `(x > 0n) === (result === 1n)`. The implementer must therefore invent overloads, type variables or extra rule IDs. That choice affects schemas/rules.schema.json, emit.ts, the type checks, `claim.features` and the coverage check. The example also puts an ID, `less-number`, in `cases.rejected`, but the coverage table gives the rejected neighbors only as code, without IDs. How corpus.test.ts finds them in subset.test.ts is not stated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define each field and its allowed values. Use, for example, a list of signatures per rule, and show complete entries for `equal`, `conditional`, `literal-bigint` and `divide`. Add the rejected-neighbor IDs to the coverage table and say how their presence is checked.

### [readiness-4-3] Reason code for wrong operand types in a function body is undefined [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 536-542 as of round 4 (Interfaces: status and reason codes (also lines 362, 364, 763-766))
*   **Discrepancy Description:** The rejected neighbors include `!x` on a bigint, `x && y` and `x || y` on bigint, and a bigint condition. The Types paragraph covers only parameters, results and annotated variables. UNSUPPORTED_TYPE is defined as "A type is not `bigint` or `boolean`", which is not true of these cases, and UNSUPPORTED_SYNTAX does not describe them either because the operators are on the allowed list. The operand type rule on line 643 applies only to contract clauses.
*   **Rationale:** These cases must be rejected in subset.test.ts, and the reason code is visible in the receipt and compared by `reproduce`. The implementer has to choose the code and work out that function bodies need an operand type check at all.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add an explicit operand and condition type rule for function bodies under "Scope", and extend the UNSUPPORTED_TYPE definition to cover it, or name another code. List the expected reason code for each rejected neighbor.

### [readiness-4-4] toolchain.lock.json format and the paths used in multi-file hashes are not specified [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 471-481 as of round 4 (Interfaces: Tool checks (also lines 508, 589, 615))
*   **Discrepancy Description:** The lock file is described only as "Versions and hashes" for eight items. No field names or structure are given, unlike the host configuration, the runner result and command outputs. TypeScript and Java are hashed over several files as `<sha256> <path>` lines, but the base for those paths is not given for either tool. The replay image's "content hash" does not say whether it is the registry manifest digest or the local image ID.
*   **Rationale:** Hash results depend on the path base: absolute paths would differ between machines and between the project's TypeScript copy and the approved one, so the exact match would fail. An image can have a different manifest digest and image ID, and the container is started by this value. The standard does not allow the implementer to choose a data schema.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Show a complete example of toolchain.lock.json. State that paths in the TypeScript hash are relative to each package folder, with the package name as prefix, and that Java paths are relative to the Java folder. Name the exact image digest type and the image reference form passed to Podman and Docker.

### [readiness-4-5] Obligation states and later steps are undefined for vacuous and timed-out targets [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 527-527 as of round 4 (Interfaces: receipt fields (also lines 213, 230, 407, 651))
*   **Discrepancy Description:** The four obligation states are listed, but only the case with a rejected obligation has a rule (line 230). The plan never says when `NOT_RUN` is used or which state obligations get after a main-proof timeout. It also does not say whether the main proof still runs once the precondition program has proved that no input exists. Line 407 answers that only for a timeout of the precondition program.
*   **Rationale:** The corpus case `reject-vacuous` reaches this path, and decision.ts, receipt.ts, the receipt schema and the comparison of obligation lists in `reproduce` all depend on the answer. Two reasonable implementations would write different receipts.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a short table that gives the obligation state for each runner outcome and for targets that stop early. State whether VACUOUS_CONTRACT skips the main proof, and what `backend` contains in that case.

### [readiness-4-6] Two required runner tests have no stated way to be triggered [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 668-668 as of round 4 (Tests: tests/backend/runner.test.ts (also lines 204-207, 598-606))
*   **Discrepancy Description:** The test must cover "an empty error list" and "an error that is not a `VerificationError`". This classification happens in ResultJson.scala, inside the JVM. The test is a TypeScript file that calls the built JAR, and the plan lists no Scala test file. It explains the stand-ins for the timeout cases but not how to produce either of these outcomes.
*   **Rationale:** The document's only known source of an empty list is Gobra's handling of a missing Z3 Java library, while this plan uses `--z3Exe`. The implementer must either invent a trigger or add a Scala test file outside the listed file boundary. Without a trigger, the `internal_error` rule that prevents a wrong classification is not tested.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a Scala test file and its test dependency to the plan to test ResultJson directly, and include `sbt test` in CI. Otherwise, name the exact input that produces each case through the JAR.

### [codebase-4-1] Viper positions do not say that Silicon omits the outer parentheses, so rejected clauses may match no obligation [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 435-507 as of round 4 (Lowering and Viper output / Interfaces (IDs, positions and hashes))
*   **Discrepancy Description:** Line 435 requires outer parentheses on every unary, binary and conditional expression, including at the top level. Line 507 defines a Viper position only as start and end line and column counted from 1. It does not say whether viperSpan includes those outer parentheses, or whether endColumn is excluded. No rule for matching an error position to an obligation is given (exact, contained or start-only). Line 560 turns an error at a position that matches no obligation into TOOL_ERROR / RESULT_INCONSISTENT.
*   **Rationale:** The trial output shows the mismatch. In vpr/d/f_sub.vpr line 10 is `  ensures (r_result >= 0)`, so the opening parenthesis is at column 11. Silicon reports `f_sub.vpr@10.12--10.25`, which is the inner expression without parentheses and with an excluded end. f_lit, f_ne and f_not show the same pattern. An implementer who records the emitted text span and compares exactly would get TOOL_ERROR instead of NOT_PROVED or VIOLATION for every rejected postcondition.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that viperSpan is the span Silver reports: without the outer parentheses and with endColumn excluded. State the matching rule, for example exact equality with that span. Add a case to emit.test.ts or proof.test.ts that checks a parenthesized rejected clause against its obligation.

### [codebase-4-2] Parenthesized expressions are missing from the M1 accepted syntax [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 360-364 as of round 4 (Scope)
*   **Discrepancy Description:** The M1 accepts list does not name parentheses. Line 364 says M1 rejects everything else, and that a syntax kind that is not on the list is rejected. The clause grammar at line 643 reuses the same list. The typed form at lines 411-415 and the lowering table also do not say how a parenthesized expression is handled.
*   **Rationale:** In the TypeScript syntax tree a parenthesized expression is its own node kind. Read literally, the plan rejects `return !(a && b)` (corpus case true-negated-and, expected PROVED), the contracts of true-sign and true-remainder-signs, and the emit.test.ts inputs `!(a && b)` and `(a || b) && c`. The plan therefore contradicts its own expected results.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add parenthesized expressions to the accepted list for functions and clauses, and state that lowering replaces them with their inner expression.

### [codebase-4-3] The behavior for compiler lookups outside the allowed folders is not defined [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 640-642 as of round 4 (Target Files to Create/Modify: Tool source (snapshot.ts, project.ts))
*   **Discrepancy Description:** snapshot.ts allows only the project root, node_modules folders in the project and its parents, and the compiler's library files. Line 550 gives PATH_NOT_ALLOWED when a project path leaves the allowed folders. The plan does not say whether a lookup that the compiler makes itself outside those folders is a fatal error or is answered as not found. The rule at line 642 depends on the nearest package.json, which can be in a folder above the project root and is not in the allowed list.
*   **Rationale:** Compiler module resolution looks for package.json in parent folders. The corpus cases at line 688 contain only tsconfig.json, contracts.json, src.ts and sometimes witnesses.json, so no package.json exists in the project root. If such a lookup is fatal, ordinary projects and corpus cases could fail with PATH_NOT_ALLOWED. If it is silently answered as not found, the module format can differ from what Node uses when a parent package.json has "type": "module". The implementer has to choose.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the result for existence checks, directory listings and reads outside the allowed folders. Say which cases give PATH_NOT_ALLOWED, for example an explicit `extends`, `files` or import target. Say whether parent package.json files are allowed and saved in the snapshot. Add these cases to snapshot.test.ts.

### [codebase-4-4] The tool's tsconfig.json has no include setting, so tests and corpus sources enter the build [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 588-588 as of round 4 (Repository setup (M0))
*   **Discrepancy Description:** The listed settings include `rootDir` `src` and `outDir` `dist`, but no `include` or `files`. Line 377 runs `tsc -p tsconfig.json` for the build. The list also does not name `types`, although `@types/node` is a development dependency.
*   **Rationale:** Without `include` or `files`, TypeScript takes all TypeScript files below the config folder. That includes tests/**/*.ts and later corpus/cases/<id>/src.ts, which are outside rootDir, so tsc reports a rootDir error. Some corpus sources also contain deliberate type errors. The build passes in step 1 and breaks when step 2 adds the first test file. The standard requires every phase to stay buildable.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `"include": ["src"]` to the listed settings, and `"types": ["node"]` so that the Node types are loaded explicitly. If tests should also be type-checked, name a separate no-emit config file and script.

### [structural-4-1] Rejections are attributed to the author without a link [`structural`] - Severity: Major
*   **Affected Scope:** Lines 272-320 as of round 4 (Alternatives Considered (intro and Alternatives A to H))
*   **Discrepancy Description:** Alternatives A to H each give the reason as 'Rejected by author: ...'. The intro says the author made these choices during drafting on 2026-12-22 and is the person named at the top. No issue, discussion or PR is linked for any of them.
*   **Rationale:** The Alternatives Rule in the target standard says rejection rationales 'must not attribute a rejection to a maintainer without linking their issue, discussion, or PR'. This applies if the author counts as the project's maintainer, which the document does not say. The concrete trade-offs are present, so only the attribution format fails.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [design-4-4] The replay eligibility rule does not exclude export or import forms that load another module [`design`] - Severity: Nit
*   **Affected Scope:** Lines 652-652 as of round 4 (Target Files: `src/evidence/replay.ts`)
*   **Discrepancy Description:** Replay is allowed when the target's file contains only function declarations, type declarations, type-only imports and 'export lists'. `export { x } from "./other"` can be read as an export list, but it loads and runs `./other`. Depending on compiler options such as `verbatimModuleSyntax`, `import { type T } from "./other"` can also leave a runtime import in the output.
*   **Rationale:** Line 240 relies on no unsupported code running at module load, because the harness and project code share a process. An ambiguous list weakens that condition or causes unexplained import failures.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Limit the rule to export lists without a `from` clause and to `import type` declarations. As a simpler additional check, require that the emitted JavaScript contains no import or re-export. Add one test for each form.

### [design-4-5] The return check does not cover a nested block that returns [`design`] - Severity: Nit
*   **Affected Scope:** Lines 366-366 as of round 4 (Scope: Every path must return)
*   **Discrepancy Description:** A statement list returns only if it contains a `return` or an `if` whose two branches both return. M1 also accepts blocks as statements (line 360). Under this definition, a body such as `{ const y = x; return y; }` nested inside the function body is rejected with `MISSING_RETURN`, although every path returns.
*   **Rationale:** The result is safe, but valid supported code gets a reason code that is factually wrong ('A path can reach the end without a value').
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add 'or a block whose statement list returns' to the definition, with one accepted example in `subset.test.ts`.

### [design-4-6] The 'rule is enabled for the pinned tools' condition has no defined data source [`design`] - Severity: Nit
*   **Affected Scope:** Lines 223-223 as of round 4 (How a status is chosen, row 7 (also lines 439-443))
*   **Discrepancy Description:** Row 7 requires that every rule used is enabled for the pinned tools, and the frontend rejects constructs 'without an enabled rule'. The example `rules.json` entry has no enabled state and no link to a tool version, and the document does not say that presence in the file means enabled.
*   **Rationale:** An implementer of `decision.ts` cannot tell what to check, so this condition for `PROVED` may become a constant true.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that a rule is enabled exactly when it is present in `rules.json`, and that the file is qualified only for the versions in `toolchain.lock.json`. Alternatively, add an explicit field.

### [design-4-7] The memory limit covers the Java heap but not Z3 [`design`] - Severity: Nit
*   **Affected Scope:** Lines 396-396 as of round 4 (Limits)
*   **Discrepancy Description:** The only proof-side memory limit is a 4 GiB Java heap. Z3 runs as a separate process through `--z3Exe`, so `-Xmx4g` does not limit it. Proof time can be set as high as one hour per Silicon run. Neither the limits table nor the risk table mentions Z3 memory.
*   **Rationale:** A hard nonlinear query can use up host memory before the time limit is reached. The standard asks for resource limits and failure modes to be stated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Recorded as a remaining risk in the risk table. No separate Z3 memory limit is added.
*   ***Proposed Edit:*** Set a memory limit for the Z3 process and define the resulting status, or list unbounded Z3 memory as a remaining risk in the risk table.

### [design-4-8] The Java check does not hash the launcher that is executed [`design`] - Severity: Nit
*   **Affected Scope:** Lines 477-477 as of round 4 (Interfaces: Tool checks)
*   **Discrepancy Description:** The host configuration gives `javaPath`, and Viper-TS runs that program. The check hashes only `lib/modules` and `lib/server/libjvm.so` in the Java folder. The `java` launcher and the other native libraries are not compared with the lock file.
*   **Rationale:** The risk table (line 262) relies on exact versions and hashes for the trusted tools. A changed launcher would pass the check and be recorded as the approved Java.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Hash the launcher as well, or hash all files in the Java folder with the multi-file hash rule already defined at line 508. Otherwise state that the check is partial.

### [readiness-4-7] The wrong version of each rule is left to the implementer [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 812-812 as of round 4 (Verification Plan)
*   **Discrepancy Description:** The M1 exit check changes each rule to "a wrong one" and requires a corpus case to fail, but gives one example for 18 rules. It is a manual procedure with no file, script or record of the result.
*   **Rationale:** The result depends on the chosen mutation, because contracts are translated with the same rules as the function. A change can therefore apply to both sides and be hidden in some cases. Two people could reach different conclusions about whether M1 is finished.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a column to the Rule coverage table with the wrong Viper form for each rule and the corpus case expected to catch it, and say where the result is recorded.

### [readiness-4-8] log.txt is not defined for a target with two runner processes [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 569-569 as of round 4 (Interfaces: Bundle (also line 528))
*   **Discrepancy Description:** A target can have a precondition run and a main run, and each has its own result file, but there is only one `log.txt`. Its content (standard output, standard error or both) and the handling of the second run are not described. The same applies to `backend.logDigests`.
*   **Rationale:** The implementer must decide whether to join, overwrite or drop one of the logs.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name one log file per runner process, for example `log.txt` and `precondition-log.txt`, and state which streams each contains.

### [codebase-4-5] The rules.json example does not match the rule coverage table, and rejected neighbors have no IDs [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 439-444 as of round 4 (Lowering and Viper output / Rule coverage)
*   **Discrepancy Description:** The example entry for rule `less` lists `true-abs` and `false-abs-positive`. The coverage table at line 773 lists `true-min` and `false-min-swapped` for the same rule. Line 757 says rules.json holds the same links as the table. The example also uses the ID `less-number` for the rejected neighbor, but the table gives only syntax and no IDs for the 18 neighbors.
*   **Rationale:** corpus.test.ts fails if a linked case is missing, so the links and IDs are checked data. The implementer has to decide which source is right and invent the neighbor IDs.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change the example to `true-min` and `false-min-swapped`. Add an ID column for the rejected neighbors, or state a naming rule.

### [codebase-4-6] Obligation states are defined only for a rejected proof [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 527-527 as of round 4 (Interfaces (Receipt))
*   **Discrepancy Description:** The states are PROVED, REJECTED, UNKNOWN and NOT_RUN. Line 230 says when to use UNKNOWN only if another obligation was rejected. The plan does not say which state applies after a timeout, after a TOOL_ERROR, or when the preconditions are impossible. It also does not say whether the main proof still runs after VACUOUS_CONTRACT.
*   **Rationale:** The states are part of obligations.json and the receipt, and `reproduce` compares obligation lists. UNKNOWN and NOT_RUN are both plausible for these cases.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a short table that maps each runner outcome and early stop to an obligation state, and say whether the main proof runs after VACUOUS_CONTRACT.

### [codebase-4-7] A function without a written result type is not covered [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 362-362 as of round 4 (Scope (Types))
*   **Discrepancy Description:** The exact-type rule covers a parameter, a result or a variable with a written type. The next rule for omitted types covers only variables. The plan does not say whether an omitted result type is accepted or how it is determined.
*   **Rationale:** The inferred result type can be a union of literal types, for example for `x > 0n ? 1n : 2n`. Depending on the reading, such a function is accepted as `bigint` or rejected with UNSUPPORTED_TYPE.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State one rule, for example that a target must have a written result type and otherwise gets UNSUPPORTED_TYPE. Add the case to subset.test.ts.

### [codebase-4-8] The return rule does not mention nested blocks [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 366-366 as of round 4 (Scope (Every path must return))
*   **Discrepancy Description:** A statement list returns if it contains a `return`, or an `if` whose two branches both return. Blocks are accepted statements (line 360), but a nested block whose own list returns is not mentioned.
*   **Rationale:** Read literally, `{ { return x; } }` gets MISSING_RETURN although every path returns. This is safe, because it only rejects, but implementers may differ on the result.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add "or a block whose statement list returns", or state that this form is rejected on purpose.

### [codebase-4-9] Steps 4 and 5 need tool paths before the step that loads them [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 795-797 as of round 4 (Order of work)
*   **Discrepancy Description:** Step 4 is done when runner.test.ts and rules.test.ts pass with the pinned Silicon and Z3, and step 5 needs the container program. The host configuration and lock file are loaded by src/toolchain.ts (line 634), whose completion check is in step 6. The plan does not say how the earlier tests find Java, the runner JAR, Z3 and the container program.
*   **Rationale:** The implementer must invent a temporary way to pass the paths, or build toolchain.ts out of order. Line 804 allows only steps 4 and 5 to run in parallel.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move the host configuration and lock file loading before step 4, or state how the tests in steps 4 and 5 get the tool paths.

### [structural-4-2] Example rule entry does not match the Rule coverage table [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 437-444 as of round 4 (Lowering and Viper output (rules.json example); Rule coverage)
*   **Discrepancy Description:** The example entry for `less` lists the true case `true-abs`, the false case `false-abs-positive` and the rejected neighbor `less-number`. The Rule coverage row for `less` (line 773) lists `true-min`, `false-min-swapped` and `x < 5`.
*   **Rationale:** Line 757 says `rules.json` holds the same links as the coverage table. An implementer who copies the example gets different links from the table.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change the example to `true-min` and `false-min-swapped`, or add the example's cases to the `less` row.

### [structural-4-3] The list of replaced spec parts omits `inputs.projectPath` [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 112-112 as of round 4 (Decisions (table of replaced spec parts))
*   **Discrepancy Description:** The §8 row names the added receipt fields as `options`, `diagnostics`, `nonVacuity.limitReached` and `replay.clauseId`. The design also adds `inputs.projectPath` (lines 520 and 568), which is not in the §8 `inputs` list of SPEC-DRAFT.md.
*   **Rationale:** Line 785 updates SPEC-DRAFT.md by applying only the replacements listed under 'Decisions', 'so the two documents agree'. With this field missing from the list, the receipt definitions would still differ after that edit.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `inputs.projectPath` to the added fields in the §8 row.

### [structural-4-4] `toolchain.json` and `replay.json` have no schema or complete format definition [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 465-465 as of round 4 (Interfaces; Bundle; Schemas and rules)
*   **Discrepancy Description:** Line 465 says each JSON file in the section has a schema in `schemas/` and a `schemaVersion`. The bundle contains `toolchain.json` (line 567) and `replay.json` (line 569). The schema table has `toolchain.schema.json` only for `toolchain.lock.json` (line 615). `replay.schema.json` covers only the replay input and the harness output lines (line 618). The document never says what `replay.json` contains.
*   **Rationale:** The general rule does not hold for these two files, and a reader cannot tell whether `replay.json` holds the input, the output lines or both.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the content of `replay.json`, and name the schema that covers each of the two files.

### [structural-4-5] Two internal cross-references point to the wrong section [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 151-151 as of round 4 (Compiler versions; Tool source (`src/evidence/container.ts`))
*   **Discrepancy Description:** Line 151 refers to 'the frontend capability test described under "Milestones"'. The Milestones table only states the expected result in one cell; the test's cases are described at line 667 under 'Tests'. Line 638 refers to container 'limits from the Technical Plan', but the numeric limits are under 'Limits' in the Detailed Implementation Plan (line 401).
*   **Rationale:** A reader who follows either reference does not find the needed detail there.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Point line 151 to `tests/backend/typescript-api.test.ts` under 'Tests'. Point line 638 to 'Replay container' for the isolation rules and to 'Limits' for the values.

### [structural-4-6] M1 documents have no step in the order of work [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 799-802 as of round 4 (Order of work)
*   **Discrepancy Description:** The Documents table creates `doc/support.md` in M1 (line 788) and adds working setup steps to `README.md` after M1 (line 784). Steps 8 to 11 do not mention either, and step 11 ends M1 without them. The only document step is step 7, in M0.
*   **Rationale:** The file tables and the ordered plan do not match, so M1 could be declared finished with a listed file missing.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `doc/support.md` to the completion condition of step 11, and say when the README setup steps are written.

## Round 5

Status: resolved

Reviewers: design (completed, 4 findings), readiness (completed, 7 findings), codebase (completed, 5 findings), structural (completed, 1 findings)

### [design-5-1] The "type errors must be visible" rule does not refuse the `noCheck` compiler option, which can lead to a false proof [`design`] - Severity: Major
*   **Affected Scope:** Lines 371-371 as of round 5 (Detailed Implementation Plan / Scope (also line 580, line 684 and line 716))
*   **Discrepancy Description:** The rule requires `strict: true`, forbids turning off options that `strict` includes, and rejects files with `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`. It does not mention `noCheck: true` in tsconfig, the project-wide equivalent of `@ts-nocheck`. `noCheck` is not part of `strict`, so a project can set both. The requirements for `project.ts` (line 684) and the definition of `UNSUPPORTED_COMPILER_OPTIONS` (line 580) list only `strict`, target and module, so this configuration is accepted. The word `noCheck` does not appear anywhere in the document.
*   **Rationale:** TypeScript documents `noCheck` as disabling full type checking, so semantic errors are not reported. The design relies on compiler errors for properties that no rule of its own checks. Two examples are use of a `const` or `let` before its declaration, and assignment to a `const`. For `const y = z; const z = 1n; return 1n;`, JavaScript always throws. The lowering in lines 414-437 would treat `z` as an ordinary Viper local with an arbitrary value, so `result === 1n` would be proved. For `const c = 1n; c = 2n; return c`, JavaScript throws but the Viper program returns 2. The document names a false proof as its main risk. The behavior of `noCheck` through the 7.1.2 API was not tested in this review; the finding rests on the option's documented meaning.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Confirmed with TypeScript 7.1.2: with noCheck, use before declaration and assignment to a const are not reported. noCheck is refused, and subset.ts checks both cases itself.
*   ***Proposed Edit:*** Refuse `noCheck: true` with `UNSUPPORTED_COMPILER_OPTIONS` in the Scope rule, line 580 and line 684, and add a case to `project.test.ts`. As a second barrier that does not depend on the compiler, let `subset.ts` reject assignment to a `const` and any use of a local before its declaration. Spec R-SEM-04 already asks for the second check.

### [readiness-5-1] Reason codes are not assigned to run scope or target scope [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 575-602 as of round 5 (Interfaces: Receipt, status and reason code table)
*   **Discrepancy Description:** Line 575 says a problem with the whole request gives every known target the same status, while a rejected target does not stop the others. It gives only three examples of whole-request problems: an invalid contract file, a type error and a wrong compiler. The reason table has no scope column. INVALID_CONTRACT covers both the contract file and a single clause (line 586), so it is unclear whether one bad clause in target 2 fails target 1. Scope is also unstated for TARGET_NOT_FOUND, PATH_NOT_ALLOWED (which covers both --project and a target's file), UNSUPPORTED_COMPILER_OPTIONS (whose node16/nodenext rule at line 684 depends on the individual file), and the @ts-ignore rule. Line 367 puts the contract check last, but target lookup and the list of known targets need contracts.json to be read first. When both the contract file and the compiler are wrong, the reported reason is therefore undefined. The case reject-duplicate-key (line 787) shows the gap: the text does not say whether its receipt has an empty targets list or one target, and the manifest's expected field (line 730) holds results only for each target.
*   **Rationale:** src/verify.ts, src/decision.ts, the receipt schema, decision.test.ts and the corpus manifest all depend on this choice. Different implementers would produce different per-target statuses for the same input, which breaks the Zero-Decision Rule.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a scope column (run or target) to the reason code table, and split INVALID_CONTRACT into its file-level and clause-level cases. State that contracts.json is read and schema-checked before the compiler check, and that clause checks come last. Say what targets contains after a duplicate key or schema error. Add a run-level expected status and reason to the corpus manifest.

### [readiness-5-2] reproduce does not say how the project compiler check passes when the bundle omits the compiler [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 618-618 as of round 5 (Interfaces: Commands (reproduce); also lines 609, 683 and 697)
*   **Discrepancy Description:** The bundle records the compiler by version and hash and does not copy it (line 609). reproduce repeats the run from the saved source in a temporary directory (lines 618 and 697). In a normal run, src/frontend/compiler.ts must find the project's typescript package there or in a parent folder, and a missing package gives UNSUPPORTED_COMPILER_VERSION (lines 579 and 683). The restored source has no such package. The plan says reproduce compares the recorded compiler with the approved one, but never says that this replaces the project lookup or how the shared run logic is told to skip it.
*   **Rationale:** Repeating the verify steps as written would make a PROVED bundle come back as UNSUPPORTED, so CUJ 4 and the match cases in reproduce.test.ts would fail. The implementer has to invent a bypass in a check that protects soundness.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that reproduce skips the project compiler lookup and instead requires the compiler version and hash recorded in the bundle to equal the lock file entry. Define how src/verify.ts receives this, for example as an explicit parameter that only reproduce.ts can set. State also what reproduce does with a bundle whose original result was UNSUPPORTED_COMPILER_VERSION.

### [codebase-5-1] The shape of the receipt's `toolchain` part and of `toolchain.json` is not defined and is described in conflicting ways [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 553-562 as of round 5 (Interfaces: Receipt (also line 657, schemas/toolchain.schema.json))
*   **Discrepancy Description:** Line 553 says `toolchain` is 'as in §8'. Spec §8 has fixed keys: frontend, parser, compiler, node, jvm, silicon, silver, z3, semanticsDigest. Line 562 instead describes name, version and hash of each tool used, the Viper-TS version and `semanticsDigest`, and says `toolchain.json` holds the same data. Line 657 says one schema, `toolchain.schema.json`, covers both `toolchain.lock.json` and the bundle's `toolchain.json`. The lock example at lines 501-511 uses other keys (typescript, node, java, runner, z3, plus platform, sources, replayImage) and has no Viper-TS version or `semanticsDigest`. The table of §8 replacements at line 112 does not list any change to `toolchain`.
*   **Rationale:** All schemas reject unknown fields (line 483), so the exact keys matter. `receipt.schema.json` and `toolchain.schema.json` are M0 deliverables, and `reproduce` compares the recorded toolchain. The implementer would have to choose between §8 names and lock file names, and decide how one schema accepts two different contents. That breaks the Zero-Decision Rule.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Show one JSON example of the receipt's `toolchain` part and of `toolchain.json`. State whether `toolchain.schema.json` has two variants or whether the bundle file gets its own schema. Add the change to the §8 row in the replacement table.

### [codebase-5-2] The plan does not say which emit call to use or what happens for projects that set `noEmit` [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 684-684 as of round 5 (Target Files: src/frontend/project.ts)
*   **Discrepancy Description:** `project.ts` 'returns its syntax tree, symbols and JavaScript output' without naming the API call. The 7.1.2 API types offer three: `emit()`, which for layer and host filesystems writes files through; `emitToString()`, which returns contents without writing; and `getJavaScriptEmit(files)`, documented as working 'regardless of project `noEmit`, `emitDeclarationOnly`, and `noEmitOnError` settings'. The option rules in the same row cover only `strict`, target and module. They do not mention `noEmit` or `emitDeclarationOnly`.
*   **Rationale:** Only `getJavaScriptEmit` is documented as ignoring these settings, so the choice can decide whether replay has any JavaScript for a project with `noEmit: true`. Choosing `emit()` with a host or layer filesystem could also write into the user's project. The status for such a project (accepted, `UNSUPPORTED_COMPILER_OPTIONS`, or replay `unavailable`) is left to the implementer.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the call, for example `Program.getJavaScriptEmit([targetFile])`, and state that `noEmit` and `emitDeclarationOnly` projects are accepted. Add a `noEmit` case to `typescript-api.test.ts` and `project.test.ts`.

### [design-5-2] A list of allowed syntax kinds does not by itself reject every unlisted construct [`design`] - Severity: Nit
*   **Affected Scope:** Lines 367-367 as of round 5 (Detailed Implementation Plan / Scope)
*   **Discrepancy Description:** The text says that the check is a list of allowed syntax kinds, so a kind that is not on the list is rejected. In the TypeScript syntax tree some differences are not separate kinds. `var`, `let`, `const` and `using` declarations share one declaration-list kind and differ by flags. Prefix `-x`, `+x`, `~x` and `++x` share one kind and differ by an operator property.
*   **Rationale:** M1 accepts only `const` and `let`, and only unary `-` and `!`. An implementer who follows the sentence literally would accept `var` and has no stated fail-closed rule for these properties. The coverage table tests `~x`, but no text or test names `var`, `using` or unary `+`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that the list also covers declaration flags, modifiers and operator tokens, and that an unlisted value of any of these is rejected. Add `var`, `using` and unary `+` to the rejected examples in `subset.test.ts`.

### [design-5-3] The replay image is not required to contain the pinned Node version [`design`] - Severity: Nit
*   **Affected Scope:** Lines 386-386 as of round 5 (Fixed choices / Replay image)
*   **Discrepancy Description:** The host Node is pinned to 24.24.0 (line 379), but the replay image is only "the official Node 24 image, selected by content hash". Nothing says that the image must contain 24.24.0, and no listed check compares the two versions.
*   **Rationale:** `rule-values.test.ts` and `evaluate.test.ts` compare rules with the host Node, while `VIOLATION` results come from the Node in the image. Spec section 8.1 requires replay under the pinned Node runtime. The `toolchain` part of the receipt lists one Node version, so a reader could assume that it also applies to replay.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say that the image digest must belong to Node 24.24.0, and have `container.test.ts` check `process.version` in the image against the lock file.

### [design-5-4] Steps 4 and 5 are declared parallel, but step 5 needs a module that step 4 creates [`design`] - Severity: Nit
*   **Affected Scope:** Lines 847-847 as of round 5 (Order of work)
*   **Discrepancy Description:** Step 4 creates `src/toolchain.ts`, which loads the host configuration and the lock file. Step 5 must pass `container.test.ts`, and the container code needs `containerPath` from the host configuration and `replayImage` from the lock file.
*   **Rationale:** With the steps run in parallel, step 5 has no defined way to get the container program and image, so it must wait for part of step 4 or duplicate that code.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move `src/toolchain.ts` into step 3 or a small step before both, or state that the container part of step 5 starts after `src/toolchain.ts` exists.

### [readiness-5-3] No rule selects the reported violation when several exist [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 694-694 as of round 5 (Tool source: src/evidence/replay.ts; also lines 571 and 594)
*   **Discrepancy Description:** Replay runs all Silicon counterexamples and then up to 1,000 candidates. The receipt holds one witness, one concreteOutcome and one clauseId, and the target has one reason code. The plan does not say which failing input is reported when several fail, or which clause is named when one input breaks several. Some inputs may give RUNTIME_ERROR and others POSTCONDITION_VIOLATED.
*   **Rationale:** The choice changes the reason code, and reproduce compares reason codes (line 618).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the rule, for example: use the first failing input in run order, with counterexamples in the order of the runner's errors list, and name the first false ensures clause by index.

### [readiness-5-4] Allowed positions and contents of old(...) are incomplete [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 685-685 as of round 5 (Tool source: src/frontend/contracts.ts; also line 437)
*   **Discrepancy Description:** The contract rules allow result in ensures and allow old(...), but do not say whether old(result), nested old, or old inside requires is accepted. The lowering table turns old(e) into e, so old(result) would silently become r_result. The test list for contracts.test.ts does not include these cases.
*   **Rationale:** result has no entry-state value, so accepting old(result) gives a clause without a clear meaning. The implementer must decide each case.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that result inside old(...) gives INVALID_CONTRACT, and state the rule for nested old and for old in requires. Add the cases to contracts.test.ts.

### [readiness-5-5] check-env and reproduce have no defined output for early failures [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 616-618 as of round 5 (Interfaces: Commands)
*   **Discrepancy Description:** check-env prints ready, replay and tools. The text defines exit code 3 for a missing or mismatched proof tool, but not what is printed when the host configuration is missing or invalid, which is the INVALID_HOST_CONFIG case at line 598. reproduce prints match and differences, but its output is not defined for a missing bundle directory, an unreadable receipt or an invalid host configuration.
*   **Rationale:** A missing host configuration is the likely first run for a new user. schemas/command-output.schema.json must cover these results.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the JSON output and exit code for these cases, for example by adding a reasonCode field to both outputs.

### [readiness-5-6] Container settings are described but not given as exact arguments [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 238-238 as of round 5 (Replay container; also lines 404 and 680)
*   **Discrepancy Description:** The plan requires no network, a read-only root filesystem, no added privileges and a non-root user. It does not give the user ID, the mount points, or how host files are made readable to that user. The argument list for Podman and Docker is left to the implementer.
*   **Rationale:** These are security settings. A temporary directory that only the host user can read may also be unreadable to a different user in the container, so the user ID and the mounts need to be chosen together.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the full argument list that src/evidence/container.ts passes, including the user, the mounts and the resource limits, and note any difference between Podman and Docker.

### [readiness-5-7] The remainder formula is not written in the plan [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 160-160 as of round 5 (Values: bigint; also line 667)
*   **Discrepancy Description:** The division formula is written out, but the remainder rule is described only as adapted the same way. The entry for semantics/bigint.vpr also omits it. Gobra's version is (0 <= l || l % r == 0) ? l % r : l % r - (0 <= r ? r : -r), which does not have the same shape as the division rule.
*   **Rationale:** An implementer has to open the Gobra source to write js_bigint_mod, and the phrase used here suggests a different formula.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Write both function bodies in the plan, next to the emitted abs example or in the entry for semantics/bigint.vpr.

### [codebase-5-3] Steps 4 and 5 are said to be parallel, but step 5 needs a file created in step 4 [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 838-847 as of round 5 (Order of work)
*   **Discrepancy Description:** Step 4 creates `src/toolchain.ts`, which loads the host configuration and the lock file. Step 5 is done when `container.test.ts` passes. That test needs the container program path (`containerPath` in the host configuration, line 487) and the replay image digest (`replayImage` in the lock file, line 510). Line 847 says steps 4 and 5 can run in parallel.
*   **Rationale:** Two people following line 847 would either block on `toolchain.ts` or each write a loader for the same configuration.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move `src/toolchain.ts` to step 3, or say that step 5 starts after `src/toolchain.ts` from step 4 exists.

### [codebase-5-4] A replay error caused by Node's `bigint` size limit would be reported as `VIOLATION` [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 219-219 as of round 5 (How a status is chosen (also lines 160, 529, 566 and 594))
*   **Discrepancy Description:** Row 3 gives `VIOLATION` when a replayed input 'throws an error', and line 594 maps any thrown error to `RUNTIME_ERROR`. Lines 160 and 566 say Node's `bigint` size limit is an assumption and is not modeled. The harness reports only the error name (line 529), and in Node both division by zero and exceeding the size limit are a `RangeError`, so the host cannot tell them apart.
*   **Rationale:** After an unrelated obligation is rejected, an input that only hits the size limit would be reported as a source bug although the receipt excludes that case. It is rare in M1, which has no loops, but it needs only a chain of repeated squarings.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Count a thrown error as a violation only when it can be tied to a source division by zero, for example when a `source_division` obligation was rejected and the harness also reports that the message is the division-by-zero one. Otherwise record replay `failed`.

### [codebase-5-5] The §8 field `obligations[].diagnostic` is dropped without being listed as a change [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 533-533 as of round 5 (Interfaces: Obligations (also line 112))
*   **Discrepancy Description:** Spec §8 defines obligations as `{ id, kind, clauseId, sourceSpan, silverSpan, state, diagnostic }`. Line 533 lists every field except `diagnostic`. The replacement row at line 112 records the rename to `viperSpan` and the unused state, but not this removal. It lists a new `diagnostics` field, which line 554 defines for each target, not for each obligation.
*   **Rationale:** The spec applies wherever the design does not replace it, and the schemas reject unknown fields. The implementer cannot tell whether Silicon's message for a rejected obligation belongs in the obligation entry, in the target's `diagnostics`, or only in `runner-result.json`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Either add `diagnostic` to line 533 and define its content, or list its removal at line 112 and say where the message for a rejected obligation appears.

### [structural-5-1] Alternatives A to H say "Rejected by author" without a linked record [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 273-321 as of round 5 (Alternatives Considered)
*   **Discrepancy Description:** The reasons for rejection in Alternatives A to H (lines 279, 285, 291, 297, 303, 309, 315 and 321) start with "Rejected by author". Line 273 identifies that person only as the one named at the top of the document. No issue, discussion or PR is linked. The attribution rule applies if the author is also the repository maintainer, which the document does not state.
*   **Rationale:** The Alternatives Rule in the target standard says a rejection must not be attributed to a maintainer without linking their issue, discussion or PR. Each entry already gives a concrete technical or scope trade-off, so the main purpose of the rule is met. Only the unlinked attribution is open to objection.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

## Round 6

Status: resolved

Reviewers: design (completed, 9 findings), readiness (completed, 8 findings), codebase (completed, 10 findings), structural (completed, 3 findings)

### [design-6-1] Bundle does not record symbolic links or path lookups, so linked dependencies may not reproduce [`design`] - Severity: Major
*   **Affected Scope:** Lines 632-641 as of round 6 (Interfaces: Bundle and reproduce; Tool source: snapshot.ts)
*   **Discrepancy Description:** `source/` holds "every project and dependency file that the compiler read", and `reproduce` refuses links in a bundle. The document never says how a link inside the allowed folders is stored, or how the original path-to-target mapping is replayed. With pnpm or npm workspaces, `node_modules/foo` is a link to another folder. Module resolution checks that a file exists at the link path, resolves its real path, and may read the contents only at the real path. A bundle holding only read files would then have no file at the link path. The tests at lines 730 and 751 cover links that lead outside the project and a parent `node_modules` folder, but no link inside the allowed folders.
*   **Rationale:** Goal 5 and CUJ 4 promise that a saved bundle reproduces the same decisions. For a project with linked dependencies, `verify` can return `PROVED` while `reproduce` fails module resolution, reports `TYPE_ERROR` and exits with 3. Spec R-SEC-02 explicitly requires resolving symlinks, including pnpm store edges, and the design does not list this as replaced. The exact lookup sequence of the 7.1 API was not tested here; the gap in the bundle format is visible in the text.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Confirmed with TypeScript 7.1.2. The bundle now has links.json, which reproduce uses to answer real-path requests.
*   ***Proposed Edit:*** Record the filesystem answers the compiler relied on, not only file contents: at least a list of link path to target path inside `source/`, stored as data in the bundle and replayed by the snapshot filesystem. Alternatively, reject linked dependencies with a named reason code and list the limit. Add a linked `node_modules` package to `snapshot.test.ts` and `reproduce.test.ts`.

### [design-6-2] `reproduce` reports environment differences as a failed match [`design`] - Severity: Major
*   **Affected Scope:** Lines 641-641 as of round 6 (Interfaces: Commands (reproduce))
*   **Discrepancy Description:** `reproduce` returns 3 when any status or reason differs, and `toolchain` differences cover only the compiler and the locked tools. Two ordinary environment differences are not separated. (1) A bundle with status `VIOLATION` is reproduced on a host without a container runtime or image. Line 242 says `VIOLATION` cannot be reported there, so the status becomes `NOT_PROVED`. (2) The proof limit is wall-clock time (line 405), so a slower host can turn `PROVED` into `INCONCLUSIVE` / `TIMEOUT`. Both appear only as a `status` difference.
*   **Rationale:** CUJ 4 is about checking someone else's result. The reviewer cannot tell "my machine has no replay image" or "my machine is slower" from "the claimed result is wrong". `check-env` returns 0 without a container (line 639), so it gives no exit-code warning either.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add separate `item` values, for example `replay_unavailable` and `timeout`, or an `inconclusive` result distinct from `match: false`. Check replay availability before reproducing a bundle that contains a `VIOLATION`. State that the time limit depends on the host, and consider letting the reviewer raise it for a reproduction run.

### [design-6-3] Docker is offered as an isolation boundary, but no gate requires testing it [`design`] - Severity: Major
*   **Affected Scope:** Lines 541-553 as of round 6 (Interfaces: Replay)
*   **Discrepancy Description:** Lines 236 and 541 to 552 support Podman and Docker with nearly the same arguments. Line 553 says "Docker was not tried". `container.test.ts` (line 737), the CI entry (line 657), the M0 gate (line 248) and work step 5 (line 863) do not say which runtime is used or require both. M0 can therefore pass with Podman only while Docker remains accepted through `containerPath`.
*   **Rationale:** This container is the only protection between the project's code and the host. The design's own rule is that untested behavior stays disabled, and the two runtimes already need different flags and different removal commands.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Both engines stay, as the author approved. Each is accepted only after the full container test passes with it, and CI runs both.
*   ***Proposed Edit:*** Either support only Podman in M0 and M1 and reject other runtimes in `check-env`, or require the whole of `container.test.ts` to pass in CI once with each runtime before that runtime is accepted.

### [readiness-6-1] Witness values with the wrong type have run scope, but parameter types are known only per target [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 371-372 as of round 6 (Scope / Order of checks; Interfaces / Witness file (line 554) and reason-code table (line 610))
*   **Discrepancy Description:** Line 371 checks only the format of the witness file, in the run-level phase before the compiler version check. Line 610 also gives INVALID_WITNESS_FILE with scope Run when 'a value has the wrong type'. If this means a mismatch with the parameter type, it can be found only after target lookup and type resolution, which line 372 places in the per-target phase. The plan also does not say what happens when an argument list has the wrong length, or when a witness entry names a file and symbol that are not in contracts.json.
*   **Rationale:** The implementer must decide when to do this check, whether one bad tuple overrides the results of all targets, and how to treat wrong arity and unknown targets. These choices change statuses and exit codes.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State whether 'wrong type' means only an invalid tagged value or a mismatch with the parameter. For a mismatch, define the point in the check order and the scope (for example, target scope after the types check). Define the result for wrong arity, for a witness of an unlisted target and for duplicate entries, and add those cases to witness.test.ts.

### [readiness-6-2] Result is undefined when one replay input violates the contract and another makes replay fail [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 537-539 as of round 6 (Interfaces / Replay)
*   **Discrepancy Description:** Line 537 says that any error other than division by zero, or a returned value of another type, makes replay 'failed'. Line 412 says the same for a container timeout and that the status stays NOT_PROVED. Line 539 says that the first failing input in run order is reported, and status row 3 gives VIOLATION when replay found a violating input. All inputs run as one batch in one container, so one batch can contain both a valid violation and a later unmodeled error, timeout or output overflow.
*   **Rationale:** The same batch can give VIOLATION/violation_found or NOT_PROVED/failed, depending on the implementer's choice. The status is part of the public result and is compared by reproduce.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the precedence. For example, state whether a violation from a complete, validated output line counts even if another input fails, and whether the harness continues after an unmodeled error. Add a mixed-batch case to replay.test.ts and decision.test.ts.

### [readiness-6-3] No rule for telling whether containerPath is Podman or Docker [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 541-552 as of round 6 (Interfaces / Replay; Host configuration (line 495))
*   **Discrepancy Description:** The start command needs --read-only-tmpfs=false only for Podman, and the removal command also differs (rm --force --time=0 for Podman, rm --force for Docker). The host configuration has only one optional field, containerPath, and no engine field. The document does not say how container.ts finds out which engine the path refers to.
*   **Rationale:** The implementer must choose a detection method, such as the file name, the version output or a new configuration field. A Podman program installed under the name docker makes a file-name check wrong, and the read-only tmpfs setting would then be omitted.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add an explicit engine field to the host configuration, or define one exact detection command and how its output is read. Define the result for an unrecognized engine and add a test.

### [readiness-6-4] Accepted function modifiers and export forms are not listed [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 361-367 as of round 6 (Scope / M1 accepts and M1 rejects)
*   **Discrepancy Description:** The check is described as a list of allowed syntax kinds, declaration keywords, modifiers and operators, and everything not listed is rejected. The accepted list names no modifiers, not even export, although CUJ 1 needs it. It does not decide export default functions, type parameters or overload signatures. Line 718 allows export lists in replay modules, so a target can be exported under another name, but the plan does not say which name goes in the replay input's 'export' field (line 537).
*   **Rationale:** The allowlist in subset.ts is the main protection against false proofs, and the implementer would have to complete it alone. The replay export name is also a decision left open.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the accepted modifiers exactly (for example, only export) and state the result for export default, declare, type parameters and overloads. State whether a function exported through an export list, including with 'as', counts as exported for replay, and how its export name is found.

### [codebase-6-1] No status or reason code for a TypeScript compiler crash or an unexpected Viper-TS failure [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 600-625 as of round 6 (Detailed Implementation Plan / Interfaces (reason code table))
*   **Discrepancy Description:** The TOOL_ERROR codes are INVALID_HOST_CONFIG, TOOL_MISSING, TOOL_HASH_MISMATCH, RUNNER_FAILED, RESULT_INCONSISTENT and EVIDENCE_WRITE_FAILED. None covers the native TypeScript process crashing, closing its connection or throwing a protocol error, or an uncaught exception in Viper-TS itself. RUNNER_FAILED is target scoped and defined only as 'no valid result file, or outcome internal_error'. Row 8 of the status table is applied per target after the frontend has finished, so it does not cover the project-loading stage.
*   **Rationale:** The 7.1 API talks to a separate process: the supplied type file imports ClientSpawnOptions and ClientSocketOptions and models every call as a protocol request. A crash there is a realistic failure at run scope. SPEC section 8 requires a receipt with a terminal state for such errors, and line 720 says verify.ts always produces a receipt. The implementer would have to invent a reason code, its scope and its exit behavior, and the receipt schema fixes the allowed codes.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a run-scoped TOOL_ERROR code, for example COMPILER_FAILED, for a failed TypeScript API session, and state which code an unexpected internal exception gets. Add both to the schema and to decision.test.ts.

### [codebase-6-2] 'Stops on type errors' does not say which of the API's separate diagnostic sets are checked [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 708-708 as of round 6 (Target Files / src/frontend/project.ts)
*   **Discrepancy Description:** project.ts 'stops on type errors', but the plan does not name the diagnostic calls or say which result maps to TYPE_ERROR and which to INVALID_PROJECT. In the 7.1.2 types, Program exposes seven separate calls that could matter: getSyntacticDiagnostics, getBindDiagnostics, getSemanticDiagnostics, getProgramDiagnostics, getGlobalDiagnostics, getConfigFileParsingDiagnostics and getDeclarationDiagnostics.
*   **Rationale:** The design treats visible type errors as a soundness rule (line 379). Bind, program-wide and global diagnostics each have their own call, so an implementer who calls only getSemanticDiagnostics could accept a project that the compiler reports as invalid. The split between TYPE_ERROR (line 612) and INVALID_PROJECT (line 608) is also left to the implementer for configuration and option diagnostics.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the exact diagnostic calls that must return no errors, and map each to TYPE_ERROR or INVALID_PROJECT. Add a case per mapped set to project.test.ts and check the calls in typescript-api.test.ts.

### [codebase-6-3] The Z3 build to pin is not decided [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 390-390 as of round 6 (Fixed choices (Z3 row))
*   **Discrepancy Description:** The table gives only 'Z3 4.13.3, the version used in the trial'. Node is identified as the official Linux x64 build and Java as Eclipse Temurin, but no distribution is named for Z3. The lock file records the SHA-256 of one Z3 file (lines 501 and 516) and has a url only for the runner JAR. CI must 'download the pinned tools' (line 657).
*   **Rationale:** Builds of the same version have different bytes, so the version does not determine the hash. The trial logs show the binary was /usr/bin/z3, a system-installed file, not a downloaded release. The implementer must choose between a distribution package and an upstream release. A user who installs the other build gets TOOL_HASH_MISMATCH, and the trial results do not automatically describe the chosen binary.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the exact Z3 artifact and its download location, for example a specific upstream release archive for Linux x64. Say that the trials are repeated with it if it differs from /usr/bin/z3.

### [design-6-4] The container runtime is trusted but not recorded [`design`] - Severity: Nit
*   **Affected Scope:** Lines 497-505 as of round 6 (Interfaces: Tool checks)
*   **Discrepancy Description:** The "Tool checks" table, the lock file example (lines 509 to 519) and the receipt's `toolchain` field (line 585) cover the image but not the Podman or Docker program or its version. The trusted-tools assumption at line 589 also omits it.
*   **Rationale:** A `VIOLATION` depends on the runtime starting the named image with the requested isolation. Line 262 says that trusted tools are listed in every receipt, but this one is missing.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Record the runtime's name and version in `toolchain` and `replay.executionIdentity`, and name it in the trust assumption. It does not need a pinned hash if the document says why.

### [design-6-5] Cost text describes quadratic growth while the measured path count doubles [`design`] - Severity: Nit
*   **Affected Scope:** Lines 189-189 as of round 6 (Records and shared objects: Cost)
*   **Discrepancy Description:** The paragraph first says that the number of comparisons grows with the square of the number of parameters. It then reports 4, 8, 16, 32 and 64 paths for three to seven parameters. I confirmed those counts in the trial outputs. They double with each added parameter, which is exponential growth in the measured range.
*   **Rationale:** A reader may take the quadratic statement as the scaling limit of the chosen encoding. The path count is the figure relevant to proof time, and it is also the basis for comparing this choice with Alternatives D and F.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say directly that the explored paths doubled with each parameter in the trial, and keep the quadratic statement only as a description of the size of the generated conditions.

### [design-6-6] Operand type rule does not say how literal and narrowed types are handled [`design`] - Severity: Nit
*   **Affected Scope:** Lines 363-365 as of round 6 (Detailed Implementation Plan: Scope (Types))
*   **Discrepancy Description:** Operands must have the types listed in `rules.json`, which are only `bigint` and `boolean`. The checker gives literal types to many accepted operands, for example `0n` in `x < 0n` and `false` in `a ? b : false`. It can also narrow a variable after a comparison. The text explains widening only for a variable without a written type, and says a literal type such as `0n` gives `UNSUPPORTED_TYPE` for declarations.
*   **Rationale:** An implementer who compares the type from `getTypeAtLocation` with the signature would reject accepted corpus functions such as `true-abs`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that expression types are computed from the declared variable types and the rule signatures, or that literal types are first converted to their base type (`getBaseTypeOfLiteralType` exists in the 7.1.2 API). Add a narrowed variable to the accepted examples in `subset.test.ts`.

### [design-6-7] Module format rule accepts `.cts` files in a package with `"type": "module"` [`design`] - Severity: Nit
*   **Affected Scope:** Lines 708-708 as of round 6 (Tool source: project.ts)
*   **Discrepancy Description:** For `node16` to `nodenext`, a file is accepted if it is `.mts` or if the nearest `package.json` has `"type": "module"`. A `.cts` file in such a package meets the second condition, but it always compiles to CommonJS.
*   **Rationale:** The replay folder and harness assume ES modules (line 552), so the file would pass the format check and then fail or behave differently in replay, instead of getting `UNSUPPORTED_COMPILER_OPTIONS`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Exclude `.cts` explicitly, or decide from the module format that the compiler reports for the file (`getSourceFileMetadata` or `getModeForUsageLocation` may help). Add one `.cts` case to `project.test.ts`.

### [design-6-8] A shared `tsconfig` in a parent folder is refused, but this limit is not stated as one [`design`] - Severity: Nit
*   **Affected Scope:** Lines 706-706 as of round 6 (Tool source: snapshot.ts)
*   **Discrepancy Description:** Outside the project root, the snapshot may read only `node_modules` folders, `package.json` files and the compiler's library files. A project whose `tsconfig.json` extends a base file in a parent folder, or includes source from a sibling folder, therefore gets `INVALID_PROJECT` or `TYPE_ERROR`. The project root is always the folder of the given `tsconfig.json` (line 493), so the user cannot widen it.
*   **Rationale:** This is a common layout in repositories with several packages. The standard asks the document to call out its own constraints, but this one appears only in a file table and a test description, not in Non-Goals or Risks.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the limit to Non-Goals or the risk table, and make the diagnostic name the refused path. If such projects should work, let the host-side user name a wider root explicitly.

### [design-6-9] Test files are never type-checked [`design`] - Severity: Nit
*   **Affected Scope:** Lines 652-652 as of round 6 (Repository setup (M0))
*   **Discrepancy Description:** `tsconfig.json` has `include` set to `["src"]`, and the test scripts run the TypeScript test files directly with `node --test` (line 388). Node removes the types without checking them, and no listed script checks `tests/`.
*   **Rationale:** A test that uses a renamed field or a wrong status string can pass silently. The tests are the main evidence for the translator.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a second configuration that includes `src` and `tests` with `noEmit`, and run it in `build` or in CI.

### [readiness-6-5] Corpus manifest cannot express the expected result of a run with no targets [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 754-754 as of round 6 (Tests / corpus/manifest.json; case reject-duplicate-key (line 811))
*   **Discrepancy Description:** The 'expected' field holds a status and reason for each target. The reject-duplicate-key case breaks the format of contracts.json, which has run scope (line 609), and line 598 says that 'targets' is then empty. There is no target entry to compare, and the manifest has no field for the run's own status and reason.
*   **Rationale:** With a per-target list only, the expected INVALID_CONTRACT result cannot be recorded, or the comparison passes against an empty list.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the expected run status and reason to 'expected' and compare them in corpus.test.ts for every case.

### [readiness-6-6] 'Next rule' in the wrong-rule test has no definition for the last rule of a type group [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 880-880 as of round 6 (Verification Plan / Wrong rules are caught)
*   **Discrepancy Description:** The wrong rule is 'the next rule with the same operand and result types'. In the order of the rule table, remainder has no later rule with bigint operands and a bigint result, and not-equal has no later rule with a boolean result. The trial script vpr/e/gen.mjs wraps to the first rule of the group, but the document does not say so.
*   **Rationale:** The implementer must guess the replacement for these rules, and the test is a gate for step 9.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that the search wraps to the first rule with the same signature, in the order of rules.json.

### [readiness-6-7] Z3 stand-ins are not in the file list [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 734-736 as of round 6 (Tests / runner.test.ts and tests/backend/fixtures/)
*   **Discrepancy Description:** runner.test.ts needs two executable Z3 stand-ins: one that never answers, and one that passes data to the real Z3 until the first check after startup. The fixtures row lists only .vpr files, and no other row names the stand-ins or says that the test generates them.
*   **Rationale:** The standard asks for an explicit list of files that can serve as a write allowlist.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the two stand-in files with their paths to the table, or state that runner.test.ts writes them to a temporary directory.

### [readiness-6-8] Output for invalid arguments is defined only for verify [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 639-642 as of round 6 (Interfaces / Commands)
*   **Discrepancy Description:** Line 642 gives a status, reason code and exit code 2 for invalid arguments. Only verify has an output object with status and reasonCode. The output shapes defined for check-env and reproduce have no place for INPUT_ERROR / INVALID_ARGUMENTS, and an unknown or missing command has no defined output. Step 1 of the order of work already implements this path.
*   **Rationale:** The implementer must invent a shape that command-output.schema.json then has to include.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define one JSON object for argument errors that applies to every command and to a missing or unknown command.

### [codebase-6-4] Receipt and bundle contents are undefined when Viper-TS kills the runner [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 592-633 as of round 6 (Interfaces (receipt `backend` field and Bundle))
*   **Discrepancy Description:** backend.decision is defined as the runner's outcome, and runner-result.json is listed as always present in targets/<n>/. When the process limit is reached (lines 406 and 535), Viper-TS stops the runner and there may be no result file, so there is no outcome, observedMembers or runner elapsedMs. The plan does not say what these fields contain.
*   **Rationale:** This is an expected INCONCLUSIVE / TIMEOUT path with its own test (line 734). The receipt and runner-result schemas need a definite rule for it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that these fields are omitted, or give fixed values, when the runner was stopped. Mark runner-result.json as present only when the runner wrote one.

### [codebase-6-5] Runner shutdown and exit behavior are not specified [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 198-207 as of round 6 (JVM runner; runner/.../Main.scala (line 667))
*   **Discrepancy Description:** The runner follows Gobra's create, initialize, verify, stop pattern. In the cited Gobra file, stop() is called only on the normal path and is skipped when verify throws. The plan does not require stop() in a finally block or an explicit process exit, and it does not define the runner's exit codes although the receipt records exitCode.
*   **Rationale:** Silicon's own runner calls stop() in a finally block and then sys.exit. Its comment says this seems necessary to make sure Z3 terminates after --timeout. Copying Gobra's pattern as written could leave Z3 or worker threads alive after an error, so the run would wait for the process limit and could be recorded as TIMEOUT when the cause was an internal error.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Require stop() in a finally block, then an explicit exit after the result file is written, and list the runner's exit codes.

### [codebase-6-6] The Silver entry point for parsing the .vpr file is not named [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 200-200 as of round 6 (JVM runner; SiliconRun.scala (line 668))
*   **Discrepancy Description:** The runner 'first calls Silver's parser and type checker', but the plan does not name the class or phases to use.
*   **Rationale:** The rest of SiliconRun.scala is adapted from a cited file, but this step has no upstream example in the plan. ViperFrontendAPI, which SiliconFrontendAPI mixes in, overrides the phases to consistency check and verification only, so the adapted API cannot do the parsing. The choice also decides how parse and type errors are collected for input_error.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the Silver frontend class and phases to call, and how their errors become input_error.

### [codebase-6-7] The order of work does not place semantics/rules.json or the schemas [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 859-869 as of round 6 (Order of work)
*   **Discrepancy Description:** No step says when semantics/rules.json, the schemas or corpus/manifest.json are written. subset.test.ts must pass in step 8, but it fails if a rule in rules.json has no neighbor (line 824), and operand types are read from rules.json (line 365). Step 9 is the first step whose description concerns the rules.
*   **Rationale:** A reader following the steps literally reaches the step 8 completion check without a required input file.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add rules.json and its schema to step 8. State that each schema is created in the step that first reads it.

### [codebase-6-8] The Z3 stand-ins have no file entry [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 734-736 as of round 6 (Target Files / Tests)
*   **Discrepancy Description:** runner.test.ts needs two stand-in Z3 programs, one of which forwards traffic to the real Z3 until the first check after startup. The fixtures row lists only .vpr files, and no other row says where the stand-ins live or whether the test generates them.
*   **Rationale:** The standard asks for an explicit list of files to create. These helpers contain real logic, and the timeout classification depends on them.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the two stand-in files to the table with their behavior, or state that the test writes them to a temporary directory.

### [codebase-6-9] check-env output omits spec fields without recording the change [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 639-639 as of round 6 (Interfaces / Commands)
*   **Discrepancy Description:** SPEC section 9 says check-env reports the confinement or trust mode and the enabled profile. The defined output has ready, replay and tools only. The replacement table (lines 105-112) does not list this difference.
*   **Rationale:** Line 6 says the spec applies to everything the README does not decide, and line 852 updates the spec only from that table. The two documents would therefore still disagree after step 7.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the profile (m1) and the confinement mode to the output, or add a row to the replacement table that drops them.

### [codebase-6-10] Allowed values for the corpus manifest fields `origin` and `group` are missing [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 754-754 as of round 6 (Target Files / Tests (corpus/manifest.json))
*   **Discrepancy Description:** The manifest requires origin and group for each case, and corpus.schema.json must validate them, but the plan gives no allowed values. Goal 1 (line 36) also refers to cases 'marked `prove`', while the manifest records an expected status and reason instead.
*   **Rationale:** SPEC section 11 says the manifest records categories used for the v1 minimum counts, so these values matter later. The implementer has to choose them.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the values of group and origin, and reword Goal 1 to 'cases whose expected status is PROVED'.

### [structural-6-1] Behavior rules are defined only inside cells of the file table [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 706-718 as of round 6 (Target Files to Create/Modify > Tool source)
*   **Discrepancy Description:** Several normative rules appear only in the 'What and why' column of the file list, not in Scope, Fixed choices or Interfaces. Examples: the accepted compile targets and module formats (line 708), the contract clause language (line 709), the witness candidate order (line 717) and the replay eligibility rule (line 718). The reason-code table (line 603) says the compile target or module format 'does not meet the rules' but does not say where those rules are. The Scope bullet on compiler options (line 379) covers only `strict` and `noCheck`.
*   **Rationale:** These rules decide which projects and contracts are accepted and when `VIOLATION` can be reported. A fresh reader looks for them in Scope or Interfaces. In a table cell they are one long paragraph that cannot be structured as a list or linked to.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move these rules to short subsections under Scope or Interfaces (for example 'Compiler options', 'Contract clauses', 'Witness search', 'Replay eligibility'). Keep one sentence and a pointer in each file row.

### [structural-6-2] The Interfaces section uses bold labels where cross-references need headings [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 489-642 as of round 6 (Interfaces)
*   **Discrepancy Description:** This section of about 150 lines has no subheadings. Its topics are bold run-in labels: Project root, Host configuration, Tool checks, Runner JAR, Runner, Replay, Witness file, Obligations, Receipt, Exit codes, Bundle, Commands. Other text refers to some of them by name as if they were sections: 'the keys shown under "Receipt"' (line 112), 'see "Bundle"' (line 584) and 'See "Tool checks"' (line 622).
*   **Rationale:** The labels do not appear in an outline and cannot be linked to, so the references are hard to follow. The neighboring section 'Target Files to Create/Modify' already uses H4 headings for its parts, so the two are inconsistent.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change the bold labels in Interfaces to `####` headings. The existing references then name real headings and can become links.

### [structural-6-3] Rejections are attributed to the author without a linked record [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 273-321 as of round 6 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H each say 'Rejected by author'. Line 273 identifies the author but links no issue, discussion or PR. The Target Standard says a rationale must 'not attribute a rejection to a maintainer without linking their issue, discussion, or PR'.
*   **Rationale:** The document does not say whether the author is also a maintainer. If so, this wording breaks the Alternatives Rule as written. The effect is small, because every entry also gives a concrete technical or scope trade-off, which is the main thing the rule requires.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

## Round 7

Status: resolved

Reviewers: design (completed, 3 findings), readiness (completed, 8 findings), codebase (completed, 3 findings), structural (completed, 2 findings)

### [readiness-7-1] The values of the runner's error `kind` and `reason` are not defined [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 578-621 as of round 7 (Interfaces: Runner; Matching errors to obligations)
*   **Discrepancy Description:** The result table lists `kind` and `reason` as fields but gives no values or encoding. Line 621 then matches on kind in prose: 'a failed postcondition fits `postcondition`, and a failed function precondition fits the two division kinds'. Silicon's own output in the trial uses a combined ID such as `postcondition.violated:assertion.false` (ce-variables.co). The document does not say whether `kind` is that Silver ID, the Scala class name, or a name chosen by Viper-TS. It also does not name the value for a failed function precondition, or for the parse, type and consistency errors.
*   **Rationale:** This is the contract between ResultJson.scala, runner-result.schema.json and the TypeScript code that matches errors to obligations. The decision to report PROVED, NOT_PROVED or RESULT_INCONSISTENT depends on it. The implementer must invent the values.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the source of each field, for example 'kind is Silver's `AbstractVerificationError.id`, reason is the reason's `id`'. List the exact strings that match `postcondition` and the two division kinds, and the strings used for `input_error`, `timeout` and `internal_error` entries.

### [readiness-7-2] Several receipt and bundle fields have no JSON shape [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 632-700 as of round 7 (Interfaces: Receipt; Bundle)
*   **Discrepancy Description:** Schemas reject unknown fields (line 527), but the content of several fields is described only in prose. Examples: `diagnostics` ('source locations and messages', keys not named); `options` for the run ('all command options'); `claim.inputDomain` ('the type of each parameter', object or list not stated); `claim.assumptions` (no fixed text or IDs for the four entries); `claim.preconditions` and `claim.postconditions` ('the clauses as written, with their IDs'); `replay.concreteOutcome` and `replay.executionIdentity`; and each entry of `replay.json` ('lists every input that was run with its result'). Spec section 8 gives names only, so it does not fill these gaps.
*   **Rationale:** `receipt.schema.json` and `replay.schema.json` are M0 deliverables and the receipt is the tool's public output. The Zero-Decision Rule does not allow the implementer to design these schemas.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one complete example receipt for the `abs` target, one target entry with a `VIOLATION`, and one `replay.json` example. State the keys of a diagnostic and the exact assumption strings or IDs.

### [readiness-7-3] The 'clean environment' for child processes is not specified [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 774-774 as of round 7 (Target Files: Tool source, src/process.ts)
*   **Discrepancy Description:** `src/process.ts` starts programs 'with a clean environment', but the document does not list which variables are kept or set. The same module starts Java and Podman or Docker. Rootless Podman normally depends on variables such as `HOME`, `XDG_RUNTIME_DIR` and `PATH`, and a Docker client can depend on `DOCKER_HOST`. No line of the target names the variables to pass.
*   **Rationale:** An empty environment is likely to break the container step, while passing everything defeats the purpose. Spec R-SEC-03 requires sanitizing JVM options, `NODE_OPTIONS` and `PATH`. The implementer would have to make this security decision.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add an allowlist for each program, for example fixed `PATH` and `LANG` for the runner, plus the exact host variables passed to Podman and Docker. Add a test case to `process.test.ts` that checks a variable outside the list is not passed.

### [readiness-7-4] `tsconfig.test.json` inherits a `rootDir` that excludes the tests [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 725-726 as of round 7 (Target Files: Repository setup)
*   **Discrepancy Description:** `tsconfig.json` sets `rootDir` to `src`. `tsconfig.test.json` extends it, includes `src` and `tests`, and sets only `noEmit`. An inherited `rootDir` still applies, so TypeScript normally reports files in `tests` as outside `rootDir` (TS6059), also with `noEmit`. This is based on known TypeScript behavior; it was not run with 7.1.2 in this review.
*   **Rationale:** The `build` script runs `tsc -p tsconfig.test.json` first (line 395), so the build would fail as soon as the first test file exists, in step 2. The plan as written does not give the implementer a working configuration.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that `tsconfig.test.json` overrides `rootDir` with `.`, and confirm it with the pinned compiler.

### [codebase-7-1] tsconfig.test.json inherits rootDir `src` but includes `tests` [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 725-726 as of round 7 (Target Files to Create/Modify: Repository setup (M0))
*   **Discrepancy Description:** `tsconfig.json` sets `rootDir` to `src`. `tsconfig.test.json` extends it, includes `src` and `tests`, and is specified to set only `noEmit`. It therefore inherits `rootDir: src` while including files outside that folder. TypeScript normally reports this as an error (TS6059, file is not under 'rootDir'), and `noEmit` does not normally suppress it. The plan has no `rootDir` override. This review compared the two configuration rows; it did not run TypeScript 7.1.2 on them.
*   **Rationale:** Line 395 makes `tsc -p tsconfig.test.json` the first step of `npm run build`. The build would fail as soon as step 2 adds the first test file, and the implementer would have to change a specified configuration. That breaks the requirement for a buildable state after each phase.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State in the `tsconfig.test.json` row that it also sets `rootDir` to `.` (the repository root). Alternatively, confirm with 7.1.2 that the inherited value is accepted and record that.

### [structural-7-1] Alternatives A to H use 'Rejected by author' without a link, against the Alternatives Rule [`structural`] - Severity: Major
*   **Affected Scope:** Lines 280-328 as of round 7 (Alternatives Considered)
*   **Discrepancy Description:** The Reason for Rejection in Alternatives A to H (lines 286, 292, 298, 304, 310, 316, 322, 328) starts with 'Rejected by author:' and links no issue, discussion or PR. Line 280 also says that for A, G and H the author gave no reason and that the entry supplies the deciding trade-off, yet lines 286, 322 and 328 still present that reason as the author's.
*   **Rationale:** The Target Standard says rejection rationales 'must not attribute a rejection to a maintainer without linking their issue, discussion, or PR'. This assumes the document's author counts as a maintainer; the introduction in line 280 identifies the author but does not provide the required link. The technical trade-offs themselves are present and concrete, so only the attribution fails the rule.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [design-7-1] Mapping solver 'unknown' to NOT_PROVED departs from the spec but is not in the replacement table [`design`] - Severity: Nit
*   **Affected Scope:** Lines 104-114 as of round 7 (Technical Plan / Decisions (replacement table); also line 234 and line 927)
*   **Discrepancy Description:** Line 234 says that when Z3 gives up on an assertion the status is NOT_PROVED, because Silicon gives the same message as for a false assertion. SPEC-DRAFT.md section 8 defines INCONCLUSIVE as 'Unknown, timeout, exhausted budget, ...' and says NOT_PROVED means the backend rejected an obligation. The replacement table at lines 106-114 lists the spec parts that this design replaces, and this change is not among them.
*   **Rationale:** Line 6 says the spec applies to everything the README does not decide, so an unlisted difference leaves two conflicting rules in force. The difference is visible to consumers: NOT_PROVED gives exit code 1 and INCONCLUSIVE gives exit code 2. Line 927 updates the spec only from the replacements listed under 'Decisions', 'so the two documents agree', so this conflict would remain after M0.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a row to the replacement table: spec section 8, INCONCLUSIVE for solver 'unknown', is replaced by NOT_PROVED, because Silicon does not separate the two cases. Refer to line 234 for the trial evidence.

### [design-7-2] The fallback for the alias cost is worse on the design's own numbers, and Silicon's option for this problem is not mentioned [`design`] - Severity: Nit
*   **Affected Scope:** Lines 191-191 as of round 7 (Records and shared objects / Cost; also Alternative D (lines 300-304) and the risk row at line 273)
*   **Discrepancy Description:** If the M3 benchmark shows that conditional permissions are a significant bottleneck, the only follow-up named is case splitting (line 191 and Alternative D). By the document's own figures, conditional permissions explore 16 paths for five parameters, while case splitting needs 52 separate proofs. The fallback therefore grows faster than the approach it would replace. The pinned Silicon configuration also has an option aimed at this cost, '--conditionalizePermissions', which rewrites 'b ==> acc(x.f, p)' to 'acc(x.f, b ? p : none)' to reduce the number of symbolic execution paths (silicon-Config.scala lines 717-723, marked experimental). The document does not mention it.
*   **Rationale:** The risk 'Many parameters share a property' has only '--exhaleMode=1' and a benchmark as mitigation, so the action after a bad benchmark result matters. The standard asks for viable alternatives to be evaluated and for scalability limits to have a mitigation. Alternative F already states the preference that 'Silicon's own option should solve this'. The effect is limited, because M3 gets its own design.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add '--conditionalizePermissions' to the M3 benchmark as a candidate, with its experimental status and the need to run the full corpus with it. State why case splitting could still help despite the larger count (for example smaller independent proofs), or remove it as the named fallback.

### [design-7-3] tsconfig.test.json inherits rootDir 'src' but includes 'tests' [`design`] - Severity: Nit
*   **Affected Scope:** Lines 725-726 as of round 7 (Target Files to Create/Modify / Repository setup (M0); also the build script at line 395)
*   **Discrepancy Description:** tsconfig.json sets 'rootDir' to 'src'. tsconfig.test.json extends it, includes both 'src' and 'tests', and is described as setting only 'noEmit'. The inherited 'rootDir' then does not contain the test files. TypeScript releases before 7 report error TS6059 ('rootDir' is expected to contain all source files) for this setup, also with 'noEmit'. I did not run 7.1.2, so its behavior is not confirmed.
*   **Rationale:** 'npm run build' starts with 'tsc -p tsconfig.test.json' (line 395), and step 1 of the order of work is done only when the build passes. If 7.1.2 keeps the check, the build fails as soon as a test file exists.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Confirmed with TypeScript 7.1.2: error TS6059. The test configuration now sets rootDir.
*   ***Proposed Edit:*** State that tsconfig.test.json also overrides 'rootDir' with '.', or confirm with 7.1.2 that the inherited value is accepted.

### [readiness-7-5] `selectedMembers` and the name of the precondition method are not defined [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 494-494 as of round 7 (Lowering and Viper output; also Receipt (line 650) and Runner (line 577))
*   **Discrepancy Description:** `checkedMembers` contains methods and functions, and a missing method gives `RESULT_INCONSISTENT`. The document does not say whether `selectedMembers` contains only `m_<name>` or also the helper functions `js_bigint_div` and `js_bigint_mod`. It also does not name the method in the precondition program, although status row 1 applies the expected-method check to tool results.
*   **Rationale:** The choice changes the receipt content and what counts as a complete check. Two implementers could produce different receipts for the same run.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the expected member list for the main program and for the precondition program, including whether helper functions must appear in it, and give the precondition method a name.

### [readiness-7-6] The reason code for an unreadable contract file is not stated [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 817-817 as of round 7 (Tests: tests/unit/cli.test.ts)
*   **Discrepancy Description:** The test must cover 'an unreadable contract file', but the reason code table (lines 658-685) does not say which code applies when the file given with `--contracts` or `--witnesses` is missing or cannot be read. `INVALID_CONTRACT` covers format, name, syntax and type rules; `INVALID_ARGUMENTS` covers a wrong command line. For `tsconfig.json`, the table does say that a missing file gives `INVALID_PROJECT`.
*   **Rationale:** The test assertion cannot be written without choosing a code.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add 'missing or unreadable' to the rows for `INVALID_CONTRACT` and `INVALID_WITNESS_FILE`, or name another code.

### [readiness-7-7] It is unclear whether compiler option rules use written or effective values [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 500-500 as of round 7 (Compiler options and errors)
*   **Discrepancy Description:** The project 'must have `strict: true`', a target of ES2020 or later, and `module` 'set to' one of a list. The text does not say what happens when an option is absent and the compiler uses its default, or when it comes from an extended configuration.
*   **Rationale:** Checking the written file and checking the options reported by the API can accept different projects. The implementer must choose, and `project.test.ts` tests each refused option.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State which values are checked and whether an absent `strict`, `target` or `module` is accepted, with one test case for each absent option.

### [readiness-7-8] The candidate list used for replay is not precise [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 793-793 as of round 7 (Target Files: src/evidence/replay.ts)
*   **Discrepancy Description:** Replay runs 'Silicon's counterexamples and then the candidates from `witness.ts`'. The witness search (lines 517-519) stops when it finds an input that fits. The document does not say whether replay uses only the candidates tried so far or the full list of up to 1,000, whether user witnesses are included, or whether they count toward the 1,000.
*   **Rationale:** The list decides which failing input is reported first (line 589) and whether a violation is found at all.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that replay continues through the full ordered list, name the position of user witnesses in it, and say what counts toward the 1,000 limit.

### [codebase-7-2] Name of the method in the precondition program is not specified [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 494-494 as of round 7 (Lowering and Viper output)
*   **Discrepancy Description:** The precondition program is described by its parameters, `requires` clauses and body `assert false`. Its method name is not given, and neither is whether it declares the `r_result` return value. The lowering table defines only `m_f` for the function itself.
*   **Rationale:** Lines 203 and 224 require the names in `checkedMembers` to be compared with an expected list, and `emit.ts` output is tested byte for byte. The implementer has to choose the name, although the standard asks for no open choices.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one sentence, for example: the method is also named `m_<f>` and has no return value. A three-line example would settle it.

### [codebase-7-3] Source of `z3Version` in the runner result is not specified [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 576-576 as of round 7 (Interfaces: Runner)
*   **Discrepancy Description:** The result must contain `siliconVersion` and `z3Version`. The supplied `Silicon.scala` exposes `Silicon.version`, but shows no equivalent value for the running Z3. In the trial output, the actual Z3 version appears only in a DEBUG log line (`Using Z3 4.13.3 located at ...`), and line 211 tells the runner to turn that logging off.
*   **Rationale:** The implementer must decide whether to run `z3 --version`, read an internal Silicon value or copy the lock file value. These differ in whether the field reports what was really run, which is the stated meaning of the row.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State how the runner obtains the value, for example by running the configured `--z3Exe` with `--version`. Otherwise drop the field, because the Z3 file hash is already checked against the lock file.

### [structural-7-2] Stray blank line splits the JVM runner bullet list [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 206-212 as of round 7 (JVM runner)
*   **Discrepancy Description:** Line 210 is a blank line between the nested failure-class bullets and the next top-level bullet. No other items in this list are separated by blank lines.
*   **Rationale:** In CommonMark, a blank line between two items makes the whole list loose, so renderers add paragraph spacing to every top-level item. This is an inconsistent list format; no content is lost.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Delete the blank line at 210.

## Round 8

Status: resolved

Reviewers: design (completed, 4 findings), readiness (completed, 7 findings), codebase (completed, 5 findings), structural (completed, 3 findings)

### [codebase-8-1] Z3 repeat trial did not give the same results: the 54-second run timed out [`codebase`] - Severity: Blocker
*   **Affected Scope:** Lines 397-397 as of round 8 (Detailed Implementation Plan / Fixed choices (Z3 row))
*   **Discrepancy Description:** The row says all trials were repeated with the official Z3 4.13.3 binary and "gave the same results", and that the largest one, nested conditions for seven parameters, "took 54 seconds". The recorded repeat run vpr/z/k7.co (k7.vpr is the seven-parameter nested-condition program) ends with "Silicon found 1 error in 53.79s: [0] Timeout occurred after 50 second(s)". The earlier run vpr/k7.out ended with "Silicon finished verification successfully in 45.58s". So 54 seconds is the time until a timeout, not until a proof.
*   **Rationale:** The document reports a proof result that the supplied evidence contradicts. It is used to justify the Z3 pin, and later readers would take the pinned binary as confirmed on every trial. No later successful k7 run is among the supplied files. In the other repeat outputs I compared, the success or failure outcome matched the earlier run.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** The text was based on a later run that had not been saved, so the reviewer saw only the timed-out run. The program was run alone again, proved in 51 seconds, and the output saved as z/k7-alone.co. The row now reports the timeout and both later runs.
*   ***Proposed Edit:*** Either rerun k7 with the pinned binary and a longer --timeout and report that result, or correct the text: all repeats gave the same outcome except the nested seven-parameter program, which reached its 50-second limit after succeeding in 46 seconds in the earlier run.

### [design-8-1] The claim that every trial gave the same result with the pinned Z3 is false: the largest one timed out [`design`] - Severity: Major
*   **Affected Scope:** Lines 397-397 as of round 8 (Fixed choices (Z3 row))
*   **Discrepancy Description:** The row says all trials were repeated with the official Z3 4.13.3 binary "and gave the same results, and the largest one, with nested conditions for seven parameters, took 54 seconds." The saved output of that rerun, vpr/z/k7.co (lines 212061-212064), says "Silicon found 1 error in 53.79s: [0] Timeout occurred after 50 second(s)". The 54 seconds is the time until the run was cut off, not the time of a finished proof. The earlier run with /usr/bin/z3 (vpr/k7.out, lines 791454-791456) did verify the program, in 45.58 s.
*   **Rationale:** The two results differ: a successful proof became a timeout. The row is the evidence for pinning this Z3 binary, and the document's own principle is that a timeout must never be presented as a success. Other reruns in the same folder were also slower (k6: 12.03 s before, 32.92 s after; n7: 9.47 s before, 18.27 s after). The logs do not show whether the binary or machine load caused this, so the default 60-second budget is less well supported than the text suggests.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Same as codebase-8-1.
*   ***Proposed Edit:*** Correct the row: state that the seven-parameter nested case timed out at a 50-second limit with the pinned binary and had passed in about 46 seconds with the earlier one. Alternatively, rerun it with a larger limit and without other load, then report the real result. State the timing differences for the conditional-permission cases as well.

### [readiness-8-1] No JSON library is chosen for the Scala runner [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 782-788 as of round 8 (Target Files to Create/Modify: JVM runner (M0))
*   **Discrepancy Description:** The runner must parse a JSON configuration (`siliconOptions`, line 573) and write a structured JSON result with nested errors, positions and counterexamples (lines 575-581). Neither the `runner/build.sbt` row, the `ResultJson.scala` row nor the 'Fixed choices' row for the JVM runner (line 396) says which JSON library to use, or that one already on the Silicon/Silver classpath is to be reused. The document does make this kind of choice explicit for ScalaTest (line 788) and for all Node packages (line 394).
*   **Rationale:** The Zero-Decision Rule names 'selecting a dependency' as a choice that may not be left to the implementer. The Scala standard library has no JSON support, so step 4 of the order of work cannot be done without this decision. It also affects the assembled JAR and its licence notices.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the library and version in the JVM runner row of 'Fixed choices' and in the `runner/build.sbt` row. Prefer one that the pinned Silicon or Silver build already brings in, and say so, as is done for ScalaTest.

### [codebase-8-2] Receipt `target` object differs from spec §8, and the change is not declared [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 632-659 as of round 8 (Interfaces / Receipt (also Decisions, line 115))
*   **Discrepancy Description:** Spec §8 defines `target` as { relativePath, symbol, sourceSha256, utf16Span, byteSpan }. The example at line 659 uses { file, symbol, span }. This renames relativePath, merges the two spans and drops sourceSha256. The replacement row at line 115 lists the receipt changes in detail but not this one, and the table "The §8 fields that need a definition in M1" has no `target` row.
*   **Rationale:** The spec applies wherever the README does not decide, and the document lists its deviations explicitly. An implementer writing receipt.schema.json, which rejects unknown fields, has two conflicting shapes and must choose one. The choice also decides whether the per-target source hash is recorded.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a `target` row to the field table with the exact fields, state whether sourceSha256 is kept, and add the change to the replacement row at line 115.

### [codebase-8-3] No reason-code scope for non-empty `effects` or `invariants` [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 515-515 as of round 8 (Input and evidence rules / Contract clauses (also reason-code table, line 711))
*   **Discrepancy Description:** The text says that in M1 `effects` and `invariants` must be empty, but does not say what happens when they are not. INVALID_CONTRACT has two scopes: "Run for the file's format; target for its clauses and names". contracts.schema.json follows the §4.2 format, in which non-empty lists are valid. So the check could sit in the schema and fail the whole run with an empty `targets` list, or in contracts.ts and fail one target. No listed test covers the case.
*   **Rationale:** The two readings give different receipts, and in a run with several targets one of them stops targets that would otherwise be proved. A user who follows the §4.2 effects format will reach this case in M1. The Zero-Decision Rule requires the plan to settle it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the reason code, its scope and which file performs the check, and add a case to tests/unit/contracts.test.ts.

### [codebase-8-4] `sourceSpan` is not defined for divisions inside contract clauses [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 610-628 as of round 8 (Interfaces / Obligations; IDs, positions and hashes)
*   **Discrepancy Description:** Each `/` or `%` in a clause gets its own `contract_division` obligation with a `sourceSpan`. The only rule for contract positions is that "for a clause" the position covers the clause text in contracts.json. It does not say whether a division's sourceSpan is the whole clause or only the division expression. It also does not say whether "clause text" includes the JSON quotes, or how offsets are mapped when the JSON string contains escapes.
*   **Rationale:** A clause such as `10n / x === 10n / x` (corpus case open-clause-division) produces two obligations. Under one reading they have the same sourceSpan, under the other they differ. This is visible in obligations.json, and the unspecified choice also decides whether a JSON-escape offset map is needed.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that a contract_division sourceSpan is either the whole clause or the division expression, whether the quotes are included, and how escapes are handled. Add the expected span to a test.

### [structural-8-1] The receipt's `target` object differs from spec §8, and the difference is not declared [`structural`] - Severity: Major
*   **Affected Scope:** Lines 637-659 as of round 8 (Interfaces > Receipt (also the replacement table, line 115))
*   **Discrepancy Description:** Spec §8 defines `target: { relativePath, symbol, sourceSha256, utf16Span, byteSpan }`. The example at line 659 uses `{ file, symbol, span }`, with no source hash. The replacement row at line 115 lists the other §8 renames and additions but not this one. The table "The §8 fields that need a definition in M1" (lines 639-654) has no row for `target`.
*   **Rationale:** Line 6 says the spec applies to everything the README does not decide, and line 115 presents itself as the list of §8 changes. An implementer writing `schemas/receipt.schema.json`, which rejects unknown fields, gets two incompatible shapes and cannot tell whether dropping `sourceSha256` was intended.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a `target` row to the receipt field table with its exact fields, and add the renames and the removal or retention of `sourceSha256` to the §8 row of the replacement table.

### [structural-8-2] Run-level failures with an empty `targets` list have no place for a diagnostic message [`structural`] - Severity: Major
*   **Affected Scope:** Lines 634-700 as of round 8 (Interfaces > Receipt (also Commands, line 749))
*   **Discrepancy Description:** `diagnostics` exists only inside each `targets` entry (line 637). Line 700 says `targets` is empty when the format of `contracts.json` is wrong or was not checked yet. The run-level part (line 636) has only `status`, `reasonCode` and `requestId` besides inputs, tools, artifacts and options. The `verify` output at line 749 has no message field either.
*   **Rationale:** For a run-scope `INVALID_CONTRACT`, such as a duplicate key, neither the receipt nor the documented command output can say what is wrong or where. The same applies to tool failures found before the contract file is checked. Line 115 states that messages are in `diagnostics`, which does not exist in these cases.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define a run-level `diagnostics` list in the receipt with the same `message` and `span` form, and include a message in the `verify` output when no receipt can be written.

### [design-8-2] The rule for unmatched errors does not exclude the precondition program [`design`] - Severity: Nit
*   **Affected Scope:** Lines 728-728 as of round 8 (Interfaces / Receipt, reason code table (RESULT_INCONSISTENT))
*   **Discrepancy Description:** RESULT_INCONSISTENT applies to "an error at a position that matches no obligation", without limiting this to the main proof. The precondition program (lines 494 and 519) normally fails with `assert.failed` on `assert false`. The matching rules at line 623 list only `postcondition.violated` and `application.precondition`, so this expected error matches no obligation.
*   **Rationale:** Read literally, each satisfiable or undecided precondition that reaches the precondition program gives TOOL_ERROR. That contradicts the witness search at line 521 and the expected result PRECONDITION_INHABITATION_UNKNOWN for `open-undecided-precondition`. The intent can be inferred, but `decision.ts` is specified from these tables.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Limit the unmatched-error rule to the main proof. State which errors are expected from the precondition program: `assert.failed` on its assertion, and `application.precondition` for a division in a `requires` clause. Both mean that impossibility was not proved.

### [design-8-3] The runner is not the only component outside TypeScript [`design`] - Severity: Nit
*   **Affected Scope:** Lines 139-139 as of round 8 (Components and data flow)
*   **Discrepancy Description:** The text says "The runner is the only component not written in TypeScript." The replay harness is `src/evidence/harness.mjs` (line 824), a plain JavaScript file that the build copies instead of compiling (line 395).
*   **Rationale:** The sentence contradicts the file plan. The harness runs beside project code and produces replay observations, so readers should know that the TypeScript build does not compile it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change the sentence to name both exceptions: the Scala runner and the JavaScript replay harness.

### [design-8-4] Rejections are attributed to the author without a link, and three reasons are not the author's [`design`] - Severity: Nit
*   **Affected Scope:** Lines 280-328 as of round 8 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H say "Rejected by author: <reason>" with no linked issue, discussion or PR. Line 280 also says that for A, G and H the author gave no reason and the entry names the deciding trade-off, yet those entries use the same "Rejected by author: ..." wording as the others.
*   **Rationale:** The target standard says rejection rationales must not attribute a rejection to a maintainer without linking their issue, discussion or PR. The technical trade-offs themselves are concrete, so this is a sourcing problem, not a missing evaluation. A reader who goes straight to entry A, G or H will take an inferred reason for the author's own.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Entries A, G and H now mark the reason as inferred. The author label itself stays; see structural-2-1.
*   ***Proposed Edit:*** State each rejection as a technical trade-off without the "Rejected by author" prefix, or link a record of the decision. At minimum, mark the reasons in A, G and H as inferred in the entries themselves.

### [readiness-8-2] The allowed-syntax rule and the type rule give different reasons for unsupported type annotations [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 370-381 as of round 8 (Scope: Types / M1 rejects everything else / Order of checks)
*   **Discrepancy Description:** Line 374 lists `number` among the constructs rejected by an allowlist of syntax kinds, and line 379 runs the syntax check before the type check. Read literally, a `number` or `any` keyword or a union in a type annotation is not on the list and gives `UNSUPPORTED_SYNTAX`. Line 370 and the corpus cases `reject-number` and `reject-any` (lines 923-924) require `UNSUPPORTED_TYPE`. The text does not say that type annotations are outside the syntax walk.
*   **Rationale:** Reason codes are asserted by the corpus and by `subset.test.ts`. An implementer who follows the allowlist and the check order literally produces the wrong code and has to work the exception out from the expected results.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that the syntax allowlist does not visit type annotations, including the optional-parameter `?`, and that these are judged only by the type check, which gives `UNSUPPORTED_TYPE`.

### [readiness-8-3] Obligation numbering and the owner of error matching are not defined [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 610-625 as of round 8 (Interfaces: Obligations / Matching errors to obligations)
*   **Discrepancy Description:** IDs are `<kind>:<n>` counted from 0 for each kind, but the counting order is not given for nested or multiple divisions (for example outer or inner first in `a / b / c`, or `requires` before `ensures`), nor is the order of kinds in the list. Also, no file row is assigned the matching of runner errors to obligations: the `obligations.ts` row (line 833) covers only creating the links, and the `decision.ts` row (line 838) covers only the status table. `proof.test.ts` needs the matching in step 9, before `decision.ts` is written in step 10.
*   **Rationale:** The IDs are part of the published receipt and are compared by `reproduce`, so their order is an interface choice. The missing owner leaves the implementer to decide where the logic lives.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define one order, such as the order of start positions in the `.vpr` file with the outer expression first on ties, and state the order of kinds. Assign the matching function to `src/silver/obligations.ts`.

### [readiness-8-4] Target lookup does not say whether nested functions count [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 713-713 as of round 8 (Interfaces: reason code table, TARGET_NOT_FOUND)
*   **Discrepancy Description:** `TARGET_NOT_FOUND` applies when 'no function declaration, or more than one, matches a target', and the `project.ts` row (line 827) only says that it 'finds each target'. It is not stated whether only top-level declarations of the file are searched, or also functions declared inside other functions or blocks.
*   **Rationale:** The choice changes results: a nested function with the same name as a top-level one either makes the target ambiguous or is ignored, and a nested function could itself become a target.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that only function declarations that are direct statements of the source file are considered, and add a nested same-name case to `project.test.ts`.

### [readiness-8-5] The command that detects a missing replay image is not given [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 549-565 as of round 8 (Interfaces: Tool checks / Commands)
*   **Discrepancy Description:** `check-env` must report `replay` as `available` or `unavailable` (line 748), and a missing image makes replay `unavailable`. The design gives exact arguments for `run` and `rm` (lines 595-604) but none for checking that the image is present locally, for either engine.
*   **Rationale:** Podman and Docker do not offer the same subcommands for this check, so the implementer has to choose one, while every other container call is fixed in the design.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the exact command and its interpretation, for example `image inspect <image>` with exit code 0 meaning present, which both engines provide.

### [readiness-8-6] Contents of the alias and number fixtures are not specified [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 855-855 as of round 8 (Tests: tests/backend/fixtures/)
*   **Discrepancy Description:** The row says each fixture has one method with a true contract and one with a false contract, but not what those contracts are. For `alias-2.vpr` to `alias-7.vpr` neither the method body nor the two claims are given, and for `number-mapping.vpr` the asserted values are not listed. The trial programs that contain such cases are not in the repository.
*   **Rationale:** `rules.test.ts` is an exit condition of step 4. The standard asks for specific test cases, and the strength of this gate depends on which claims the implementer invents.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the true and false claim for each fixture family, for example the `update` body with the README-style aliasing postcondition as the true claim and `result == old(b.value)` as the false one, and the `0.1 + 0.2`, `NaN` and negative-zero assertions for `number-mapping.vpr`.

### [readiness-8-7] The package.json row omits the module type [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 767-769 as of round 8 (Target Files: Repository setup (M0))
*   **Discrepancy Description:** The `package.json` row lists the name, command, dependencies and scripts, but not `"type": "module"`. The `tsconfig.json` row sets `module` NodeNext and `verbatimModuleSyntax`, under which `.ts` files are treated as CommonJS unless the nearest `package.json` declares the module type.
*   **Rationale:** Without that field, `import` and `export` statements in `src/*.ts` do not compile with these settings, so step 1 ('Done when the build passes') fails if the row is followed exactly.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `"type": "module"` to the `package.json` row.

### [codebase-8-5] CI runs the corpus tests in M0, but the first corpus test file is created in step 11 [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 775-775 as of round 8 (Target Files / Repository setup; Order of work)
*   **Discrepancy Description:** ci.yml is an M0 file and "runs all four test scripts". Each script runs `node --test` on the files in its test directory. tests/corpus/ has no file until corpus.test.ts is created in step 11, so `test:corpus` has nothing to run throughout M0 and most of M1. The plan does not say what the script or CI should do until then. `node --test` normally exits with an error when an explicitly given pattern matches no file; I did not run it here.
*   **Rationale:** The standard requires every phase to leave the codebase buildable and testable. As written, the CI job is likely to fail at the end of M0.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that each step adds its test script to ci.yml when the first test in that directory exists, or that CI runs test:corpus only from step 11.

### [structural-8-3] "Rejected by author" entries carry no link, and A, G and H conflict with the section introduction [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 280-328 as of round 8 (Alternatives Considered (A to H))
*   **Discrepancy Description:** Alternatives A to H each begin the rejection reason with "Rejected by author:" without a link to an issue, discussion or PR. Line 280 also says that for A, G and H the author gave no reason and the entry names the deciding trade-off, yet lines 286, 322 and 328 word the reason as the author's own.
*   **Rationale:** The standard's Alternatives Rule says a specification must not attribute a rejection to a maintainer without linking their issue, discussion or PR. The entries do state concrete technical trade-offs, and line 280 discloses the source, so only the attribution wording is at fault.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Entries A, G and H now mark the reason as inferred. The author label itself stays; see structural-2-1.
*   ***Proposed Edit:*** Remove the "Rejected by author:" prefix and keep the technical reason, or link a recorded decision. For A, G and H, do not present the inferred trade-off as the author's stated reason.

## Round 9

Status: resolved

Reviewers: design (completed, 4 findings), readiness (completed, 5 findings), codebase (completed, 2 findings), structural (completed, 4 findings)

### [design-9-1] A bundle written inside the project becomes input to the next run [`design`] - Severity: Major
*   **Affected Scope:** Lines 743-748 as of round 9 (Interfaces / Bundle (also CUJ 1, line 71, and bundle.ts, line 828))
*   **Discrepancy Description:** CUJ 1 writes the bundle to `./verification/run`, inside the project root. The bundle holds a `source/` folder with verbatim copies of every `.ts` file the compiler read, under their original names. A `tsconfig.json` without `include` or `files` selects every TypeScript file below its folder, so the next `verify` with a new `--out` (required, because an existing directory gives `OUTPUT_EXISTS`) also loads the copies from earlier bundles. The staging directory next to `--out` has the same problem if a run is interrupted. The design does not restrict where `--out` may be, hide bundles from the compiler, or mention this case.
*   **Rationale:** M1 accepts functions without `export`. A project file with no import or export is a global script, so its saved copy declares the same function twice and the compiler reports a duplicate implementation. The run then fails with `TYPE_ERROR` although the user's code did not change. For module files, each run copies all earlier copies into the new bundle, so the snapshot grows with every run towards the 64 MiB limit. The documented command triggers this on its second use with a common configuration.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Confirmed with TypeScript 7.1.2 (error TS2393). Saved source files get the suffix .saved, so neither Viper-TS nor other tools pick them up.
*   ***Proposed Edit:*** Choose one rule and state it. For example, make the snapshot's file functions hide any directory that is a Viper-TS bundle or staging directory, or save source files under names the compiler does not pick up (such as an added suffix, mapped back by `reproduce`). Add a test that runs `verify` twice in a project without `include`, with `--out` inside the project, using a file that has no export.

### [design-9-2] `reproduce` can report `match` for a receipt whose claim was altered [`design`] - Severity: Major
*   **Affected Scope:** Lines 756-764 as of round 9 (Interfaces / Commands (also CUJ 4, lines 86-90, and reproduce.ts, line 846))
*   **Discrepancy Description:** `reproduce` compares the Viper program, the obligation list, the status and the reason code. The possible `item` values have no entry for the receipt's `claim` (preconditions, postconditions, input domain, assumptions, features), `nonVacuity`, `target` or the recorded replay witness. `receipt.json` is also the one file without a recorded hash (line 750). A receipt whose `claim.preconditions` or `claim.assumptions` was edited or is wrong therefore still gives `match` and exit code 0, as long as the other bundle files are intact.
*   **Rationale:** CUJ 4 is about checking another person's result, and the receipt is what that person reads to learn what was proved. The precondition list decides how strong the proof is. A `match` that does not cover it gives false confidence, which the design calls worse than no proof. R-EVD-02 in the spec also requires validation of the witness.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Regenerate the receipt and compare all fields that should be deterministic, leaving out only a short named list such as `requestId`, `elapsedMs`, log hashes and `containerEngine`. Check a recorded witness by evaluating it again rather than requiring the same one. Add a `receipt` or `claim` difference to the `item` list, and a `reproduce.test.ts` case with an edited precondition in `receipt.json`.

### [design-9-3] The replay candidate list has no stated limit [`design`] - Severity: Major
*   **Affected Scope:** Lines 843-843 as of round 9 (Target Files / src/evidence/replay.ts (also Witness search, lines 521-523, and Limits, lines 412-421))
*   **Discrepancy Description:** Replay runs "the full ordered candidate list from `witness.ts`, not only the part that the witness search tried". The 1,000 limit is stated only for the witness search, and the Limits table has no entry for replay inputs. The text can be read as the first 1,000 combinations or as all combinations. All combinations is the product over the parameters: the fixed list alone has 11 `bigint` values, so eight parameters give about 214 million inputs before any literals are added.
*   **Rationale:** The host filters every candidate by the preconditions before it starts the container, so the 30-second container limit does not bound this work. There is also no limit for the whole run. Under the second reading, one rejected obligation in a function with many parameters can keep the host busy or exhaust its memory, and no receipt is written.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the limit for replay explicitly, for example: the first 1,000 combinations in the defined order, including those after the point where the witness search stopped. Add it to the Limits table and test it with a function that has many parameters.

### [design-9-4] The runner JAR cannot be traced to its source, and the risk table does not say so [`design`] - Severity: Nit
*   **Affected Scope:** Lines 569-571 as of round 9 (Interfaces / Runner JAR (also Risks and Mitigations, line 269))
*   **Discrepancy Description:** Builds are not byte-identical, so one JAR is built, its hash is put in the lock file and users download it. The separate CI job only shows that the source still compiles. Nothing shows that the published JAR was built from the committed source. The risk table covers bugs in the runner but not this gap.
*   **Rationale:** The runner decides whether Silicon reported success, so it is part of the trusted code. The hash proves that users have the published file, not that the file matches the reviewed source. The feature specification standard asks for security limits to be stated.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Build the release JAR in CI from the tagged commit and publish a build provenance attestation with it, or add a risk row that says users trust the author's build.

### [readiness-9-1] No stated result for a contract `file` that does not exist or is not part of the program [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 719-722 as of round 9 (Interfaces / Receipt, reason code table)
*   **Discrepancy Description:** The per-target checks start with 'file path, target lookup' (line 379). `PATH_NOT_ALLOWED` covers only a path that leads outside the project root. `TARGET_NOT_FOUND` covers a file that has no matching top-level function, or more than one. Neither row covers a `file` that is inside the root but missing on disk, or present but not included by `tsconfig.json`. `project.test.ts` (line 865) does not list these cases either.
*   **Rationale:** A mistyped path or an excluded file is a likely user error, and the reason code is part of the public receipt. The implementer has to choose the code.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Extend the `TARGET_NOT_FOUND` row with 'the file does not exist or is not part of the compiled program', and add both cases to `project.test.ts`.

### [readiness-9-2] The 1 MiB JSON limit is not scoped, so `reproduce` behavior on a large valid bundle is undecided [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 417-417 as of round 9 (Limits)
*   **Discrepancy Description:** 'JSON input file: 1 MiB' does not say which files count. `src/json.ts` (line 823) applies a size limit to all untrusted JSON, and `reproduce` treats a bundle as untrusted. However, `receipt.json` lists every bundle file with its hash plus every dependency digest, and the snapshot can hold 64 MiB of sources. `links.json` and `runner-result.json` can also grow. No write-side limit is given for these files.
*   **Rationale:** If the limit is applied to all files, the tool can write a valid bundle that its own `reproduce` command refuses. If it is not applied, the implementer must choose another limit.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that the 1 MiB limit applies to `contracts.json`, the witness file, the host configuration and the lock file. Give a separate limit for the runner result and for JSON files read from a bundle.

### [readiness-9-3] The order of work does not say when the runner, image and tool hashes enter the lock file [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 984-987 as of round 9 (Order of work)
*   **Discrepancy Description:** `toolchain.lock.json` is listed under 'Repository setup' (line 777), which is step 1. Its `runner` entry needs the SHA-256 and release URL of a JAR that is first built in step 4, and that release needs the author's approval (line 571). The plan does not say what the entry contains before step 4, although `src/toolchain.ts` reads and validates the file in step 3.
*   **Rationale:** The implementer must choose between a placeholder value, an optional schema field or a different step order.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say in step 1 that the lock file is created without the `runner` entry, or with a named temporary value. Say in step 4 that the first approved JAR's hash and URL are added, and that CI downloads the JAR only from that step on.

### [readiness-9-4] The environment of the TypeScript process is not decided [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 824-833 as of round 9 (Target Files / Tool source)
*   **Discrepancy Description:** `src/process.ts` says that every program gets only a fixed set of environment variables, a time limit and an output limit. The compiler process is started by the TypeScript API client itself (the 7.1.2 types export `ClientSpawnOptions` and a synchronous `API` class), not by `process.ts`. The rows for `project.ts` and `snapshot.ts` do not say whether the synchronous client is used, or how the compiler process gets the clean environment.
*   **Rationale:** The rule in the `process.ts` row cannot be applied as written to this one child process. The API types also document an environment variable, `TS_API_TIMING_DIR`, that changes the client's behavior.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the API client to use (synchronous or asynchronous) in the `project.ts` row. State either how the clean environment is passed to it or that the compiler process is an exception to the `process.ts` rule.

### [readiness-9-5] `backend.exitCode` is undefined when Viper-TS stops the runner [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 657-657 as of round 9 (Interfaces / Receipt, field table)
*   **Discrepancy Description:** For a runner that was stopped, the row defines `observedMembers`, `decision` and `elapsedMs`, but not `exitCode`. A process ended by a signal has no exit code in Node.
*   **Rationale:** `receipt.schema.json` must either allow `null` or make the field optional. The rule that unused fields are left out suggests the second, but does not say so for this case.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add 'and `exitCode` is left out' (or 'is `null`') to the sentence about a stopped runner.

### [codebase-9-1] Two output forms are specified for `verify` with invalid arguments [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 755-765 as of round 9 (Interfaces / Commands)
*   **Discrepancy Description:** Line 755 says `verify` always prints one object with `status`, `reasonCode`, `diagnostics`, `receipt` and `targets`. Line 765 says invalid arguments give an object with `status`, `reasonCode` and `message`, for every command. Line 845 adds that `verify.ts` always produces a receipt when the output directory can be written, and line 715 lists `INVALID_ARGUMENTS` as a normal run-scope reason code. For a call with a valid `--out` and an out-of-range `--timeout-ms`, the text does not settle which object is printed or whether a receipt is written.
*   **Rationale:** `schemas/command-output.schema.json` rejects unknown fields, and `cli.test.ts` checks the printed output for exactly this case (`--timeout-ms` outside its range). The implementer must choose between the two statements.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State in the `verify` entry that `INVALID_ARGUMENTS` is the exception: it prints only the short object from line 765 and writes no receipt or bundle. Add the same exception to the `src/verify.ts` row.

### [codebase-9-2] The order of checks does not place the project and option diagnostics [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 376-379 as of round 9 (Scope / Order of checks)
*   **Discrepancy Description:** The first check that fails gives the reason code, but the run-level list names only arguments, tools, contract format, witness format, compiler version, compiler options and type errors. It does not place the checks that give `INVALID_PROJECT` (missing or invalid `tsconfig.json`, `getConfigFileParsingDiagnostics`, `getProgramDiagnostics`, lines 510 and 716) or `PATH_NOT_ALLOWED` for `--project` (line 722). An option value can both be reported by the compiler as an option error and break the rules at line 504, for example an obsolete compile target. The text does not say whether that gives `INVALID_PROJECT` or `UNSUPPORTED_COMPILER_OPTIONS`.
*   **Rationale:** The reason code is part of the receipt, is compared by `reproduce`, and is tested by `project.test.ts` for each refused option and each checked API call. Two correct readings of the plan give different codes.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the missing steps to item 1, for example: project path, compiler version, `tsconfig.json` presence and parsing diagnostics, the option rules at line 504, program diagnostics, type errors.

### [structural-9-1] Alternatives A to H attribute rejections to the author without a link [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 280-328 as of round 9 (Alternatives Considered)
*   **Discrepancy Description:** The entries for A to H say "Rejected by author". Line 280 explains that the author is the person named at the top of the document, but no issue, discussion or PR is linked.
*   **Rationale:** The standard's Alternatives Rule says a rationale must "not attribute a rejection to a maintainer without linking their issue, discussion, or PR". The impact is low: the author is documenting their own decision, and every entry also states a concrete technical trade-off, so the substance of the rule is met.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [structural-9-2] Top-level shape of rules.json, links.json and manifest.json is not given [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 458-474 as of round 9 (Lowering and Viper output; Interfaces; Bundle; Tests)
*   **Discrepancy Description:** Line 531 says each JSON file is an object with `schemaVersion` 1 that rejects unknown fields. For `semantics/rules.json` the example shows three adjacent objects with no enclosing object or list field, and the block is tagged `json` although it is not one valid JSON document. `links.json` is described at line 747 as "a list of `path` and `target`", and `corpus/manifest.json` at line 879 only by its per-case fields. None of the three names the field that holds the list. `obligations.json` (line 614) and `replay.json` (line 702) do name theirs.
*   **Rationale:** The files must reject unknown fields, so the name of the list field is part of the format. An implementer has to invent it, and a literal reading of "a list" conflicts with line 531.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the list field for each file, for example `rules`, `links` and `cases`, and wrap the example at lines 460 to 474 in the enclosing object.

### [structural-9-3] Container test refers to an output location that the design does not have [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 862-862 as of round 9 (Tests)
*   **Discrepancy Description:** The row for `container.test.ts` requires that "writes outside the output" fail. The replay container has no writable output location: the root filesystem and the `/work` mount are read-only (lines 598 to 602), and results return through size-limited output (line 245).
*   **Rationale:** The wording suggests that some directory is writable, which contradicts the container arguments and the trial at line 606, where every write failed.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change the text to "every file write".

### [structural-9-4] Changed corpus case labels are missing from the spec replacement table [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 104-115 as of round 9 (Decisions)
*   **Discrepancy Description:** Spec §11 says to mark each corpus case `prove`, `counterexample`, `not_proved` or a named rejection category. Line 879 defines `group` as `true`, `false`, `rejected` or `open`, with a separate `expected` field. The replacement table does not list this change.
*   **Rationale:** Line 6 says the spec applies to everything the README does not decide, and line 977 updates the spec only from the replacements listed under "Decisions". The two documents would still differ on this point after that update.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a row to the replacement table for the §11 case labels, or use the spec's labels in the manifest.

## Round 10

Status: resolved

Reviewers: design (completed, 4 findings), readiness (completed, 5 findings), codebase (completed, 3 findings), structural (completed, 2 findings)

### [readiness-10-1] The fixed Docker arguments probably cannot pass the required container test [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 607-618 as of round 10 (Interfaces / Replay (also lines 244, 877 and 1003))
*   **Discrepancy Description:** The plan fixes one argument list for Podman and Docker; only `--read-only-tmpfs=false` is Podman-specific. `container.test.ts` requires that every file write fails (line 877), CI must run it with both engines (line 244), and step 5 is done only when it passes (line 1003). As far as I know, Docker's `--read-only` leaves its default `/dev/shm` tmpfs writable by any user, so a write there by user 65534 would succeed. Nothing in the listed Docker arguments removes or restricts `/dev/shm`. I did not run Docker; this rests on knowledge of its behavior. The document itself says that Docker was not tried.
*   **Rationale:** If Docker behaves this way, step 5 cannot be completed as written. The implementer would have to choose between changing the security arguments, weakening the write assertion and dropping Docker. All three are design decisions, and this is a security boundary.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Added --ipc=none, checked with Podman. Docker is still untested, so the text says that Docker is left out if it does not pass the container test.
*   ***Proposed Edit:*** Try the exact arguments with Docker before the plan is final. Then either specify a Docker argument that closes `/dev/shm` (for example `--ipc=none`, after checking it with both engines), or name the writable in-memory paths that the test permits, or limit M0 and M1 to Podman.

### [codebase-10-1] effectiveConfigDigest is not defined independently of the project's location, so reproduce can report a false mismatch [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 660-778 as of round 10 (Receipt (`inputs`) and Commands (`reproduce`))
*   **Discrepancy Description:** Line 660 defines `effectiveConfigDigest` as the hash of the compiler options that the 7.1 API reports, serialized as JSON with sorted keys. No path normalization is specified. Line 768 says `reproduce` works in a temporary directory, and line 778 compares the receipt field by field. `inputs.effectiveConfigDigest` is not in the list of fields that may differ. TypeScript normally resolves path-valued options (`outDir`, `rootDir`, `paths` base, `typeRoots`, the config file path) to absolute paths. If 7.1.2 does the same, the digest changes with the directory. The text does not say whether `reproduce` presents the saved files to the compiler under their original absolute paths or under the temporary directory.
*   **Rationale:** With absolute paths in the options, an unchanged bundle would give a `receipt` difference, result `mismatch` and exit code 1 on another computer or in another directory. That breaks CUJ 4 and Goal 5. The implementer would have to invent a normalization rule or a virtual root, which the Zero-Decision Rule forbids. The absolute-path behavior comes from general knowledge of the TypeScript compiler; the supplied API types do not include the CompilerOptions definition, so it should be confirmed in the M0 API test.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Confirmed with TypeScript 7.1.2: options contain absolute paths. They are made relative before hashing.
*   ***Proposed Edit:*** Define the canonical form. For example, rewrite every path inside the options relative to the root of `source/`, as all other recorded paths are, and drop the config file path before hashing. Alternatively, state a fixed virtual root that both `verify` and `reproduce` give to the compiler. Add a `reproduce.test.ts` case with `outDir`, `rootDir` and `paths` set, reproduced from a different directory.

### [design-10-1] No defined behavior for source or contract files that are not valid UTF-8 [`design`] - Severity: Nit
*   **Affected Scope:** Lines 720-747 as of round 10 (Interfaces / Receipt (reason code table))
*   **Discrepancy Description:** R-SRC-01 in the spec requires the tool to reject malformed text. The design says the spec applies wherever the README does not decide, and the 'Decisions' replacement table does not replace this rule. However, no reason code row, limit, component description (snapshot.ts, json.ts) or listed test says what happens to a source file, contracts.json or witness file with invalid UTF-8, or to a source file in another encoding such as UTF-16. The listed encoding tests cover only a byte order mark and Windows line endings.
*   **Rationale:** Receipts record both byte and UTF-16 positions and quote the clause text. If a decoder silently replaces invalid bytes, those positions and texts no longer correspond to the hashed bytes. An implementer has to invent both the behavior and the reason code.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that project source, contracts and witness files must decode as strict UTF-8 (optional byte order mark for source). Assign the failure to existing reason codes, for example INVALID_CONTRACT, INVALID_WITNESS_FILE and a chosen code for source files. Add one case each to json.test.ts and snapshot.test.ts.

### [design-10-2] reproduce does not say whether a rechecked non-vacuity witness decides the new status [`design`] - Severity: Nit
*   **Affected Scope:** Lines 778-778 as of round 10 (Interfaces / Commands (reproduce))
*   **Discrepancy Description:** The text says a recorded witness 'does not have to be found again' and that a nonVacuity witness 'must satisfy the preconditions'. It does not say that this recorded witness then counts as the known input for status row 6 in the repeated run. If the original witness came from Silicon's counterexample (method 'silicon') and the repeated run gets a different, unusable model, the repeated run would end as INCONCLUSIVE / PRECONDITION_INHABITATION_UNKNOWN. It is also unclear whether the nonVacuity fields 'method' and 'limitReached' are compared.
*   **Rationale:** R-EVD-02 in the spec excludes nondeterministic model bytes from the comparison. As written, one reading gives a false 'status' mismatch for an honest PROVED bundle, which would undermine Goal 5 and CUJ 4.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that reproduce uses the recorded nonVacuity witness as the first candidate, and that if it satisfies the preconditions it settles row 6. List which nonVacuity fields are compared. Add a reproduce.test.ts case whose witness comes from the Silicon counterexample.

### [design-10-3] Replay bind mount has no SELinux handling, and check-env can still report replay as available [`design`] - Severity: Nit
*   **Affected Scope:** Lines 607-618 as of round 10 (Interfaces / Replay)
*   **Discrepancy Description:** The container arguments bind-mount the work folder with '--mount=type=bind,...,readonly' and set no SELinux relabeling or label option. On Linux hosts with SELinux enforcing (for example Fedora and RHEL), a container normally cannot read an unlabeled host folder, so Node could not load /work/harness.mjs. The platform is stated only as 'Linux x64', and the availability check described at line 573 is 'image inspect', which would not detect this. This point rests on general knowledge of container behavior; the document reports only a Podman 5.4.2 trial and does not mention SELinux.
*   **Rationale:** The failure is safe, because the status stays NOT_PROVED. But VIOLATION could never be reported on such hosts, while check-env says replay is 'available'.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Either document SELinux-enforcing hosts as unsupported for replay, or define the label handling for each engine and test it. Consider having check-env run the harness once on a trivial module, so that 'available' means the mount works.

### [design-10-4] Rejections are attributed to the author without a link, and three reasons are only inferred [`design`] - Severity: Nit
*   **Affected Scope:** Lines 282-330 as of round 10 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H say 'Rejected by author'. The target standard says a rejection must not be attributed to a maintainer without linking their issue, discussion or PR. The section explains that the author is the person named at the top, but gives no link. For A, G and H it also marks the reason as 'Inferred', so the document itself says the stated reason is not the author's recorded reason.
*   **Rationale:** This departs from the literal wording of the Alternatives Rule. The practical effect is small, because every entry does give a concrete technical trade-off.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Same as structural-2-1. The inferred reasons are marked as inferred until the author confirms them.
*   ***Proposed Edit:*** None

### [readiness-10-2] Required and optional contract fields are not stated [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 816-816 as of round 10 (Target Files / Schemas and rules (contracts.schema.json))
*   **Discrepancy Description:** The schema row says only 'Contract format from §4.2. Unknown fields are errors.' Spec §4.2 shows an example with all of `file`, `symbol`, `requires`, `ensures`, `effects` and `invariants`, but neither document says which may be omitted or what an omitted list means.
*   **Rationale:** The schema author must decide whether a target without `ensures` is `INVALID_CONTRACT` or is accepted as an empty list, which gives a `safety-only` claim. The choice is visible to users and is part of the version 1 format.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State it in one sentence. For example: all six target fields are required, and an empty list must be written explicitly.

### [readiness-10-3] Replay status is undefined when an input throws an error other than division by zero [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 601-603 as of round 10 (Interfaces / Replay (also line 671))
*   **Discrepancy Description:** A returned value of another type explicitly counts as a failed input. For an error such as `Maximum BigInt size exceeded`, the text says only that it 'is not a violation' and that the harness continues. It does not say whether a run with such an error and no violation ends as `failed` or `no_violation_found`.
*   **Rationale:** The two values are distinct in the receipt, and `reproduce` compares the `replay` part. `replay.test.ts` covers the size-limit error only next to a violating input, so the test plan does not settle the case either.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State which status applies when at least one input threw a non-violation error and no violation was found, and add that case to `replay.test.ts`.

### [readiness-10-4] No listed test covers the check-env command [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 1004-1004 as of round 10 (Order of work, step 6 (also lines 766, 869 and 882))
*   **Discrepancy Description:** Step 6 is done when `check-env --json` reports the pinned tools, but it names no test file. `toolchain.test.ts` covers a wrong hash, a missing tool and a tool path inside the project. `cli.test.ts` is created only in M1, and its listed cases do not name `check-env`. No test entry covers exit code 0 versus 3, the unchanged exit code when only the container is missing, or the `INVALID_HOST_CONFIG` output.
*   **Rationale:** The standard requires specific test cases for each change. These behaviors are fully specified at line 766 but could regress without any planned test failing.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add these cases to `toolchain.test.ts`, or create `cli.test.ts` in M0 with them, and name the file in the done condition of step 6.

### [readiness-10-5] The runner's log suppression and source of checked members are named only by outcome [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 205-212 as of round 10 (JVM runner (also lines 402, 587, 593 and 808))
*   **Discrepancy Description:** The runner must turn off Silicon's log output before it starts, but no mechanism is given. The fixed Silicon options contain no `--logLevel`, and the runner must pass the options on unchanged, so it cannot add that option itself. Likewise, `checkedMembers` comes from 'per-method messages', without naming the Silver reporter messages or saying that a custom `Reporter` must collect them.
*   **Rationale:** Row 7 of the status table depends on `checkedMembers`, and uncontrolled log output can reach the 16 MiB output limit. An implementer new to Silver must rediscover both mechanisms, although the document says the calls already worked in a trial.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the mechanism used in the trial for each: how logging was disabled (for example setting the Logback root level in code), and which reporter message classes supply the names of methods and functions.

### [codebase-10-2] Wrong-rule selection is ambiguous for rules with two signatures [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 1020-1020 as of round 10 (Verification Plan, Wrong rules are caught)
*   **Discrepancy Description:** The wrong rule is 'the next rule in `rules.json` with the same operand and result types'. `equal` and `not-equal` each have two signatures (`bigint` and `boolean`, lines 466-468). The text does not say whether the match is made per signature or on the whole signature list. The trial script `vpr/e/gen.mjs` does it per signature: `equal` and `not-equal` are each tested once in the `bigint` comparison group and once in the `boolean` group, which is how the 18 wrong results arise.
*   **Rationale:** The two readings give different replacement pairs and a different number of checks. An implementer who matches whole signature lists would not reproduce the 18 cases the document cites, and would test `equal` and `not-equal` only against each other.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say that the replacement is chosen separately for each signature, so `equal` and `not-equal` are each replaced once for `bigint` and once for `boolean`.

### [codebase-10-3] No defined result for an unsupported platform or an invalid lock file [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 396-396 as of round 10 (Fixed choices (Platform), with Commands (`check-env`) and the reason code table)
*   **Discrepancy Description:** Line 396 says that platforms other than Linux x64 fail `check-env`. The `check-env` output at line 766 defines only per-tool states and the `INVALID_HOST_CONFIG` form, and the reason code table (lines 720-747) has no platform entry. A `toolchain.lock.json` that is missing or fails its schema also has no assigned reason code. Only its size limit has one (line 419).
*   **Rationale:** The implementer must choose the output shape and reason code for both cases. The document fixes every other `check-env` outcome exactly, and `command-output.schema.json` has to cover these two as well.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Assign a reason code and output form for each case, for example `{"ready": false, "reasonCode": "UNSUPPORTED_PLATFORM"}` with exit code 3, and state what `verify` returns. Map an invalid lock file to a named `TOOL_ERROR` code.

### [structural-10-1] Rejections are attributed to the author without a linked issue, discussion or PR [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 282-330 as of round 10 (Alternatives Considered (introduction and Alternatives A to H))
*   **Discrepancy Description:** Alternatives A to H each open their reason with 'Rejected by author'. No entry links an issue, discussion or PR. For A, G and H the text also says that the reason is inferred, so the attribution has no recorded rationale behind it.
*   **Rationale:** The Target Standard (The Alternatives Rule) says rejection rationales must not attribute a rejection to a maintainer without linking their issue, discussion, or PR. This applies if the author counts as the project's maintainer, which the document does not state. The severity is low because line 282 openly explains the source of the decisions and every entry does give a concrete technical trade-off, which is the main purpose of the rule.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [structural-10-2] Open question on tool versions does not mention that the plan already pins them [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 63-63 as of round 10 (Open Questions)
*   **Discrepancy Description:** Line 63 asks which Silicon, Silver, Z3 and Java versions work together and says 'M0 selects and pins them'. The 'Fixed choices' table (lines 400-401) already selects exact versions: Silicon commit 0ca1f3f262b8501cd31179cf82f9a72108b75fc9 with its Silver commit, Z3 4.13.3 and Temurin JDK 21.0.13.1+2. Line 408 says M0 only replaces a pin that does not work.
*   **Rationale:** A fresh reader who stops at Open Questions will think that the versions are not chosen yet. What is actually open is whether the chosen set passes the M0 checks.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Reword the question to ask whether the versions pinned under 'Fixed choices' pass the M0 checks, and refer to that section and its replacement rule.

## Round 11

Status: resolved

Reviewers: design (completed, 4 findings), readiness (completed, 6 findings), codebase (completed, 4 findings), structural (completed, 3 findings)

### [readiness-11-1] check-env must show the missing replay part, but its output format has no field for it [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 768-768 as of round 11 (Interfaces / Commands)
*   **Discrepancy Description:** Line 250 says that when no container runtime or image is available, `check-env` shows the missing part. The success output on line 768 only has `replay` with the value `available` or `unavailable`, and `tools` entries with state `ok`, `missing` or `mismatch`. Several separate causes give `unavailable`: no `containerPath`, a program that is not the configured engine (line 545), a missing image, a failed harness run (line 573), or Docker excluded from M1 (line 618). None of them has a place in the output. The set of `tools` names is also not listed, nor whether `version` and `sha256` are present, and whose values they hold, for `missing` and `mismatch`.
*   **Rationale:** `schemas/command-output.schema.json` rejects unknown fields, so the implementer cannot add a message without designing a public output field. `toolchain.test.ts` also has to assert the exact output for a missing tool and for a missing container.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the field, for example `replayReason` with a fixed list of values (or `diagnostics` as in `verify`). List the allowed `tools[].name` values. State which fields are present for each `state`, and whether the hash is the expected or the found one.

### [readiness-11-2] reproduce does not say whether it continues after a toolchain difference, and this changes the exit code [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 770-780 as of round 11 (Interfaces / Commands)
*   **Discrepancy Description:** Line 770 says that a recorded tool that does not match the lock file or the installed tools gives a `toolchain` difference. It does not say whether `reproduce` then stops or still regenerates the program and runs the proof. The table gives `undecided` (exit 2) only when all differences come from this computer, and `mismatch` (exit 1) when there is also a `program`, `status` or `receipt` difference. The text also names only the recorded compiler and tools. It does not say how a different `toolchain.viperTs` or `semanticsDigest` is classified. Line 780 does not list these two among the fields that may differ, so they could be a `toolchain` difference (exit 2) or a `receipt` difference (exit 1).
*   **Rationale:** A bundle from an older Viper-TS release is a normal case. Stopping early and continuing can give different results and exit codes for the same bundle, and `reproduce.test.ts` has a changed-tool-hash case that needs one fixed answer.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the control flow, for example: a `toolchain` difference ends the command at once with `undecided`. State which `item` is reported when `viperTs`, `semanticsDigest`, `silicon`, `silver` or `replayImage` differs.

### [codebase-11-1] Statement translation rules have no rule entry, ECMAScript reference or per-rule tests [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 964-987 as of round 11 (Rule coverage (with Goal 3, the lowering table and `semantics/rules.json`))
*   **Discrepancy Description:** The lowering table (lines 441-458) enables translations for `const`/`let`/assignment, `return` with `goto`, `if`/`else`, and copies of assigned parameters. `semantics/rules.json` has "one entry for each rule in the table under 'Rule coverage'" (line 832), and that table has only expression and literal rules. The statement forms therefore have no ID, no ECMAScript reference, no linked true and false cases, no rejected neighbor, no comparison in `rule-values.test.ts` and no entry in `claim.features`. The plan does not say that this is intended.
*   **Rationale:** Goal 3 (line 38) sets the success condition that every enabled translation rule names its ECMAScript rule and passes comparison tests against Node. Status row 7 (line 231) requires every rule used to be in `semantics/rules.json`. Spec section 11 asks for a proof, a negative case, a differential observation and a near neighbor for each enabled rule. An implementer must decide whether statement forms count as rules. Some corpus cases do exercise them, for example `true-sign`, `true-shadow` and `true-assigned-parameter`, but nothing links or enforces that coverage.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Either add entries such as `declare`, `assign`, `if` and `return` to `rules.json` and the coverage table, with their references, cases and neighbors, and define how they are compared with Node. Or state that `rules.json` covers expressions only, name the tests that qualify the statement forms, and adjust Goal 3 and status row 7 to match.

### [structural-11-1] Alternatives A to H attribute rejections to the author without a link [`structural`] - Severity: Major
*   **Affected Scope:** Lines 282-330 as of round 11 (Alternatives Considered)
*   **Discrepancy Description:** The section introduction and the 'Reason for Rejection' entries of Alternatives A to H say 'Rejected by author', but none links an issue, discussion or PR. For A, G and H the text adds that the reason is only inferred.
*   **Rationale:** The Alternatives Rule in the standard says rationales 'must not attribute a rejection to a maintainer without linking their issue, discussion, or PR'. The introduction explains that the author is the person named at the top of the document, which reduces the risk of a false attribution, but the standard gives no exception for that. The technical trade-offs themselves are present, so only the attribution fails.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [design-11-1] Z3 memory is left unbounded although the pinned tools offer a way to pass a limit [`design`] - Severity: Nit
*   **Affected Scope:** Lines 278-278 as of round 11 (Risks and Mitigations; Limits; Fixed choices (Silicon options))
*   **Discrepancy Description:** The risk row accepts that Z3 can exhaust host memory, with the proof time limit as the only mitigation. The proof time can be set up to 3,600,000 ms (line 416), so a run can consume memory for an hour. The Limits table bounds only the Java heap (line 418). The spec (R-SEC-03) asks for memory to be bounded where enforceable, and the design does not say why this limit is not enforceable. Silicon's Config.scala exposes `proverArgs` and `proverConfigArgs`, which pass settings to the prover.
*   **Rationale:** A time limit does not bound memory. Contracts are untrusted input under the spec, and nonlinear integer problems are already named as a hard case for Z3.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Tested: --proverArgs=-memory:4096 works through Silicon. A very low limit gives prover.interaction.failed, which is a tool error.
*   ***Proposed Edit:*** In M0, test a Z3 memory limit passed through Silicon's prover options, or an operating system limit on the runner's process group. If it works, add it to the fixed Silicon options and the Limits table, and define the status when it is reached. Otherwise record why it was not possible.

### [design-11-2] Replay is skipped when the main proof times out, so easily found violations are reported as INCONCLUSIVE [`design`] - Severity: Nit
*   **Affected Scope:** Lines 221-229 as of round 11 (How a status is chosen)
*   **Discrepancy Description:** Line 221 and the `replay.ts` entry (line 860) run replay only after an obligation was rejected. If the main proof times out, all obligations are UNKNOWN (line 632) and no input is replayed, not even a user witness. Row 3 (`VIOLATION`) is ordered before row 5 (`INCONCLUSIVE`), but it cannot apply to a timeout. The text does not state this consequence or a reason for it.
*   **Rationale:** The risk table names multiplied variables as a case where Z3 is slow. A false contract of that kind can time out even when one of the first candidates, or an input the user supplied, breaks it. Replay is limited to 30 seconds, so the added cost is small. This is a loss of usefulness, not a false proof.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Either also run replay after a main proof `timeout`, using user witnesses and the ordered candidates, or state that this is a deliberate limit. If replay is added, update line 221, the `replay` status definition, the `replay.ts` entry and the `reproduce` rules for `timeout` differences.

### [design-11-3] Host-side contract evaluation has no rule for BigInt overflow or excessive work [`design`] - Severity: Nit
*   **Affected Scope:** Lines 857-857 as of round 11 (Target Files: src/evaluate.ts)
*   **Discrepancy Description:** `evaluate.ts` defines only division by zero as an undefined result. Evaluating a clause on the host can also throw `RangeError: Maximum BigInt size exceeded`, for example when a clause multiplies a very large returned value or literal several times. The harness handles this error for the function (line 601), but no rule covers it in the evaluator. As written, it is an unexpected exception, which is `INTERNAL_ERROR` with scope Run (line 746). The evaluator also has no work or time limit, while replay itself is limited.
*   **Rationale:** One target with an extreme contract could then replace the results of every other target in the run, contrary to line 718, which says that targets are independent. The input is unusual, but contracts are untrusted input.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that any `RangeError` during clause evaluation makes the clause undecided for that input: the input is skipped as a witness and cannot give `VIOLATION`. Add a size or work limit for evaluation, and add this case to `tests/unit/evaluate.test.ts`.

### [design-11-4] Author rejections have no linked record, which the standard asks for [`design`] - Severity: Nit
*   **Affected Scope:** Lines 282-330 as of round 11 (Alternatives Considered (A to H))
*   **Discrepancy Description:** Alternatives A to H are marked "Rejected by author", with a date but no link to an issue, discussion or PR. For A, G and H the text says that the reason is inferred. The target standard says that a rejection must not be attributed to a maintainer without such a link. The technical trade-offs themselves are stated concretely.
*   **Rationale:** The author is also the repository's main contributor, so the attribution rule appears to apply. A reader cannot check the attribution, and three reasons are guesses about the author's intent.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Same as structural-2-1.
*   ***Proposed Edit:*** None

### [readiness-11-3] Clearing the environment first removes variables that are needed later [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 841-841 as of round 11 (Target Files to Create/Modify / Tool source)
*   **Discrepancy Description:** `cli.ts` "first removes all other variables from its own environment". The host configuration path depends on `XDG_CONFIG_HOME` or the home folder (line 545), and the same table row says Podman and Docker get `HOME`, `XDG_RUNTIME_DIR` and `DOCKER_HOST` when the host has them. If the variables are removed first, as written, these values are lost.
*   **Rationale:** Following the step literally makes a configured `XDG_CONFIG_HOME` be ignored and starts the container engine without the variables it is supposed to receive.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say that `cli.ts` first saves `XDG_CONFIG_HOME`, `HOME`, `XDG_RUNTIME_DIR` and `DOCKER_HOST` in a value that is passed to `toolchain.ts` and `container.ts`, and only then clears `process.env`.

### [readiness-11-4] No rule for whether the main proof runs after the precondition program fails [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 431-431 as of round 11 (Limits)
*   **Discrepancy Description:** Line 431 says the main proof still runs when the precondition program runs out of time. Lines 221 and 633 say it does not run after `VACUOUS_CONTRACT`. No text covers a precondition run that ends with `internal_error`, `input_error`, no valid result or an unexpected error (lines 639 and 747-748).
*   **Rationale:** The final status is `TOOL_ERROR` either way. The receipt differs, though: the obligations are either `NOT_RUN` with no `backend` part, or have the states and `backend` data of a main proof that did run.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one sentence, for example: any `TOOL_ERROR` in the precondition program ends the target, its obligations are `NOT_RUN`, and there is no `backend` part.

### [readiness-11-5] Order of contract literals in the witness search is not fully defined [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 529-529 as of round 11 (Input and evidence rules / Witness search)
*   **Discrepancy Description:** The order is "contract literals, source literals, then the fixed values". It is not stated whether literals from `requires` come before those from `ensures`, or that literals inside each group follow text order. The two lists are separate JSON fields and could also be read in file order.
*   **Rationale:** The order decides which 1,000 combinations are tried, which witness the receipt records and which failing input is reported. `witness.test.ts` tests this order.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the order: `requires` clauses by index, then `ensures` clauses by index, then the target function's body, each from left to right.

### [readiness-11-6] Duplicate targets and different spellings of a target path are not covered [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 541-541 as of round 11 (Interfaces / Project root)
*   **Discrepancy Description:** The spec (§4.2) requires exactly one entry for each `(file, symbol)` and canonical paths. The plan repeats the uniqueness rule only for the witness file (line 622). For `contracts.json` it does not say whether `./src/abs.ts` is accepted, normalized or refused, whether two spellings of one file count as the same target, or how a witness entry is matched to a target with another spelling. `contracts.test.ts` (line 881) has no case for a repeated target.
*   **Rationale:** A JSON schema cannot check uniqueness over a pair of fields, so this needs code and a decided rule. The choice also affects `relativePath` in the receipt.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State one rule, for example: `file` must already be in canonical form (no `.` or `..` parts, `/` separators), otherwise `INVALID_CONTRACT`; a repeated `(file, symbol)` pair gives `INVALID_CONTRACT` for the run. Add both cases to `contracts.test.ts`.

### [codebase-11-2] Environment cleanup order conflicts with later use of HOME and XDG variables [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 841-841 as of round 11 (Tool source, `src/process.ts`)
*   **Discrepancy Description:** The row says `cli.ts` first removes all other variables from its own environment, and that every program gets only `PATH`, `LANG` and `TMPDIR`. The same row then passes `HOME`, `XDG_RUNTIME_DIR` and `DOCKER_HOST` to the container program "when the host has them". Line 545 finds the host configuration through `$XDG_CONFIG_HOME` or `~/.config`. The plan does not say that these values must be saved before the cleanup.
*   **Rationale:** Followed literally, the cleanup deletes the variables that the host configuration lookup and the container start need later.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that `cli.ts` first copies `HOME`, `XDG_CONFIG_HOME`, `XDG_RUNTIME_DIR` and `DOCKER_HOST` into an internal object, then cleans its environment, and that `toolchain.ts` and `container.ts` use that object.

### [codebase-11-3] Status table row 1 omits two conditions that the reason-code table assigns to it [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 225-225 as of round 11 (How a status is chosen)
*   **Discrepancy Description:** The `RESULT_INCONSISTENT` entry (line 748) assigns to row 1 "an error in the main proof that matches no obligation, or an unexpected error in the precondition program". Row 1 itself lists only a crash, no valid result, a malformed Viper program, and success without checking every expected method.
*   **Rationale:** The order matters. If one error matches an obligation and another matches none, row 1 as written does not apply, so row 3 or 4 gives `VIOLATION` or `NOT_PROVED`. Line 748 gives `TOOL_ERROR`. `decision.ts` is told to apply the status table (line 861).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add both conditions to row 1, or have row 1 refer to the `RUNNER_FAILED` and `RESULT_INCONSISTENT` entries for its full definition.

### [codebase-11-4] The saved trial output supports only one of the two successful seven-parameter runs [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 401-401 as of round 11 (Fixed choices, Z3)
*   **Discrepancy Description:** The text says the largest trial, run alone with a longer limit, was proved twice, in 54 and 51 seconds. The saved files show one such success: `vpr/z/k7-alone.co`, 51.03 s. The only saved run near 54 s is `vpr/z/k7.co`, which ended after 53.79 s with "Timeout occurred after 50 second(s)". The 46-second comparison is supported by `vpr/k7.out` (45.58 s).
*   **Rationale:** The 54-second success may have been a separate run whose output was not kept, so this does not show that the statement is false. The match with the timed-out run's total time suggests a possible mix-up.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** The 54-second run was printed but not saved. Only the saved 51-second run is reported now.
*   ***Proposed Edit:*** Confirm the 54-second run. If it cannot be confirmed, report only the 51-second success.

### [structural-11-2] Steps 3 and 6 both use toolchain.test.ts as a completion check, with different scope [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 1003-1006 as of round 11 (Order of work)
*   **Discrepancy Description:** Step 3 is done when all of `toolchain.test.ts` passes. Line 871 says that file includes the output and exit code of `check-env`, but step 6 is the step that delivers `check-env` and its cases in the same file.
*   **Rationale:** Read literally, step 3 cannot finish before step 6, although the steps run in order. A fresh reader has to guess that the `check-env` cases are added later.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** In step 3, say that the cases for hashes, missing tools and tool paths in `toolchain.test.ts` pass, and that the `check-env` cases are added in step 6.

### [structural-11-3] Milestone label of contracts.schema.json does not match the schema ordering rule [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 818-818 as of round 11 (Target Files to Create/Modify: Schemas and rules)
*   **Discrepancy Description:** `schemas/contracts.schema.json` is marked 'Create (M0)'. Line 1013 says each schema is written in the step that first reads its format. The plan describes no M0 component that reads `contracts.json`: `src/frontend/contracts.ts` and `src/verify.ts` are both M1, and contracts are handled in step 8.
*   **Rationale:** The label and the ordering rule give different answers about when the file is created. The comparable `schemas/witnesses.schema.json` is marked M1.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Mark the file 'Create (M1)', or name the M0 step and test that need it.

## Round 12

Status: resolved

Reviewers: design (completed, 1 findings), readiness (completed, 4 findings), codebase (completed, 5 findings), structural (completed, 4 findings)

### [readiness-12-1] How a contract clause is parsed and how its syntax errors are detected is not specified [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 851-851 as of round 12 (Tool source: src/frontend/contracts.ts (also Contract clauses, line 523))
*   **Discrepancy Description:** The plan says only that contracts.ts 'Parses each clause as one expression' and that any failure gives INVALID_CONTRACT. It names no API call, no wrapping of the clause text, no way to read parse errors, and no test for 'exactly one expression'. In the supplied 7.1.2 API types, API.createSourceFile returns a RetainedSourceFile that exposes only sourceFile, while getSyntacticDiagnostics exists only on Program. So the implementer must choose between a standalone source file and a synthetic file in a program, and must work out where parse errors come from.
*   **Rationale:** The TypeScript parser recovers from errors. A malformed clause such as '(x > 0n' can still yield a usable tree, so a check of allowed syntax kinds alone may accept it. If the clause is wrapped in parentheses, text such as 'a) || (b' changes meaning. This is the trust boundary for untrusted contract text. The listed contracts.test.ts cases also contain no incomplete expression, trailing token or two-statement clause. The type of SourceFile was not among the supplied files, so I could not check whether it carries parse diagnostics itself.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Confirmed with TypeScript 7.1.2: a broken clause can give a complete-looking expression. The parsing rule and tests are now stated.
*   ***Proposed Edit:*** State the exact call and file name or script kind, whether the clause text is wrapped, how syntax diagnostics are obtained, and the acceptance rule (for example, no syntactic error, exactly one expression statement, and the expression plus trivia covers the whole text). Say whether comments and a trailing semicolon are allowed. Add test cases for '(x > 0n', 'a) || (b', 'a; b', and an empty clause. Cover the chosen call in typescript-api.test.ts in M0.

### [readiness-12-2] claim.features definition contradicts the abs receipt example for statement rules [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 664-681 as of round 12 (Receipt)
*   **Discrepancy Description:** Line 664 defines claim.features as 'the IDs of the rules that were used'. The rule table (lines 994-998) gives statement rules IDs in the same rules.json, including 'return', and line 972 says they have the same fields. The abs function uses a return statement, but the example at lines 680-681 lists only expression rules and leaves out 'return'.
*   **Rationale:** The implementer must guess whether features includes statement rules. The choice affects the receipt, which reproduce compares field by field, the row 7 check that every rule used is in rules.json, and the corpus.test.ts check that each case uses its rule, which also covers declare, assign, block, if and return.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Either add 'return' to the example, or state that features lists expression rules only and say how corpus.test.ts determines that a case uses a statement rule. Also state the sort order (the example is alphabetical).

### [codebase-12-1] The abs receipt example leaves the `return` rule out of claim.features, against the field's definition [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 680-681 as of round 12 (Interfaces / Receipt)
*   **Discrepancy Description:** Line 664 defines `claim.features` as "the IDs of the rules that were used". Lines 832 and 972 make statement rules entries in `semantics/rules.json`, and line 998 defines the rule ID `return`. The body of `abs` is `{ return x < 0n ? -x : x; }`, so it uses `return`. The example lists only the seven expression rules: conditional, equal, greater-equal, less, literal-bigint, negate, or. The text also does not say whether the braces of a function body, or of an `if` branch, count as a use of the `block` rule.
*   **Rationale:** The implementer must choose between the definition and the example. The choice affects behavior: `reproduce` compares `claim` field by field, and `corpus.test.ts` must fail when a linked case does not use its rule (line 970). That includes the statement rules `declare`, `assign`, `block`, `if` and `return`. If features followed the example, the receipt could not show that those rules were used.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `return` to the example (sorted, after `or`). State that `features` contains expression and statement rule IDs from the body and the clauses, sorted. State whether a function body or an `if` branch counts as `block`.

### [design-12-1] The abs receipt example omits the `return` rule from `claim.features` [`design`] - Severity: Nit
*   **Affected Scope:** Lines 680-681 as of round 12 (Interfaces > Receipt)
*   **Discrepancy Description:** Line 664 defines `claim.features` as the IDs of the rules that were used. Statement rules are rules too: lines 970-972 put them in `semantics/rules.json`, and line 998 gives `return` its own rule ID. The body of `abs` is one `return` statement, but the example lists only expression rules: `conditional`, `equal`, `greater-equal`, `less`, `literal-bigint`, `negate`, `or`.
*   **Rationale:** The example is written as a complete list, with no ellipsis, so an implementer could conclude that statement rules are not recorded in `features`. `reproduce` compares receipts field by field, and `corpus.test.ts` must detect whether a case uses its rule (line 970), so the meaning of a used rule has to be unambiguous.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add `"return"` after `"or"` in the example. If statement rules are meant to be left out, say so in the `claim.features` row and state how `corpus.test.ts` finds the statement rules a case uses.

### [readiness-12-3] artifacts[].mediaType has no defined values [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 652-652 as of round 12 (Receipt (also Bundle, line 764))
*   **Discrepancy Description:** The receipt uses artifacts 'as in §8', which requires relativePath, sha256, sizeBytes and mediaType. Neither the target document nor the spec gives the mediaType for .vpr, .saved, .txt or .json files, and the table of §8 fields that need a definition does not mention artifacts.
*   **Rationale:** The implementer must invent the values that go into receipt.schema.json, which is a public format.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a short mapping from file kind to mediaType, or drop the field and list that change in the table of spec replacements.

### [readiness-12-4] Behavior of check-env without --json is not stated [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 768-768 as of round 12 (Commands)
*   **Discrepancy Description:** Only 'check-env --json' is defined. The plan does not say whether check-env without the flag is an INVALID_ARGUMENTS error, prints the same JSON, or prints a text report.
*   **Rationale:** This is a small command-line decision left to the author of cli.ts, and no listed test covers it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that --json is required (otherwise INVALID_ARGUMENTS, exit code 2) or that the output is always JSON, and add the case to cli.test.ts.

### [codebase-12-2] `mediaType` values for artifacts are not defined [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 652-652 as of round 12 (Interfaces / Receipt)
*   **Discrepancy Description:** The receipt's `artifacts` are "as in §8". The spec's §8 requires `relativePath`, `sha256`, `sizeBytes` and `mediaType` for each artifact. The design never says which `mediaType` to write for `.vpr`, `.txt`, `.json` or `source/**/*.saved` files, and the table of §8 fields that need a definition does not include it.
*   **Rationale:** The implementer has to invent values for a field in the published receipt format. The effect is limited, because `reproduce` ignores `artifacts`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a short mapping by file extension, or drop `mediaType` and list that under the replacements in "Decisions".

### [codebase-12-3] `check-env` has no defined result for an oversized host configuration or lock file [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 768-768 as of round 12 (Interfaces / Commands)
*   **Discrepancy Description:** The Limits table (line 419) gives `INPUT_ERROR` / `INPUT_TOO_LARGE` when the host configuration or lock file is over 1 MiB. `check-env` is specified to return only 0 or 3 (plus 2 for invalid arguments), and its failure object is described only for `UNSUPPORTED_PLATFORM`, `INVALID_LOCK_FILE` and `INVALID_HOST_CONFIG`.
*   **Rationale:** Following the Limits table gives a reason code and an exit code class that the `check-env` description does not include, so the implementer must decide.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say that an oversized host configuration gives `INVALID_HOST_CONFIG` and an oversized lock file gives `INVALID_LOCK_FILE`, or add `INPUT_TOO_LARGE` and its exit code to the `check-env` description.

### [codebase-12-4] The `check-env` replay self-test module is not specified [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 573-573 as of round 12 (Interfaces / Tool checks)
*   **Discrepancy Description:** `check-env` "runs the harness once on a small built-in module". The design does not give the module's content, its input, the output that counts as a pass, or where it lives. The target file list has no entry for it.
*   **Rationale:** The implementer must choose whether it is a separate file, which would be outside the listed files, or text inside a source file, and what the check compares.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the module and expected line, for example an identity function on one `bigint`, and that it is a string constant in a named file such as `src/evidence/container.ts`.

### [codebase-12-5] `reject-await` needs a second change that the table does not mention [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 947-947 as of round 12 (Tests / Unsupported or invalid)
*   **Discrepancy Description:** The table says that each case uses `true-abs` with the one change shown. An `async` function that keeps the result type `bigint` is a TypeScript error, because an async function must return a `Promise`. Type errors are checked for the whole run before the syntax check (lines 380-381), so a literal version of this case gives `TYPE_ERROR`, not the expected `UNSUPPORTED_SYNTAX`.
*   **Rationale:** Built as written, the case fails its expected result. The fix is easy to find, but the table should state it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Write the change as: `async` function with result type `Promise<bigint>` that uses `await`.

### [structural-12-1] Architecture diagram and component list omit the witness search and precondition program [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 118-149 as of round 12 (Components and data flow)
*   **Discrepancy Description:** Neither the diagram nor the numbered list of 8 components mentions the step that looks for an input satisfying the preconditions. Component 6 says the decision combines only 'the runner result, the obligation list and the replay result'.
*   **Rationale:** Line 221 places this step before the main proof, and rows 2 and 6 of the status table (lines 226 and 230) depend on its result. The plan also has a file for it (src/evidence/witness.ts, line 859). A fresh reader who relies on the architecture section gets an incomplete data flow, which the standard asks for under 'Proposed Architecture'.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a 'Witness search' step between steps 4 and 5 in the diagram and the list, with its INPUT_ERROR / INCONCLUSIVE outcomes, and add the witness result to the inputs of component 6.

### [structural-12-2] Receipt example for abs omits the `return` rule from `features` [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 679-681 as of round 12 (Receipt)
*   **Discrepancy Description:** Line 664 defines `claim.features` as the IDs of the rules that were used. The `abs` example lists only expression rules. `return` is also a rule with an ID in rules.json (lines 972 and 998), and `abs` uses it.
*   **Rationale:** The definition and the example disagree on whether statement rules count. An implementer cannot tell which one applies, and row 7 of the status table and the field-by-field receipt comparison both use the list of rules.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add "return" to the example, or state in line 664 that `features` lists expression rules only.

### [structural-12-3] Runner configuration described as having one field, but every JSON file needs `schemaVersion` [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 587-587 as of round 12 (Interfaces / Runner)
*   **Discrepancy Description:** Line 537 says each JSON file has `schemaVersion` 1 and rejects unknown fields, and exempts only harness output lines and command output. Line 587 says the runner configuration 'has one field, `siliconOptions`'. The runner result table (lines 589-595) also does not mention `schemaVersion`.
*   **Rationale:** Read literally, a configuration with `siliconOptions` as its only field breaks the general rule, and the Scala runner and the TypeScript schema could be written differently.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Write 'Besides `schemaVersion`, the configuration has one field, `siliconOptions`', and use the same wording for the runner result.

### [structural-12-4] Rejections attributed to the author have no linked decision record [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 282-330 as of round 12 (Alternatives Considered (A to H))
*   **Discrepancy Description:** Alternatives A to H say 'Rejected by author' without a link to an issue, discussion or PR. Entries A, G and H also say that the reason is inferred.
*   **Rationale:** The standard says a rejection must not be attributed to a maintainer without linking their issue, discussion or PR. Whether this applies is a matter of interpretation, because the maintainer is also the author of this document. Each entry does state concrete trade-offs, so the alternatives themselves are properly evaluated.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

## Round 13

Status: resolved

Reviewers: design (completed, 2 findings), readiness (completed, 6 findings), codebase (completed, 2 findings), structural (completed, 5 findings)

### [design-13-1] Stopping Viper-TS is the documented way to end a run, but cleanup of its child processes and container is not defined [`design`] - Severity: Major
*   **Affected Scope:** Lines 431-431 as of round 13 (Limits (also Risks line 280, src/process.ts line 854, src/evidence/container.ts line 859))
*   **Discrepancy Description:** The design has no limit for a whole run and no time limit for TypeScript analysis. In both cases it tells the caller to stop the process (lines 280 and 431). The only stated effect of an interruption is that no bundle is left. `process.ts` stops a child's process group only 'at the limit', and `container.ts` removes a container only 'after success, timeout or error'. Nothing says what happens to the Java runner, Z3, the TypeScript process, the replay container, the temporary work folder or the staging directory when Viper-TS itself receives SIGINT or SIGTERM, or is killed.
*   **Rationale:** Stopping a child as a process group normally means that the child has its own group, so a signal sent to Viper-TS does not reach it. The time limits outside Silicon are enforced by the Viper-TS host process and disappear with it. Java and Z3 could then keep running until Silicon's own timeout, which `--timeout-ms` allows to be up to one hour, with several GiB of memory allowed. The document itself notes that stopping the Podman or Docker client does not stop the container. Repeated cancellations in CI could therefore accumulate processes. SPEC-DRAFT R-SEC-03 also requires a bounded process-tree lifetime. No listed test covers interruption of the main process: `process.test.ts` covers limits and `bundle.test.ts` covers an interrupted write.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Interruption is now defined. Both protections after SIGKILL were tried: the runner exits when its input closes, and the container ends at its own time limit.
*   ***Proposed Edit:*** Define cancellation behavior. On SIGINT and SIGTERM, stop every active child process group, remove the named container, delete the temporary and staging directories, and exit with a stated non-zero code. State what remains after SIGKILL and how it is bounded, for example by having the runner exit when its parent's pipe closes. Add a test that signals Viper-TS during a proof and during a replay and checks that no child process or container remains.

### [readiness-13-1] Behavior is undefined when the parent folder of --out does not exist [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 770-770 as of round 13 (Interfaces / Bundle (also line 858, src/evidence/bundle.ts, and CUJ 1 at line 71))
*   **Discrepancy Description:** The plan says that the --out directory must not exist yet, and that bundle.ts writes to a staging directory next to --out and then renames it. It never says what happens when the parent folder is missing. CUJ 1 uses --out ./verification/run, so on a fresh project the parent ./verification normally does not exist, and a staging directory cannot be created next to the target.
*   **Rationale:** The implementer must choose between creating the parents, returning INVALID_ARGUMENTS (no bundle), or returning EVIDENCE_WRITE_FAILED (exit code 3). These are different public results, and two of them make the documented CUJ 1 command fail. No listed test covers the case.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the rule under 'Bundle', for example: missing parent folders of --out are created before the staging directory; if that fails, the result is EVIDENCE_WRITE_FAILED. Add the case to tests/unit/bundle.test.ts or tests/unit/cli.test.ts.

### [codebase-13-1] `reproduce` and `check-env` have no defined output or exit code for some tool failures [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 781-794 as of round 13 (Interfaces / Commands)
*   **Discrepancy Description:** `INTERNAL_ERROR` (line 759) is defined as a run-level reason, and the run-level exit rule (line 766) is written for a verification run with a receipt. The `reproduce` command prints a different object (`result`, `differences`) with only three results and exit codes 0, 1 and 2 (lines 783-789). The text maps a missing or invalid host configuration to a `toolchain` difference, but says nothing about an invalid or missing lock file, an unsupported platform, or an unexpected exception (for example, when the temporary directory cannot be written). `check-env` lists short error objects only for `UNSUPPORTED_PLATFORM`, `INVALID_LOCK_FILE` and `INVALID_HOST_CONFIG`, and also does not cover an unexpected exception.
*   **Rationale:** The implementer must invent the JSON shape and exit code for these cases, which the Zero-Decision Rule forbids. The gap has a practical effect: an uncaught exception in Node ends the process with exit code 1, which is also the documented code for `mismatch`. A crash of the tool could then be read by CI as evidence that the bundle does not reproduce.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State one rule for all commands: on `INTERNAL_ERROR`, `INVALID_LOCK_FILE` or `UNSUPPORTED_PLATFORM`, `reproduce` prints a defined object (for example `{"status": "TOOL_ERROR", "reasonCode": "..."}`) and exits with 3, or map each one explicitly to `undecided`. State the same for `INTERNAL_ERROR` in `check-env`, add the shape to `command-output.schema.json`, and add a case to `reproduce.test.ts` and `toolchain.test.ts`.

### [design-13-2] The Z3 memory limit applies to each process, and Silicon starts two Z3 processes [`design`] - Severity: Nit
*   **Affected Scope:** Lines 421-421 as of round 13 (Limits (also Risks line 281))
*   **Discrepancy Description:** The table gives '4 GiB Java heap, and 4 GiB for Z3 with `-memory:4096`', which reads as a total of 8 GiB. The trial log `/home/john/.local/state/claude-tmp/claude-1000/s/519571223907/scratchpad/vpr/z/absok.co` shows two prover starts in one run, one for `DefaultMainVerifier-00` and one for `WorkerVerifier-01`. `silicon-Config.scala` explains this: functions and predicates are verified on a separate prover instance from methods, so `--numberOfParallelVerifiers=1` does not mean one Z3 process.
*   **Rationale:** `-memory:4096` is a command-line argument passed to each Z3 process. The configured ceiling is therefore about 4 GiB of heap plus two times 4 GiB, before JVM overhead. Both processes are unlikely to reach the limit together, but a user who sizes a CI machine from this table would underestimate the worst case. The document states no minimum memory for the host.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that the limit is per Z3 process and that two are started, give the resulting worst case, and list a recommended host memory size in `doc/toolchain.md`.

### [readiness-13-2] Plugin setting for the Silicon verification step is not specified [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 207-207 as of round 13 (JVM runner (also line 405, Silicon options, and line 599, siliconOptions))
*   **Discrepancy Description:** Line 207 turns plugins off for the ViperAstProvider step only. The next step uses SiliconFrontendAPI. In the supplied ViperFrontendAPI.scala, initialize(args) calls resetPlugins(), and the comment says 'Plugin usage must be managed via command line arguments'. The fixed option list at line 405 has no plugin option, and line 599 says the runner passes the complete list on unchanged.
*   **Rationale:** The implementer cannot tell whether Silicon's default plugins are meant to be active in the second step. Adding an option in the runner would contradict line 599, and adding one to the list would change the options recorded in every receipt.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say explicitly whether plugins are also off for SiliconFrontendAPI. If they are, add the exact option to the list at line 405. If the defaults are intended, say so.

### [readiness-13-3] Location and cleanup of temporary files are not defined [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 854-854 as of round 13 (Tool source, src/process.ts (also line 405, --tempDirectory=<path>, and lines 626-630, container work folder))
*   **Discrepancy Description:** Every child process gets TMPDIR, Silicon gets --tempDirectory=<path>, and the container mounts a <work folder>. The plan gives no value for any of these paths: not whether TMPDIR is the caller's value or a new directory for each run, what applies when it is not set, or where the work folder is created. Deletion is specified only for the temporary directory of reproduce (line 783).
*   **Rationale:** Three modules (process.ts, runner.ts, container.ts) must agree on this. The work folder's location also decides whether the container engine can mount it, which affects whether replay is available.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one rule, for example: each run creates one private directory under os.tmpdir(), uses subfolders of it for TMPDIR, --tempDirectory and the container work folder, and deletes it when the run ends, also after an error.

### [readiness-13-4] Source positions do not define byte order mark handling or where a function span starts [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 656-656 as of round 13 (IDs, positions and hashes (also line 675, utf16Span and byteSpan of a target))
*   **Discrepancy Description:** Positions are 'counted from 0 with the end excluded'. Files may start with a byte order mark (line 861), but the plan does not say whether the mark counts in startByte and startUtf16. For a target's utf16Span and byteSpan, it also does not say whether the span includes a leading comment or JSDoc. The abs example starts at 0 and has neither, so it does not settle the question.
*   **Rationale:** These are public receipt fields. Two implementers could produce different spans for the same file, and byte offsets that leave out the mark would not match the original bytes that sourceSha256 covers.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that byte offsets refer to the original file bytes, including a byte order mark, and state the rule for UTF-16 offsets. Define the function span, for example from the first token (including export) to the closing brace, without leading comments. Add both cases to a listed unit test.

### [readiness-13-5] The base folder of target.relativePath is ambiguous when source/ starts above the project root [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 773-773 as of round 13 (Bundle (also line 553, line 656 and line 675))
*   **Discrepancy Description:** Line 773 says that every recorded path is relative to source/, which can start above the project root when a dependency is in a parent node_modules folder. Line 553 makes contract paths relative to the project root, and line 675 defines target.relativePath only as 'As in §8', which does not name a base folder. In that layout the value could be src/abs.ts or packages/a/src/abs.ts. The sentence also cannot apply to sourceSpan.file when it is contracts.json (line 656), because that file is outside source/.
*   **Rationale:** The implementer must choose the base for a public receipt field. The only example has the project root and source/ at the same folder, so it does not show the difference.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the base folder for target.relativePath and for sourceSpan.file in the receipt field table, and list contracts.json as the exception to the rule at line 773.

### [readiness-13-6] runner/build.sbt has no concrete build content [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 818-818 as of round 13 (Target Files / JVM runner (M0))
*   **Discrepancy Description:** The only instruction is 'Builds one JAR from the runner and the Silicon submodule'. The plan does not say how the build depends on the submodule (an sbt project reference or a separately built artifact), which rule sbt-assembly uses for duplicate files, or how the output gets the name viper-ts-runner.jar used at line 599. Line 63 says that building Silicon from source was not tried.
*   **Rationale:** Other files in the plan have exact settings (for example tsconfig.json at line 804). This one is the main untested step of M0 and leaves its structure to the implementer.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the build settings: the project reference to runner/silicon, the main class viperts.runner.Main, the assembly output name, and the merge rule (for example, reuse the one in Silicon's own build). Mark any setting that step 4 must confirm.

### [codebase-13-2] "Every recorded path is relative to `source/`" conflicts with other path definitions [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 773-773 as of round 13 (Interfaces / Bundle)
*   **Discrepancy Description:** Line 773 says every recorded path is relative to `source/`, which may stand for a folder above the project root. Line 551 defines contract and witness paths as relative to the project root, line 656 sets a source position's `file` to `contracts.json`, which is outside `source/`, and `artifacts` must list files such as `targets/0/program.vpr`, which are also outside it. For a project below the common folder, the text does not settle whether `target.relativePath`, a source position's `file` and the `file` in the command output are `src/abs.ts` or, for example, `packages/a/src/abs.ts`. The receipt example (line 689) does not help, because both forms are the same when `projectPath` is `.`.
*   **Rationale:** Read literally, the sentence cannot hold for `artifacts` or `contracts.json`. Two implementers could write different target paths for the monorepo layout that `reproduce.test.ts` explicitly covers (a `node_modules` folder above the project, line 907).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Replace the general sentence with a list by field: which fields are relative to `source/` (for example `dependencyDigests` and `links.json`), which to the project root (for example `target.relativePath`), and which to the bundle root (`artifacts[].relativePath`). Name the base for `file` in a source position.

### [structural-13-1] Rejections attributed to the author have no link [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 285-333 as of round 13 (Alternatives Considered (A to H))
*   **Discrepancy Description:** Alternatives A to H each say "Rejected by author". The only source given is "during drafting on 2026-12-22". No issue, discussion or PR is linked.
*   **Rationale:** The Alternatives Rule says a specification must not attribute a rejection to a maintainer without linking their issue, discussion or PR. This is a Nit because the author is the document's own named author, each entry also gives a concrete trade-off, and inferred reasons are marked as inferred.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [structural-13-2] Alternative M overstates what the README says about ViperServer [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 363-363 as of round 13 (Alternative M: Call the Silicon command line, or use ViperServer)
*   **Discrepancy Description:** The text says "The README also rules out a ViperServer service." README line 102 says only that Viper-TS "does not require" a ViperServer service.
*   **Rationale:** Not requiring a service is weaker than ruling it out. Rejection reasons must be specific and documented, and this one cites a source that does not say it. The other reasons given for M still stand.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Write that the README says Viper-TS must not require a ViperServer service, and rely on the server and network interface trade-off already listed under Cons.

### [structural-13-3] The evaluator's size limit is missing from the Limits table [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 870-870 as of round 13 (Target Files to Create/Modify, Tool source (src/evaluate.ts))
*   **Discrepancy Description:** The limit of 1,048,576 bits for an intermediate value in contract evaluation, and what happens when it is exceeded, appear only in the file table row for src/evaluate.ts. The "Limits" section (lines 413 to 429) does not list it.
*   **Rationale:** "Limits" is presented as the place for the tool's constants and their effects. A reader who uses that table will miss a limit that causes candidate inputs to be rejected and ensures clauses to be skipped.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a row to the Limits table with the value and the effect for requires and ensures, and refer to it from the src/evaluate.ts row.

### [structural-13-4] The verify options are defined only by reference to a user journey [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 782-782 as of round 13 (Interfaces, Commands)
*   **Discrepancy Description:** The command reference says verify "takes the options in CUJ 1 and --witnesses <file>". CUJ 1 (line 71) is one example command line. Neither place says which of --project, --contracts and --out are required. Only --timeout-ms has a stated default, in the Limits table.
*   **Rationale:** "Commands" is the normative interface section, but the reader must go back to an example and guess which options may be omitted. A missing option decides whether INVALID_ARGUMENTS is returned.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the verify options under "Commands", each marked as required or optional with its default.

### [structural-13-5] The reproduce rules are packed into one very long bullet [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 783-783 as of round 13 (Interfaces, Commands)
*   **Discrepancy Description:** One bullet paragraph defines the output format, the item values, when target is null, the timeout override, path safety checks, the bypass of the project compiler check, toolchain matching, the early stop conditions and the handling of run-scope bundles and host configuration errors.
*   **Rationale:** These are separate normative rules, some of them security checks on bundles from other people. In a single paragraph they are hard to find, cite or check against reproduce.test.ts. Most of the other interfaces have their own H4 subsection.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Give reproduce its own H4 subsection and split the paragraph into short lists: output, bundle checks, toolchain checks, stop conditions and comparison rules.

## Round 14

Status: resolved

Reviewers: design (completed, 4 findings), readiness (completed, 3 findings), codebase (completed, 4 findings), structural (completed, 3 findings)

### [design-14-1] The `reproduce` command line contradicts CUJ 4, the README and the spec [`design`] - Severity: Major
*   **Affected Scope:** Lines 803-803 as of round 14 (Interfaces / Commands)
*   **Discrepancy Description:** The Commands section defines `reproduce <bundle folder>` with a positional argument. CUJ 4 (line 89) runs `viper-ts reproduce --bundle ./verification/run`. README.md line 62 and SPEC-DRAFT.md §9 also use `--bundle`. The table of spec replacements (lines 106-116) lists no change to this syntax.
*   **Rationale:** Line 6 makes the README the baseline wherever it decides something. Line 804 gives `INVALID_ARGUMENTS` for invalid arguments, so an implementation that follows line 803 rejects the exact command in CUJ 4, which M1 must pass (line 1086).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Introduced by the round 13 edit. The --bundle option is restored.
*   ***Proposed Edit:*** Change line 803 to `reproduce --bundle <folder>` with optional `--timeout-ms <n>`. If the positional form is intended, record it as a replacement and update CUJ 4, the README and the spec.

### [design-14-2] An honest bundle made without a container is reported as `mismatch` when the reviewer has one [`design`] - Severity: Major
*   **Affected Scope:** Lines 821-831 as of round 14 (Interfaces / `reproduce`)
*   **Discrepancy Description:** The `replay` difference covers only one direction: the bundle has a `VIOLATION` and replay is unavailable or failed on the reviewing computer. The reverse is not handled. Suppose a false contract is verified on a host without a container. The receipt has `NOT_PROVED` or `INCONCLUSIVE` with `replay.status` `unavailable`. A reviewer with a working container then finds the violation and gets `VIOLATION`. This is a `status` and `reasonCode` difference, so the result is `mismatch` with exit code 1. Even when replay finds no violation, `replay.status` changes, and it is not in the list of fields that may differ, so there is a `receipt` difference.
*   **Rationale:** The design explicitly supports hosts without a container (lines 239, 253 and 801). For these bundles, `reproduce` cannot distinguish an environment difference from an edited receipt, although `undecided` exists for differences that 'come from this computer'. This breaks Goal 5 and CUJ 4 for a supported configuration. The cases for `reproduce.test.ts` (line 944) include only the opposite direction.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the `replay` difference symmetrically: it applies when replay was `unavailable` or `failed` in exactly one of the two runs. Report `undecided`, while still comparing the program, target, claim and proof obligations. Add a test that reproduces a `NOT_PROVED` bundle with `replay.status` `unavailable` on a host with a container.

### [design-14-3] The replay eligibility rule lets an exported function named `then` run at import time [`design`] - Severity: Major
*   **Affected Scope:** Lines 553-553 as of round 14 (Input and evidence rules / Replay eligibility)
*   **Discrepancy Description:** The rule accepts any file that contains only function declarations, type declarations, `import type` and export lists, and assumes that no project code then runs at load time. The harness receives the module path in its input (line 625), so it must load the module with dynamic `import()`. JavaScript resolves that promise with the module namespace object. If the module exports a function under the name `then`, directly or with `export { f as then }`, the namespace is a thenable and JavaScript calls that function during the import. The function need not be the target, so the supported-subset check never examines its body.
*   **Rationale:** Lines 251 and 279 rely on this rule to stop unsupported code from running in the harness process and faking a result. An eligible file can contain a supported target plus an arbitrary `then` function. That code could print forged output lines and cause a false `VIOLATION`, or make replay hang. The container limits host access but does not protect the result.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Confirmed in Node: with a dynamic import, an exported then function replaced abs. A static import prevents this and keeps such modules eligible.
*   ***Proposed Edit:*** Make replay `unavailable` when the module has an export named `then`, including through an `as` alias. Alternatively, load the module through a generated static import, which does not treat the namespace as a promise result. Add this case to `replay.test.ts`.

### [design-14-4] Rejections are attributed to the author without the links the standard requires [`design`] - Severity: Major
*   **Affected Scope:** Lines 285-333 as of round 14 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H all give 'Rejected by author' as the reason for rejection. No issue, discussion or PR is linked. For A, G and H the document says that the author gave no reason and that the stated reason is inferred.
*   **Rationale:** The target standard says that rejection rationales must state concrete trade-offs and 'must not attribute a rejection to a maintainer without linking their issue, discussion, or PR'. Line 285 identifies the author but provides no record that a reader can check. For three alternatives, a fresh reader cannot tell whether the technical reason is the actual basis of the decision.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Same as structural-2-1.
*   ***Proposed Edit:*** None

### [readiness-14-1] The reproduce command has two conflicting signatures [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 803-803 as of round 14 (Interfaces > Commands)
*   **Discrepancy Description:** Line 803 defines the command as `reproduce <bundle folder>`, with a positional argument. CUJ 4 at line 89 runs `viper-ts reproduce --bundle ./verification/run`. README.md line 62 and SPEC-DRAFT.md section 9 (line 303) also use `--bundle`. The table of spec replacements (lines 104-116) lists no change to this argument.
*   **Rationale:** The implementer of `src/cli.ts` must choose which form to accept. An unknown or missing argument must give `INVALID_ARGUMENTS` with exit code 2 (line 804), so building line 803 literally makes the CUJ 4 command fail. Line 1086 requires CUJ 4 to pass in M1, and the document gives the README precedence.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change line 803 to `reproduce --bundle <folder>` with the optional `--timeout-ms <n>`, matching CUJ 4, the README and the spec. If the positional form is intended, change CUJ 4, add the change to the replacement table and add the README edit to the Documents table.

### [codebase-14-1] `reproduce` has two different command-line forms [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 803-803 as of round 14 (Interfaces > Commands)
*   **Discrepancy Description:** The command definition says `reproduce <bundle folder>`, a positional argument. CUJ 4 (line 89) runs `viper-ts reproduce --bundle ./verification/run`. README.md line 62 and SPEC-DRAFT.md §9 (line 303) also use `--bundle`. The replacement table at lines 106-116 does not list a change to this syntax.
*   **Rationale:** Invalid arguments must give `INVALID_ARGUMENTS` with exit code 2. An implementer who follows line 803 would therefore make the CUJ 4 command fail, although line 1086 requires CUJ 4 to pass in M1. The implementer has to choose which form is right.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Write `reproduce --bundle <folder>` at line 803, with the optional `--timeout-ms <n>`. If the positional form is intended, change CUJ 4 and add the change to the replacement table and the README edits.

### [codebase-14-2] `reproduce` does not say what happens when the compiler fails during the repeat run [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 819-829 as of round 14 (Interfaces > `reproduce`)
*   **Discrepancy Description:** The Failures paragraph covers `UNSUPPORTED_PLATFORM`, `INVALID_LOCK_FILE` and `INTERNAL_ERROR`. `COMPILER_FAILED` (line 770) is a separate run-scope code for a TypeScript process that crashes, closes its connection or returns an API error. It can happen while `reproduce` repeats the run, but no output or exit code is given for it. It is not one of the listed failures, and it is not one of the `undecided` causes (`toolchain`, `replay`, `timeout`).
*   **Rationale:** The implementer must choose between a `TOOL_ERROR` object with exit code 3, a `mismatch` with exit code 1, and `undecided` with exit code 2. Reporting a local compiler crash as `mismatch` would wrongly suggest that the reviewed bundle is bad.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the result for `COMPILER_FAILED`, for example by adding it to the Failures list with exit code 3. In the same place, say whether a local `RUNNER_FAILED` on one target is meant to be a `status` mismatch, which is what the current table implies.

### [structural-14-1] `reproduce` command syntax differs between CUJ 4 and the Commands section [`structural`] - Severity: Major
*   **Affected Scope:** Lines 803-803 as of round 14 (Interfaces > Commands (conflicts with CUJ 4, line 89))
*   **Discrepancy Description:** The Commands section defines `reproduce <bundle folder>` with a positional argument. CUJ 4 (line 89) runs `viper-ts reproduce --bundle ./verification/run`. README.md line 62 and SPEC-DRAFT.md line 303 also use `--bundle`.
*   **Rationale:** The two forms are different command-line contracts. Unknown or invalid arguments must give `INVALID_ARGUMENTS`, so an implementer who follows line 803 can build a command that rejects the CUJ 4 invocation. The document says the README applies in a conflict, and the replacement table under "Decisions" lists no change to this syntax.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change line 803 to `reproduce` requires `--bundle <folder>`, with optional `--timeout-ms <n>`. This matches CUJ 4, the README and the spec.

### [readiness-14-2] The check for non-empty effects or invariants has no place in the order of checks [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 384-384 as of round 14 (Scope > Order of checks)
*   **Discrepancy Description:** Line 381 says the first failing check gives the reason code. Line 384 lists the target checks as file path, target lookup, module format, hidden type errors, syntax, names, types, returns, contract clauses and witness values. Line 543 says a target with non-empty `effects` or `invariants` gives `UNSUPPORTED_SYNTAX`, but no step in the list covers it. It could belong to the syntax step, because of its reason code, or to the contract clauses step, because of the section that defines it.
*   **Rationale:** The two readings give different results for the same input. A target with a `number` parameter and a non-empty `effects` list gives `UNSUPPORTED_SYNTAX` under the first and `UNSUPPORTED_TYPE` under the second. The implementer has to decide.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name this check explicitly in the list at line 384, for example "syntax (including non-empty `effects` or `invariants`)".

### [readiness-14-3] Declarations with several variables are neither accepted nor rejected explicitly [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 373-373 as of round 14 (Scope > M1 accepts)
*   **Discrepancy Description:** M1 accepts "`const` and `let` with an initial value". The text does not say whether one statement with several variables, such as `const a = 1n, b = 2n;`, is accepted. The lowering table (line 461) and the `declare` rule (line 1044) show only one variable for each statement. The syntax-kind list does not settle it, because a list with two declarations uses the same syntax kinds as a list with one.
*   **Rationale:** The implementer of `subset.ts` must choose between rejecting the statement and lowering it to several assignments. The planned tests do not name this case, so either choice would pass.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the rule in one sentence. Either accept it and lower it to one assignment for each variable from left to right, or reject it with `UNSUPPORTED_SYNTAX`. Add the matching case to `subset.test.ts`.

### [codebase-14-3] `replay.clauseId` is not defined for a division-by-zero violation [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 696-696 as of round 14 (Interfaces > Receipt)
*   **Discrepancy Description:** The `replay` field list says that `clauseId` is present whenever a violation is found. A `RUNTIME_ERROR` violation (line 762) comes from the function dividing by zero and has no broken clause. `replay.json` handles this with the value `"division-by-zero"` in `violates` (line 739), but the receipt field has no matching rule. Line 831 also requires a replay witness to "break the same clause", which does not cover this case.
*   **Rationale:** The corpus case `false-unguarded-division` produces this receipt. The schema author must choose between leaving the field out, `null` and `"division-by-zero"`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say what `clauseId` holds for `RUNTIME_ERROR`, and change line 831 to "must cause the same violation".

### [codebase-14-4] The wrong-rule test can pass only because of a zero divisor [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 1084-1084 as of round 14 (Verification Plan > Wrong rules are caught)
*   **Discrepancy Description:** Each rule is replaced by the next rule with the same signature. In the order of the rule table, `multiply` is replaced by `divide`. The test values include `0`, so Silicon rejects `js_bigint_div(x, 0)` for its precondition, whatever the result value is. The exception for division by zero is stated only for the correct-rule test at line 1082. The trial generator (`vpr/e/gen.mjs`, line 23) did exclude zero divisors when either the rule or its replacement was a division, and the 834 count depends on that. The document does not mention it.
*   **Rationale:** "Silicon must reject at least one result" is then met for `multiply` without showing that a wrong value is detected. An implementer who follows the text would also get a different number of cases from the trial.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add that inputs with a zero divisor are left out when either the rule or its replacement is `/` or `%`, and that a rejection counts only when the wrong rule gives a different value.

### [structural-14-2] Rejections are attributed to the author without a linked record [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 285-333 as of round 14 (Alternatives Considered (A to H))
*   **Discrepancy Description:** Alternatives A to H say "Rejected by author". Line 285 explains that this happened during drafting on 2026-12-22, but no issue, discussion or PR is linked. A, G and H also mark the reason as inferred.
*   **Rationale:** The Alternatives Rule in the target standard says that rationales must not attribute a rejection to a maintainer without linking their issue, discussion or PR. Each entry does give a concrete technical reason, so only the attribution deviates. This assumes that the author named in the header is also the maintainer.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [structural-14-3] Cross-reference for `src/reproduce.ts` points to the wrong heading [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 913-913 as of round 14 (Target Files to Create/Modify > Tool source)
*   **Discrepancy Description:** The row says that the results and receipt are compared "as described under \"Commands\"". The Commands section has only one line about `reproduce` (line 803), which itself says "as described below". The comparison rules are under the separate heading `reproduce` (lines 806-831).
*   **Rationale:** The document uses quoted heading names as its navigation. This one sends the reader to a section that does not contain the rules.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change the reference to: as described under "`reproduce`".

## Round 15

Status: resolved

Reviewers: design (completed, 3 findings), readiness (completed, 3 findings), codebase (completed, 4 findings), structural (completed, 2 findings)

### [design-15-1] The synchronous TypeScript client blocks the promised SIGINT/SIGTERM handling, so a slow analysis cannot be stopped cleanly [`design`] - Severity: Major
*   **Affected Scope:** Lines 434-434 as of round 15 (Limits / Interruption (also lines 280, 432, 891 and 900))
*   **Discrepancy Description:** Line 434 promises that on SIGINT or SIGTERM every command stops its children, deletes its temporary and staging folders and exits with 130 or 143. Line 900 has project.ts use the synchronous client `typescript/sync`, and line 891 says the API client starts the TypeScript process itself. Line 280 accepts that TypeScript analysis has no time limit and relies on 'The caller stops the process'. Node delivers signals to JavaScript handlers through the event loop, which does not run during a synchronous API call such as getSemanticDiagnostics. Installing a handler also removes the default terminate action. A SIGTERM sent to Viper-TS during a long or hung type check therefore has no effect until that call returns.
*   **Rationale:** This defeats the only mitigation listed for the 'project is very slow to analyze' risk in exactly that situation. The caller must use SIGKILL, which the design says leaves folders behind. The planned process.test.ts covers signals for children started by process.ts, not the compiler process started by the synchronous client, so the planned tests would not reveal the problem. This conclusion follows from Node's signal model and the design text; it was not run.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Confirmed with TypeScript 7.1.2: the synchronous client ignored SIGTERM until analysis ended; the asynchronous client did not. The design now uses the asynchronous client and limits analysis to 10 minutes.
*   ***Proposed Edit:*** Run the TypeScript frontend in a separate child process started through src/process.ts, and keep the main process asynchronous. The main process can then stop the process group on a signal and also apply a time limit to analysis, which closes the gap at line 280. Alternatively, use an asynchronous client if 7.1.2 offers one that supports the needed filesystem callbacks. Add a test that sends SIGTERM to Viper-TS while the compiler process is not answering, and expects exit code 143 and no remaining folders or processes.

### [readiness-15-1] Signal handling cannot work as specified while the synchronous TypeScript client is running [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 434-434 as of round 15 (Limits / Interruption (also lines 280, 432, 891 and 900))
*   **Discrepancy Description:** Line 434 requires every command, on SIGINT or SIGTERM, to stop its children, clean up and exit with 130 or 143. Line 900 fixes the compiler client as the synchronous `typescript/sync`, called from the main program. Its supplied type definitions show calls that return results directly, not promises. A Node signal handler runs only when the event loop is free, so it cannot run during such a call. Registering a SIGTERM handler also removes Node's default behavior of ending the process. During a long analysis, SIGTERM sent to Viper-TS therefore has no effect until the call returns. The plan does not mention this or say how to handle it.
*   **Rationale:** Line 280 says TypeScript analysis has no time limit and relies on the caller stopping the process. That is the case where SIGTERM would be ignored. The implementer would have to choose between a worker thread, a separate process, the asynchronous client or a documented exception. `process.test.ts` covers signals only for child processes started by `process.ts`, so the planned tests would not show the problem. This is based on Node's documented signal behavior and the API types; it was not run.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Choose the mechanism in the plan. One option is to run the frontend in a child process started by `process.ts`, so the main event loop stays free and the process group can be stopped. Another is to state that SIGTERM is delayed during analysis and that the caller must use SIGKILL, and then correct lines 280, 432 and 434. Add a test that sends SIGTERM during a blocked compiler call.

### [readiness-15-2] No defined way to inject faulty tools or a changed lock file into the replay and reproduce tests [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 943-944 as of round 15 (Tests: replay.test.ts and reproduce.test.ts)
*   **Discrepancy Description:** These tests require a false contract whose proof times out, a proof that times out, a failing compiler process, an invalid lock file and a changed tool hash. Only `runner.test.ts` (line 926) says how to cause a timeout: it uses stand-ins for Z3. A stand-in cannot pass through `verify` or `reproduce`, because the Z3 file is compared with the hash in `toolchain.lock.json` (lines 573-577). The plan defines no parameter or alternative path for the lock file, Z3 or compiler process. It also names no contract that reliably reaches the time limit with the real tools.
*   **Rationale:** Steps 10 and 11 are done only when these tests pass. The implementer must decide whether to add an override for the lock file or tool checks. That decision affects security, because those checks decide which tools are trusted. The only bypass in the plan is the parameter for the project compiler check (line 817).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Specify the test mechanism. For example, `verify.ts` and `reproduce.ts` could take the lock file path, the runner function and the compiler starter as internal function parameters, which `cli.ts` never exposes. State which fixture or stand-in causes each timeout, and which of these tests use the internal functions instead of the command line.

### [codebase-15-1] The synchronous TypeScript client conflicts with the promised SIGINT/SIGTERM cleanup [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 434-434 as of round 15 (Limits / Interruption (also lines 280, 432, 891 and 900))
*   **Discrepancy Description:** Line 434 says that on SIGINT or SIGTERM every command stops its child processes, deletes its temporary and staging folders and exits with 130 or 143. Line 900 fixes the synchronous client `typescript/sync` for project analysis. In the supplied 7.1.2 API types, calls such as `getSemanticDiagnostics` return their result directly, so the call blocks the main thread. Node runs JavaScript signal handlers on the event loop, so a handler cannot run while such a call is in progress. Installing the handler also removes the default action of the signal. A SIGTERM sent to Viper-TS during a long analysis therefore does nothing until the synchronous work yields. The plan does not mention this or say where the synchronous client runs.
*   **Rationale:** Line 280 accepts that analysis has no time limit because 'The caller stops the process', and line 432 relies on the same thing. This is exactly the case where a normal SIGTERM has no effect and only SIGKILL works, which skips cleanup. The planned signal test (line 920) covers child processes started by `process.ts`, not a signal during analysis, so it would not find the problem. The implementer would have to choose a worker, a child process or the asynchronous client, which the zero-decision rule forbids.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Decide this in the plan. For example, run the synchronous client in a worker thread or a separate child process so the main thread stays responsive, or use the asynchronous client. Name the affected files, and add a test that sends SIGTERM to Viper-TS during a blocked compiler call and checks the exit code and folder cleanup.

### [design-15-2] Rejections are attributed to the author without the link that the standard requires [`design`] - Severity: Nit
*   **Affected Scope:** Lines 285-333 as of round 15 (Alternatives Considered (A to H))
*   **Discrepancy Description:** Alternatives A to H use 'Rejected by author' as the start of the rejection reason, and line 285 says these decisions were made during drafting. No issue, discussion or PR is linked. For A, G and H the text says that the author gave no reason and that the stated one is inferred.
*   **Rationale:** The Alternatives Rule says that rationales must state concrete trade-offs and must not attribute a rejection to a maintainer without linking their issue, discussion or PR. The technical trade-offs are present, so the analysis itself is adequate. Only the unlinked attribution does not follow the rule.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Same as structural-2-1.
*   ***Proposed Edit:*** None

### [design-15-3] CUJ 1 omits the requirement that the project has TypeScript 7.1.2 installed [`design`] - Severity: Nit
*   **Affected Scope:** Lines 70-72 as of round 15 (Critical User Journeys, CUJ 1)
*   **Discrepancy Description:** The preconditions of CUJ 1 are the source file, contracts.json and a successful check-env. check-env covers Viper-TS's own tools. Line 747 says that a project whose own `typescript` package is missing or does not match the lock file gets UNSUPPORTED_COMPILER_VERSION, which is exit code 2.
*   **Rationale:** A reader who follows the stated preconditions exactly can get exit code 2 instead of the promised exit code 0 and PROVED. The corpus test already accounts for this by placing the pinned packages in a parent folder (line 946).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add to the 'Given' of CUJ 1 that the project resolves to the qualified `typescript` 7.1.2 package and that its tsconfig.json meets the option rules.

### [readiness-15-3] The description of subset.test.ts has a missing separator that changes its meaning [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 935-935 as of round 15 (Tests: subset.test.ts)
*   **Discrepancy Description:** The text says "one accepted example for each supported construct for a narrowed variable, and for `const a = 1n, b = a;`". It can be read as asking for every construct to be tested with a narrowed variable. The likely intent is three separate items: one example for each construct, one for a narrowed variable and one for the multiple declaration.
*   **Rationale:** This row is the only list of accepted cases for the supported-syntax check, so the test set should be clear.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Write: "one accepted example for each supported construct, one for a narrowed variable, and one for `const a = 1n, b = a;`".

### [codebase-15-2] Classification of mixed runner errors is not defined, but a test requires it [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 211-214 as of round 15 (JVM runner (test at line 861))
*   **Discrepancy Description:** The rules are: every error is a `VerificationError` gives `verification_failure`; a `TimeoutOccurred` is present gives `timeout`; any other error type gives `internal_error`. A list with both a `TimeoutOccurred` and another non-verification error matches the second and third rules. The text does not say that the first match wins. `ResultJsonTest` must test 'a mix of them' (line 861), with no expected outcome given.
*   **Rationale:** The result changes the user-visible status: `timeout` leads to `INCONCLUSIVE` and `internal_error` to `TOOL_ERROR`. In the supplied `silicon-Silicon.scala`, Silicon's own timeout path returns a list with only the timeout error, so the case should be rare. That is why this is a Nit.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the order of the rules, for example 'the first matching rule applies' or 'internal_error wins over timeout', and give the expected outcome for each mix in `ResultJsonTest`.

### [codebase-15-3] No planned test covers an empty `ensures` list (`safety-only`) [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 688-688 as of round 15 (Receipt; Tests; M1 corpus)
*   **Discrepancy Description:** `claim.kind` is `safety-only` when `ensures` is empty. No unit test row and none of the 46 corpus cases uses an empty `ensures`. The listed tests cover an empty clause, an empty `targets` list and `effects` that are not empty, but not this case.
*   **Rationale:** Spec section 11 names 'empty ensures' among the compulsory control and contract cases, and spec section 4.2 requires that such a result is not counted as a functional correctness proof. A target with no division also has an empty obligation list here, so `PROVED` rests on the 'every obligation' condition being met by an empty list. That edge case should be tested.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one corpus case with an empty `ensures`, expected `PROVED` with `claim.kind` equal to `safety-only`, and a matching case in `decision.test.ts` or `receipt.test.ts` for an empty obligation list.

### [codebase-15-4] The description of `subset.test.ts` is garbled [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 935-935 as of round 15 (Tests)
*   **Discrepancy Description:** The row says 'one accepted example for each supported construct for a narrowed variable, and for `const a = 1n, b = a;`'. As written, it asks for every construct to be tested with a narrowed variable. The probable meaning is three separate items: each supported construct, a narrowed variable, and a declaration with several variables.
*   **Rationale:** The standard requires specific test cases that can be written without guessing. The two readings give different test sets.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Write: 'one accepted example for each supported construct, one for a narrowed variable, and one for `const a = 1n, b = a;`'.

### [structural-15-1] Rejections are attributed to the author without a linked source [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 283-333 as of round 15 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H each open their reason with 'Rejected by author', and the introduction (line 285) says the author rejected them during drafting. No issue, discussion or PR is linked. For A, G and H the text adds that the author gave no reason and that the stated reason is inferred.
*   **Rationale:** The Alternatives Rule in the standard says rationales 'must not attribute a rejection to a maintainer without linking their issue, discussion, or PR'. The author is also the repository's git user, so the wording falls under the rule as written. The severity is low because the entries also state concrete technical trade-offs and the author is identified, so no design information is missing.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [structural-15-2] Garbled list in the subset.test.ts row [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 935-935 as of round 15 (Target Files to Create/Modify > Tests)
*   **Discrepancy Description:** The row reads 'one accepted example for each supported construct for a narrowed variable, and for `const a = 1n, b = a;`'. A separator is missing between 'each supported construct' and 'for a narrowed variable'.
*   **Rationale:** As written, it can be read as asking for each supported construct to be tested on a narrowed variable. The likely intent is three separate items: each construct, a narrowed variable (line 377), and a multi-variable declaration (line 373).
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Change it to 'one accepted example for each supported construct, for a narrowed variable, and for `const a = 1n, b = a;`'.

## Round 16

Status: resolved

Reviewers: design (completed, 3 findings), readiness (completed, 2 findings), codebase (completed, 1 findings), structural (completed, 2 findings)

### [design-16-1] Step 3 (M0) requires a test of `verify`, which is not built until step 10 (M1) [`design`] - Severity: Major
*   **Affected Scope:** Lines 923-923 as of round 16 (Target Files to Create/Modify > Tests; Order of work)
*   **Discrepancy Description:** `tests/unit/process.test.ts` is marked Create (M0) and includes the case "SIGTERM to `verify` while a stand-in compiler hangs gives exit code 143 and leaves no process or temporary folder". Line 1078 says step 3 is done only when `process.test.ts` passes. The `verify` command does not exist then: line 892 says `cli.ts` has only `check-env` in M0, `src/verify.ts` (line 915) and `src/frontend/project.ts` (line 903) are Create (M1), and line 1085 builds `verify` in step 10. The stand-in compiler is also injected through a parameter of `verify.ts`.
*   **Rationale:** The exit condition of step 3 cannot be met as written. Since the other steps run in order (line 1088), an implementer must either stop, or drop or skip the case. If it is dropped, the interruption guarantee at line 435 can lose its only end-to-end test, because no later step lists `process.test.ts` again.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Keep only the `process.ts` cases in `process.test.ts` for step 3 (limits, signals to a small parent script, environment). Move the `verify` SIGTERM case to an M1 file that step 10 already requires, such as `cli.test.ts`. Also say what process stands for "Viper-TS" in the SIGTERM case of `container.test.ts` (line 932), because step 5 comes before any command that starts a container.

### [design-16-2] `reproduce` comparison rules turn a timeout or replay difference into `mismatch` instead of `undecided` [`design`] - Severity: Major
*   **Affected Scope:** Lines 832-834 as of round 16 (Interfaces > `reproduce`)
*   **Discrepancy Description:** Lines 832-834 exempt target-level fields when a target has a `timeout` or `replay` difference, and then list the only other fields that may differ. The run-level `status` and `reasonCode` are in neither list. They are derived from the targets (line 781). Example: a bundle with one `PROVED` target is reproduced on a slower computer and the proof times out. The run status changes from `PROVED` to `INCONCLUSIVE`. By the stated rules this is a `receipt` difference outside `targets` (line 813), so the result is `mismatch` with exit code 1 (line 829), not `undecided` with exit code 2 (line 830).
*   **Rationale:** `undecided` exists to separate limits of the reviewer's computer from a bundle that does not hold up. For a single-target bundle whose status changes, the rules as written can never give it. A reviewer would be told that an honest bundle does not match, which undermines CUJ 4 and goal 5.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that the run-level `status`, `reasonCode` and `diagnostics` are not compared when any target has a `timeout` or `replay` difference. Alternatively, check the recorded run status only against the recorded target statuses, using the rule under "Exit codes".

### [readiness-16-1] Step 3 (M0) cannot finish: process.test.ts tests `verify`, which is built in step 10 (M1) [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 923-923 as of round 16 (Tests; Order of work)
*   **Discrepancy Description:** `tests/unit/process.test.ts` is marked Create (M0). It must include the case "SIGTERM to `verify` while a stand-in compiler hangs gives exit code 143 and leaves no process or temporary folder". Order-of-work step 3 (line 1078) is done only when `process.test.ts` passes. But `src/cli.ts` has only `check-env` in M0 (line 892), `src/verify.ts` and `src/frontend/project.ts` are Create (M1) (lines 915 and 903), and `verify` is delivered in step 10 (line 1085). The way to pass a stand-in compiler is also a parameter of the `verify.ts` function.
*   **Rationale:** The steps run in order (line 1088) and each phase must be testable. As written, the exit condition of step 3 cannot be met. The implementer must decide whether to skip the case, move it, or build part of `verify` early.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move the `verify` SIGTERM case to an M1 test that finishes in step 10, for example `cli.test.ts`, and state that in both rows. Keep in `process.test.ts` only the cases that need `src/process.ts` and a small parent script.

### [codebase-16-1] process.test.ts must pass in step 3 (M0) but tests the `verify` command, which is not created until step 10 (M1) [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 923-923 as of round 16 (Target Files to Create/Modify / Tests; Order of work)
*   **Discrepancy Description:** `tests/unit/process.test.ts` is marked Create (M0). One of its cases is "SIGTERM to `verify` while a stand-in compiler hangs gives exit code 143 and leaves no process or temporary folder". Step 3 (line 1078) is done only when `process.test.ts` passes, with no exception for this case. At that point `verify` does not exist: line 892 says `cli.ts` has only `check-env` in M0 and gets `verify` in M1, line 915 marks `src/verify.ts` as Create (M1), and step 10 (line 1085) builds it. The compiler stand-in also depends on `verify.ts`, because lines 1024 and 1029 say it is passed by calling the function in `verify.ts` directly. `src/frontend/project.ts`, which opens the project with the compiler, is M1 as well (step 8).
*   **Rationale:** The step 3 exit condition cannot be met as written, and M0 ends at step 7, before the tested command exists. The implementer would have to choose between skipping the case, moving it, or building part of `verify` early. The standard requires each phase to be testable and leaves no such choice to the implementer. The plan already splits `toolchain.test.ts` between steps 3 and 6, but gives no such split for `process.test.ts`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move the `verify` SIGTERM case to an M1 test that runs in step 10, for example `tests/unit/cli.test.ts`, or state in step 3 that this case is excluded and add it to the done condition of step 10. Keep the parent SIGINT and SIGTERM cases for `process.ts` in step 3, using a small test script as the parent. For the same reason, state what process receives the signal in the "SIGTERM to Viper-TS" case of `container.test.ts` (line 932), because it must pass in step 5, before any command starts a container.

### [structural-16-1] Alternatives A to H attribute rejections to the author without a linked issue, discussion or PR [`structural`] - Severity: Major
*   **Affected Scope:** Lines 285-333 as of round 16 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H each open their rejection rationale with "Rejected by author". Line 285 says that this is the person named at the top of the document. No entry links an issue, discussion or PR. Entries A, G and H also say that the reason is only inferred.
*   **Rationale:** The Alternatives Rule in the target standard says that rejection rationales must state concrete technical or scope trade-offs and "must not attribute a rejection to a maintainer without linking their issue, discussion, or PR". The concrete trade-offs are present, but the unlinked attribution breaks the second half of the rule if the author counts as a maintainer. A fresh reader cannot check the attribution.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [structural-16-2] An M0 test requires the `verify` command, which is only created in M1 [`structural`] - Severity: Major
*   **Affected Scope:** Lines 923-923 as of round 16 (Tests; Order of work)
*   **Discrepancy Description:** `tests/unit/process.test.ts` is marked Create (M0) and includes the case "SIGTERM to `verify` while a stand-in compiler hangs gives exit code 143". Line 892 says that `src/cli.ts` has only `check-env` in M0 and that M1 adds `verify`. `src/verify.ts` (line 915), `src/frontend/project.ts` and `src/frontend/compiler.ts` are also M1. Line 1078 makes a passing `process.test.ts` the completion condition of step 3, while `verify` arrives in step 10 (line 1085).
*   **Rationale:** Line 1088 says that, apart from steps 4 and 5, the steps run in order. Step 3 therefore cannot meet its own completion condition as written, and M0 cannot finish.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move the `verify` SIGTERM case to a test completed in step 10, for example `tests/unit/cli.test.ts`. Keep only the process-level signal cases in `process.test.ts` for step 3.

### [design-16-3] A precondition witness found only by Silicon is not among the replay inputs [`design`] - Severity: Nit
*   **Affected Scope:** Lines 913-913 as of round 16 (Target Files to Create/Modify > Tool source (`src/evidence/replay.ts`))
*   **Discrepancy Description:** Replay runs Silicon's counterexamples, user witnesses and the first 1,000 candidates. Line 632 describes the counterexamples as coming in the order of the runner's `errors`, which reads as the main proof's errors. When the witness search succeeds only through the counterexample of the precondition program (line 552, `nonVacuity.method` `silicon`), that input is known to satisfy the preconditions but is not in the replay list.
*   **Rationale:** If the main proof times out it gives no counterexample. The one input known to satisfy the preconditions is then never run, and a violation at that input is reported as `INCONCLUSIVE`. This is lost precision, not a false proof.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the input recorded in `nonVacuity.witness` to the replay list, for example directly after Silicon's counterexamples, and state its position in the run order.

### [readiness-16-2] No file is assigned the source-position conversion that snapshot.test.ts checks in M0 [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 925-925 as of round 16 (Tests; Tool source)
*   **Discrepancy Description:** `snapshot.test.ts` (M0, finished in step 5) must check "positions in a file with a byte order mark and a comment before the function". The rules for byte and UTF-16 offsets and for the start of a function span are at line 671. The `src/frontend/snapshot.ts` row (line 901) covers reading, hashing, path rules and links, but not positions. No other source row names the conversion, and the code that finds the function is `src/frontend/project.ts`, created in M1 (line 903).
*   **Rationale:** The implementer must choose which module owns the conversion between UTF-16 and byte offsets and the function-span rule, and whether it exists in M0. Several later modules need the same conversion.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the conversion to the `snapshot.ts` row, for example as a function that takes a file and a UTF-16 range and returns the source position from line 671. Either assign the function-span rule to the same file or move that part of the test to `project.test.ts`.

## Round 17

Status: resolved

Reviewers: design (completed, 3 findings), readiness (completed, 5 findings), codebase (completed, 1 findings), structural (completed, 2 findings)

### [readiness-17-1] The bundle does not record which tsconfig file was used, and other file names are not ruled out [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 788-788 as of round 17 (Interfaces / Bundle (also Project root, line 564; Receipt, line 679; Commands, line 805))
*   **Discrepancy Description:** `verify` takes `--project <tsconfig.json>`. The text never says whether the file must have the name `tsconfig.json`, so a file such as `tsconfig.build.json` is neither accepted nor refused explicitly. The bundle records only `inputs.projectPath`, which is the project root folder. `options` holds only `timeoutMs`, and line 679 says the project is 'in the bundle itself'. If another file name is accepted, `reproduce` cannot tell which saved config file was the entry point, especially when `extends` also saved a file named `tsconfig.json`.
*   **Rationale:** The implementer must choose either to reject other names, with an unspecified reason code, or to add a receipt field. With neither, `reproduce` can load a different configuration or fail on a valid bundle.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State one rule. Either `--project` must name a file called exactly `tsconfig.json`, with the reason code for any other name, or the receipt records the config file's path (for example `inputs.projectFile`) and `reproduce` uses it. Add a matching case to `cli.test.ts` or `reproduce.test.ts`.

### [readiness-17-2] `reproduce` must recognize run-scope results, but the receipt does not record the scope [`readiness`] - Severity: Major
*   **Affected Scope:** Lines 818-818 as of round 17 (Interfaces / `reproduce` (also reason code table, lines 751, 757, 758 and 762; Exit codes, line 781))
*   **Discrepancy Description:** A bundle 'whose status has scope "run"' must give a `bundle` difference. `UNSUPPORTED_COMPILER_OPTIONS`, `INVALID_CONTRACT`, `INVALID_WITNESS_FILE` and `PATH_NOT_ALLOWED` can each have scope run or scope target. A run-scope reason gives every target the same status, and a target-scope reason is copied to the run's own status and reason. No receipt field states the scope. For example, a one-target run refused for `strict: false` and a one-target run refused because its file is `.cts` have the same run status, target status and reason code.
*   **Rationale:** The two cases need different results: the first is a `bundle` difference with exit code 1, the second is repeated and can be a `match` with exit code 0. The implementer has to invent a way to tell them apart.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a receipt field for the scope, such as `scope: "run" | "targets"`, and include it in the schema and the `reproduce` comparison. Alternatively, define an exact rule based on existing fields. Add a `reproduce.test.ts` case for a reason code that has both scopes.

### [design-17-1] Claim that the project cannot start programs has no trial or test [`design`] - Severity: Nit
*   **Affected Scope:** Lines 903-903 as of round 17 (Target Files to Create/Modify / Tool source (src/frontend/project.ts))
*   **Discrepancy Description:** The design says that setting `runExternalCode` to `false` means "the project cannot start programs through its configuration". This is the only place the option is mentioned. No trial is cited for it, and neither `typescript-api.test.ts` (line 928) nor `project.test.ts` (line 935) lists a case that tries to run external code from the project configuration. I could not confirm the option from the supplied context: the API types file imports its option types from another file that was not supplied.
*   **Rationale:** The TypeScript process runs on the host, outside the container, on untrusted project files. This option is what supports the statement at line 143 that project code runs only in step 7. Other host-safety claims, such as those for the container and for SIGTERM, have a trial or a listed test.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Tested with TypeScript 7.1.2: the program from the project configuration ran only with runExternalCode set to true.
*   ***Proposed Edit:*** Add a case to `typescript-api.test.ts` in M0: a project whose configuration asks the compiler to run a program that writes a marker file. Assert that the marker is not created and that the run gives a defined status. Mention the option in the "Project code is hostile" row of the risk table.

### [design-17-2] Lowering is described as explicit steps, but the M1 form has nested expressions [`design`] - Severity: Nit
*   **Affected Scope:** Lines 450-454 as of round 17 (Lowering and Viper output)
*   **Discrepancy Description:** Line 147 says lowering produces "a small typed form with explicit steps" in which each operand is evaluated once, from left to right. Spec rule R-SEM-04 also requires lowering "into explicit typed temporaries in JavaScript evaluation order". The M1 form defined here has only nested `Unary`, `Binary` and `Conditional` expressions, with no temporaries, and the output for `abs` (line 509) is one nested expression. The table of spec replacements (lines 106-116) does not list R-SEM-04, although line 6 says the spec applies wherever the README does not decide.
*   **Rationale:** A new implementer gets two different instructions for `ir.ts` and `lower.ts`. Nesting appears safe in M1, because accepted expressions have no side effects and the only modeled fault is division by zero. The document does not state that reason, and it will stop holding when calls and heap reads arrive.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add an R-SEM-04 row to the replacement table saying that M1 keeps expressions nested because they have no side effects, and that temporaries are introduced with M3 or M4. Adjust line 147 to match.

### [design-17-3] Rejections are attributed to the author without the link the standard asks for [`design`] - Severity: Nit
*   **Affected Scope:** Lines 285-333 as of round 17 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H each say "Rejected by author". Line 285 gives a date but no issue, discussion or PR. For A, G and H the reason is marked as inferred. The Target Standard says that rejection rationales must not attribute a rejection to a maintainer without linking their issue, discussion or PR. I treat the named author as the maintainer, because the author is also the repository's git user.
*   **Rationale:** The concrete trade-offs are present in every entry, so the alternatives themselves are properly evaluated. Only the attribution misses the standard: a fresh reader cannot check it, and an inferred reason reads as weaker than the technical argument beside it.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Same as structural-2-1.
*   ***Proposed Edit:*** None

### [readiness-17-3] It is unclear whether a binary minus belongs to the literal after it [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 552-552 as of round 17 (Interfaces / Witness search)
*   **Discrepancy Description:** The rule says 'A minus sign directly before a literal belongs to it.' It does not say whether this means only a unary minus or also the operator in `x -1n` or `x - 1n`.
*   **Rationale:** The candidate order is defined exactly and is tested in `witness.test.ts`. The two readings give different candidate lists: 1, 0, 2 or -1, -2, 0.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Define the rule on the syntax tree, for example: only a unary `-` whose operand is the literal is included.

### [readiness-17-4] The functions for the statement tests are not given [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 1097-1097 as of round 17 (Verification Plan / Statements match Node)
*   **Discrepancy Description:** `statement-values.test.ts` needs 'one small function' for each of the five statement rules. The faults are listed, but the functions are not. The text also does not say how the fault is applied to the generated program, although line 1036 puts the statement forms inside `emit.ts`, where they cannot be replaced through `rules.json`.
*   **Rationale:** The standard asks for specific test cases. Whether a fault is detected depends on the function. For example, leaving out the `goto` is visible only if a later statement changes the result.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** List the five functions with their faults, and state that the test edits the generated Viper text, or name the hook in `emit.ts` that it uses.

### [readiness-17-5] The runner release workflow leaves the tag name, file name and approval step open [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 606-608 as of round 17 (Interfaces / Runner JAR (also line 851))
*   **Discrepancy Description:** The workflow starts 'from a tag' and the author 'approves the release'. The tag pattern that starts it, the name of the released file and the GitHub mechanism for the approval are not stated.
*   **Rationale:** The implementer must choose all three to write `runner-release.yml` and the lock file's `url`. The choice also decides whether the approval happens before or after publication.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Give the tag pattern (for example `runner-v<version>`), the asset name, and the approval mechanism, such as a protected GitHub environment or a draft release that the author publishes.

### [codebase-17-1] Target contents are undefined when a run-scope failure appears after targets have finished [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 746-746 as of round 17 (Interfaces / Receipt (also lines 763, 774 and 901))
*   **Discrepancy Description:** Line 746 says a run-scope reason code gives every target the same status. Line 901 checks for SOURCE_CHANGED only after the last target, when targets may already have results such as PROVED obligations, a backend part, a nonVacuity witness and a replay result. INTERNAL_ERROR (line 774) can also occur at that point. The plan does not say whether these target entries keep their completed evidence, or are reset to NOT_RUN obligations with no backend part. The obligation state table (lines 655-660) covers only what happened to the main proof, so by that table the obligations would stay PROVED under a target whose status is INPUT_ERROR.
*   **Rationale:** The implementer of src/verify.ts and of the cross-field checks in src/evidence/receipt.ts must choose one behavior, which the Zero-Decision Rule does not allow. The effect is limited, because the overall status is still not PROVED and reproduce rejects bundles with a run-scope status.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one sentence after line 746, for example: when a run-scope failure is found after targets have finished, each target's status and reasonCode are replaced and its completed obligations, backend, nonVacuity and replay parts are kept (or state that they are removed). Add a matching case to a test that runs verify.

### [structural-17-1] Author-attributed rejections have no linked record [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 285-333 as of round 17 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H each say 'Rejected by author', and the introduction names the author, but no issue, discussion or PR is linked. For A, G and H the document says the reason is inferred.
*   **Rationale:** The standard's Alternatives Rule says a rationale must 'not attribute a rejection to a maintainer without linking their issue, discussion, or PR'. The concrete trade-offs are present for each entry, and the attributed person is the document's own author, so this is a traceability gap and not a missing evaluation.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [structural-17-2] Step 7 completion condition does not cover all M0 documents [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 1082-1082 as of round 17 (Order of work)
*   **Discrepancy Description:** Step 7 is named 'Gobra audit and document fixes' and ends M0, but its 'Done when' condition only covers audit entries and notices. It does not mention doc/toolchain.md (Create, M0, line 1071), the SPEC-DRAFT.md replacements (line 1069) or the README.md link fixes (line 1068). No other step names doc/toolchain.md either.
*   **Rationale:** Read literally, M0 can be declared finished while a listed M0 file is missing and the spec still contradicts this design. Step 11, by contrast, names its documents explicitly.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Extend the condition in step 7: doc/toolchain.md is written, and the M0 changes to README.md and doc/SPEC-DRAFT.md are applied.

## Round 18

Status: resolved

Reviewers: design (completed, 4 findings), readiness (completed, 3 findings), codebase (completed, 2 findings), structural (completed, 2 findings)

### [codebase-18-1] Accepted kinds of target file are not defined (.js, .jsx, .tsx, .d.ts) [`codebase`] - Severity: Major
*   **Affected Scope:** Lines 374-394 as of round 18 (Detailed Implementation Plan / Scope (also 'Compiler options and errors', line 526))
*   **Discrepancy Description:** The scope rules say which function syntax is accepted, but not which source file extensions may hold a target. The only extension rules are at line 526: `.cts` is always refused, and `.mts` or `.ts` is required only when `module` is `node16`, `node18`, `node20` or `nodenext`. With `module` set to `es2020`, `es2022`, `esnext` or `preserve`, nothing says what happens to a target in a `.tsx` file, in a `.js` or `.jsx` file loaded through `allowJs`, or in a `.d.ts` file. A search of the design finds no mention of `.tsx`, `allowJs`, `checkJs` or `.d.ts`. The plan also does not say what happens to a function declaration without a body, such as `export function f(x: bigint): bigint;` in a `.d.ts` file. That form needs no `declare` keyword, so the listed rejection of `declare` does not cover it.
*   **Rationale:** The implementer must choose whether to accept these files and which reason code applies, which breaks the Zero-Decision Rule. The choice matters for `.js` files. With `allowJs` and without `checkJs`, the compiler does not report type errors in them, although the plan relies on visible type errors (line 394). Their types can come from JSDoc comments, and the rule that the result type 'must be written' does not say whether JSDoc counts. No case in `subset.test.ts`, `project.test.ts` or the corpus covers any of these files.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Confirmed: TypeScript 7.1.2 reported no error for a JavaScript function that returns the wrong type. Only .ts and .mts files are accepted.
*   ***Proposed Edit:*** State the accepted extensions for a target, for example `.ts` and `.mts` only, not declaration files. Give the status and reason code for every other extension and for a function declaration without a body, and say where this falls in the order of checks. Add one test for each to `project.test.ts` or `subset.test.ts`.

### [design-18-1] Rejection rationales are attributed to the author, three of them with only an inferred reason [`design`] - Severity: Nit
*   **Affected Scope:** Lines 286-334 as of round 18 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H all say 'Rejected by author' without a linked issue, discussion or PR. For A, G and H the text says the reason is inferred.
*   **Rationale:** The standard asks for specific, documented reasons and says a rejection must not be attributed to a maintainer without a link. Whether the document's own author counts as a maintainer is arguable, and the concrete trade-offs are already present, so this is a wording problem and not a missing evaluation.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Same as structural-2-1.
*   ***Proposed Edit:*** None

### [design-18-2] Accepted file kinds for a target are not stated [`design`] - Severity: Nit
*   **Affected Scope:** Lines 374-394 as of round 18 (Detailed Implementation Plan / Scope)
*   **Discrepancy Description:** The module rules mention .ts, .mts and .cts, but the document never says whether a target may be in a .js, .jsx, .tsx or .d.ts file. A project with allowJs and without checkJs can include JavaScript files whose types come from JSDoc.
*   **Rationale:** The compiler does not report ordinary semantic errors for such JavaScript files, so the rule 'Type errors must be visible' can be bypassed without noCheck or a @ts-ignore comment. Assignment and return rules have empty signatures (line 1039), so they appear to rely on the compiler for type agreement. The likely result is a malformed Viper program and TOOL_ERROR where UNSUPPORTED is expected; I did not find a path to a false proof.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that a target file must be .ts or .mts, name the reason code for any other extension, and add one case to project.test.ts.

### [design-18-3] The TypeScript process has no memory limit and the risk is not listed [`design`] - Severity: Nit
*   **Affected Scope:** Lines 421-423 as of round 18 (Limits; Risks and Mitigations)
*   **Discrepancy Description:** The Limits table bounds TypeScript analysis by time (10 minutes) and source size (64 MiB) only. Java, Z3 and the replay container all have memory limits. The risk row for slow projects (line 281) also covers only time.
*   **Rationale:** The compiler runs on the host over project input that the spec treats as untrusted (R-SEC-01), and R-SEC-03 asks for bounded memory where enforceable. Small sources with expensive types can use much memory well before 10 minutes pass.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Recorded as an accepted risk. No memory limit for the compiler was tried.
*   ***Proposed Edit:*** Add a memory bound for the compiler process if one can be enforced, or record the missing limit as an accepted risk in the Risks table.

### [design-18-4] The fault for the 'block' rule can produce a malformed program [`design`] - Severity: Nit
*   **Affected Scope:** Lines 1100-1106 as of round 18 (Verification Plan)
*   **Discrepancy Description:** The fault is made by editing the generated text so that 'Both variables get the same name'. All local variables are declared at the start of the method (line 410), so a plain rename leaves two declarations of the same variable.
*   **Rationale:** Duplicate declarations should fail Silver's checks and give input_error, not a rejected result, so the test would not show that Silicon catches the wrong rule. The trial program m_block_bad in vpr/f/st2.vpr avoids this by having only one declaration.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say that the second declaration is removed as well, and require the outcome verification_failure for every fault test so that a malformed program cannot count as a rejection.

### [readiness-18-1] Runner result format does not say what to write for errors without a member or position [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 624-624 as of round 18 (Interfaces / Runner)
*   **Discrepancy Description:** The `errors` entry lists `kind`, `reason`, `member`, `start`, `end` and `message`. Only `reason` is allowed to be `null`, and only `counterexample` is described as optional. Some errors that the runner must report have no member and no source position. The pinned Silicon source returns `SilTimeoutOccurred(config.timeout(), "second(s)")` for its own timeout (silicon-Silicon.scala line 216), and its sorting code has a fallback for errors whose position is not a line and column (lines 290-292).
*   **Rationale:** The implementer must decide this for both `ResultJson.scala` and `schemas/runner-result.schema.json`. If the schema requires the fields as the table reads, a Silicon timeout result fails validation and becomes `TOOL_ERROR` / `RUNNER_FAILED` instead of `INCONCLUSIVE` / `TIMEOUT`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State that `member`, `start` and `end` are `null` when Silver gives none, for example for a timeout or an internal error. Also state that a verification error without a position matches no obligation, so it leads to `RESULT_INCONSISTENT`.

### [readiness-18-2] Required receipt fields for targets that stop early are not defined [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 747-747 as of round 18 (Interfaces / Receipt)
*   **Discrepancy Description:** The rule is only that unused section 8 fields are left out. The text defines `target` for a missing function, and `obligations` and `backend` for a proof that did not run. It does not say whether `claim`, `nonVacuity` and `replay` are present for a target that ended with, for example, `UNSUPPORTED_SYNTAX`, `INVALID_CONTRACT` or `VACUOUS_CONTRACT`. Values such as `nonVacuity.status: unknown` and `replay.status: not_needed` could be written, or the parts could be left out. `claim.features` cannot be computed when a construct has no rule.
*   **Rationale:** The implementer must choose when writing `schemas/receipt.schema.json` and the cross-field checks in `receipt.ts`. Consumers read these receipts, so the choice is part of the public format.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a short table that shows, for each stopping point (rejected before lowering, vacuous precondition, tool error in the precondition program, main proof run), which of `claim`, `nonVacuity`, `replay`, `obligations` and `backend` are present.

### [readiness-18-3] The `syntax` value in rules.json is not defined for statement and multi-token rules [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 1039-1039 as of round 18 (Target Files / Rule coverage)
*   **Discrepancy Description:** Statement rules have the same fields as expression rules, but only `signatures` and `viper` get a stated value. The three sample entries at lines 480-496 show `syntax` as one operator token, or `null` for a literal. The text does not give the value for `conditional`, `declare`, `assign`, `block`, `if` or `return`. The "Syntax" column in the coverage table shows source examples such as `c ? x : y`, not field values.
*   **Rationale:** `schemas/rules.schema.json` and `semantics/rules.json` need one fixed meaning for this field. Unary and binary `-` also share a token, so a lookup by `syntax` alone is ambiguous.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Say that `syntax` is the operator token for unary and binary operators and `null` for all other rules, and that the operator is selected by `syntax` together with the number of operands. Otherwise list the value for each rule ID.

### [codebase-18-2] JSON Schema version for the files in schemas/ is not stated [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 870-887 as of round 18 (Target Files to Create/Modify / Schemas and rules)
*   **Discrepancy Description:** The plan creates 14 schema files and pins `ajv` 8.20.0 (line 402), but does not say which JSON Schema draft they use. Ajv 8 uses draft-07 with its default export and needs a different entry point for draft 2019-09 or 2020-12.
*   **Rationale:** The choice affects the `$schema` value in every schema file, the Ajv import in `src/json.ts`, and some keywords, for example `$defs` and `unevaluatedProperties`. The implementer would have to make it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add the draft to the 'Packages' row under 'Fixed choices' or to the start of 'Interfaces', for example: 'All schemas use JSON Schema draft-07, Ajv's default.'

### [structural-18-1] Rejections A to H are attributed to the author without a link [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 286-334 as of round 18 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H each say "Rejected by author". Line 286 identifies the author as the person named at the top but links no issue, discussion or PR. For A, G and H the reason is also marked as "Inferred".
*   **Rationale:** The Alternatives Rule says a rationale must not attribute a rejection to a maintainer without linking their issue, discussion or PR. The author appears to be the repository's maintainer, so the wording conflicts with the letter of the rule. This is a Nit because every entry already gives a concrete technical or scope trade-off, and the author of the document is the person who made the decision.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [structural-18-2] The clamp corpus entry does not say that it must use an `if` statement [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 964-964 as of round 18 (Target Files to Create/Modify > Tests (corpus table) and Rule coverage)
*   **Discrepancy Description:** `true-clamp` is described only as "Returns `lo` if `x < lo`, `hi` if `x > hi`, else `x`". A nested conditional expression would also fit that description. The Rule coverage table (line 1064) uses `true-clamp` and `false-clamp-unordered` as the two cases for the `if` statement rule, and `false-clamp-unordered` (line 989) is defined as "As `true-clamp`".
*   **Rationale:** Line 1037 says `corpus.test.ts` fails if a listed case does not use its rule. An author who writes the case from the corpus table alone could choose the conditional operator and leave the `if` rule without either case. Other entries, such as `true-sign`, do state the required form.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the form in the `true-clamp` row, for example `if (x < lo) { return lo; } else { if (x > hi) { return hi; } else { return x; } }`, or add "with `if`/`else` statements".

## Round 19

Status: resolved

Reviewers: design (completed, 4 findings), readiness (completed, 1 findings), codebase (completed, 2 findings), structural (completed, 2 findings)

### [design-19-1] A proof that runs out of memory is reported as a tool failure, which conflicts with Goal 4, the spec and the timeout handling [`design`] - Severity: Major
*   **Affected Scope:** Lines 426-450 as of round 19 (Limits (also Goals line 39, How a status is chosen lines 225-236, Risks line 282))
*   **Discrepancy Description:** When Z3 reaches its 4 GiB limit or Java reaches its heap limit, the target gets `TOOL_ERROR` / `RUNNER_FAILED` and the run exits with code 3. This is a resource budget running out on a hard proof, like a timeout, but it is handled differently in three ways. (1) Line 225 starts replay only after a rejected obligation or a timeout, so a false contract whose proof runs out of memory is never replayed and cannot become `VIOLATION`. (2) Line 450 lets the main proof run after the precondition program times out, but a memory failure in that optional program ends the target with all obligations `NOT_RUN`. (3) One such target makes the whole run exit with 3, as if the installation were broken.
*   **Rationale:** Goal 4 (line 39) says a failed proof without a concrete run is `NOT_PROVED` or `INCONCLUSIVE`. Spec §8 defines `INCONCLUSIVE` as 'Unknown, timeout, exhausted budget'. The table of spec replacements (lines 106-117) does not list this change, although line 6 says the spec applies to everything the README does not decide. The document already knows the error that Silicon returned in the trial (`prover.interaction.failed`), so the gap is a design choice that is not justified.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Tested: Z3 at its memory limit and a killed Z3 give different messages through Silicon. Running out of memory is now INCONCLUSIVE / OUT_OF_MEMORY, and replay still runs.
*   ***Proposed Edit:*** Treat memory exhaustion as a resource limit: `INCONCLUSIVE` with its own reason code, with replay allowed, and with the main proof still run when only the precondition program is affected. If `prover.interaction.failed` cannot be told apart from a real Z3 crash, say so, still allow replay and the main proof, and add the deviation from §8 and the exception to Goal 4 explicitly.

### [structural-19-1] Alternatives A to H attribute rejections to the author without a link [`structural`] - Severity: Major
*   **Affected Scope:** Lines 287-335 as of round 19 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H each use the wording 'Rejected by author' (lines 293, 299, 305, 311, 317, 323, 329, 335), and line 287 says the author rejected them during drafting on 2026-12-22. No issue, discussion or PR is linked. A, G and H also say that the reason is inferred.
*   **Rationale:** The Alternatives Rule says a rationale must 'not attribute a rejection to a maintainer without linking their issue, discussion, or PR'. This finding assumes that the document's author counts as a maintainer; the document does not say so explicitly. The technical trade-offs themselves are stated, so only the attribution breaks the rule, not the evaluation of alternatives.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [design-19-2] No nesting-depth limit, although the spec requires one [`design`] - Severity: Nit
*   **Affected Scope:** Lines 419-435 as of round 19 (Limits)
*   **Discrepancy Description:** The limits cover file sizes, target count, time, memory and output, but not the nesting depth of an expression, a statement or a JSON value. A clause of up to 1 MiB or a source file within the 64 MiB total can hold a very deep expression. The subset check, lowering, emitter and evaluator all walk a nested expression form. The document does not say what happens when one of them exhausts the JavaScript stack. By the table at line 788, an unexpected exception is `INTERNAL_ERROR` with scope Run.
*   **Rationale:** Spec R-SEC-01 requires 'nesting/size limits' on untrusted input, and the replacement table does not remove that rule. With scope Run, one deeply nested function or clause would replace the status of every other target with `TOOL_ERROR`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a fixed depth limit to the table, with a target-level result for source and clauses (for example `UNSUPPORTED_SYNTAX` and `INVALID_CONTRACT`), and one test case for each.

### [design-19-3] The risk that a shared bundle discloses source code is not stated [`design`] - Severity: Nit
*   **Affected Scope:** Lines 802-802 as of round 19 (Bundle (also CUJ 4 and Risks and Mitigations))
*   **Discrepancy Description:** `source/` contains every project and dependency file that the compiler read, not only the file with the target. CUJ 4 is about giving a bundle to a reviewer. The Risks table (lines 271-283) and the bundle description do not tell the user that sharing a bundle can share much of a private project.
*   **Rationale:** The target standard asks for security implications to be called out. Spec R-EVD-01 says source disclosure must be explicit, and that a redacted report must be labeled as not independently reproducible.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add a risk row that says what a bundle contains, and state it in `doc/support.md` or the README setup steps. Say that a bundle without the source cannot be used with `reproduce`.

### [design-19-4] Rejections are attributed to the author without a linked record [`design`] - Severity: Nit
*   **Affected Scope:** Lines 287-335 as of round 19 (Alternatives Considered)
*   **Discrepancy Description:** Alternatives A to H say 'Rejected by author'. No issue, discussion or PR is linked. For A, G and H the document says that the author gave no reason and that the stated reason is inferred.
*   **Rationale:** The target standard says a rationale must 'not attribute a rejection to a maintainer without linking their issue, discussion, or PR'. The technical trade-offs are present, so only the attribution is a problem. It may be acceptable if the document author's own decisions are considered outside this rule, but the text does not say that.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Same as structural-2-1.
*   ***Proposed Edit:*** None

### [readiness-19-1] `reproduce --timeout-ms` does not say what happens with a value below the recorded limit [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 820-825 as of round 19 (Interfaces / Commands and `reproduce`)
*   **Discrepancy Description:** Line 825 says the optional `--timeout-ms` "can raise the time limit". The plan does not say what the command does when the value is inside the allowed range (1,000 to 3,600,000) but lower than the `options.timeoutMs` saved in the bundle. The implementer must choose between accepting it, using the larger of the two values, or returning `INVALID_ARGUMENTS`.
*   **Rationale:** The three choices give different visible results: a possible `undecided` with a `timeout` difference (exit code 2), a normal run with the saved limit, or an input error with the short output object. The Zero-Decision Rule asks for this edge case to be fixed in the plan. The impact is small, because no choice can produce a false match.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one sentence, for example: "Any value in the allowed range is accepted and replaces the saved limit, also when it is lower." Alternatively, state that a lower value gives `INVALID_ARGUMENTS`.

### [codebase-19-1] Two unit tests need a proof run, but the plan does not say whether it is real or simulated [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 950-951 as of round 19 (Target Files to Create/Modify > Tests)
*   **Discrepancy Description:** `tests/unit/witness.test.ts` must cover "the Silicon fallback", and `tests/unit/cli.test.ts` must cover "a source file that changes after the first target has finished". Both need a runner result. The Verification Plan lists `npm run test:unit` as "Fast tests" and names only `test:backend`, `test:replay` and `test:corpus` as "Tests with real tools" (lines 1107-1108). The "Stand-in tools" table (lines 1040-1044) has stand-ins for Z3 timeouts, the compiler, and the lock file, but none for a runner that returns a chosen result.
*   **Rationale:** The implementer must choose between running the real Java, Silicon and Z3 in the unit suite, which conflicts with the grouping in the Verification Plan, and designing a fake runner or an injection point in `witness.ts` that the plan does not describe. The Zero-Decision Rule asks for this choice to be made in the plan.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State which one applies. Either say that these two cases use the real tools and move them to `tests/backend/`, or add a runner stand-in to the table and say how `witness.ts` and `verify.ts` receive it.

### [codebase-19-2] Shared test stand-ins have no file in the file list [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 1036-1044 as of round 19 (Target Files to Create/Modify > Stand-in tools)
*   **Discrepancy Description:** The stand-in Z3 script with its `hang` file, the stand-in compiler and the test lock file are described by behavior only. They are needed by several test files: `cli.test.ts` (hanging compiler, line 951), `replay.test.ts` (proof timeout, line 960) and `reproduce.test.ts` (failing compiler, invalid lock file, changed tool hash, timeout in the repeat, line 961). No helper or fixture file for them appears in the Tests table. Only `runner.test.ts` says where its own stand-ins are written (line 943).
*   **Rationale:** The standard asks for an explicit list of exact paths that can serve as a write allowlist. An implementer who puts this shared code in a helper module would create a file outside the list. The alternative is to copy it into three test files. The plan does not say which is intended.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one row for a shared helper, for example `tests/helpers/stand-ins.ts` (Create, M1), that writes the scripts and the test lock file to a temporary directory. Or state that each test file generates its own.

### [structural-19-2] Stray leading space before a paragraph [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 758-758 as of round 19 (Interfaces > Receipt)
*   **Discrepancy Description:** The paragraph starting with `reasonCode` has one leading space. The other body paragraphs start at column one.
*   **Rationale:** It renders correctly, but it is an inconsistency in the Markdown source.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Remove the leading space.

## Round 20

Status: resolved

Reviewers: design (completed, 2 findings), readiness (completed, 3 findings), codebase (completed, 2 findings), structural (completed, 2 findings)

### [design-20-1] Path explosion from sequential if statements in M1 is not identified, measured or limited [`design`] - Severity: Major
*   **Affected Scope:** Lines 270-285 as of round 20 (Risks and Mitigations (also Fixed choices, line 411; Limits, line 435))
*   **Discrepancy Description:** M1 accepts if/else and mutable locals, and lowers each source `if` to a Viper `if` (line 473). The fixed Silicon options at line 411 do not set `--moreJoins`. The pinned Config.scala (lines 559-563) has it default to `JoinMode.Off`. Branches are then not joined, so n independent `if` statements that each update a local and fall through can create up to 2^n symbolic paths. The risk table covers path growth only for parameters sharing a property in M3 (line 280). The Z3 row (line 279) concerns slow solving, not the number of paths. The nesting limit of 200 and its 3-second trial do not cover this case: the trial program vpr/f/if200.vpr has nested ifs on ordered thresholds, not a sequence of independent ifs that fall through.
*   **Rationale:** This is a scalability limit of the first shipped milestone, on ordinary supported code such as a chain of `if (cond) { r = r + 1n; }` statements. A moderately long function can use up the whole proof budget and return INCONCLUSIVE / TIMEOUT. It does not cause a false proof, but the standard requires scalability limits and mitigations to be stated. The trial quoted at line 435 may give the reader false confidence. For false contracts, `--numberOfErrorsToReport=0` can also repeat the same failure once per path, which increases the runner result and the list of replay inputs. The exponential growth is inferred from the option default and Silicon's path-based execution; no supplied trial measures it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Measured. Without joining, 16 if statements in a row timed out in 25 seconds; with --moreJoins=2 they took 1.9 seconds, and 20 still timed out. Results on 51 trial programs were the same in both modes. No reviewer has checked this fix, because round 20 was the last.
*   ***Proposed Edit:*** Add a risk row for sequential branches in M1. Add a trial or backend fixture with, for example, 5, 10, 15 and 20 sequential fall-through ifs, for a true and a false contract, and record time and path count. Then either document the practical limit in doc/support.md or evaluate `--moreJoins` as part of the pinned options, before M1 fixes the option list. State at line 435 that the 200-level trial covers nesting only.

### [structural-20-1] Alternatives A to H attribute rejections to the author without a linked record [`structural`] - Severity: Major
*   **Affected Scope:** Lines 289-337 as of round 20 (Alternatives Considered)
*   **Discrepancy Description:** The 'Reason for Rejection' entries of Alternatives A to H (lines 295, 301, 307, 313, 319, 325, 331, 337) each begin with 'Rejected by author'. Line 289 identifies the author and a drafting date, but no issue, discussion or PR is linked. For A, G and H the text also says that the author gave no reason and marks the reason as inferred.
*   **Rationale:** The Alternatives Rule in the Target Standard says rationales must 'not attribute a rejection to a maintainer without linking their issue, discussion, or PR', and requires 'specific, documented reasons'. The author is the project's decision maker, so the rule applies. The technical trade-offs themselves are present; the unlinked attribution and the 'inferred' label are the deviation.
*   ***AI Suggestion:*** CONTEST
*   ***Justification:*** Settled in round 2 (structural-2-1). The standard's rule covers maintainers; the entries name the document's author.
*   ***Proposed Edit:*** None

### [design-20-2] The stated reason for rejecting bubblewrap does not separate it from the chosen design [`design`] - Severity: Nit
*   **Affected Scope:** Lines 327-333 as of round 20 (Alternative G: Run project code with bubblewrap)
*   **Discrepancy Description:** The rejection rests on an inferred reason with two parts: bubblewrap works only on Linux, and it fails on hosts that block unprivileged user namespaces. The plan supports only Linux x64 (line 405), and the entry itself concedes that the first part matters mainly for later platforms. The second part also applies to rootless Podman, one of the two accepted engines, because rootless Podman needs unprivileged user namespaces too. The entry does not mention this.
*   **Rationale:** The standard requires alternatives to be rejected for concrete technical or scope trade-offs. As written, neither part favors the container for M0 and M1 when Podman is used rootless. The bubblewrap option would also remove the replay image and the difference between the two engines. The point about rootless Podman is general knowledge and was not tested in the supplied trials.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Have the author replace the inferred reason with a confirmed one that distinguishes the options for M0 and M1, for example a pinned Node image by digest, built-in memory and process limits, or Docker's daemon mode on hosts that block user namespaces. Also note that rootless Podman shares the user-namespace requirement, in this entry and in doc/toolchain.md.

### [readiness-20-1] The 200-level nesting limit does not say how a level is counted [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 435-435 as of round 20 (Limits)
*   **Discrepancy Description:** The limit is '200 levels in a target function or a clause' for 'nesting of expressions and statements', but the counting rule is missing. The text does not say whether source parentheses count (the lowering table drops them), whether an `else if` chain adds a level per link, whether a left-associative chain such as `a + b + c` counts one level per operator, or whether statement depth and expression depth are added together or limited separately.
*   **Rationale:** The limit decides between acceptance and UNSUPPORTED_SYNTAX or INVALID_CONTRACT, and lines 951 and 956 require tests with 201 levels. Two implementers could place the boundary differently and both follow the text, so the choice is left to the implementer.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one sentence that defines the count, for example: the depth is the largest number of nested statement and expression nodes on one path from the function body or clause root, where each operator node counts as one, parentheses count or do not count, and an `else if` counts as a nested `if`.

### [readiness-20-2] Bundle contents are not defined for runs that stop early [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 802-809 as of round 20 (Bundle)
*   **Discrepancy Description:** The list says the directory contains receipt.json, contracts.json, toolchain.json, witnesses.json when given, source/ and links.json. A receipt is also written for run-scope failures that happen before some of these exist: a missing or unreadable contract file (INVALID_CONTRACT), an oversized contract or witness file (INPUT_TOO_LARGE), or a wrong compiler version, which is checked before the source is loaded. The text does not say which files are then left out, or whether a malformed or oversized input file is still copied.
*   **Rationale:** Line 932 requires a receipt whenever the arguments are valid and the output can be written, and line 955 tests an unreadable contract file. Lines 753-759 define which receipt parts are left out, but only for the receipt and its targets, not for the bundle files.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the rule in this section, for example: a file is present only when the run reached the step that reads or produces it; an input file that was read is copied unchanged even if its format is wrong; a missing or oversized input file is left out.

### [readiness-20-3] Replay status is not defined when no input satisfies the preconditions [`readiness`] - Severity: Nit
*   **Affected Scope:** Lines 930-930 as of round 20 (Tool source (src/evidence/replay.ts))
*   **Discrepancy Description:** Replay uses only inputs that satisfy the preconditions. When the witness search found none and Silicon's counterexamples from the main proof also do not qualify, the input list is empty. The document does not say which `replay.status` (line 708) is recorded, whether a container is started, or whether replay.json is written.
*   **Rationale:** This state is reachable: an obligation can be rejected while the precondition witness is unknown. `not_needed`, `no_violation_found` and `failed` are all plausible readings, and `no_violation_found` could suggest that inputs were run. The status is stored in the receipt and compared by `reproduce`.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Name the status for an empty input list and say that no container is started. Also state whether `unavailable` takes priority when the target is not eligible for replay or no container program is configured.

### [codebase-20-1] Contracts in bigint-division.vpr and counterexample.vpr are not specified [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 948-948 as of round 20 (Detailed Implementation Plan > Target Files > Tests (tests/backend/fixtures/))
*   **Discrepancy Description:** The fixtures row states the exact true and false claims for alias-<n>.vpr and number-mapping.vpr, but gives no claims for bigint-division.vpr. For counterexample.vpr it gives neither the program nor the variable values that runner.test.ts (line 946) must check.
*   **Rationale:** The Implementation Readiness Standard asks for specific test cases and leaves no choices to the implementer. The two neighboring fixtures are fully specified, so this is a gap in the same row. The effect is small, because rules.test.ts also compares semantics/bigint.vpr with Node for all four sign combinations.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Add one sentence for each: the true and false division/remainder claims in bigint-division.vpr, and the program plus expected counterexample values for counterexample.vpr. The trial programs div.vpr and ce.vpr already contain usable examples.

### [codebase-20-2] No ECMAScript edition is fixed for the rule references [`codebase`] - Severity: Nit
*   **Affected Scope:** Lines 486-507 as of round 20 (Lowering and Viper output (semantics/rules.json format))
*   **Discrepancy Description:** Each rule has an `ecmascript` field such as `sec-equality-operators`, but neither the rules.json format, the toolchain.lock.json form (lines 597-607) nor 'Fixed choices' says which ECMAScript edition these section IDs refer to. SPEC-DRAFT.md §14 says to pin a precise ECMAScript edition in the release lock or manifest, and the 'Decisions' replacement table does not replace that requirement.
*   **Rationale:** Line 6 says the spec applies to everything the README does not decide. Goal 3 requires every enabled rule to name its ECMAScript rule. Without an edition the reference is not exact, and the implementer must decide where to record it.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** State the edition (the README and spec both link to ECMAScript 2026) and where it is recorded, for example one top-level field in semantics/rules.json, or say that pinning it is deferred to the v1 release.

### [structural-20-2] Note about Gobra's empty error list is under the wrong classification rule [`structural`] - Severity: Nit
*   **Affected Scope:** Lines 213-216 as of round 20 (JVM runner)
*   **Discrepancy Description:** The sentence 'Gobra's version returns an empty list when the Z3 Java library is missing' is attached to the bullet 'Otherwise: `verification_failure`'. It explains the first bullet, where 'There are no errors' gives `internal_error`.
*   **Rationale:** The supplied Gobra source (gobra-Silicon.scala, lines 44-45) returns `Failure(Seq.empty)` on `UnsatisfiedLinkError`, which is the empty-list case of the first rule. In its current place, a fresh reader can take it to mean that an empty list is classified as `verification_failure`, the opposite of the rule on line 213.
*   ***AI Suggestion:*** PROPOSE FIX
*   ***Justification:*** Valid and applied. The fix may differ in detail from the recommendation; the document has the final text.
*   ***Proposed Edit:*** Move the sentence to the end of the first sub-bullet, after `internal_error`.
