# Viper-TS: the evidence that v1 still lacks

This is the plan for the parts of R-SEM-05, R-VIP-02, R-HEAP-01 and R-EVD-01 that are not built. Build it in the order of "Order of work". Where this text is silent or wrong, decide from `SPEC-DRAFT.md` and report the choice.

## What exists and what is missing

| Sentence of the spec | Exists | Missing |
|---|---|---|
| R-SEM-05: return ends the path, one result binding, postcondition at every exit, single exit, no fallthrough, mutable copies | All of it | Nothing |
| R-SEM-05: each emitted statement has origin metadata; generated checks have an explicit reason | Origin of the obligations only | An origin for every line, and a reason for every generated line |
| R-VIP-02: embed node IDs with a sidecar map to path, hash, span, clause ID, obligation kind, origin | `obligations[]` with spans, `silverSpan`, origin and hash | Node IDs, the map, `nodeId` |
| R-VIP-02: obligations for contract well-definedness and precondition admission | `contract_division`; `nonVacuity` with no obligation | `well_formed`, `precondition_admission` |
| R-VIP-02: runtime safety, loop invariants, effects and permissions, call checks, postconditions | All of it | Nothing |
| R-VIP-02: completeness of the checked closure | Checked (`unusable()` in `decision.ts`, `calleeRow`), with no obligation | `closure_member`, `closure_callee` |
| R-VIP-02: a missing or unmapped expected obligation blocks acceptance | Missing blocks | Unmapped blocks |
| R-HEAP-01: footprints, deduplication by location, conditional permissions, no `a != b`, permissions returned | All of it | Nothing |
| R-HEAP-01: the chosen policy is recorded | The effects are listed | The policy in the receipt |
| R-EVD-01: input inventory, source snapshot, features and assumptions, `.vpr`, toolchain, logs, obligation results, non-vacuity, receipt | All of it | Nothing |
| R-EVD-01: resolved contract, map, invocation manifest | `contracts.json` and the options | All three |
| R-EVD-01: private evidence root, export is explicit | `--out`, modes 0700 and 0600, no export | Nothing |
| R-EVD-01: a redacted report is labelled as not independently reproducible | No report exists | The report and its label |

## Version of the receipt

**Current implementation (schema version 4).** New receipts require `claim.result` in every target claim. It records the declared or inferred return type and any `null` or `undefined` alternatives. The reader checks its agreement with the return rules and capabilities recorded in `features`. Versions 2 and 3 omit `claim.result` and remain readable. `reproduce` uses the internal `receiptVersion?: 2 | 3` option to repeat older bundles in their recorded format. Each `targets/<n>/obligations.json` uses the receipt version. Redacted reports and saved replay records use their own schema versions, 1 and 2 respectively.

**Original version 3 design.** The rest of this document records the version 3 plan.

A new run writes receipt `schemaVersion` 3. `obligations.json` carries the same number. Version 3 is also the version of the confinement report of `next/confine`, which adds its field to it; this branch owns the version change. The reader accepts 2 and 3. Version 1 keeps its message `UNSUPPORTED_RECEIPT_VERSION`.

*   For a version 2 bundle, the schema, `validateReceipt`, the obligation kinds, the `absent` texts and `checkTargets` stay as they are today. The stored `m2` and `m3` receipts stay accepted byte for byte.
*   `reproduce` of a version 2 bundle runs `verify` with the internal option `receiptVersion: 2`. That run emits no node comment, no new obligation and no new file, so its programs can be compared byte for byte.
*   The type of the option is `receiptVersion?: 2`. Its one setter is `reproduce`, when the recorded receipt has version 2. A run with it writes a version 2 receipt and never a version 3 one. `cli.ts` builds the options of `verify` from its parsed fields only and reads no environment variable for it; a test starts the command with `--receipt-version 2` and `--receiptVersion 2` and gets `INVALID_ARGUMENTS`.
*   An older Viper-TS refuses a version 3 bundle. No release exists.

