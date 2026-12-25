# Viper-TS: `Math`, module constants and inferred result types

**Status:** design, 25 December 2026. No product code yet.
**Base:** branch `v1/batch` (5469f79). Build on top of `next/strings` once it is merged: this design uses its types, its `narrow` node, its profile `m5` and its way to tell the global `undefined` from another one (`src/frontend/global-undefined.ts`). [Strings design](viper-ts-strings-design.md).

"The spec" is `doc/SPEC-DRAFT.md`.

## What the spec and the design say

The spec does not ask for any of the three in M5 or in another milestone. Its M5 row holds strings and tagged values only. All three widen the accepted subset; none lowers a requirement. "The function's result type must be written" (`viper-ts-design.md`, "Types") is the one written decision that this design changes.

| Topic | Spec text | Effect |
|---|---|---|
| `Math` | R-SEM-01: "`%`, exponentiation, Decimal/Math operations, conversions, `Object.is` and Number predicates are separate rules; reject until qualified." | Allowed, as own rules with own gate |
| `Math` | R-SEM-07: a callee is a verified function "or to a versioned, explicitly trusted and qualified primitive in the semantics registry" | Each `Math` function is such a primitive |
| `Math` | §4.2: "Allow only qualified pure operations and logical helpers in a closed registry." | The same functions in clauses |
| Constants | R-SRC-04: "reject external capture unless it is a qualified immutable constant." | Allowed: immutable constants only |
| Constants | §2.1: "A module with unqualified effects or nonliteral initialization on which the target depends is not a closed target." | Literal initializer, closed module |
| Constants | §2.1: "module initialization and other code that can affect the target are inside its semantic boundary." | Order of modules and cycles are checked |
| Result types | No sentence. R-SEM-05 requires "a result on all reachable normal exits", which stays. | A design choice only |

## `Math`

### Accepted and refused

Accepted: a direct call `Math.f(…)` with `number` arguments, and a read of a value property of `Math`, in bodies, clauses and invariants. A tagged argument is narrowed first, as for any operand (strings design, "Narrowing").

| Function | Meaning (ECMA-262, "The Math Object") | Viper |
|---|---|---|
| `abs(x)` | NaN stays NaN; `-0` gives `+0`; `-Infinity` gives `+Infinity` | `fp.abs` |
| `sqrt(x)` | `𝔽(√ℝ(x))`, the correctly rounded root; `-0` gives `-0`; below `-0` gives NaN. It is not in the standard's list of approximated functions | `fp.sqrt RNE` |
| `floor(x)`, `ceil(x)`, `trunc(x)` | Keeps the sign of zero: `ceil(-0.5)` is `-0`, `floor(0.5)` is `+0` | `fp.roundToIntegral` with `RTN`, `RTP`, `RTZ` |
| `round(x)` | Nearest integer, a tie goes up; `-0.5 <= x < -0` gives `-0` | `c - 0.5 > x ? c - 1 : c` with `c = ceil(x)` |
| `sign(x)` | NaN, `+0`, `-0` stay; else `1` or `-1` | `x > 0 ? 1 : x < 0 ? -1 : x` |
| `max(a, b)`, `min(a, b)` | Any NaN gives NaN; `+0` is above `-0` | own function, below |
| `max`, `min` with 0 to 16 arguments | `max()` is `-Infinity`, `min()` is `+Infinity`; one argument is itself; more are folded from the left | literals and the binary function |
| `E`, `LN10`, `LN2`, `LOG10E`, `LOG2E`, `PI`, `SQRT1_2`, `SQRT2` | The `Number` value of the constant | a number literal with the bits that Node has |

`fp.max` and `fp.min` of the solver must not be used: they return the other operand for NaN and leave the result of two zeros open. `floor(x + 0.5)` must not be used for `round`: it is wrong for `0.49999999999999994`. In the `round` form, `c - 0.5` is exact for `|c| <= 2^52`, and above that it is never greater than `x = c`.

