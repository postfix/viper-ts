# viper-ts
Viper-ts is a prototype verifier for TypeScript programs, based on the Viper verification infrastructure.

**A TypeScript-to-Viper verification frontend for source-level contracts, heap ownership, and JavaScript-accurate semantics.**

Viper-TS is designed to make formal verification practical for ordinary TypeScript functions. It translates a supported subset of TypeScript into the [Viper](https://www.pm.inf.ethz.ch/research/viper.html) intermediate verification language, then uses [Silicon](https://github.com/viperproject/silicon) and Z3 to check preconditions, postconditions, loop invariants, and heap effects against the actual source implementation.

> **Project status: M0, M1, M2 and M3 are implemented. There is no release and no published runner.** Apart from "Setup and use", the capabilities shown below describe the intended design; [doc/support.md](doc/support.md) says what M3 supports: functions on `boolean`, `bigint` and `number` values and on records of them. The rules for all of them are qualified, so their capability gates are open. Loops and calls are not supported yet. Native TypeScript 7.1 and selected Gobra components are the implementation foundations; no working release or qualified proof backend is claimed yet. See [doc/SPEC-DRAFT.md](doc/SPEC-DRAFT.md) for the requirements and release gates, and [doc/viper-ts-design.md](doc/viper-ts-design.md), which replaces parts of the spec and describes what is built.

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

The commands came with milestone M1. Milestone M2 added `number`, and milestone M3 records. What they support is described in [doc/support.md](doc/support.md).

1. Install the pinned tools, build Viper-TS and the runner JAR, pull the replay image and write the host configuration, as [doc/toolchain.md](doc/toolchain.md) describes.
2. The runner JAR is not published, so you build it yourself. It must have the SHA-256 in `toolchain.lock.json`. A mismatch is an error, not a reason to edit the lock file.
3. Run the tool from your project folder, with the pinned Node. `VIPER_TS` is the folder where you built it:

   ```sh
   node "$VIPER_TS/dist/cli.js" check-env
   node "$VIPER_TS/dist/cli.js" verify --project ./tsconfig.json --contracts ./contracts.json \
     --out ./verification/run --timeout-ms 60000
   node "$VIPER_TS/dist/cli.js" reproduce --bundle ./verification/run
   ```

   Where this README and doc/support.md write `viper-ts`, they mean `node "$VIPER_TS/dist/cli.js"`.

The result bundle contains a generated Viper program, original-source mappings, verification obligations and decisions, recorded assumptions, toolchain identities, and a JSON receipt that `reproduce` can check. When a counterexample can be concretely replayed, it also contains the witness and observed violation. The receipt has schema version 2: a proof in it is conditional on external callers keeping the listed assumptions, and every field that it lacks has a reason under `absent`. `reproduce` answers a bundle of version 1 with `UNSUPPORTED_RECEIPT_VERSION`.

## Intended semantics

| TypeScript feature | Verification representation |
|---|---|
| `boolean` | Boolean logic with source evaluation order |
| `bigint` | Unbounded mathematical integers with JavaScript arithmetic rules |
| `number` | IEEE 754 binary64, including rounding, signed zero and NaN |
| Records, aliasing and mutation | Viper references, heap fields and permissions |
| Loops and function calls | Inductive invariants, modular contracts and effect footprints |
| Strings, tagged unions | Qualified UTF-16 and tagged-value encodings (planned extensions) |
| Mutable arrays | Reference identity and indexed permissions (planned extension) |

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

An item is checked when it is implemented and qualified. None is yet. M1 implements the Boolean/BigInt item, M2 the binary64 item and M3 the item about records, and the rules of all three are qualified (`semantics/qualification.json`). Their boxes stay open because the toolchain as a whole is not qualified, and some parts of the spec are not built yet; the design lists them.

- [ ] Pin and qualify the native TypeScript 7.1 API, Silver, Silicon, Z3 and the small adapted Gobra runner/error dispatch.
- [ ] Implement deterministic Boolean/BigInt lowering, qualified Gobra-derived signed division/remainder, contracts and source mapping.
- [ ] Qualify native binary64 arithmetic/comparison against JavaScript behavior; no uninterpreted float approximation.
- [ ] Implement reference-identity heap records, aliasing and permission/effect checking.
- [ ] Add loop invariants and verified modular calls using selected Gobra construction patterns.
- [ ] Freeze an independently reviewed, source-connected qualification corpus and publish a reproducibility report.
- [ ] Extend qualified support to UTF-16 strings, tagged unions and fixed-length dense arrays with adapted shared-location encoding.

## Development specification

[doc/SPEC-DRAFT.md](doc/SPEC-DRAFT.md) defines the supported language, contract format, semantics, trust boundaries, receipt format, milestone tests and release acceptance gates. [doc/viper-ts-design.md](doc/viper-ts-design.md) replaces parts of it, lists them, and describes M0 and M1. [doc/viper-ts-m2-design.md](doc/viper-ts-m2-design.md) adds `number`, and [doc/viper-ts-m3-design.md](doc/viper-ts-m3-design.md) adds records. The [Gobra audit](doc/gobra-audit.md) records, for a pinned Gobra commit, what is reused and what is rejected. [doc/toolchain.md](doc/toolchain.md) gives the toolchain versions and installation commands; this configuration is not qualified yet. Repository ownership and licensing, including notices for adapted code, are to be reviewed before the initial public release.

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