`claim`, `obligations` and the new files below exist only in version 3.

## Node IDs and the map (R-SEM-05, R-VIP-02)

### In the program

`emit.ts` records one origin for each line that it writes. A new function `annotate` in `src/silver/map.ts` appends the node ID to each line, as a comment, and returns the annotated text and the map. `program.vpr` and `precondition.vpr` are both annotated. Silicon reads the annotated text.

*   A line with text gets `//@<k>`. `k` counts from 0 in each program and is written in base 36, so a comment has at most 8 bytes. No line of the semantics files or of the writer holds `//@`.
*   The domain block of `number.vpr` and each helper function are one node each. Its comment stands on the empty line that already follows the block, so the text of the block stays unchanged.
*   No line is added and no column moves. Each `silverSpan` is what it is today, and removing /\/\/@[0-9a-z]+$/ from every line gives the program of today byte for byte.
*   `textProblem` and `emit.ts` work on the text before `annotate`.

### `targets/<n>/map.json`

```json
{ "schemaVersion": 1,
  "sources": [ { "file": "src/abs.ts", "sha256": "..." }, { "file": "contracts.json", "sha256": "..." },
               { "file": "semantics/number.vpr", "sha256": "..." } ],
  "origins": [ { "source": 0, "span": [99, 140, 99, 140], "origin": "source", "reason": "assignment" },
               { "source": 1, "span": [41, 55, 41, 55], "origin": "contract", "reason": "ensures", "clauseId": "ensures[0]" } ],
  "members": [ { "name": "m_abs", "node": "program.vpr:4" } ],
  "programs": { "program.vpr": [ "1 0", "2 1 postcondition:0 well_formed:0" ], "precondition.vpr": [ "1 0" ] } }
```

*   `programs.<name>[k]` is node `k`: one string `"<line> <origin> <obligation ID>..."`. An obligation ID holds the kind. A string is one JSON value, so a map stays within the limits on values.
*   A block of the prelude has the line of its comment. Its origin names the file in `semantics/` and its hash, with `origin: "generated"`.
*   `span` is `[startByte, endByte, startUtf16, endUtf16]`. Equal origins are stored once.
*   `origin` is `source`, `contract` or `generated`. `reason` is one of a closed list in `map.ts`: `field-declaration`, `method-header`, `non-null`, `permission`, `permission-return`, `frame`, `requires`, `ensures`, `invariant`, `loop-line`, `loop-structure`, `access-check`, `call-check`, `assignment`, `entry-value`, `temporary`, `declaration`, `parameter-copy`, `return`, `branch`, `block`, `prelude`, `vacuity-probe`. The switch over statements is exhaustive, so a new node of the IR does not compile without a reason.
*   A generated line with no source token takes the span of the statement, loop, effect or function that caused it. The header of a callee takes the callee's file and hash.
*   `members` has each method and function with a body, and each callee header, with its node.
*   The member IDs of the backend are the names in `members`.

Each obligation in the receipt gets `nodeId`: `"<program>:<k>"` with `k` in base 36, the node of the line where its `silverSpan` starts. In version 3 `nodeId` is required and has no `absent` entry. An obligation on a line without a node is a fault of Viper-TS: `analysis.ts` throws, and the target is `TOOL_ERROR` before any proof (unmapped expected obligation). No such line exists, because every line of a method has an origin.

## New obligations (R-VIP-02)

| Kind | One for each | `origin` / `clauseId` | State |
|---|---|---|---|
| `well_formed` | `requires`, `ensures` and invariant clause of the target | contract / the clause | `PROVED` on success. `REJECTED` for a Silicon error `not.wellformed` whose position lies inside the clause. Otherwise `UNKNOWN`. |
| `precondition_admission` | Target | contract / none | `PROVED` when `nonVacuity` is `witness_found`, `REJECTED` when `impossible`, `UNKNOWN` when `unknown` |
| `closure_member` | Method or function with a body in the program | source / none | `PROVED` when `checkedMembers` of the result has it, otherwise `UNKNOWN` |
| `closure_callee` | Callee of the target, with `callee: { index }` | source / none | `PROVED` when that target is `PROVED` in this run with the same `contractSha256` |