| Refused | Why | Reason code and message |
|---|---|---|
| `acos`, `acosh`, `asin`, `asinh`, `atan`, `atanh`, `atan2`, `cbrt`, `cos`, `cosh`, `exp`, `expm1`, `hypot`, `log`, `log1p`, `log2`, `log10`, `pow`, `sin`, `sinh`, `tan`, `tanh` | ECMA-262 leaves their values to the implementation: no exact meaning | `UNSUPPORTED_SYNTAX`, `Math.<name> has no exact meaning in ECMAScript` |
| `random` | Nondeterministic (§2.1) | the same code, `Math.random is not supported` |
| `clz32`, `imul`, `fround`, `f16round`, `sumPrecise` | Exact, but need integer conversion or another float format, or iterate | the same code, `Math.<name> is not supported` |
| `Math["abs"]`, `Math?.abs`, `const f = Math.abs`, `...` in the arguments, another number of arguments | Not the direct form | `UNSUPPORTED_SYNTAX` |
| `bigint` argument | TypeScript already reports it | `TYPE_ERROR` |
| A refused form in a clause | | `INVALID_CONTRACT` |

`**` stays refused.

### Names

The compiler's symbol decides, never the text. `Math` is accepted when its symbol at that place is the one that the library files of the pinned compiler declare, and every declaration of the symbol and of the member is in those files. So a parameter, local, import or module constant named `Math`, a `declare global`, and an augmentation of `interface Math` are refused. In a clause, ask `resolveName('Math', …)` at the function or loop, as `global-undefined.ts` does for `undefined`.

### A changed `Math`

`Math` and its members can be assigned at run time, from any module. Two measures:

1. **Search the project.** For a target that uses `Math`, look at every source file of the program that is not a declaration file and not under `node_modules`. Each identifier whose symbol is the global `Math`, and each `globalThis.Math`, must be the object of a property access that is only read or called. Anything else refuses the target (`UNSUPPORTED_SYNTAX`, `Math is changed or passed on at <file>:<line>`): an assignment, `++`, `--` or `delete` on it or a member, also behind `as`, `!` or brackets, and `Math` as a value (`const M = Math`, `Object.defineProperty(Math, …)`). The text `Math` picks the candidates; the symbol decides. An alias cannot start without one of these mentions.
2. **State the rest.** The search does not see `globalThis[name]`, `eval`, packages or the host. The receipt lists the assumption `intrinsic.math`: "`Math` and the functions that the target takes from it are those of ECMAScript when the target runs. The files of the project were searched for changes; other code was not."

### Viper

New file `semantics/math.vpr`, so that no `number` rule changes. A program has it only when it uses `Math`.

```
domain JSMath interpretation (SMTLIB: "(_ FloatingPoint 11 53)") {
  function js_math_abs(a: JSNumber): JSNumber interpretation "fp.abs"
  function js_math_sqrt(a: JSNumber): JSNumber interpretation "fp.sqrt RNE"
  function js_math_floor(a: JSNumber): JSNumber interpretation "fp.roundToIntegral RTN"
  function js_math_ceil(a: JSNumber): JSNumber interpretation "fp.roundToIntegral RTP"
  function js_math_trunc(a: JSNumber): JSNumber interpretation "fp.roundToIntegral RTZ"
  function js_math_negative(a: JSNumber): Bool interpretation "fp.isNegative"
}
function js_math_max(a: JSNumber, b: JSNumber): JSNumber
{ !js_num_eq(a, a) ? a : (!js_num_eq(b, b) ? b : (js_num_gt(a, b) ? a : (js_num_gt(b, a) ? b : (js_math_negative(a) ? b : a)))) }
```

`js_math_min` is the same with `js_num_lt` and the last choice exchanged. `js_math_round` and `js_math_sign` are Viper functions with the bodies of the table. A Viper function keeps the arguments from being repeated in the program text.

## Module constants

### Accepted and refused

A constant is **qualified** when all of these hold:

1. The name's symbol, through imports and re-exports by the rules "Which function a name means" (M4 design), has exactly one declaration: a `const` at the top level of a file of the project, with an identifier as its name.
2. The initializer is a literal: a `bigint`, `number`, boolean or string literal, `null`, or the global `undefined`, or unary `-` on a `bigint` or `number` literal, in any parentheses. The value and the static type come from the literal, never from a type annotation.
3. The declaring module is **closed**: it has only imports, export lists and re-exports, type aliases, interfaces, `declare` statements, function declarations, and `const` statements whose every declaration has an identifier and a literal initializer.
4. The module of the function that reads it is **not in an import cycle**: following `import` and `export … from` (not `import type`) from it never reaches it again.

