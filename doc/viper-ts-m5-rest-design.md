# Viper-TS: `Math`, module constants and inferred result types

**Status:** design, 25 December 2026. `Math`, module constants and result types that are not written are in the code; `scalar.math`, `module.constant` and `function.inferred-result` are closed in this version.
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
| Constants | §2.1: "A module with unqualified effects or nonliteral initialization on which the target depends is not a closed target." | Literal initializer, and every module that the constant comes through is closed |
| Constants | §2.1: "module initialization and other code that can affect the target are inside its semantic boundary." | A closed module has no code that could call the function too early |
| Result types | No sentence. R-SEM-05 requires "a result on all reachable normal exits", which stays. | A design choice only |

## What real code needs

Counted on 25 December 2026 over the 1,283 scalar functions of 53 projects that the search of [corpus/real-world.md](../corpus/real-world.md) downloaded, with its syntax scanner and, for constants, a second script that reads the declaring files at the same commits. 176 have no obstacle on `v1/batch`. 346 more are refused only because of the three things here; they are the rows below. The numbers are from a scanner that sees no types, not from `verify`. One function can be in several rows.

| Obstacle | Functions | Only this group |
|---|---|---|
| (a) a module constant or `NaN`, `Infinity` | 126 | 39 |
| literal initializer | 72 | 17 |
| operators with `Math.PI` and others (`Math.PI / 180`) | 21 | 5 |
| operators over other constants (`60 * MS`) | 9 | 4 |
| operators over literals; `BigInt(literal)`; a `Math` constant | 2; 1; 1 | 2 in all |
| `let`, `var`, `declare` | 9 | 1 |
| object or array; other call; `enum`; member access; `Math` function | 5; 4; 1; 1; 2 | 7 in all |
| import from a package or path alias; declaration not found by the script | 3; 6 | 5 in all |
| global `NaN`, `Infinity`; another platform global | 4; 1 | 4 in all |
| (b) `Math` | 231 | 130 |
| `round`, `max`, `min`, `abs`, `PI` | 42, 39, 35, 31, 30 | 34, 24, 23, 19, 17 |
| `floor`, `trunc`, `sqrt`, `ceil` | 22, 22, 14, 12 | 11, 1, 4, 8 |
| approximated: `pow`, `cos`, `sin`, `atan2`, `log`, `tan`, `asin`, others | 21, 20, 16, 9, 8, 7, 7, at most 5 each | |
| `random`, `fround`, `clz32` | 4, 2, 1 | |
| (c) result type not written | 127 | 53 |

All constants of a function have a literal initializer for 58 of the 126. **Of these 58, 5 pass the closed-module condition** (4 projects; 1 has no other obstacle). The first thing that refuses the other 53 is, in the declaring module or in one that it loads: a `const` with an expression (30), an import of a package or a file that was not resolved (16), a `const` with a call or `new` (3), a function held by a `const` (2), a class and an object (1 each). So module constants gain little as the spec stands.

## `Math`

### Accepted and refused

Accepted: a direct call `Math.f(…)` with `number` arguments, and a read of a value property of `Math`, in bodies, clauses and invariants. A tagged argument is narrowed first, as for any operand (strings design, "Narrowing").

| Function | Meaning (ECMA-262, "The Math Object") | Viper |
|---|---|---|
| `abs(x)` | NaN stays NaN; `-0` gives `+0`; `-Infinity` gives `+Infinity` | `fp.abs` |
| `sqrt(x)` | `𝔽(√ℝ(x))`, the correctly rounded root; `-0` gives `-0`; below `-0` gives NaN. It is not in the standard's list of approximated functions | `fp.sqrt RNE` |
| `floor(x)`, `ceil(x)`, `trunc(x)` | Keeps the sign of zero: `ceil(-0.5)` is `-0`, `floor(0.5)` is `+0` | `fp.roundToIntegral` with `RTN`, `RTP`; `trunc(x)` is `ceil` of a negative `x` and `floor` of another |
| `round(x)` | Nearest integer, a tie goes up; `-0.5 <= x < -0` gives `-0` | `c - 0.5 > x ? c - 1 : c` with `c = ceil(x)` |
| `sign(x)` | NaN, `+0`, `-0` stay; else `1` or `-1` | `x > 0 ? 1 : x < 0 ? -1 : x` |
| `max(a, b)`, `min(a, b)` | Any NaN gives NaN; `+0` is above `-0` | own function, below |
| `max`, `min` with 0 to 16 arguments | `max()` is `-Infinity`, `min()` is `+Infinity`; one argument is itself; more are folded from the left | literals and the binary function |
| `E`, `LN10`, `LN2`, `LOG10E`, `LOG2E`, `PI`, `SQRT1_2`, `SQRT2` | The `Number` value of the constant | a number literal with the bits that Node has |