*   `silverSpan`: the clause for `well_formed`; the method header for `precondition_admission`; the header of the member or callee for the two others. `sourceSpan`: the clause; the first `requires` clause, or the function when there is none; the function; the call.
*   `neededOf` in `analysis.ts` lists them from the lowered body and the contract, apart from `emit.ts`. `decide` compares the lists. A missing one gives `RESULT_INCONSISTENT`.
*   `well_formed` is `PROVED` only when the whole proof succeeded. When Silicon reports the ill-formedness of a clause under another error ID, such as `application.precondition` for a division, the obligation that has that error today (`contract_division`) keeps it, and `well_formed` of the clause is `UNKNOWN`. An error inside a clause never leaves its `well_formed` `PROVED`.
*   `PROVED` needs every one `PROVED`. `validateReceipt` checks that `precondition_admission` agrees with `nonVacuity`, and that there is one `well_formed` for each clause and one `closure_callee` for each `claim.callees`.
*   The rules that read `REJECTED` ("replay follows a rejected obligation", `replayDue`, `CONTRACT_NOT_WELL_DEFINED`) skip `precondition_admission`. A rejected `well_formed` alone, or with `contract_division`, gives `CONTRACT_NOT_WELL_DEFINED`. Today such an error matches nothing and ends as `TOOL_ERROR`.
*   The ID `not.wellformed` and its position are assumptions until a backend test with a hand-written ill-formed clause confirms them. Write that test first and take the matching rule from what Silicon says.

## Permission policy (R-HEAP-01)

Version 3 has `claim.permissionPolicy` for every target with a claim. It is one constant of `receipt.ts`, and `validateReceipt` accepts no other value.

```json
{ "id": "guarded-exclusive",
  "locations": "one full permission for each actual location: the permission of each effect root of a field is assumed only when the root is none of the earlier roots of that field",
  "readEffects": "a read effect also takes a full permission; a frame keeps its field",
  "returned": "every permission is returned to the caller",
  "ownershipTransfer": "none" }
```

## Resolved contract (R-EVD-01)

`targets/<n>/resolved-contract.json` is written before the first proof of the target, from the typed form and the claim.

```json
{ "schemaVersion": 1, "target": { }, "contractSha256": "...",
  "clauses": [ { "id": "ensures[0]", "span": { }, "text": "result >= 0n", "expression": "(>= result:bigint 0:bigint)" } ],
  "loops": [ { "id": "invariants[0]", "loop": { }, "clauses": [ "invariants[0].clauses[0]" ] } ],
  "inputDomain": [ ], "effects": [ { "id": "effects[0]", "root": "a", "field": "value", "mode": "write", "span": { } } ],
  "features": [ ], "assumptions": [ ], "callees": [ ] }
```

*   `expression` is the normalized clause: fully bracketed, each leaf with its type, the value at entry of a field or of an assigned parameter (`old(...)`) as `entry:`, a local with its index as `i#1`, a field as `(a).value` with its object named in the same way inside the brackets, a number as its 16 hex digits. It is a string, so 200 levels of nesting add no JSON depth. The printer switches over every node of the IR.
*   `readBundle` checks that texts, IDs, domain, effects, features, assumptions and callees equal those of `claim`, and that the hashes equal those of the saved files.

## Invocation manifest (R-EVD-01)