| Refused | Why | Reason code and message |
|---|---|---|
| `let`, `var` | Mutable; an import is a live binding, so the value at the call is unknown | `UNSUPPORTED_SYNTAX`, `<name> is not a constant` |
| `const` with an object, array, `Object.freeze(…)` | The binding is fixed, the fields are not; and the initializer is not a literal | the same code, `<name> holds an object, whose fields can change` |
| `const M = N + 1n`, `BigInt(0)`, `10n as const`, a template, `NaN`, `Infinity`, `-x` | Not a literal (§2.1) | the same code, `<name> is not initialized with a literal` |
| A module that is not closed | §2.1; top-level code could call the function before the constant exists | the same code, `<name> is declared in a module that runs other code` |
| The reading module in an import cycle | Another module of the cycle can call an exported function before the constant exists, which throws | the same code, `<file> is in an import cycle, so <name> may not exist yet at a call` |
| `enum`, `declare const`, default import, `export *`, `ns.name` through a namespace import | No literal in one declaration, or not the accepted forms of import | `UNSUPPORTED_SYNTAX`, the existing messages |
| Any of these in a clause | | `INVALID_CONTRACT` |

Constants that hold functions keep `UNSUPPORTED_CALL` (M4 design).

### Value at the time of the call

A qualified constant has the value of its literal at every call:

- It cannot be assigned: a `const` binding and an import are read-only. An assignment through `as any` or `eval` throws and changes nothing.
- It exists: the reading module is in no cycle, so every module that it imports, and a closed module's own declarations, are evaluated before any code outside can call the function. A closed module has no code that could call it earlier.
- The rule holds per function. A callee is checked for its own file when it is verified, so a chain of calls needs no extra rule.

Assumption, listed in the receipt when an import crosses into `node_modules` types: a package does not import a file of the project.

So the typed form has the literal node, marked with the constant's name. The Viper program writes the literal, as for a literal in the body, with the same checks of number and string literals (M2 D5, the strings design). A header of a callee needs no constant.

### Names

The compiler's symbol decides. A parameter or local of the same name wins, because the symbol is then that of the local. A clause may name a constant that `resolveName` finds at the function, or at the loop for an invariant; a parameter of the same name wins. A constant named `result` or `old` is refused in a clause, as now.

## Inferred result types

A function without a written result type is accepted when every `return` expression in it has the same type, and that type is `bigint`, `boolean`, `number` or `string`. The result has this type. The rule is computed from the typed returns; the compiler is never asked for the type (M1 rule).

| Refused (`UNSUPPORTED_TYPE`, `the result type must be written`) | Why |
|---|---|
| Returns of two types | TypeScript infers a union |
| A `null`, `undefined` or nullable return | TypeScript's narrowing can give another type than the typed form, and callers need the declared domain |
| A record | A record cannot be the result |

`MISSING_RETURN`, `return;` and recursion are refused as now. A literal union gives no domain to an inferred result: the result is a `string`, which is weaker and sound. The inferred type assumes nothing: the body proves it. `runOrder` already checks a callee before its caller, so the caller has its type.

## Rules, gates and receipt

One rule ID per token and operand representation, as in the strings design.

| New gate | Rules |
|---|---|
| `scalar.math` | `math-abs-number`, `math-sqrt-number`, `math-floor-number`, `math-ceil-number`, `math-trunc-number`, `math-round-number`, `math-sign-number`, `math-max-number`, `math-min-number`, `math-constant-number` |
| `module.constant` | `constant-bigint`, `constant-boolean`, `constant-number`, `constant-string`, `constant-null`, `constant-undefined` |
| `function.inferred-result` | `inferred-result-bigint`, `inferred-result-boolean`, `inferred-result-number`, `inferred-result-string` |

`qualification.schema.json` lists eleven capabilities. All three gates stay closed until the last step. A target that uses one of them has profile `m5`; other receipts do not change.

The claim of a target lists `constants`: for each, name, file relative to the project, value in the file form, and the declaration's span. They are part of the contract digest when there are any, so a changed value changes the claim. `reproduce` reads them again from the saved source.

## Replay and witnesses

- **Math:** the compiled JavaScript calls the real `Math`. Replay shows a wrong rule only on the inputs that it runs, so the backend tests are the check of the rules.
- **Clauses in the host:** `evaluate.ts` uses the built-ins of `Math`, taken when Viper-TS starts.
- **Witness candidates:** for a target with `Math`, add `±0.5`, `±1.5`, `±2.5`, `0.49999999999999994` to the `number` literals; the values of constants are literals of the lists.
- **Eligibility:** a file may also contain `const` statements with literal initializers, in the source and in the compiled JavaScript. An imported constant adds its file to `modulesOf`; the file is under the same rule. A closed module passes it.