`fp.max` and `fp.min` of the solver must not be used: they return the other operand for NaN and leave the result of two zeros open. `floor(x + 0.5)` must not be used for `round`: it is wrong for `0.49999999999999994`. In the `round` form, `c - 0.5` is exact for `-2^52 < c <= 2^52`. Outside that range `x` is an integer, so `c = x`, and the rounded `c - 0.5` is never greater than `x`.

`sqrt` is exact: ECMAScript 2026, which the corpus names, gives `Math.sqrt(n)` as "Return 𝔽(the square root of ℝ(n))", and `sqrt` is not in its list of implementation-approximated functions.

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

`Math` and its members can be assigned at run time, from any module, also while modules start. Two measures.

**1. Search the project.** It is done for a target when it, or a function that it calls directly or through others, uses `Math` in a body or a clause. It reads every TypeScript source file that the compiler loads for the project, without declaration files and files under `node_modules`. It accepts only the uses below; the target is refused (`UNSUPPORTED_SYNTAX`, `Math may be changed at <file>:<line>`) at any other use. Types, comments and statements with `declare` write no JavaScript and are not read, but the decorators on them are. Which declaration a name means is decided by its symbol.

- **The global `Math`** is allowed only as the object of a direct, uncast property access `Math.<name>`, where `<name>` is a member that the library declares on `Math` itself and the access is only read or called. So not `Math` as a value, not `(Math as any).abs`, not `Math!` or `Math["abs"]`, not `Math.__defineGetter__`, and not an access that is assigned: by `=`, a compound operator, `++`, `--`, `delete`, a destructuring pattern (`({ a: Math.abs } = o)`, `[Math.ceil] = [h]`) or the head of a loop (`for (Math.floor of [h])`).
- **The word `Math`** elsewhere is allowed where its symbol is a declaration of the project that the JavaScript has. It is refused as a property name of an unknown value (`x.Math` with `x: any`) and as a binding key. The string `"Math"` is refused only as the key of an element access or of a pattern on something that does not declare it.
- **A property named `Math`** that the project declares (`o.Math`, `o["Math"]`) is allowed only on a value that the project builds (an object literal, a class, enum or namespace, `new` of its own class, a `const` or a property that starts with one of these) or on an imported namespace or package object. Any other receiver, such as `this`, a parameter or a call, refuses: its type does not say whether it is the global object. A computed name on such a receiver is not found; the assumption names it.
- **The global object** is every expression whose type is `typeof globalThis` or `Window`, or holds one of them (union, intersection, base, type argument, constraint), every name `globalThis`, `window`, `self`, `global`, `frames`, `top`, `parent`, `defaultView` or `opener` that is not a declaration of the project (but see the next item), and `this` at the top of a file without imports and exports. It is allowed only where it stays inside the expression: `typeof`; a comparison with `undefined` or `null`; and a fixed name that is read, called, written, deleted or tested with `in` through it, also through a cast or parentheses, when the name is not `Math`, not one of the names above and not a member of `Object`. So a use as a value of its own (`isWorker(self)`, `const w = window`), a computed name (`g["Ma" + "th"]`) and destructuring (`const { Math: M } = globalThis`) refuse.
- **Such a name as a property of another object**, read by `o.name`, by a binding pattern or by an assignment pattern whose value stands on the right of its `=`, is decided by its type, not by its name: it is allowed when neither the type of `o` nor that of the property is `any`, `unknown`, unresolved, the global object, `Math`, or a union or intersection with one of these. A type parameter counts as its constraint, and as unknown without one. So `rect.top` and `el.parent` are accepted, and `o.top` with `o: any` refuses.

