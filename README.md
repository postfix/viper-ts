# viper-ts
Viper-ts is a prototype verifier for TypeScript programs, based on the Viper verification infrastructure.

**A TypeScript-to-Viper verification frontend for source-level contracts, heap ownership, and JavaScript-accurate semantics.**

Viper-TS is designed to make formal verification practical for ordinary TypeScript functions. It translates a supported subset of TypeScript into the [Viper](https://www.pm.inf.ethz.ch/research/viper.html) intermediate verification language, then uses [Silicon](https://github.com/viperproject/silicon) and Z3 to check preconditions, postconditions, loop invariants, and heap effects against the actual source implementation.

> **Project status: M0 to M4 are implemented. There is no release and no published runner.** [doc/m4-report.md](doc/m4-report.md) says which release conditions are shown and which are not. Apart from "Setup and use", the capabilities shown below describe the intended design; [doc/support.md](doc/support.md) says what M4 supports: functions on `boolean`, `bigint` and `number` values and on records of them, with loops that have written invariants and calls between verified functions. A target can use a capability only when its gate is open, and a gate is open only when its rules are qualified; [semantics/qualification.json](semantics/qualification.json) has the gates. Native TypeScript 7.1 and selected Gobra components are the implementation foundations; no working release or qualified proof backend is claimed yet. See [doc/SPEC-DRAFT.md](doc/SPEC-DRAFT.md) for the requirements and release gates, and [doc/viper-ts-design.md](doc/viper-ts-design.md), which replaces parts of the spec and describes what is built.

## Why Viper-TS?

TypeScript catches many static type errors, but its types do not prove arbitrary functional properties, runtime input validity, or the absence of incorrect heap mutations. Property-based testing can discover counterexamples but cannot generally prove a contract for every admitted input.

Viper-TS aims to close that gap without building a new solver or verification engine. It uses Viper's existing permission-based heap model and symbolic execution backend. The TypeScript frontend is responsible for faithfully representing JavaScript behavior, rather than proving properties about an idealized different language.

## Built on existing verification infrastructure

- **Native TypeScript 7.1** — uses its public compiler API for syntax trees, types, symbols, project resolution and frozen filesystem snapshots. The compiler is written in Go, but the verified source continues to follow JavaScript semantics. No legacy TS6 parser fallback or custom TypeScript parser.
- **[Gobra](https://github.com/viperproject/gobra)** — the established Scala-based verifier for Go supplies inspected implementations for the direct Silicon invocation, typed error dispatch, signed integer helper and a later shared-array location encoding. The plan is to adapt these small components with attribution and qualify them independently, not fork Gobra or translate TypeScript into Go. Gobra's float, string and Go-specific struct/slice encodings cannot be used unchanged for JavaScript.
- **Viper / Silicon / Z3** — upstream verification language, symbolic execution and solver; native binary64 interpretation for selected numeric operations.

## Example

Write normal TypeScript:

```ts
// src/abs.ts
export function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}
```

And supply a contract in `contracts.json`:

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

The verifier should establish that for every admitted BigInt input, if the function returns normally, its result is nonnegative and equals either the original value or its negation. It must also check supported runtime safety obligations. Unlike bounded tests, the intended proof is not limited to a sampled set of input values.

## Setup and use

The commands came with milestone M1. Milestone M2 added `number`, milestone M3 records, and milestone M4 loops and calls. What they support is described in [doc/support.md](doc/support.md).

1. Install the pinned tools, build Viper-TS, the runner JAR and `viper-confine`, which confines the TypeScript compiler, pull the replay image and write the host configuration, as [doc/toolchain.md](doc/toolchain.md) describes. Where the compiler cannot be confined, `verify` and `reproduce` end with `CONFINEMENT_FAILED` unless the host configuration has `"allowUnconfinedCompiler": true`: see [Compiler confinement](doc/toolchain.md#compiler-confinement).
2. The runner JAR is not published, so you build it yourself. It must have the SHA-256 in `toolchain.lock.json`. A mismatch is an error, not a reason to edit the lock file.
3. Your project needs a `tsconfig.json` and TypeScript 7.1.2. In the project folder, run `npm install --prefix . --save-dev --save-exact typescript@7.1.2`. Keep `--prefix .`: without it, npm installs into a parent folder that has a `package.json` when this folder has none.
4. Run the tool from your project folder, with the pinned Node. `VIPER_TS` is the folder where you built it:

   ```sh
   node "$VIPER_TS/dist/cli.js" check-env
   node "$VIPER_TS/dist/cli.js" verify --project ./tsconfig.json --contracts ./contracts.json \
     --out ./verification/run --timeout-ms 60000
   node "$VIPER_TS/dist/cli.js" reproduce --bundle ./verification/run
   node "$VIPER_TS/dist/cli.js" report --bundle ./verification/run --out ./report.json
   ```

   You can instead install the package in a folder outside your project and the checkout, as [doc/toolchain.md](doc/toolchain.md#build-viper-ts) describes. Where this README and doc/support.md write `viper-ts`, they mean the installed command, or `node "$VIPER_TS/dist/cli.js"` from a checkout.

`check-env` answers `"ready":true` when proofs can run. `report` writes a redacted report of a bundle that you can pass on without the source.

The result bundle contains a generated Viper program, original-source mappings, verification obligations and decisions, recorded assumptions, toolchain identities, and a JSON receipt that `reproduce` can check. When a counterexample can be concretely replayed, it also contains the witness and observed violation. New receipts use schema version 4 and record the declared or inferred return type in each target claim. A proof is conditional on external callers keeping the listed assumptions. The receipt explains missing evidence under `absent`. `reproduce` also checks bundles with version 2 or 3 receipts and answers one of version 1 with `UNSUPPORTED_RECEIPT_VERSION`.

### New in M4

- **Loops:** `while` and `for` loops are proved with an invariant that you write. `verify` prints the position of a loop that has none, in the `diagnostics` of its target. The proof does not show that a loop ends.
- **Updates:** `i++`, `i--` and `+=`, `-=`, `*=`, `/=`, `%=`, `&&=`, `||=` are accepted as statements of their own and as the last part of a `for`, not as values.
- **Calls:** a function can call other functions of the project, also in other files. Each needs its own contract and is proved first in the same run; the caller knows only that contract. Recursion is refused.
- **False invariants:** when a proof is rejected, Viper-TS looks for an input for which an invariant, or `requires` at a call, is false, and names it.

[doc/support.md](doc/support.md) has an example and lists what is refused.

### Functions of other projects

A search in 58 open-source projects gave 306 functions to `verify`, in the version before M4. 156 could be judged; the files of the other 150 do not compile under `strict` or need packages that were not downloaded. 41 were accepted without a change of their source, and 36 of these were `PROVED`. The corpus has 8 of them, with contracts of our own, and 7 more functions that are refused. The most frequent first reasons for a refusal were a call (49), an expression statement that is not a plain assignment (11), an operator that is not supported (9), destructuring (8) and an object literal in a place where it is not allowed (7). The files were chosen because they looked suitable, so these numbers say nothing about TypeScript in general.

**Loops.** Of the 1,283 functions on plain values that the search listed, 110 have a `for` or `while` loop, and all but 11 of them use `i++` or an operator such as `+=`. Viper-TS now accepts these forms, and three of the functions with a loop are in the corpus: `countTrailingZeros` and `getHashCapacity` of math.gl, and `isUCAVariableWeight` of FormatJS. Most of the others need further syntax that is refused, such as arrays, method calls and module constants. These figures come from a scan of the syntax, not from `verify`. [corpus/real-world.md](corpus/real-world.md) has the details.

## Intended semantics

| TypeScript feature | Verification representation |
|---|---|
| `boolean` | Boolean logic with source evaluation order |
| `bigint` | Unbounded mathematical integers with JavaScript arithmetic rules |
| `number` | IEEE 754 binary64, including rounding, signed zero and NaN |
| Records, aliasing and mutation | Viper references, heap fields and permissions |
| Loops and function calls | Inductive invariants, modular contracts and effect footprints |
| Strings, tagged unions | UTF-16 and tagged-value encodings; in the code. `scalar.string` and `scalar.tagged` are closed in this version |
| `Math` | Each function as its own IEEE 754 rule; in the code. `scalar.math` is closed in this version |
| Result types that are not written | The type of the returned values; in the code. `function.inferred-result` is closed in this version |
| Module constants | A `const` with a literal, of a file that runs nothing; in the code. `module.constant` is closed in this version |
| Bitwise operators and shifts | `&`, `\|`, `^`, `~`, `<<`, `>>` and `>>>` on `number`, in 32 bits as ECMAScript; in the code. `scalar.number-bits` and `scalar.number-shift` are closed in this version |
| Remainder of numbers | `%` and `%=` on `number`; in the code. `scalar.number-remainder` is closed in this version |
| Powers of `bigint` | `**` and `**=` on `bigint`; in the code and in clauses. `scalar.bigint-power` is closed in this version |
| Bit operators on `bigint` | `~`, `&` with a mask `2^k - 1`, `<<` and `>>`, and their compound forms; in the code. `scalar.bigint-bits` is closed in this version |
| Arrays | Reference identity and indexed permissions; being built. `heap.array` is closed in this version |
| `forall` and `exists` in contracts | Claims about all or some elements of an array; being built. `contract.quantifier` is closed in this version |

The base capabilities `scalar.bool`, `scalar.bigint`, `scalar.number`, `heap.record`, `control.loop` and `call.closed` are closed in this version.

Support is introduced only after semantic qualification. Not all JavaScript or TypeScript programs can be represented soundly by these rules. Dynamic coercion, proxies/accessors, arbitrary external calls, reflection, async behavior and other unmodeled features are initially outside the supported subset.

## Architecture

```text
 TypeScript source + contracts
             |
  Native TypeScript 7.1 API
  Frozen project + symbols
             |
  Validate / lower JS semantics
             |
      Silver (Viper IR)
  Selected Gobra-derived rules
             |
  Thin Gobra-derived JVM runner
       Silicon + Z3
             |
     Source-linked evidence
             |
  CLI / CI / tool integration
```

The tool is intended to work standalone, offline and without an LLM or hosted proof service. It will expose a stable CLI and machine-readable result schema. Integrations may add their own annotations, testing frameworks, mutation testing or orchestration independently. Viper-TS itself does not require Plumb, a Gobra runtime, a ViperServer service or particular CI system.

## Verification versus testing

Viper-TS is meant to complement, not replace, runtime tests. A solver failure is not automatically a real program bug; a reported source violation requires a concrete validated witness. Absence of a test failure is not a proof. An unsupported construct, timeout, missing toolchain or unproved obligation cannot produce a successful proof receipt.

Proofs have explicit runtime input domains, environmental assumptions, and effect boundaries. TypeScript annotations alone do not establish runtime input validity. The initial proof model is partial correctness, not a blanket termination or security guarantee. The translator, semantics library and backend form part of the trusted computing base.

## Roadmap

An item is checked when it is implemented and qualified. None is yet. M1 implements the Boolean/BigInt item, M2 the binary64 item, M3 the item about records and M4 the item about loops and calls. `semantics/qualification.json` records which rules are qualified. The boxes stay open because the toolchain as a whole is not qualified, and some parts of the spec are not built yet; the design lists them. The corpus is frozen with 341 cases (`corpus/frozen.json`); the cases added since are listed there under `changes`. The reproducibility report and its repetition are recorded in [doc/m4-report.md](doc/m4-report.md).

- [ ] Pin and qualify the native TypeScript 7.1 API, Silver, Silicon, Z3 and the small adapted Gobra runner/error dispatch.
- [ ] Implement deterministic Boolean/BigInt lowering, qualified Gobra-derived signed division/remainder, contracts and source mapping.
- [ ] Qualify native binary64 arithmetic/comparison against JavaScript behavior; no uninterpreted float approximation.
- [ ] Implement reference-identity heap records, aliasing and permission/effect checking.
- [ ] Add loop invariants and verified modular calls using selected Gobra construction patterns.
- [ ] Freeze an independently reviewed, source-connected qualification corpus and publish a reproducibility report.
- [ ] Extend qualified support to UTF-16 strings, tagged unions and fixed-length dense arrays with adapted shared-location encoding.

## Development specification

[doc/SPEC-DRAFT.md](doc/SPEC-DRAFT.md) defines the supported language, contract format, semantics, trust boundaries, receipt format, milestone tests and release acceptance gates. [doc/viper-ts-design.md](doc/viper-ts-design.md) replaces parts of it, lists them, and describes M0 and M1. [doc/viper-ts-m2-design.md](doc/viper-ts-m2-design.md) adds `number`, [doc/viper-ts-m3-design.md](doc/viper-ts-m3-design.md) adds records, and [doc/viper-ts-m4-design.md](doc/viper-ts-m4-design.md) adds loops and calls, and [doc/viper-ts-updates-design.md](doc/viper-ts-updates-design.md) adds `++`, `--` and compound assignments. The [Gobra audit](doc/gobra-audit.md) records, for a pinned Gobra commit, what is reused and what is rejected. [doc/toolchain.md](doc/toolchain.md) gives the toolchain versions and installation commands; this configuration is not qualified yet. Repository ownership and licensing, including notices for adapted code, are to be reviewed before the initial public release.

## Related projects

- [Viper](https://viper.ethz.ch/tutorial/) — permission-based intermediate verification language and ecosystem.
- [Silicon](https://github.com/viperproject/silicon) — symbolic-execution verifier for Viper.
- [Silver](https://github.com/viperproject/silver) — Viper intermediate language infrastructure.
- [Gobra](https://github.com/viperproject/gobra) — Go verification frontend; source of selected reusable implementation fragments.
- [Z3](https://github.com/Z3Prover/z3) — SMT solver.
- [TypeScript](https://github.com/microsoft/TypeScript) — [native 7.1 compiler API](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/) and language frontend.
- [ECMAScript specification](https://tc39.es/ecma262/2026/) and [Test262](https://github.com/tc39/test262) — language semantics and conformance cases.

Viper-TS is a proposed independent frontend, not an official Viper or TypeScript project.

The files `corpus/cases/t262-*/src.ts` and their contracts are adapted from [Test262](https://github.com/tc39/test262), commit `3bdf15a6e251c469fea90cc613486b84272785a7`. They stay under the BSD license of Test262 ([corpus/test262-LICENSE](corpus/test262-LICENSE)), and each `src.ts` keeps the copyright notices of the files that it comes from. [corpus/test262.json](corpus/test262.json) lists those files.

The `real-*` cases have unchanged files of other projects, under the MIT license or the Apache License 2.0; [corpus/real-world.md](corpus/real-world.md) names them and their copyright, and [corpus/licenses/](corpus/licenses) has the license texts.
