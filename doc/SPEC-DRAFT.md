# Viper-TS — technical specification

**Status:** proposed architecture and implementation contract, 22 December 2026. M0, M1 and M2 are implemented, as [viper-ts-design.md](viper-ts-design.md) and [viper-ts-m2-design.md](viper-ts-m2-design.md) describe; [support.md](support.md) says what works. Not a qualified verifier, and there is no release.

**Repository:** `viper-ts`

**GitHub description:** A TypeScript-to-Viper verification frontend for source-level contracts, heap ownership, and JavaScript-accurate semantics.

## 1. Purpose and decisions

Viper-TS translates an explicitly supported subset of TypeScript and its contracts into Viper (Silver), verifies the resulting program with Silicon and Z3, and produces source-linked evidence. It is a standalone, offline-capable tool; Plumb is an initial consumer, not a runtime or protocol dependency. The goal is machine-checked functional correctness and memory/effect reasoning beyond testing, not another type checker or an LLM that emits plausible proof programs.

| Decision | Selected approach |
|---|---|
| Backend | Unmodified upstream Viper/Silver, Silicon and its supported Z3 configuration; Carbon is not part of v1. |
| Frontend | Deterministic TypeScript Compiler API frontend, supported-subset validation, small typed lowering IR, deterministic Silver emission. |
| Source semantics | ECMAScript behavior of the selected TypeScript constructs, not idealized TypeScript type semantics. No unchecked abstraction of `number` into integers or reals. |
| Specification | Pure TypeScript-subset expressions in a versioned sidecar contract format; independent of any application or inline annotation format. |
| Proof boundary | Function/method closure, with explicit input domain, assumptions, postconditions and effect footprint. Partial correctness by default; safety of modeled runtime operations is an obligatory check. |
| Execution | Project compiler and Node for concrete validation; no runtime instrumentation or source edit required to prove a symbol. |
| Integration | Stable CLI and JSON receipts; Viper-TS starts the replay container; the caller still controls scheduling and time limits. No server, plugin platform, Viper fork or package registry service in v1. |

Viper supplies permission-based heap reasoning and modular verification, as well as interpreted SMT domains. This avoids implementing a solver, heap symbolic executor or permission calculus from scratch. The frontend and its semantic model remain the principal soundness obligation.

### 1.1 Claim boundary

For original source `P`, target `f`, domain `D`, precondition `R`, postcondition `Q`, effects `E` and supported-environment assumptions `A`, an accepted proof means:

* For every initial execution state satisfying `A ∧ D ∧ R`, if `f` completes normally, the result and final heap satisfy `Q` and `E`.
* Every reachable modeled runtime operation meets its definedness and safety requirements. An admitted runtime error must not be silently treated as impossible.
* Verified callers establish the callee's precondition and transfer appropriate permissions; a caller cannot use an unproved external contract as an established fact.

The claim does not imply termination, resource bounds, security of unmodeled host APIs, correctness of arbitrary inputs outside `D`, or correctness of asynchronous behavior. Unqualified behavior is excluded through a diagnostic, not ignored. Resource failures such as OOM, process termination and host failures are outside the language-level model and recorded in assumptions.

The trusted computing base (TCB) comprises the source parser/type resolver, validated lowering, semantics library, contract parser, Viper/Silicon/Z3, backend adapter and receipt integrity machinery. The execution correspondence additionally trusts the pinned compiler/runtime, equivalent source and emitted-JS identity, and declared environment. This is a solver-backed source verifier, not a mechanically proved compiler or a verified SMT solver. Any future machine-checked translation proof is a separate project.

## 2. Scope and releases

Use incremental capability gates, each with individual feature identifiers. A backend pass is never enough to enable a new semantic rule.

| Capability | First milestone | Required scope |
|---|---|---|
| `scalar.bool`, `scalar.bigint` | M1 | Boolean expressions; exact signed BigInt arithmetic/comparison; immutable parameters, mutable locals, structured control flow. |
| `scalar.number` | M2 | Full binary64 domain including exceptional values; exact literals, selected arithmetic/comparison operations, no implicit coercion. |
| `heap.record` | M3 | Fixed-shape records, own data fields, identity, allocation, read/write, alias preservation and explicit permission footprints. |
| `control.loop`, `call.closed` | M4 | Invariants, loop safety, nonrecursive closed call graph, modular effects and contracts. |
| `scalar.string`, `scalar.tagged` | M5 | UTF-16 sequence subset; constrained tagged alternatives including null/undefined where explicitly modeled. |
| `heap.array` | M6 | Proven dense fixed-length arrays; tracked index permissions, valid indexes and bounds; no sparse behavior. |

M0 is toolchain and semantics qualification infrastructure. M1–M4 form the minimum public pilot; M5–M6 extend the supported subset only when qualified. The v1 release gate (§12) covers every advertised feature, and the core M1–M4 must pass for v1. Never label a deferred milestone as already implemented. M5–M6 may be deferred from v1 with an explicit support matrix.

### 2.1 Always rejected until separately specified

`any`, unchecked `unknown` use, assertions that change effective runtime type, non-null assertions used as evidence, implicit coercion, loose equality, arbitrary generic behavior, overloaded dynamic dispatch, reflection, prototypes/inheritance, accessors, proxies, dynamic property names, descriptor changes, `eval`, `with`, decorators, JSX, runtime namespace/enum transforms, classes beyond fixed-shape qualified lowering, arbitrary external packages, closures capturing mutable state, recursion, exceptions/try/finally, generators, promises/async/await, shared memory, I/O, nondeterminism, unqualified native/library calls, dynamic modules and bundler transforms. Unsupported constructs in a target or its reachable closure are blockers, not approximated by an arbitrary value, unless a separately qualified sound abstraction is introduced.

The syntactic presence of a construct in a different, unrelated function does not by itself block a target. But module initialization and other code that can affect the target are inside its semantic boundary. A module with unqualified effects or nonliteral initialization on which the target depends is not a closed target.

## 3. Architecture