**2. State the rest.** The receipt lists, for every such target, the assumption `intrinsic.math`: "`Math` and the functions that the target takes from it are those of ECMAScript whenever the target runs. If other code replaces one of them, the proof does not hold. The TypeScript source files that the compiler loads for the project, without those in `node_modules`, were searched for uses of `Math` and of the global object by name or by type. Not searched: JavaScript files, packages, files that the compiler does not load, code made from text (`eval`, `Function`), values of type `any` or `unknown`, the global object where its type does not say so, such as `this` in a function or the target of an event, and the program that loads the project." The same text goes into `doc/support.md` when this is built.

### Viper

New file `semantics/math.vpr`, so that no `number` rule changes. A program has it only when it uses `Math`.

```
domain JSMath interpretation (SMTLIB: "(_ FloatingPoint 11 53)") {
  function js_math_abs(a: JSNumber): JSNumber interpretation "fp.abs"
  function js_math_sqrt(a: JSNumber): JSNumber interpretation "fp.sqrt RNE"
  function js_math_floor(a: JSNumber): JSNumber interpretation "fp.roundToIntegral RTN"
  function js_math_ceil(a: JSNumber): JSNumber interpretation "fp.roundToIntegral RTP"
  function js_math_negative(a: JSNumber): Bool interpretation "fp.isNegative"
}
function js_math_max(a: JSNumber, b: JSNumber): JSNumber
{ !js_num_eq(a, a) ? a : (!js_num_eq(b, b) ? b : (js_num_gt(a, b) ? a : (js_num_gt(b, a) ? b : (js_math_negative(a) ? b : a)))) }
```

`js_math_min` is the same with `js_num_lt` and the last choice exchanged. `js_math_round` and `js_math_sign` are Viper functions with the bodies of the table. A Viper function keeps the arguments from being repeated in the program text.

`js_math_trunc` is a Viper function too: `js_math_negative(a) ? js_math_ceil(a) : js_math_floor(a)`, which has the same value for every number. With the solver's own rounding toward zero (`RTZ`), the three clauses `x !== x || Math.abs(result) <= Math.abs(x)`, `!(x > -1 && x < 0) || 1 / result < 0` and `x < 0 ? result === Math.ceil(x) : (x !== x || result === Math.floor(x))` about `Math.trunc(x)` were each proved, and together did not end in the default 60 s (26 December 2026). In this form they are proved together in 11 s.

## Module constants

### Decision: only literals in closed modules

25 December 2026. §2.1: "A module with unqualified effects or nonliteral initialization on which the target depends is not a closed target." A target that reads a constant depends on the module that gives the constant its value. So that module must have neither effects nor nonliteral initialization, and the constant's own initializer must be a literal. The author's rule is to follow the spec and never to lower it, and the sentence names nonliteral initialization itself.

Rejected: any file, on the argument that a `const` cannot be reassigned and that a read before it has a value throws, so no normal return sees another value. The argument is sound for the emitted ES module, but it qualifies effects in a way that the spec does not state.

A function is different, and the rules for callees do not change: a function declaration has its value before any code runs, so no initialization is depended on; M4 answers the same sentences with "nothing replaces the function" (rules 6 and 7 of "Which function a name means").

### Accepted and refused

A constant is **qualified** when all of these hold:

1. The name's symbol, through imports and re-exports by the rules "Which function a name means" (M4 design), has exactly one declaration: a `const` at the top level of a file of the project, with an identifier as its name.
2. The declaring file, and every file between it and the reader, passes the checks that M4 makes for the file of a callee: a source file that the compiler writes to JavaScript, as an ES module. A `.d.ts` file never qualifies, also when it states a value: `k.d.ts` with `export const N = 5` beside a `k.js` with `6` is refused.
3. The initializer is a literal: a `bigint`, `number`, boolean or string literal, `null`, or the global `undefined`, or unary `-` on a `bigint` or `number` literal, in any parentheses and with `as const`, which the compiler erases. The value and the static type come from the literal, never from a type annotation.
4. The declaring file, every file between it and the reader, and every file that one of these loads, directly or through others, is **closed**. For a constant of the reader's own file, that file is closed.