`invocations.json` in the root of the bundle lists every compiler, runner and container program that the run started to judge its targets, in order. The checks of the toolchain before them (versions, the confinement probe, the trial of the image) are not in it: `toolchain.json` and `confinement` have their results. The compiler is recorded as `<compiler>`, confined or not, with the arguments that the client gave it. A repeat does not compare a container's environment or its `inputSha256`, nor the compiler and container starts of a target whose replay differs or whose proof a time or memory limit ended in one run, nor the container starts of a run with another container engine. Where the replay of a target finished in neither run, the container starts are not compared, and a compiler start that only one run has is accepted on the conditions of the row for `invocations.json` below. A start of the container also has `export`, the export that the harness calls.

```json
{ "schemaVersion": 1,
  "command": { "name": "verify", "timeoutMs": 60000, "witnesses": false },
  "runs": [ { "target": 0, "tool": "runner", "program": "<javaPath>", "arguments": ["-Xss128m", "...", "<runnerJar>", "--input", "<program.vpr>"],
              "environment": { }, "config": { "siliconOptions": [] }, "inputSha256": "...", "timeoutMs": 90000 } ] }
```

*   `tool` is `compiler`, `runner`, `precondition`, `container`. `runner.ts`, `container.ts` and the compiler calls return the argument list that they used; the manifest is made from that list and not written a second time by hand.
*   Every path of the computer is a placeholder (`<javaPath>`, `<runnerJar>`, `<z3Path>`, `<temporary folder>`, `<container program>`). Environment values that hold a path are placeholders too. A container name with a random part is `<container>`.
*   Exit codes, outcomes and times stay in the receipt and are not repeated here.

## Redacted report (R-EVD-01)

New command, the only export: `viper-ts report --bundle <folder> --out <file>`. It reads the bundle with `readBundle`, refuses an existing `--out` and one inside the bundle by real paths (`INPUT_ERROR` / `PATH_NOT_ALLOWED`), and writes one JSON file with mode 0600, first to a temporary file beside it which is then linked to `--out`, so that no part of a report is left:

```json
{ "schemaVersion": 1, "kind": "redacted-report", "independentlyReproducible": false,
  "label": "REDACTED: not independently reproducible. The source, the contract and other inputs that reproduce needs are left out. The file and function names of the targets are kept.",
  "omitted": ["source", "contracts", "witnesses", "programs", "maps", "logs", "results", "clause texts", "input values", "diagnostic messages", "assumption texts"],
  "requestId": "...", "status": "PROVED", "toolchain": { },
  "targets": [ { "file": "src/abs.ts", "symbol": "abs", "status": "PROVED", "reasonCode": null,
                 "obligations": [ { "id": "postcondition:0", "kind": "postcondition", "state": "PROVED" } ] } ] }
```

*   An obligation on which Z3 gave up also has `"gaveUp": true`, as in the receipt.
*   The report is built field by field from this list, `toolchain` too: `frontend`; `version` and `sha256` of `parser`, `compiler`, `node`, `jvm`, `runner` and `z3`; `silicon`; `silver`; `replayImage`; `name` and `version` of `containerEngine`; `semanticsDigest`; `codeDigest`. A version of the container program that holds another character than digits and dots is left out, because a text behind the number can name the computer. No object of the receipt is copied whole.
*   `requestId` stays. `verify.ts` makes it with `randomUUID()`, from nothing of the project.
*   `confinement` is written as its mode alone, `confined` or `unconfined`: a reader of the report should know it, and the text of the mechanism is left out.
*   The command prints `{"status":"WRITTEN","report":<file>}`; an existing `--out` is `INPUT_ERROR` / `OUTPUT_EXISTS`.
*   No hash of project content is written: not of a source file, the contract, a clause, a program, a log, a witness, the configuration, a dependency or the receipt. A reader could confirm a guess of the content with such a hash. The receipt holds these hashes and other guessable fields, so its own hash is left out too. The hashes of `toolchain` are of the published tools and of the files of Viper-TS.
*   `file` of a target is written only when it is a relative path without an empty, `.` or `..` part, otherwise it is `null`. `symbol` is written only when it is an identifier, otherwise `null`. No other text of the project is written, so no path of the computer is. The characters that could control a terminal are written as `\uXXXX`.
*   File and symbol names of the targets stay. Field and parameter names do not appear.
*   `schemas/report.schema.json` exists already for another report, so the new one is `schemas/redacted-report.schema.json`, with `independentlyReproducible` as the constant `false`.
*   `reproduce --bundle <that file>` answers `{"status":"UNSUPPORTED","reasonCode":"REDACTED_REPORT","message":<label>}` with exit code 2.