```text
  .ts + tsconfig + contracts.json
                 |
       snapshot / resolve / typecheck
                 |
      subset & effect validation  ---> UNSUPPORTED / INPUT_ERROR
                 |
       typed, source-linked lowering
                 |
       Silver program + obligation map
                 |
          Silicon + Z3 (offline)
                 |
        raw result + structured decode
                 |
         source-linked JSON receipt
                 |
   optional Node replay / independent consumer (Plumb, CI, IDE)
```

Suggested repository layout (names are new, not claims about existing files):

```text
src/cli.ts
src/frontend/{project,contracts,subset,effects}.ts
src/lower/{ir,expressions,statements,heap}.ts
src/silver/{emit,prelude,source-map}.ts
src/backend/silicon.ts
src/evidence/{receipt,replay}.ts
semantics/                    # versioned qualified Silver rules and rule manifest
schemas/                      # JSON schemas for request, contracts, receipt
tests/{semantics,lowering,security,backend,integration}/
benchmarks/{manifest,cases,expected}/
docs/{support,semantics,trust,verification}.md
README.md
SPEC.md
```

Use TypeScript for the frontend; do not duplicate a TypeScript parser. Keep Silver as inspectable text and the typed lowering representation internal. Always call Silicon through the small JVM runner, not through the Silicon command line. Never depend silently on a human-oriented output regex that could confuse errors with success. A thin adapter must return the actual backend decision and individual member/error identities; it may not implement proof logic. Run one backend for all obligations of a closure, or explicitly account for every obligation in separate invocations.

Backend dependencies are pinned by version AND content digest. Qualification records the JVM, Silicon/Silver, Z3, Node, project TypeScript compiler and frontend parser versions and identities. Select supported versions from actual tested releases rather than guessing at future compatibility. Do not change pins during a run. The initial gate may use a single known-good OS/toolchain; unsupported combinations report an environment error.

## 4. Source and contract interface

### 4.1 Input resolution

R-SRC-01. Read a canonical project root/tsconfig and selected target declaration; resolve imports and symbols with compiler-provided resolution, using an approved, filesystem-controlled host. Retain original bytes (including BOM/CRLF), UTF-16 positions, UTF-8 byte ranges, source SHA-256 and stable declaration identity. Reject malformed text, ambiguous target matches and stale inputs. Freeze all relevant files and effective compiler options in the request snapshot. No source rewrite to establish proof.

R-SRC-02. Type-check the actual project with its configured compiler (no emit or checked compile). There is no fallback parser: when the project's compiler is not the qualified TypeScript 7.1 release, the status is `UNSUPPORTED` with reason `UNSUPPORTED_COMPILER_VERSION`. The project compiler remains authoritative for runtime emission; a type assertion, declaration file, `strict` option, or type-check success is not a proof of runtime values.

R-SRC-03. Use a supported target/module configuration. Initial qualification targets a modern ECMAScript target that preserves BigInt and the admitted constructs without complex transforms. Treat `tsconfig` paths, module resolution, emitted JS, imports and module initialization explicitly. If project runtime emission differs in an unqualified way, do not attach executable-code claims to the proof. Do not load custom compiler plugins or execute imports for parsing.

R-SRC-04. Each accepted target is a uniquely identified existing function declaration or qualified function expression. Locals and member IDs are alpha-renamed deterministically by binding identity; reject external capture unless it is a qualified immutable constant. Verify every dependency used in a target theorem, including the transitive call closure, rather than checking the root alone.

### 4.2 Sidecar contract, version 1

Use ordinary TypeScript expression syntax for contract strings, parsed in a synthetic, strictly restricted expression context, resolved against actual source bindings and special logical bindings. Do not execute the string, evaluate user JavaScript, or pass arbitrary Silver/SMT syntax through. Exactly one target entry per `(file, symbol)`; canonical paths relative to project. Unknown fields, duplicate keys/IDs, bad types and malformed expressions are errors. JSON schema plus semantic validation are required.

Example source (`src/abs.ts`):

```ts
export function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}
```

Example `contracts.json`:

```json
{
  "schemaVersion": 1,
  "targets": [
    {
      "file": "src/abs.ts",
      "symbol": "abs",
      "requires": [],
      "ensures": [
        "result >= 0n",
        "result === x || result === -x"
      ],
      "effects": [],
      "invariants": []
    }
  ]
}
```

Contract conventions:

* `requires` is an ordered list of pure boolean expressions over entry parameters; `ensures` is over entry parameters, post-state heap and `result`. `old(expr)` refers to entry-state evaluation, with its runtime domain and permission checked there. Parameter bindings in contracts refer to entry bindings, so source assignments to parameters do not silently redefine a precondition. Reject name collisions with reserved `result` and `old` in contract context, or desugar using unambiguous bound internal names.
* `effects` is a list of `{ "root": "p", "field": "value", "mode": "read" | "write" }` entries for M3 one-hop record fields, with write including read. In v1 this list is an explicit upper bound on access to caller-owned cells; fresh unescaped allocation is internal. Permissions are generated from effects, not arbitrary user Viper clauses. Array footprints require a separately versioned extension and qualification; no arbitrary user permission formula in core v1.
* `invariants` is a list of `{ "loop": { "startByte": N, "endByte": M }, "clauses": ["..."] }`. Locate the exact loop node using immutable snapshot spans plus a source hash on the resolved contract/receipt; clients regenerating positions must revalidate. Source hash mismatch or ambiguous location rejects evidence reuse. Invariants refer only to in-scope values; initial and preservation obligations are checked. Missing invariant for a supported unbounded loop reports a missing annotation, not success. An empty invariant list is correct for loop-free targets.
* No arbitrary JavaScript calls, mutation, `new`, function expressions or side effects in specifications. Allow only qualified pure operations and logical helpers in a closed registry. `old` is not a source function. Support `true`, `false`, strict comparisons, short-circuit boolean connectives and necessary arithmetic; reject unknown helpers. Introduce quantifiers only with a separately specified, well-defined logical syntax and qualification. Do not expose raw `assume`, `inhale`, unrestricted axioms or backend interpolation.
* Preconditions, footprints and explicit input domains jointly define the theorem. A TypeScript annotation alone does not establish a runtime boundary. An empty `ensures` is allowed for a deliberate safety-only task but is labeled `safety-only`; it does not count as a functional correctness proof. Do not use testing to certify universal coverage of an input domain.