A closed file has only: imports and re-exports of closed files, export lists, type aliases, interfaces, `declare` statements, function declarations, and `const` statements whose every declaration has an identifier and a literal initializer of rule 3 or, while the capability `function.value` is open, is a function value of the [functions design](viper-ts-functions-design.md) "Closed files". Everything else is an effect or nonliteral initialization: a call, an assignment, an expression statement, `let`, `var`, a class, an `enum`, a namespace, a `const` with any other expression (also an object, or an expression that gives a function), and an import of a package or of a file that is not a source file of the project. `import type` loads nothing.

| Refused | Why | Reason code and message |
|---|---|---|
| `let`, `var` | Mutable; an import is a live binding, so the value at the call is unknown | `UNSUPPORTED_SYNTAX`, `<name> is not a constant` |
| An object, array or `Object.freeze(…)` | The binding is fixed, the fields are not; and the initializer is not a literal | the same code, `<name> holds an object, whose fields can change` |
| `N + 1n`, `BigInt(5)`, `Math.PI / 180`, a template, `NaN`, `Infinity`, `-x`, another `as` | Not a literal (§2.1); see "Not built" | the same code, `<name> is not initialized with a literal` |
| A file that is not closed | §2.1 | the same code, `<name> comes through <file>, which runs other code` |
| `enum`, `declare const`, default import, `export *`, `ns.name` through a namespace import | No literal in one declaration, or not the accepted forms of import | `UNSUPPORTED_SYNTAX`, the existing messages |
| Any of these in a clause | | `INVALID_CONTRACT` |

Constants that hold functions keep `UNSUPPORTED_CALL` (M4 design).

### Value at the time of the call

A qualified constant has the value of its literal at every call:

- A `const` binding and an import cannot be assigned. An assignment through `as any` or `eval` throws and changes nothing.
- It has its value when the declaring file has run. Only a file that can import the function, directly or through other files, can call it before that. Outside an import cycle, such a file runs after all that it loads, the declaring file among it. In a cycle it can run first: `a.ts` with `import './e.js'; import { N } from './k.js';` and `e.ts` that imports `f` from `a.ts` and calls it give a `ReferenceError`. So a target whose calls read a constant is refused when, among the project's files that load a file of the target or of a callee, one that is in an import cycle runs code when it is loaded. A cycle of closed files is accepted. The check is made for each caller too. Imports that only types need do not count. Where such a file, or one that it loads, keeps an import that leads to no source file of the project, the target is refused, as that JavaScript can call back. Where an import leads is what the module resolution of the compiler says, never a `declare module`. Excepted are an asset (a name that ends like one, also with a query or a fragment, and for which the compiler takes no script or declaration file; a name of `imports` or of the project's own package is none; where the JavaScript loads it with `require()`, only a name that ends in `.json` is one, as Node runs every other file as JavaScript and takes a query or a fragment as a part of its name; a name with a scheme other than `node:`, such as `data:`, is none, also with tabs, line ends or leading blanks and control characters that Node drops), a module of Node, and a package outside the project: one that resolves into `node_modules`, or a bare name that is not the project's own, resolves to no file of the project folder, matches no `paths` entry and has no `declare module` in the project. So a linked package of a workspace has to be part of the project's sources. And an import that the JavaScript of the file does not have does not count; under `rewriteRelativeImportExtensions` an ending is not compared, so in doubt the import stays. Packages and files outside the project are not searched.

`module-resolution` is listed for every target that uses a constant, also one of its own file, and for the callers of such a target. A replaced loaded file, a loader, a package or a file outside the project can call a function before the declaring file has run; the read then throws a `ReferenceError` and never gives another value. For these targets the text of the assumption says that packages and files outside the project are not searched.

The typed form has the literal node, marked with the constant's name. The Viper program writes the literal, as for a literal in the body, with the same checks of number and string literals (M2 D5, the strings design). A header of a callee needs no constant.