## What `reproduce` compares

For version 3, in addition to today:

| Recorded against repeated | Difference |
|---|---|
| `map.json`, `resolved-contract.json`, byte for byte | `program`. When `claim` differs, `resolved-contract.json` follows from it and only `receipt` is reported |
| The annotated `program.vpr` and `precondition.vpr` | `program` (as today) |
| New obligations and `nodeId` | `obligations` (as today, and not when a limit ended one run) |
| `claim.permissionPolicy` | `receipt` (part of `claim`) |
| `invocations.json`: the runs of `compiler`, `runner`, `precondition` by target and tool: program, arguments, environment, config, `inputSha256` | `receipt`; the time limit and the temporary names are not compared, nor the `inputSha256` of a target with a `program` difference. A `precondition` start that the repeat does not make, because the input is recorded, is compared with a proof start of the repeat. For a target with `resource_limit`, `runner` and `precondition` are compared where both runs have one, and `compiler` and `container` are not. Where replay finished in neither run, it can have got as far as the compiler in one run only. A `compiler` start of such a target must be one that the repeat makes too (that of the target or of the clauses), and its run's record must be known to allow it: its replay is `failed`, or `unavailable` with a problem that begins `Replay does not run this file: `, or its diagnostics were left out for the size of the bundle. Every other record allows none. So a bundle whose problem has another wording, as an older version might have written, is not taken on trust: such a start in it is a difference, also where the bundle is honest. Where both runs have the start, they are also compared with each other. `container` runs are not compared when replay differs or the engine is another one, and their `inputSha256` never |

The answer of `reproduce` names what was not compared although `replay` and `resource_limit` do not explain it, in `message`, which begins `Not compared:`: the container starts under another container engine or without one, the input of a container whose `replay.json` is absent or `cut`, a compiler start of the replay that only one of the two runs has, where replay finished in neither, and a precondition start when the repeat started no proof.

## How forged entries are refused

`readBundle` refuses a version 3 bundle as `bundle` (`CORRUPT_EVIDENCE`) when:

1.  A target with a claim lacks `map.json` or `resolved-contract.json`, or a bundle with a runner log lacks `invocations.json`.
2.  The node comments of a program and `programs.<name>` differ: a node without its line, a line without its node, IDs not dense, an obligation ID that is not in `obligations.json`, or listed at another line.
3.  A `sources` hash differs from the saved source, from `contracts.json` or from the file in `semantics/` with the same name in this installation, or a span ends outside its file.
4.  An `obligations[].nodeId` names no node, or a node whose line is not the start of `silverSpan`, or whose origin has another `clauseId` or hash.
5.  An `inputSha256` in `invocations.json` is not the hash of the saved program, or for the container that of its `export` and the inputs of `replay.json` (not checked when `replay.json` is `cut` or absent).
6.  A start has another program than its tool; a target has a second proof, precondition program or container start; a start is of no target of the receipt; a proof lacks its program or its log; a compiler or container start stands beside no replay; a container start lacks `replay.json` although its replay is neither `unavailable` nor `failed`; a target has a `log.txt`, `precondition-log.txt` or `replay.json` without the start of its runner, precondition program or container, or a `backend` without the start of its runner; or its arguments, environment, time limit and program are not those that replay makes with the image of the receipt. A target with `TOOL_ERROR` and a run that failed as a whole can lack these files.