The frontend constructs a resolved contract object with stable clause IDs, normalized expressions, span/hash binding, domain requirements and effect descriptors. This object is frozen before proof. A consumer can translate existing annotations into the sidecar; Viper-TS owns no Plumb-format parser, and must not strengthen preconditions or weaken postconditions automatically.

### 4.3 Domain and non-vacuity

R-CON-01. Each TypeScript value in the theorem has a runtime representation relation, independently of the TypeScript checker. Primitive parameter domains are exactly their admitted ECMAScript types. For object inputs, an explicit domain manifest enumerates representation conditions (§6). Reports distinguish proven call-site admission from assumptions about external callers. Since arbitrary JS callers can violate TypeScript annotations, an unguarded exported function receives a **conditional** proof, not proof over arbitrary JS values.

R-CON-02. Contract evaluation must itself be well-defined (e.g. no zero BigInt divisor, invalid field reads). Check domain consistency and `requires` inhabitation. An accepted functional proof requires at least one independently checked concrete entry witness satisfying the domain, permissions and preconditions (or separately qualified sound SAT evidence with the same semantics). Witness checking is deterministic, does not execute contract strings, preserves reference aliases and special numeric values, and occurs without trusting backend `assume` statements. The initial implementation tries a small deterministic set of representative values; callers may supply candidate entry states with `--witnesses <file>`. The witness file is versioned JSON, keyed by the target `(file, symbol)`, with arrays of typed argument tuples and an optional object/reference table using the representation in §8.1. Validate every candidate independently; the file conveys no trusted facts and is included in input evidence. If no witness can be established, report `INCONCLUSIVE` with `PRECONDITION_INHABITATION_UNKNOWN`; if inconsistency is proved by a qualified query, report `INPUT_ERROR`/`VACUOUS_CONTRACT`. One witness does not prove completeness/adequacy of the specification. Test adequacy separately.

R-CON-03. Record the source and origin of every assumption. No application or LLM may supply unverified axioms, unverifiable `assume` clauses, hand-edited proof bodies, fabricated call summaries or hidden strengthening to turn a failure into a pass. Invariants and contracts may be proposed by any author; their proof obligations remain unchanged.

## 5. Value semantics and lowering

ECMAScript is normative; the rules below define the supported subset, not new language behavior. An unsupported rule must reject before emitting a proof. Track separate capability IDs for token, operand representation, typing and effect combinations.

### 5.1 Scalars

| Source form | Silver representation and required meaning |
|---|---|
| `boolean` | `Bool`; only Boolean condition operands initially. `&&` and `||` evaluate right only when necessary; `!` is Boolean negation. Non-Boolean JS truthiness deferred. |
| `bigint` | `Int`; exact literals from source; addition, subtraction, multiplication, unary minus and relational tests. Division/remainder, once enabled, assert nonzero divisor and use truncation toward zero, never raw Euclidean division for negative operands without correction. |
| `number` | Interpreted binary64 domain using `(_ FloatingPoint 11 53)`/`Float64` in qualified Silicon; no rational/Int substitution. `+`, `-`, `*`, `/` use IEEE rounding nearest ties to even. Unary `-` preserves signed zero semantics. Strict numerical equality uses `fp.eq`, not Silver domain equality. Ordered comparisons are false for NaN; `!==` is negated strict equality. Number division by ±0 follows JavaScript FP results, not a modeled exception. |
| `string` (M5) | Sequence of integers constrained to `0..65535`, or a qualified equivalent. `.length` returns JS `number` derived from length with bounds for the admitted domain; equality compares code units. Concatenation preserves order and surrogates. `charAt`/indexing and conversions are deferred until specific rules cover out-of-range and coercion. |
| `null`, `undefined`, constrained unions (M5) | Explicit discriminant and payload/representation relation, preserving distinct values. No conflation with Viper `null` or an arbitrary uninitialized local. Exhaustive cases and valid tags proved; unmodeled variants rejected. |
| JS bitwise operations | Deferred capability. If added: exact `ToInt32`/`ToUint32`, 32-bit BV operators and masked shift counts, return conversion back to number. No arbitrary-integer interpretation. |

Number example prelude (illustrative Silver; executable qualification is required before enabling):

```viper
domain BV64 interpretation (SMTLIB: "(_ BitVec 64)") {
    function bits(i: Int): BV64 interpretation "(_ int2bv 64)"
}
domain JSNumber interpretation (SMTLIB: "Float64") {
    function fromBits(b: BV64): JSNumber interpretation "(_ to_fp 11 53)"
    function add(a: JSNumber, b: JSNumber): JSNumber interpretation "fp.add RNE"
    function eq(a: JSNumber, b: JSNumber): Bool interpretation "fp.eq"
    function lt(a: JSNumber, b: JSNumber): Bool interpretation "fp.lt"
}
```

R-SEM-01. Exact numerical literal encoding: qualify JavaScript literal parsing (decimal/radix, exponent, digit separators where admitted), extract the binary64 bits using a controlled trusted parser/converter, transmit them as exact integer text (no JSON floating-point roundtrip), construct by bit reinterpretation. Treat unary `-` as an operation, not a textual sign shortcut. NaN payload identity is not a language-level claim of this subset. Do not expose FP SMT term equality as JS equality or collapse `-0` into `+0` in encoding or execution witnesses. `%`, exponentiation, Decimal/Math operations, conversions, `Object.is` and Number predicates are separate rules; reject until qualified.