### Names

The compiler's symbol decides. A parameter or local of the same name wins, because the symbol is then that of the local. A clause may name a constant that `resolveName` finds at the function, or at the loop for an invariant; a parameter of the same name wins. A constant named `result` or `old` is refused in a clause, as now.

## Not built: computed constants

**Needs a change of the spec**, because §2.1 names "nonliteral initialization" (see the decision above). Refused until then. It is kept here for that case; no step builds it.

The initializer would be a literal, another qualified constant, a value property of `Math`, `(…)`, `as const`, unary `-`, `+ - * /` on `number` or `+ - *` on `bigint` over such expressions, or `BigInt(x)` with a number or `bigint` literal. The typed form would put the expression where the name stands, so that Viper computes it by the rules of bodies. `BigInt(x)` has the value of the converted `Number` (`BigInt(9007199254740993)` is `9007199254740992n`, `BigInt(1e23)` is `99999999999999991611392n`); a fraction, a non-finite value and a string would be refused. It would need the search and the assumption of `Math` for `BigInt` too, as `intrinsic.bigint`. With these forms all constants of a function would have an accepted initializer for 91 of the 126 instead of 58, before the closed-module condition.

## What refuses the rest

Counted on 26 December 2026 with `verify`'s own front end (bb66cc7) over the same 1,283 functions, each file as a small project with what it imports by a relative path, with empty contracts and no proof. With the gates as shipped 58 functions are accepted, and 114 with every gate open (the 114 does not show what a search of a whole project refuses for `Math`). 794 do not compile so: 608 miss a package, 186 fail `strict` or a similar check. Of the 489 that compile, 375 are refused with every gate open. One function can have several reasons; "only" counts those with no other.

| Reason | Functions | Only |
|---|---|---|
| a name that is no parameter or local (module constant, global, import, `Math`, `Number`) | 123 | 42 |
| an operator that is not supported (by text, about 48 with a bitwise or shift operator and 15 with `**`) | 71 | 35 |
| a method call or another form than `name(...)` | 67 | 27 |
| a `Math` function with no exact meaning (`pow`, `sin`, ...) | 36 | 15 |
| a call of something that cannot be called (a library, `BigInt`) | 31 | 5 |
| `%` on numbers | 26 | 13 |
| element access | 24 | 3 |
| `throw`; a field read other than `a.f` | 17; 16 | 1; 2 |
| destructuring; `default` | 15; 15 | 0 |

This is why module constants come next. Bitwise operators, `%` on numbers and `**` are deferred capabilities of the spec and need a design of their own; this design builds none of them.

## Inferred result types

A function without a written result type is accepted when it has at least one `return` with a value, every `return` expression in it has the same type, and that type is `bigint`, `boolean`, `number` or `string`. The result has this type. The tool's own check that every path returns (`MISSING_RETURN`) runs also without a written type, because the compiler's error for it needs one. Async functions and generators stay refused. The rule is computed from the typed returns; the compiler is never asked for the type (M1 rule).

| Refused (`UNSUPPORTED_TYPE`, `the result type must be written`) | Why |
|---|---|
| Returns of two types | TypeScript infers a union |
| A `null`, `undefined` or nullable return | TypeScript's narrowing can give another type than the typed form, and callers need the declared domain |
| A record | A record cannot be the result |

`return;` and recursion are refused as now. TypeScript can infer a type predicate (`x is bigint`) for such a function, and a caller then type-checks only because of it. The tool does not take the predicate: the result is a `boolean`, and a caller's use of the narrowed value rests on the narrowing that the strings design proves, so it is proved or refused, never assumed. A literal union gives no domain to an inferred result: the result is a `string`, which is weaker and sound. The inferred type assumes nothing: the body proves it. `runOrder` already checks a callee before its caller, so the caller has its type.

## Rules, gates and receipt

One rule ID per token and operand representation, as in the strings design.