A forged origin that passes these (another span inside the same file) is found by `reproduce`, which writes the map again and compares bytes. A reader that does not run `reproduce` cannot find it; `doc/support.md` says so.

## Limits

Nothing that is accepted today is refused because of a comment, a map, a new file or a new obligation. Each limit of today counts what it counts today. What is new has room of its own on top.

| Limit today | Counts | Own room for what is new |
|---|---|---|
| Program of a target, 64 MiB (`MAX_PROGRAM_LENGTH`) | The text before `annotate` | Comments are at most 8 bytes on a line of at least 4, so the file `program.vpr` or `precondition.vpr` has at most 192 MiB (`MAX_PROGRAM_FILE_BYTES`) |
| Programs of a run, 256 MiB | The text before `annotate` | Annotated programs of a run: at most 768 MiB |
| Obligations of a target, 100,000 | The kinds of version 2 | At most 1,100 new ones |
| Receipt share of a target, 16 MiB, of a run, 80 MiB and 6,000,000 values | The estimate as version 2 makes it, with the `absent` text of `nodeId` | At most 20,500 new obligations in a run, about 15 MiB and 410,000 values. `MAX_RECEIPT_BYTES` 185 to 200 MiB, `MAX_RECEIPT_MARKS` 8,000,000 to 8,500,000. `nodeId` is shorter than the `absent` entry that it replaces. |
| Each other file of a bundle, 64 MiB | The files of today | `map.json` 192 MiB (16,000,000 lines of at most 7 bytes, and the origins); `resolved-contract.json` 32 MiB; `invocations.json` 4 MiB |
| All files of a bundle, 512 MiB | The files of today, a program without its comments, and what `fit.ts` cuts by | 1,280 MiB more, so `MAX_TOTAL_BYTES` of a version 3 bundle is 1,792 MiB: comments 512 MiB, maps 500 MiB, resolved contracts 128 MiB, new obligations, receipt and manifest 34 MiB. A version 3 bundle whose files of today are over 512 MiB is refused as before. |
| `MAX_BUNDLE_MARKS`, 80,000,000 | Unchanged | Map lines are strings, so a map has one value for each line and origin; `MAX_FILE_MARKS` 16,000,000 stays for the other files, and a map may have 20,000,000. `MAX_BUNDLE_MARKS` 80,000,000 to 120,000,000 |

*   The new files stay under these numbers because of the limits of today: a map has one line for each line of its program, and a resolved contract holds what the claim of its target holds and at most 1 MiB of clauses, printed. `fit.ts` never cuts them.
*   These are the worst cases of the arithmetic. A usual program has about 30 bytes in a line, so comments add 20 to 30 percent.
*   The pinned runner has no limit on its input: `runner/` reads the file through Silver and sets no size. Its Java heap is 4 GiB (`runner.ts`), and the parser drops comments. A program near 64 MiB is far beyond what Silicon proves in that heap today.
*   A run at the limits holds up to 1 GiB more in memory than today until the bundle is written.

**Test at the limit** (`verify.test.ts`, `emit.test.ts`): with `maxBytes`, `maxRunProgramBytes`, `maxTargetReceiptBytes` and `maxRunReceiptBytes` set to the exact size that a target takes by the count of today, the target is proved and the bundle written and read; one byte less refuses it with the message of today.

`MAX_BUNDLE_FILES` has room for the new files. `NAMED` in `receipt.ts` gets `map.json`, `resolved-contract.json`, `invocations.json`. The limits tables of `viper-ts-design.md`, `viper-ts-m4-design.md` and `support.md` get these numbers.

## Files