R-SEM-02. BigInt division rule for signed `a,b`, derived from Gobra, with proof that `b != 0` and Viper's `\` and `%` on the right: the quotient is `0 <= a ? a \ b : -((-a) \ b)` and the remainder is `(0 <= a || a % b == 0) ? a % b : a % b - (0 <= b ? b : -b)`. Enable either rule only after tests against ECMAScript pass for all four sign combinations and exact division. BigInt division by zero is a source-level safety violation if reachable, rather than omitted. Source BigInt and number cannot mix; reject mixed operand operations unless a specific modeled conversion is implemented.

R-SEM-03. Source operators are selected by resolved bindings and proved runtime operand representation; `+` cannot default to arithmetic if it may concatenate or invoke coercion; `==` is rejected; `===` dispatches to representation-specific strict equality (record reference identity, numeric `fp.eq`, exact BigInt/Bool/string equality and appropriate tag handling). External type annotations are conditional domain assumptions, not runtime assertions.

### 5.2 Expressions, control and calls

R-SEM-04. M1 keeps expressions nested, because they have no side effects. Explicit typed temporaries in JavaScript evaluation order come with the first feature that has side effects. Evaluate operands once, left-to-right. Conditional expressions and Boolean short circuit become control flow where needed. Preserve lvalue evaluation before RHS and JavaScript assignment result. Introduce only supported desugarings, with golden tests and equivalence evidence. Reject compound assignments, increment/decrement, destructuring, optional chaining and other forms until individually specified. Shadowing uses binding identities. Reject any use before initialization not established safe, including temporal dead-zone cases.

R-SEM-05. `return` and early return must terminate the modeled path, set result binding exactly once and establish the postcondition at every normal exit. Lower a single exit with structured guarded control or equivalent verified transformation; do not run statements after a source return. No implicit fallthrough for a non-void target; initial supported functions have a result on all reachable normal exits. Void/undefined returns require qualified representation. Source parameters assigned in the body become mutable copies of immutable entry parameters. Each emitted statement has origin metadata; generated checks have an explicit reason.

R-SEM-06. `if`, block scope and qualified `while`/`for` loops preserve branch condition and evaluation order. Loops are partial correctness obligations, invariant initiation and preservation plus body safety and exit postconditions; no bounded unrolling masquerading as unbounded proof. Enforce invariants on every path including admitted control transfers. Early returns/break/continue inside loops are rejected until verified lowering supports them; no hidden divergence assumptions. Recursion and total correctness are deferred. Any verification of termination must appear as a separate qualified claim, not inferred from Viper success.

R-SEM-07. Calls are resolved static calls in the closed, nonrecursive dependency graph. Evaluate arguments exactly once and transfer appropriate permission/effect footprints. Every summary used to verify a caller must refer to a verified callee implementation on the same frozen input or to a versioned, explicitly trusted and qualified primitive in the semantics registry; ordinary bodyless external types/contracts are not enough. Unsupported external calls are blockers. Verify all callee contracts, not just the selected root; reject cycles in v1. Do not assume a callee preserves state not covered by the frame model.

## 6. Heap and effects — Viper-specific core

### 6.1 Record model

Represent admitted JS object identities as `Ref`; map each admitted property name/representation to a qualified Viper field. Heap cell value is the exact modeled JS property value. Reference equality preserves aliasing, including the same actual object passed through two parameters. Fresh local object creation corresponds to fresh non-null references and initialized fields; source literal field evaluations occur left-to-right; reject duplicate keys, computed keys, spread, accessors and special `__proto__` literal behavior until modeled. Do not infer unique references from structurally distinct TypeScript type names.

An external admitted record must be a non-proxy ordinary object with own, correctly typed data properties at each used field; no getter/setter or inherited lookup, no mutation of prototypes/descriptors during execution, and writable properties for writes. The v1 subset does not inspect arbitrary keys, enumerate or observe descriptors; additional fields may exist but are framed and unobserved. Field representations for overlapping names are consistent on any aliases; ambiguous incompatible representations reject. Restrict to direct fields of records (primitive values initially) and no nested mutable object graphs until their representation/closure is qualified.

This is a semantic domain restriction, not something the JavaScript type system guarantees. Arbitrary proxies cannot generally be excluded by inspecting properties (inspection itself may invoke traps). Establish the domain by verified trusted construction at admitted call sites or explicitly document a caller/environment assumption. Do not describe a shape predicate as a general security boundary for arbitrary untrusted objects. No concurrency, callback reentrancy, external mutation during a verified call, or adversarial modification of the admitted environment.

### 6.2 Permissions and aliasing

R-HEAP-01. Source reads require an established read footprint; writes require write permission and a writable data property. Deduplicate by **actual location**, not parameter name. Model same-representation root parameters with conditional (guarded) permissions only, so that one proof covers every alias case. Never add `a != b` without a user precondition or proved fact. Initial records can conservatively use exclusive permissions for read-only cells too; this restricts modular composition, not admitted runtime aliases. Qualified fractional read permissions are optional later. The chosen policy is recorded, with permissions returned to callers except proven ownership transfers (deferred).

R-HEAP-02. Effects restrict reads/writes to enumerated caller-owned fields; static resolution plus permission checking and generated frame obligations prevent undeclared writes. For a `read` footprint, ensure no net mutation AND prohibit source writes through an alias unless that actual location is also writable under a declared write footprint. Frame all caller-owned fields outside the admitted write footprint; old-state reads require entry access. Aliases must observe the same update. Object escape, returned heap objects and ownership transfer are deferred until specified; local allocation may be used internally. No `inhale` of ownership after it was lost or of facts needed to prove an assertion.

Illustrative source:

```ts
type Cell = { value: bigint };
export function update(a: Cell, b: Cell): bigint {
  a.value = a.value + 1n;
  return b.value;
}
```

Contract: write `a.value`, read `b.value`; postcondition `a === b ? result === old(b.value) + 1n : result === old(b.value)`. The same-object case must succeed without double ownership or pretending the objects are distinct. The negative contract `result === old(b.value)` for all inputs must be rejected or yield a concrete aliasing witness. The field domain assumptions from §6.1 must appear on both outcomes.

### 6.3 Arrays (M6, gated)