## Probes

25 December 2026, Silicon with the options of a run (`smt.relevancy=0`), under the prover lock.

| Claims | Result | Time of one program |
|---|---|---|
| The domain `JSMath` over the float sort, beside the `number` domain | accepted: interpreted functions can stand in a second domain | |
| On fixed values, 134 claims: `abs`, `sqrt`, `floor`, `ceil`, `trunc`, `round` on 18 values each, `max` and `min` on all pairs of 7 values, each against Node; two false claims (`round(-0.3)` is `+0`, `max(-0, 0)` is `-0`) | all true ones proved, both false ones rejected | 9 s |
| Unknown `x`: `abs(x) >= 0` unless NaN, `floor(x) <= x`; two false variants | proved; rejected with `x = +0` and an integral `x` | 10 s |
| Unknown `x`: a value clamped with `max` and `min` stays in its range; a false variant | proved; rejected with `x = NaN` | 6 s |
| Unknown `x`: `x >= 0` gives `sqrt(x) >= 0`, and its false variant | no answer | timeout after 120 s |
| Unknown `x`: two claims on `round` together with the two on `sqrt` | no answer; `round` alone on an unknown `x` was not probed | timeout after 120 s |

So a claim that needs `sqrt` of an unknown number can end `INCONCLUSIVE`, and Silicon then reports only the timeout for the whole target. `sqrt` stays accepted: the rule is exact, and replay still runs. Step 1 measures `round` alone and states the result in `doc/support.md`.

## Tests

For each rule: a true and a false corpus case with independent review, a refused neighbour, a wrong translation that a backend test rejects, and the Test262 files that apply.

| Area | Must show |
|---|---|
| Against Node | each `Math` rule over `±0`, `±0.5`, `±0.49999999999999994`, `±2.5`, `±(2^52+1)`, `5e-324`, `±Infinity`, NaN; `max` and `min` over all pairs of `±0`, `±1`, NaN, `±Infinity` |
| Wrong translations | `fp.max`, `round` as `floor(x + 0.5)`, `ceil` with `RTN`, a constant with another value |
| False claims | `Math.abs(x) > 0` for `0`; `Math.round(-0.3) === 0` seen through `1 / r > 0`; `Math.max(a, b) >= a` for NaN |
| Refused | each row of the three tables, also in a clause; `Math` shadowed by a parameter, a module `const`, an import and an augmentation; `Math.abs = …` in another module, also as `(Math as any).abs` and `const M = Math` |
| Constants | own module and imported through a re-export; a local that shadows one; a cycle of two modules; a module with one call at its top; `let` changed by its module |
| Inferred | one type, two types, a nullable return, a caller of an inferred callee |
| Receipt and reproduce | a changed constant and a changed assumption are differences |

## Order of work

Single commits, each with its RED and GREEN run; gates stay closed until step 9. Start after `next/strings` is merged.

1. `semantics/math.vpr`, the `math-*` rules with their digests, and the backend tests against Node.
2. `Math` calls and constants of `Math` in bodies: symbol check, typed form, Viper, `scalar.math`.
3. `Math` in clauses and invariants, and in `evaluate.ts`.
4. The search for changes of `Math`, the assumption, witness candidates.
5. Qualified constants of the own module in bodies: closed module, cycle check, typed form, gate.
6. Imported constants, constants in clauses and invariants.
7. Constants in receipt, `reproduce` and replay.
8. Inferred result types.
9. Corpus cases and their reviews, Test262, `doc/support.md`, traceability, qualification runs; then the gates open.

Done when each step's tests pass, `npm run test:unit` fails only where an earlier step already failed, and after step 9 the real-world scan of `corpus/real-world.md` is run again and its counts are written there.

## Where this meets other work

`next/strings` changes `subset.ts`, `lower.ts`, `emit.ts`, `contracts.ts`, `capabilities.ts`, the schemas and `rules.json`. Start from its merged state. `replaced.ts` and `replay.ts` eligibility are also used by replay work: merge before step 7.

## Open risks

- **Little real code may gain.** `const _0n = BigInt(0)` is a common form and is not a literal, and a constants file with other code is not closed. Measure with the real-world scan; a later design can qualify more initializers.
- **A changed `Math` outside the project** is an assumption, not a check.
- **Claims on an unknown `sqrt` did not end**, and `round` on an unknown number is not yet measured; see "Probes".