*   New: `src/silver/map.ts`, `src/evidence/contract.ts`, `src/evidence/invocations.ts`, `src/evidence/redacted.ts`, schemas `map`, `resolved-contract`, `invocations`, `redacted-report`.
*   Changed: `src/silver/emit.ts`, `src/silver/obligations.ts`, `src/analysis.ts`, `src/decision.ts`, `src/verify.ts`, `src/reproduce.ts`, `src/cli.ts`, `src/backend/runner.ts`, `src/evidence/container.ts`, `replay.ts`, `receipt.ts`, `bundle.ts`, `schemas/receipt.schema.json`, `obligations.schema.json`, `semantics/traceability.json`, `doc/support.md`, `doc/viper-ts-design.md`, `doc/viper-ts-m4-design.md`.
*   Not changed: `runner/`, `semantics/*.vpr`, `semantics/qualification.json`, `corpus/`.

Meeting places with `next/confine`: `receipt.ts` and `receipt.schema.json` (`confinement`, the version number), `verify.ts`, `analysis.ts`, `cli.ts`, `reproduce.ts`, `bundle.ts`, `runner.ts`, `container.ts`. The manifest takes the argument list from the call, so a confinement wrapper appears in it without a second change; its paths need placeholders. A confinement report that both versions carry must not break the `receiptVersion: 2` repeat.

Meeting places with `next/strings`: `emit.ts` (new lines need a reason), `ir.ts` and `lower.ts` (new nodes need a case in the clause printer and in `neededOf`), `receipt.ts`, `receipt.schema.json`, `analysis.ts`, `decision.ts`, `traceability.json`.

## Tests

Each row is written first and seen to fail. Each rule has a true case, a false case and a wrong version of the code that the test catches.

| Test | Fails when |
|---|---|
| `map.test.ts`: every non-empty line of both programs of every example, with loops and calls, has a node with a source, span and reason | A statement kind has no origin |
| Removing the comments gives the text of today (`m1-programs.json` unchanged) | A line or column moves |
| `verify` and `emit` at the exact limits of today (see "Limits") | A comment, a map or a new obligation is counted against a limit of today |
| The span of the node of each obligation is its `sourceSpan` or contains it | A wrong origin |
| `emit.test.ts`, `decision.test.ts`: the new kinds; each one left out, added or unmapped is `TOOL_ERROR` | A guard is missing |
| `decision.test.ts`: state of each new kind from a success, a failure, a timeout, each `nonVacuity`, an unchecked member | A state is `PROVED` without evidence |
| `backend`: an ill-formed clause gives `well_formed` `REJECTED`; a true contract proves with annotated text | The assumed error ID is wrong |
| `cli.test.ts`: no argument and no environment variable starts `verify` with `receiptVersion` | The option is reachable |
| `receipt.test.ts`: policy missing, changed, present in version 2; stored `m2`, `m3` receipts accepted | Version rules |
| `bundle.test.ts`: each of the 5 refusals, one forged bundle each | A forged entry passes |
| `reproduce.test.ts`: forged origin span, resolved contract, manifest argument; the stored `m2`, `m3` bundles with their recorded toolchain give equal programs | A change is not seen, or old bundles stop reproducing |
| `redacted.test.ts`: no source text, clause text, value, field name, project hash or path of a sentinel project is in the file; the label and `false` are there; `reproduce` refuses it; an existing `--out` | A leak or a missing label |
| `verify.test.ts`: programs and map over the run budget end the target and still give a bundle | The budget does not count the map |

After the merge, `corpus/report.json` records program hashes of today, so the recorded corpus campaign must run again. This branch does not record it.

## Order of work

One commit for each step, each with the unit suite green.

1.  Version 3 and the `receiptVersion` option, with no other change; version 2 rules kept. A commit of its own, early: `next/confine` builds on it.
2.  `claim.permissionPolicy`.
3.  Origins in `emit.ts`, `annotate`, `map.json`, `nodeId`, the refusals 2 to 4, the room of "Limits".
4.  Backend test for `not.wellformed`; `well_formed`, `precondition_admission`, `closure_member`, `closure_callee`.
5.  `resolved-contract.json`.
6.  `invocations.json`.
7.  `report` command and the refusal in `reproduce`.
8.  Traceability (`open` of the four requirements removed, tests listed) and documents.