Admit only ordinary dense arrays of fixed length, established own data elements and a qualified element representation. No prototype/descriptor behavior, proxies, holes, resizing, push/pop, delete, spread, coercive indexing or property names pretending to be indexes. Model reference identity, length and per-index mutable locations; employ qualified Viper quantified permissions or another sound location encoding, not value-copying a mutable array into a Seq. Model source length as a valid JS length, prove exact conversion of indexes from binary64 when that rule is enabled, including `-0` and integer bounds; out-of-range reads are JS `undefined`, not an intrinsic exception. In the dense in-bounds subset, prove that accesses stay within the supported domain; a failing obligation is a domain-admission failure unless an actual claimed safety/postcondition violation is independently replayed. Unsupported out-of-range semantics without a proof of exclusion are not silently assumed away. Sequence values may represent immutable snapshots only. Separate conditional domain restrictions from false assertions.

## 7. Silver generation and backend

R-VIP-01. Generate Silver only from validated IR plus a checked-in versioned prelude. Prelude registry identifies ECMAScript rule/section, operand and result representation, backend function mapping, feature gate, applicable tests and digest. Interpret only whitelist-approved operations. No raw contract fragments, source-built identifiers without escaping, global solver option injection, arbitrary imported Silver programs, or user-supplied axioms. Prefer definitional encodings and solver-native theories. Any unavoidable axiom needs documented justification, independent consistency/adequacy tests and explicit TCB review before enabling.

R-VIP-02. Embed emitted node IDs with a sidecar map from Silver ranges/backend member IDs to original source path, hash, UTF-16/byte span, clause ID, obligation kind and source/contract origin. Emit all obligations: contract well-definedness, precondition admission, runtime operation safety, loop invariants, effects/permissions, call checks, postconditions and completeness of the checked closure. A missing or unmapped expected obligation blocks acceptance; generated structural obligations retain provenance even if no direct source token exists.

R-VIP-03. Invoke the pinned Silicon runner without a shell, with explicit Z3 path and arguments, project/runtime isolation, fixed environment, deadline and bounded output. Read structured terminal result, verified member selection/closure and qualified error codes. No `PROVED` on exit code alone, output substring, partial log, crash, cancellation, solver unknown, timeout, inconsistent counts, parser/type error or selected-members mismatch. Distinguish backend infrastructure errors from verification failures. Resolve supported flags against actual pinned binary and qualify its parsing/API; do not assume a guessed counterexample flag or format. Preserve raw logs/diagnostics locally for audit.

R-VIP-04. Validate generated Silver parsing/typechecking and its actual backend acceptance. A trial with a stub backend cannot count as a proof gate. M0 includes a known valid example, known invalid assertion, interpreted BV/FP operation/mapping test, injected malformed Silver, budget interruption and structured-result test. A missing or unqualified interpretation is an error, not an uninterpreted fallback.

## 8. Result protocol and evidence

Tool-level terminal states are orthogonal to application-level status. The CLI emits one structured receipt per request, even for rejected requests when safe. No success receipt in unfinished staging directories; atomic finalization links receipt to immutable evidence hashes. All targets have a result; aggregate acceptance requires every requested target and required obligation.