| New gate | Rules |
|---|---|
| `scalar.math` | `math-abs-number`, `math-sqrt-number`, `math-floor-number`, `math-ceil-number`, `math-trunc-number`, `math-round-number`, `math-sign-number`, `math-max-number`, `math-min-number`, `math-constant-number` |
| `module.constant` | `constant-bigint`, `constant-boolean`, `constant-number`, `constant-string`, `constant-null`, `constant-undefined` |
| `function.inferred-result` | `inferred-result-bigint`, `inferred-result-boolean`, `inferred-result-number`, `inferred-result-string` |

`qualification.schema.json` lists the capabilities: thirteen, with `function.value` of the functions design and `scalar.builtins` of the built-ins design. The three gates stay closed until the last step. A target that uses one of them has profile `m5`; other receipts do not change.

The claim of a target lists `constants`: for each, name, file relative to the project, value in the file form, and the declaration's span. They are part of the contract digest when there are any, so a changed value changes the claim. `reproduce` reads them again from the saved source.

## Replay and witnesses

- **Math:** the compiled JavaScript calls the real `Math`. Replay shows a wrong rule only on the inputs that it runs, so the backend tests are the check of the rules.
- **Clauses in the host:** `evaluate.ts` uses the built-ins of `Math`, taken when Viper-TS starts.
- **Witness candidates:** for a target with `Math`, add `±0.5`, `±1.5`, `±2.5`, `0.49999999999999994` to the `number` literals; the values of constants are literals of the lists.
- **Eligibility:** a file may also contain `const` statements with literal initializers, in the source and in the compiled JavaScript. An imported constant adds its file to `modulesOf`; the file is under the same rule. A file with other code stays without replay, as now: its false claims end `NOT_PROVED` without a witness.

## Probes

25 December 2026, Silicon with the options of a run (`smt.relevancy=0`), under the prover lock.

| Claims | Result | Time of one program |
|---|---|---|
| The domain `JSMath` over the float sort, beside the `number` domain | accepted: interpreted functions can stand in a second domain | |
| On fixed values, 134 claims: `abs`, `sqrt`, `floor`, `ceil`, `trunc`, `round` on 18 values each, `max` and `min` on all pairs of 7 values, each against Node; two false claims (`round(-0.3)` is `+0`, `max(-0, 0)` is `-0`) | all true ones proved, both false ones rejected | 9 s |
| Unknown `x`: `abs(x) >= 0` unless NaN, `floor(x) <= x`; two false variants | proved; rejected with `x = +0` and an integral `x` | 10 s |
| Unknown `x`: a value clamped with `max` and `min` stays in its range; a false variant | proved; rejected with `x = NaN` | 6 s |
| Unknown `x`: `x >= 0` gives `sqrt(x) >= 0`, and its false variant | no answer | timeout after 120 s |
| Unknown `x`: two claims on `round` together with the two on `sqrt` | no answer | timeout after 120 s |
| Unknown `x`: a true and a false claim on `round` alone | proved; rejected with a negative `x` that has a fraction | 18 s |
| Unknown `x`: `sqrt(x)` in the body, and two claims that do not speak about its value | both proved | 64 s |

**What happens with a claim that does not end.** As for every operation (M2): Silicon then reports only the timeout, so the target is `INCONCLUSIVE` and no other clause of it has a result. Replay still runs and can show a violation. Other targets are not touched. `sqrt` is not refused in clauses for this: the hard term is the `sqrt` in the function's body, which a refusal in clauses does not remove, and `*` and `/` on unknown numbers can make such claims too. Results per clause would need one program for each clause, a change of M2 for all operations, which this design does not make. Refusing `sqrt` altogether would leave 14 of the 231 functions that use `Math` refused. `doc/support.md` says when it is built: a claim about the value of `Math.sqrt` of an unknown number may not end, and then the whole target has no proof result.

## Tests

For each rule: a true and a false corpus case with independent review, a refused neighbour, a wrong translation that a backend test rejects, and the Test262 files that apply.

| Area | Must show |
|---|---|
| Against Node | each `Math` rule over `±0`, `±0.5`, `±0.49999999999999994`, `±2.5`, `±(2^52+1)`, `5e-324`, `±Infinity`, NaN; `max` and `min` over all pairs of `±0`, `±1`, NaN, `±Infinity` |
| Wrong translations | `fp.max`, `round` as `floor(x + 0.5)`, `ceil` with `RTN`, a constant with another value |
| Changed `Math`, each refused | `(globalThis as any).Math.abs = h`; `const { Math: M } = globalThis`; `Reflect.get(globalThis, "Math")`; `g["Ma" + "th"]` with `g = globalThis`; `({ a: Math.abs } = o)`; `[Math.ceil] = [h]`; `for (Math.floor of [h]) {}`; `Math.__defineGetter__("abs", f)` |
| Search and assumptions | a caller of a function that uses `Math`, and a target that uses it only in a clause, list the assumption; a constant from another file lists `module-resolution`; a parameter `o.Math` of a declared type is not refused |
| Constant files | `k.d.ts` beside `k.js` with another value is refused; a file with a call, a class, `let`, a computed `const` or a package import beside a literal constant is refused, also when the file that it imports has one; a re-export file with a call is refused; an import cycle of closed files is accepted |
| Inferred, more | no `return` with a value; a path without `return`; async; a generator; an inferred predicate used by a caller |
| False claims | `Math.abs(x) > 0` for `0`; `Math.round(-0.3) === 0` seen through `1 / r > 0`; `Math.max(a, b) >= a` for NaN |
| Refused | each row of the three tables, also in a clause; `Math` shadowed by a parameter, a module `const`, an import and an augmentation; `Math.abs = …` in another module, also as `(Math as any).abs` and `const M = Math` (more in the rows below) |
| Constants | own module and imported through a re-export; a local that shadows one; a cycle of two modules; `let` changed by its module |
| Inferred | one type, two types, a nullable return, a caller of an inferred callee |
| Receipt and reproduce | a changed constant and a changed assumption are differences |

## Order of work

Result types and `Math` come first: they gain most (by the count, 53 and 130 functions have no other obstacle; constants, 1 of the 5 that pass). Single commits, each with its RED and GREEN run; gates stay closed until step 9. Start after `next/strings` is merged.

1. Inferred result types.
2. `semantics/math.vpr`, the `math-*` rules with their digests, and the backend tests against Node.
3. `Math` calls and constants of `Math` in bodies: symbol check, typed form, Viper, `scalar.math`.
4. `Math` in clauses and invariants, and in `evaluate.ts`.
5. The search for changes of `Math`, the assumption, witness candidates.
6. Qualified constants of the own file in bodies: declaration, file and closedness checks, typed form, gate.
7. Imported constants, constants in clauses and invariants.
8. Constants in receipt, `reproduce` and replay.
9. Corpus cases and their reviews, Test262, `doc/support.md`, traceability, qualification runs; then the gates open.

Done when each step's tests pass, `npm run test:unit` fails only where an earlier step already failed, and after step 9 the real-world scan of `corpus/real-world.md` is run again and its counts are written there.

## Where this meets other work

`next/strings` changes `subset.ts`, `lower.ts`, `emit.ts`, `contracts.ts`, `capabilities.ts`, the schemas and `rules.json`. Start from its merged state. `replaced.ts` and `replay.ts` eligibility are also used by replay work: merge before step 8.

## Open risks

- **Module constants gain little:** 5 of 58 functions with literal constants pass the closed-module condition. More needs a change of §2.1.
- **A changed `Math` outside the searched files** is an assumption, not a check. The search can also refuse a project for a harmless use of the global object.
- **Claims that do not end** hide all results of their target; `sqrt` makes such claims easy to write, and one probe with `sqrt` in the body took 64 s for claims that do not speak about its value.
- **A loop over `Math` can take minutes, and two sign facts in one loop may not be proved.** The two loops of Test262 `ceil` and `floor` (`t262-true-math-loop`), with `a === b` and `1 / a === 1 / b` in one loop, took 444 and 647 s, or did not finish: the prover has to show that two divisions of numbers give the same result. The case states each file as three loops: the two numbers are equal, and each of them, where it is zero, has the sign of `x`. All six are proved in 205 s on a busy computer, the longest of them in about a minute; the case states a limit of 600 s.
- **`NaN` and `Infinity`** as globals refuse 4 functions of the count; this design does not add them.