| State | Meaning |
|---|---|
| `PROVED` | All applicable obligations for a precisely recorded and supported theorem discharged, closure checked, qualification gates valid, preconditions inhabited; assumptions and partial-correctness scope declared. |
| `VIOLATION` | Concrete replay of original execution satisfies entry domain/preconditions and violates a named source-level safety/effect/postcondition claim. |
| `NOT_PROVED` | Backend rejected an obligation or the solver gave up on it (Silicon's result does not separate the two); a real violation is not established (may be weak invariant, permissions, abstraction or a non-replayable model). Include obligation and replay state. |
| `INCONCLUSIVE` | Timeout, exhausted budget, precondition witness unknown or unavailable trustworthy correspondence. |
| `UNSUPPORTED` | Unsupported source semantics, closure, capability or domain representation; list exact diagnostic spans. An unsupported platform is `TOOL_ERROR`. |
| `INPUT_ERROR` | Malformed or ambiguous request, source/type/contract error, stale hash, or established vacuous contract. |
| `TOOL_ERROR` | Missing/untrusted tool, unsupported platform, protocol error, backend crash, evidence that cannot be written, or internally inconsistent results. Missing or failing confinement makes replay `unavailable` or `failed`; a corrupt bundle is a `bundle` difference of `reproduce`. |

Receipt fields (stable schema version required):

```text
schemaVersion, requestId, status, reasonCode, diagnostics, scope, options
inputs: { snapshotDigest, contractDigest, effectiveConfigDigest, dependencyDigests, projectPath, projectFile }
toolchain: { viperTs, typescript, node, java, runner, z3, silicon, silver, replayImage, containerEngine, semanticsDigest }
targets[]:
  target: { relativePath, symbol, sourceSha256, utf16Span, byteSpan }
  status, reasonCode, diagnostics
  claim: { kind, profile, features, inputDomain, assumptions, preconditions, postconditions, effects }
  obligations[]: { id, kind, clauseId, sourceSpan, viperSpan, state }
  backend: { selectedMembers, observedMembers, decision, exitCode, elapsedMs, budget, logDigests, options }
  nonVacuity: { method, status, witness, limitReached }
  replay: { status, witness, concreteOutcome, clauseId, executionIdentity }
artifacts[]: { relativePath, sha256, sizeBytes, mediaType }
```

One receipt covers the whole run. `targets` has one entry for each requested target, and each entry has its own copy of the target fields.

Fields irrelevant to a rejected request may be absent with a reason, never fake values. No `PROVED` receipt may omit evidence needed to reproduce the scope and decision. The typed object and schema constrain enum values and cross-field invariants. Obligation states are `PROVED`, `REJECTED`, `UNKNOWN` and `NOT_RUN`; a request cannot aggregate a required unknown/absent obligation into proof. All hashes are calculated over exact bytes or documented canonical serialization, never over ambiguous pretty-printed paths. Artifact paths remain root-relative and cannot escape via symlink or traversal.

R-EVD-01. A proof bundle contains frozen input inventory (and the source snapshot where local policy permits), resolved contract and feature/assumption manifest, emitted `.vpr` and map, toolchain lock/digests, invocation manifest, raw tool decision/logs, obligation results, concrete non-vacuity observation and terminal receipt. Preserve local data under caller-designated private evidence root. Source disclosure or export is explicit, never automatic. A redacted report is not independently reproducible if it omits the exact required inputs; label it accordingly.

R-EVD-02. Independent reproduction requires exact source/config/contract bytes, identical qualified toolchain and replay commands. It regenerates the `.vpr`/map and verifies identity, reruns Silicon, checks same semantic decisions/obligations (not timing or backend nondeterministic model bytes), validates witness and artifact digests. No cached pass across source, contract, dependency, frontend/semantics, backend or config change. Initial implementation may omit caching entirely.

### 8.1 Counterexample replay

Do not promise that Silicon's diagnostic or model contains a complete concrete executable counterexample. Collect a structured model if the chosen backend provides one, decode only supported representations, reject ambiguity and independently validate domain/precondition. Permission/invariant/precondition failures do not automatically mean a source bug. Model values use exact typed serialization: decimal strings for BigInt, 16-digit binary64 bit hex for number, code-unit arrays or lossless string encoding, explicit null/undefined tags, object table and reference IDs for aliases. Validate bounds, lengths, schema, IDs and graph shape; never execute model text.

Replay runs the project's actual checked compiler output under the pinned Node runtime, on original frozen source (not modified proof program), with a trusted generated harness. Runtime contract evaluation uses the same restricted semantic grammar independently implemented/tested against Node, not the proof's conclusion or `eval`. Establish entry-domain and precondition first; preserve aliasing and entry snapshots; record result/exception and observed writes relevant to claimed effects. A lack of complete effect observation cannot certify an effect violation or absence. Verify emitted JS/source identity; a stale or failed compile blocks replay. Compile/run errors unrelated to a contract are infrastructure errors. A failing source assertion is named by clause; `VIOLATION` requires a corresponding concrete witness.

No concrete replay available → `NOT_PROVED`/`INCONCLUSIVE`, never a fabricated `VIOLATION`. Property-based search may produce additional witnesses but is not proof. A successful concrete test cannot upgrade an unproved theorem.

## 9. CLI and consumer integration

CLI contract (`check-env`, `verify` and `reproduce` are implemented; there is no release):

```sh
viper-ts check-env --json
viper-ts verify --project ./tsconfig.json --contracts ./contracts.json \
  --out ./verification/run --timeout-ms 60000
viper-ts reproduce --bundle ./verification/run
```

`check-env` reports availability, qualified versions, the enabled profile and, in its `replay` field, whether replay can run: replay runs in a container or not at all. It does not download or run untrusted repository code. `verify` runs one frozen request, validates all target entries and finalizes the local bundle. `reproduce` independently regenerates and checks the bundle; cannot accept mismatched assumptions or a missing version. Support offline operation with explicit absolute approved tool paths. Tool execution authorization is out-of-project, host-controlled, never a repository contract option. Command exit codes: 0 all requested targets `PROVED`; 1 at least one `VIOLATION`/`NOT_PROVED` and no worse operational/unsupported status; 2 unsupported/inconclusive/input error (no tool error); 3 tool errors and evidence that cannot be written (a corrupt bundle is `mismatch` of `reproduce`, exit code 1). JSON is authoritative for per-target classification; process interruption may prevent a receipt and is never accepted.

Standalone package exposes a CLI and schema, no dependency on Plumb. Integrators may schedule requests and read receipts. A future API may wrap the CLI without changing theorem/evidence semantics.

### 9.1 Plumb adapter (optional consumer, not core)

* Map existing `@plumb:spec` clauses to the explicit contract schema losslessly, preserving original clause IDs/spans and domain restrictions. If a clause is not expressible, keep it unsupported rather than dropping it. Adapter should use existing Plumb orchestration, work-copy, process limits and evidence store.
* Keep current `tsc`/Node/source-map execution, fast-check testing, AST mutation, and TLA+/TLC for protocols. Viper formalizes supported sequential source functions. Mutation tests contract sensitivity, fast-check searches for real counterexamples, and TLC verifies separately modeled temporal properties; none is interchangeable with a source proof. Asynchronous correspondence to a TLA+ model remains a distinct source-connected verification task.
* Plumb may report `FAILED` only on a concrete source witness meeting its witness contract; use existing `PLUMB_WITNESS_FILE` protocol in the adapter. Backend rejection/model-only evidence is not a source failure (`FAILED_MODEL` only per the host's established model-result policy); unknown/unsupported never upgrade. A proof receipt is input to the host's formal status according to its actual schema; do not invent a Plumb status or claim existing acceptance gates changed.
* Mutant or property-test outcomes remain separate from source verification receipts and do not substitute for them. Compile-invalid mutants remain non-decided; zero attributable kills remain uncounted under Plumb policy. No provider calls, LLM suggestions or evidence export required for Viper-TS. Changes to the existing 425-case Plumb corpus/quotas require a separate approved plan; this repository has its own qualification corpus.

## 10. Trust, LangSec and resource handling

R-SEC-01. Treat project files, TS configuration, contract JSON, backend diagnostics and witness data as untrusted input. Validate syntax, schema, cardinalities, nesting/size limits, path resolution, Unicode and symbol identities, duplicate keys and resource budgets. Reject traversal, ambiguous canonical paths and source-map corruption. Distinguish contract/language rejection from internal error. No shell interpolation, dynamic `require` of project-selected parser modules, `eval`, automatic npm downloads or custom TS plugins during host parsing.

R-SEC-02. Host-run tools and parser packages must be installed outside the project under a trusted policy or explicitly approved by the user in host-local configuration. A repository cannot approve its own path via `tsconfig`, `package.json`, contracts or CLI request. The parser may read frozen project source and dependencies as data through a confined/restricted compiler host; no need to execute package code for AST/type information. Resolve symlinks/canonical paths, including pnpm store edges; external roots require explicit policy and read-only visibility.

R-SEC-03. Run untrusted repository compiler/binaries, harness and emitted JS with real OS confinement (network denied, no secrets or host sockets, isolated writable temp/output roots, read-only project and approved dependencies, validated imports within the work copy or approved dependency roots). Do not claim isolation merely because a flag was set. Fail closed if confinement is unavailable: replay runs in a container or not at all. Sanitize `NODE_OPTIONS`, `NODE_PATH`, JVM options, loader/preload environment and `PATH`; use absolute canonical tools. Bound subprocess output, memory where enforceable, wall time and process-group lifetime. Terminate the process group on deadline and keep incomplete runs nonterminal/non-proved.

R-SEC-04. Protect proof evidence from the replayed project. The untrusted process cannot write receipt, contract, generated proof, raw backend result or source snapshot. Capture observations through a bounded, validated channel; record harness identity and avoid trusting arbitrary stdout as a witness. A process executing arbitrary unqualified code in the same JavaScript realm as the harness cannot be treated as a trusted observer merely because it returns well-formed JSON. For accepted replay, require a qualified emitted program and closed module initialization with no access to harness internals or observation channel; otherwise report replay unavailable. Use fresh compile output, never execute output remaining after a compile failure. Any project access outside admission policy is a blocking error. If replay cannot safely run, proof generation may still be possible, but source-counterexample status and executable relation are limited as specified.

## 11. Qualification corpus and independent oracle

Build a new repository-local, versioned corpus before advertising support. Ground rules in pinned ECMAScript specification and applicable, license-compatible Test262 cases (retain provenance); adapt positive/negative examples to actual TS source plus contract. Use pinned Node as concrete semantic oracle for differential tests, and independently authored expected outcomes for proof/refutation cases. Do not infer correctness from self-generated source and matching self-generated expected Viper. Never count backend stubs or tests of hand-written Silver alone as frontend end-to-end proof cases.

| Group | Examples / compulsory adversarial cases |
|---|---|
| BigInt & boolean | Negative division/remainder sign if enabled; zero denominator at reachable and guarded sites; arithmetic laws; short circuit prevents evaluating invalid RHS; parameter assignment, shadowing, early return. |
| binary64 | `0.1 + 0.2 !== 0.3`; `(2**53)+1` differs from ideal arithmetic, using admitted literals/ops; NaN self inequality and unordered comparison; ±0 strict equality but differing reciprocal sign; overflow, underflow, subnormals, infinities, nearest-even ties, literal radix/rounding and negative zero. Must not replace FP equality with solver term equality. |
| Heap | Same vs distinct actual objects, exactly one permission per aliased cell; undeclared write, read/write footprint, invalid inherited property, accessors/proxies unsupported/conditional-domain limitations, conflicting typing, frame, freshness. Include sound negative alias examples. |
| Control/contracts | Loop invariant initiation/preservation failure, missing invariant, loop-free and loop postconditions, nontermination not claimed, caller precondition failure, callee false contract, `old` snapshot, undefined contract expression, impossible precondition, empty ensures and conditional proof. |
| Strings/unions (if enabled) | Lone surrogates, surrogate pairs length 2, concatenation, null vs undefined, invalid tag, legitimate narrowing, malformed UTF-16 serialization. |
| Arrays (if enabled) | Same array alias, length and index bounds, negative zero index, no holes/out-of-range approximations, unsupported sparse/mutation methods, invalid index conversion, frame distinct element. |
| Reject/error/security | `any`, casts, unmodeled methods, ambiguous target, source/contract hash mismatch, contract injection, path/symlink escape, malicious tool path, timeout, solver unknown, backend crash, dropped obligation, stale emitted JS, output injection, replay failure. |

For each enabled rule have (a) valid source-level proof, (b) false claim/negative when meaningful, (c) differential semantic observations covering edge classes, (d) mutation or adversarial test where a wrong translation could incorrectly pass, and (e) an unsupported near-neighbor case. Give each case a `group` and the exact expected status and reason. Fix expected outcomes before campaign, with independent review of the source claim and witness. A false claim with a known concrete violating input must never return `PROVED`, even if a backend incorrectly maps a failure. Track cases unsupported or unknown in a denominator, not as successes. No numerical proof-rate target legitimizes a false positive.

Proposed minimum pilot corpus: 80 source-connected cases across M1–M4 (at least 20 deliberately false contracts, at least 15 unsupported/error cases, at least 15 heap/alias/effect cases, at least 15 FP cases; quotas may overlap but manifest records categories), plus M0 infrastructure fixtures. These are new repository qualification floors, not a benchmark score, and not a change to Plumb's campaign. Each advertised extension adds its own manifest and requirements rather than silently claiming coverage from scalar tests. Include at least 5 independently sourced real-world small functions with suitable license/attribution and confirmed scope, not only generated fixtures. If a real function needs unsupported behavior, preserve it as an explicit rejection case rather than rewrite it into a toy and call it verified production code. Report actual counts and provenance.

## 12. Build order and release acceptance gates

| Milestone | Deliverable and exit conditions |
|---|---|
| M0 | Lock toolchain; validate Java/Silicon/Z3 package/runner; backend success/failure/timeout parsing; interpreted domain probes; snapshot and schemas; confinement and evidence integrity tests. No source verification claims yet. |
| M1 | Deterministic source-to-Silver for bool/BigInt, pure functions, basic branches/returns, scalar contracts; source map; non-vacuity; replay and independent proof bundle. Prove valid targets, reject false ones, rule tests closed. |
| M2 | Exact FP literals and selected operations; full exception-value cases; no coercion; independent Node differential and negative proof gates. |
| M3 | Record alias/footprint semantics and stated external input domain; writes and frame; allocation; conditional permissions, one proof for every alias case; concrete refutation with same-object input. |
| M4 | Loop and closed-call contracts/effects; full call-closure checks; independently verified invariant failures; pilot corpus frozen; standalone CLI, reproducibility and security review. |
| M5/M6 | Separately qualified strings/tags and arrays. Unsupported until full corresponding rule matrix, source-case tests and independent review pass. |

V1 is releasable only if all of the following are true for the advertised support profile:

1. **Environment:** pins and real backend probes pass, no fallback to a weaker/uninterpreted interpretation or mocked verifier; documented compatible compiler/runtime profile and offline instructions tested.
2. **Semantic fidelity:** every enabled lowering/primitive has traced normative semantics, independent golden/negative cases and Node differential tests; all mandatory edge cases pass. Adversarial review finds no unresolved soundness issue permitting a false proof. Passing tests are qualification, not a mathematical proof of the entire translator.
3. **Proof validity:** all manifest must-prove cases actually accepted with real backend and required obligations; zero false-positive proofs on known false or unsupported cases. Must-refute/known-witness cases replay when requested and supported; no fake witnesses. Unknowns/timeouts in must-prove cases fail campaign acceptance rather than being hidden.
4. **Domain, permissions and coverage:** every claim explicit domain, assumptions, effects and proof scope; every used dependency/subset rule qualified; no assumed external implementations, stale inputs, lost obligations, alias exclusions or vacuous accepted contracts. Every rejection/incomplete testcase has expected named disposition.
5. **Evidence:** frozen corpus manifest and hashes, terminal receipts for each planned case, independently reproduced report including counts per class, reasons for every unsupported/unknown case and raw evidence identities. Reproduction from a clean checkout/toolchain without LLM/provider calls; original inputs stay private unless authorized.
6. **Security:** validate parser/contract/path injection and sandbox policies, bounded resource behavior, no unintended downloads or project tool execution on host, replay cannot forge evidence, independent review records known limitations.
7. **Usability:** standalone README commands verified against release, clear support matrix, no claim of all TypeScript or total correctness. Integration test proves JSON consumer can distinguish every terminal state; Plumb integration not required for standalone release.

### Traceability summary

| Requirements | Verification evidence |
|---|---|
| R-SRC-01–04 | Snapshot, binding identity, project differential resolution, stale-input negatives, closure manifest |
| R-CON-01–03 | Domain/contract manifests, concrete well-definedness/inhabitation checks, vacuity and weakening adversarial cases |
| R-SEM-01–07 | Primitive rule manifest, Node differential tests, source goldens, control/evaluation-order and modular proof negatives |
| R-HEAP-01–02 | Conditional permission checks, permission/frame obligations, heap counterexample replay |
| R-VIP-01–04 | Generated Silver digest, obligation map, real backend probes/terminal decisions, malformed/partial/incomplete failure tests |
| R-EVD-01–02 | Bundle schemas/digests, clean reproduction, stale and corrupt receipt tests |
| R-SEC-01–04 | Injection/path/trust tests, confinement evidence, resource termination and stale-JS/evidence isolation tests |

Record requirement, rule ID, source test case IDs, expected/actual statuses, toolchain digest, review and artifact reference in the actual release report. Expand this table into machine-readable traceability as rules are implemented.

## 13. Open decisions and risks

* **Qualification pins:** M0 pinned a compatible Silicon/Silver/JVM/Z3 set; it is not qualified. FP interpreted domains are documented upstream; the `number` prelude and rules are implemented and are compared with Node in `tests/backend/number-prelude.test.ts` and `tests/backend/number-values.test.ts`, but are not qualified. If qualification fails, fix the mapping or leave `scalar.number` disabled; do not silently approximate.
* **Compiler correspondence:** one qualified TypeScript 7.1 release does both the analysis and the JavaScript output. There is no TypeScript 6 fallback; any other version is `UNSUPPORTED` with reason `UNSUPPORTED_COMPILER_VERSION`.
* **Record boundary:** conditional ordinary-object semantics are a deliberate initial restriction. General JS object/proxy admission is not solved. Future runtime enforcement or richer language semantics is separately scoped.
* **Counterexamples:** available model completeness and format depend on pinned backend; no general complete decoder promised. Verification-failure distinction and deterministic replay are mandatory.
* **Proof cost:** FP solving, conditional permissions and quantifiers may time out. Start narrow; measure with real source corpus before optimizing. Avoid solver-guidance hacks that change theorem semantics.
* **Contracts:** sidecar syntax and exact API/exit codes are proposals; validate with intended integrators before locking schema v1. The optional Plumb adapter must inspect actual current repository contracts and statuses before implementation. License choice and publishing organization are owner decisions; no repository created by this specification.

## 14. Normative and implementation references

Pin a precise ECMAScript edition and Test262 commit in the actual release lock/manifest; links below are discovery references, not vendor pin evidence.

* ECMAScript 2026 specification: https://tc39.es/ecma262/2026/ — language values, conversions, numbers/BigInt, strings, evaluation, object internal methods and throws.
* Viper interpreted domains: https://viper.ethz.ch/tutorial/domains-interpretations.html — direct SMT sort/operation mapping and FP/BV examples.
* Viper permissions: https://viper.ethz.ch/tutorial/permissions.html and https://viper.ethz.ch/tutorial/permissions-inhale-exhale.html — heap footprints, permission transfer and framing.
* Viper termination: https://viper.ethz.ch/tutorial/termination.html — termination is not checked by default.
* Viper control structures: https://viper.ethz.ch/tutorial/statements-control.html — loop invariant proof semantics.
* Upstream Silicon: https://github.com/viperproject/silicon ; Silver: https://github.com/viperproject/silver
* TypeScript Compiler API: https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API — use a compatible pinned API; the TS6-and-earlier documentation does not establish TS7 API compatibility.
* Test262: https://github.com/tc39/test262 — adapt applicable semantic cases with provenance/license preservation; not automatically a TypeScript proof benchmark.

**Implementation status:** M0, M1 and M2 are implemented, with tests that run the pinned tools. No toolchain, frontend or corpus is qualified, and no Plumb benchmark completion is asserted.
