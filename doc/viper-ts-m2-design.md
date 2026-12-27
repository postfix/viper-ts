# Viper-TS M2: `number`

--------------------------------------------------------------------------------

**Author:** Janis Vizulis
**Date:** 2026-12-23
**Status:** Draft
**Base:** `doc/viper-ts-design.md` at commit 35ccd50, called "the M1 design" here. This document states only what M2 adds or changes. Everything else in the M1 design stays in force.

## Goal and scope

A user can prove contracts of functions that use the TypeScript type `number`, with the exact arithmetic of JavaScript: IEEE 754 binary64, rounding to nearest with ties to even, NaN, both zeros and both infinities. `number`, `bigint` and `boolean` can occur in one function. They cannot be operands of one operator.

**M2 accepts**, in functions and in clauses, in addition to M1:

*   The type `number` for parameters, results and variables, also through an alias, by the rules that M1 has for `bigint`.
*   Number literals in every form that TypeScript accepts, except those under "Literals".
*   `+`, `-`, `*`, `/`, unary `-`, `<`, `<=`, `>`, `>=`, `===` and `!==` on two numbers, and `c ? a : b` with two numbers.

**Still refused:**

| Code | Status and reason |
|---|---|
| `x % y` on numbers | `UNSUPPORTED_TYPE` |
| An operator with one `number` and one `bigint` or `boolean`, such as `x < 5n` | `UNSUPPORTED_TYPE`, unless the compiler reports the mix first, see below |
| A `number` as a condition, or as an operand of `!`, `&&` or `\|\|` | `UNSUPPORTED_TYPE` |
| `**`, unary `+`, `++`, `--`, `+=` and the other compound assignments, `==`, `!=`, bitwise operators | `UNSUPPORTED_SYNTAX` |
| `Object.is`, `Number.isNaN` and the other members of `Number`, `Math`, `parseFloat`, and all other calls | `UNSUPPORTED_SYNTAX` |
| The names `NaN` and `Infinity`, unless a parameter or local variable has the name | `UNSUPPORTED_SYNTAX` |
| Literal types such as `0 \| 1`, unions, optional parameters | `UNSUPPORTED_TYPE` |

In a clause each of these gives `INVALID_CONTRACT`, as in M1.

TypeScript itself refuses most mixes in a function: `+`, `-`, `*`, `/`, `%`, `===` and `!==` between `number` and `bigint`, and these and the four comparisons between `number` and `boolean` (TS2365, TS2363, TS2367). `verify` then ends the whole run with `INPUT_ERROR` / `TYPE_ERROR`, as M1 does for every type error. Only `<`, `<=`, `>` and `>=` between `number` and `bigint` pass the compiler. The check in `subset.ts` still refuses every mix, as a second barrier. The compiler does not check the types of a clause.

## Decisions

| | Decision | Reason |
|---|---|---|
| D1 | A `number` is a value of a Viper domain that Silicon maps to Z3's `(_ FloatingPoint 11 53)`. `===` is `fp.eq`. Viper's `==` on two numbers is written only by M3, to compare a field with its value at entry. | `fp.eq` is JavaScript's `===`: NaN differs from itself, and `0` equals `-0`. Viper's `==` says the opposite in both cases. |
| D2 | The M1 rule that a program never contains a domain gets one exception: the unchanged text of `semantics/number.vpr`. | A domain without an axiom, in which every function has a fixed meaning in Z3, adds no assumption. Tests check both properties. |
| D3 | The refused operations above stay refused. | Each needs its own rule and tests. `fp.rem` is not JavaScript's `%`. |
| D4 | The names `NaN` and `Infinity` stay refused. `doc/support.md` shows how to write the values. | They are globals, and M1 allows only local names. |
| D5 | A literal is read from the source text, checked against the compiler's value, and written as its 64 bits. | A decimal text in the Viper program would have to be rounded again. |
| D6 | In every file, a number is `{"type": "number", "value": "<16 lowercase hex digits>"}`, the big-endian bits. `7ff8000000000000` is the only NaN. | JSON numbers cannot hold NaN, infinities or `-0`. JavaScript cannot tell one NaN from another. |
| D7 | Number rules have their own IDs. The operator and the operand types select a rule. | The rules, the tests and the receipt then show which meaning was used. |
| D8 | Every new run has the profile `m2`, also one without a number. `schemaVersion` stays 1. A bundle with `m1` can still be read. | One version of the tool has one profile. No field changes its meaning. |
| D9 | No new assumption ID. The explanation of `trusted-tools` names the number parts. | Nothing new is assumed about callers or resources. |
| D10 | A corpus case can have `categories`. At least 15 cases must have `floating-point`. | §11 of the SPEC-DRAFT asks for it. |
| D11 | No code tests a value type with two branches. `number` is refused until every part handles it. | A forgotten branch would treat a number as a boolean. |
| D12 | Every program gets the solver option `smt.relevancy=0`, also one without a number. | See "Solver options". |

## Meaning of numbers

### Prelude

`semantics/number.vpr` has exactly this text, and a line feed at the end:

```viper
domain JSBits64 interpretation (SMTLIB: "(_ BitVec 64)") {
  function js_bits64(i: Int): JSBits64 interpretation "(_ int2bv 64)"
}

domain JSNumber interpretation (SMTLIB: "(_ FloatingPoint 11 53)") {
  function js_num(b: JSBits64): JSNumber interpretation "(_ to_fp 11 53)"
  function js_num_neg(a: JSNumber): JSNumber interpretation "fp.neg"
  function js_num_add(a: JSNumber, b: JSNumber): JSNumber interpretation "fp.add RNE"
  function js_num_sub(a: JSNumber, b: JSNumber): JSNumber interpretation "fp.sub RNE"
  function js_num_mul(a: JSNumber, b: JSNumber): JSNumber interpretation "fp.mul RNE"
  function js_num_div(a: JSNumber, b: JSNumber): JSNumber interpretation "fp.div RNE"
  function js_num_eq(a: JSNumber, b: JSNumber): Bool interpretation "fp.eq"
  function js_num_lt(a: JSNumber, b: JSNumber): Bool interpretation "fp.lt"
  function js_num_leq(a: JSNumber, b: JSNumber): Bool interpretation "fp.leq"
  function js_num_gt(a: JSNumber, b: JSNumber): Bool interpretation "fp.gt"
  function js_num_geq(a: JSNumber, b: JSNumber): Bool interpretation "fp.geq"
}
```

It has two domains and twelve functions. The program holds the whole text or nothing of it: the file, one empty line, then the division helpers of `bigint.vpr` that are used, then the method. The precondition program follows the same rule for its own text. The text is there when a parameter, the result, a local variable or an expression of that program has the type `number`, or when a number rule wrote a part of it. `emit.ts` keeps this in a flag that it sets while it writes. It never searches the text for it.

Domain functions are not in `members`, because Silicon does not report them as checked.

### Rules

`semantics/rules.json` gets these 13 rules after the M1 rules, in this order. The M1 rules do not change. `helper` is `null` for each. All positions below follow the text without the form's own outer parentheses, as in M1.

| Rule ID | `syntax` | Operands → result | Viper text | Position that Silicon reports | `ecmascript`, and the operation there |
|---|---|---|---|---|---|
| `literal-number` | `null` | → `number` | `js_num(js_bits64({0}))` | whole call | `sec-literals-numeric-literals`, NumericValue |
| `conditional-number` | `null` | `boolean`, `number`, `number` → `number` | `({0} ? {1} : {2})` | after the `(`, to before the `)` | `sec-conditional-operator` |
| `negate-number` | `-` | `number` → `number` | `js_num_neg({0})` | whole call | `sec-unary-minus-operator`, Number::unaryMinus |
| `add-number` | `+` | two `number` → `number` | `js_num_add({0}, {1})` | whole call | `sec-addition-operator-plus`, Number::add |
| `subtract-number` | `-` | two `number` → `number` | `js_num_sub({0}, {1})` | whole call | `sec-subtraction-operator-minus`, Number::subtract |
| `multiply-number` | `*` | two `number` → `number` | `js_num_mul({0}, {1})` | whole call | `sec-multiplicative-operators`, Number::multiply |
| `divide-number` | `/` | two `number` → `number` | `js_num_div({0}, {1})` | whole call | `sec-multiplicative-operators`, Number::divide |
| `less-number` | `<` | two `number` → `boolean` | `js_num_lt({0}, {1})` | whole call | `sec-relational-operators`, Number::lessThan |
| `less-equal-number` | `<=` | two `number` → `boolean` | `js_num_leq({0}, {1})` | whole call | `sec-relational-operators`, Number::lessThan |
| `greater-number` | `>` | two `number` → `boolean` | `js_num_gt({0}, {1})` | whole call | `sec-relational-operators`, Number::lessThan |
| `greater-equal-number` | `>=` | two `number` → `boolean` | `js_num_geq({0}, {1})` | whole call | `sec-relational-operators`, Number::lessThan |
| `equal-number` | `===` | two `number` → `boolean` | `js_num_eq({0}, {1})` | whole call | `sec-equality-operators`, Number::equal |
| `not-equal-number` | `!==` | two `number` → `boolean` | `(!js_num_eq({0}, {1}))` | from the `!` to before the last `)` | `sec-equality-operators`, Number::equal, negated |

Two comparisons are false when an operand is NaN, so `x <= y` is not `!(x > y)`. The forms `<=` and `>=` therefore have their own functions.

**Types and names.** `number` is `JSNumber` in parameters, results and locals. Names (`v0_x`, `c0_x`, `r_result`), statements and `old` are as in M1. `{0}` of `literal-number` is the 64 bits as a decimal integer from 0 to 18446744073709551615. The exported function `numberLiteral(bits: bigint): string` in `emit.ts` returns this text. It throws a `TypeError` for an integer outside this range, because `int2bv` would silently drop the higher bits.

**Selecting a rule.** `ruleFor(syntax, operandTypes, resultType?)` in `lower.ts` returns the one rule whose `syntax` is equal and that has a signature with exactly these operand types, together with that signature. The signature gives the type of the expression. `resultType` is given only for a literal, because the literal rules differ only in their result; it must then be equal too. When nothing fits, `ruleFor` returns `undefined`, and `lower.ts` and `emit.ts` throw a `TypeError`. `subset.ts`, `lower.ts` and `emit.ts` all call this function. The code names no rule ID to find a rule. In `subset.ts`:

1.  If no rule has this syntax with this number of operands, the reason is `UNSUPPORTED_SYNTAX`, before the operands are read, as in M1.
2.  The operands are checked. If one was rejected, nothing more is reported.
3.  If no signature fits, the reason is `UNSUPPORTED_TYPE`. The message starts with the ID of the first rule in `rules.json` with this syntax and this number of operands, as in M1, for example `less does not accept bigint and number` or `subtract does not accept number and bigint`.
4.  The ID of the selected rule goes into `features`.

**Example.** `return x < 0 ? -x : x` with the clause `x !== x || result >= 0` gives, after the prelude:

```viper
method m_abs(v0_x: JSNumber) returns (r_result: JSNumber)
  ensures ((!js_num_eq(v0_x, v0_x)) || js_num_geq(r_result, js_num(js_bits64(0))))
{
  var t0: Bool
  var t1: JSNumber
  var t2: JSNumber
  t0 := js_num_lt(v0_x, js_num(js_bits64(0)))
  t1 := js_num_neg(v0_x)
  t2 := (t0 ? t1 : v0_x)
  r_result := t2
  goto l_end
  label l_end
}
```

### Obligations and positions

Dividing numbers never throws, so `divide-number` gives no obligation. `source_division` and `contract_division` exist only for `/` and `%` on `bigint`. A clause over numbers has a value for every input.

M1 moves the start of a position to the left operand for `+`, `-`, `*`, `<`, `<=`, `>` and `>=`. This now needs both conditions: the operator is one of these, and the rule's Viper text starts with `({0} `. The second condition is false for every number rule with one of these operators.

In a trial, 174 nested shapes and 1,698 deeper ones with number forms gave no error at a wrong position. Without the second condition, 136 of 372 were wrong. These runs had the interpretations of the domains and functions blanked, as `proof.test.ts` does. With the real meaning, 102 of the 174 finished without a wrong position; the other 72 were in runs that ended at 60 seconds.

### Literals

A new module, `src/frontend/number-literal.ts`, judges a literal from its source text. TypeScript itself already refuses `010`, `08`, `1_`, `0x` and similar text with a syntax error. These checks run in this order. A literal is accepted only when it passes all three; passing one check only leads to the next. The reason is `UNSUPPORTED_SYNTAX` in a function and `INVALID_CONTRACT` in a clause.

1.  **Length.** More than 10,000 UTF-16 units is refused, from the positions alone.
2.  **One value.** ECMAScript 2026 (7.1.4.1.3 and 12.9.3.3) lets an engine choose between two results when a decimal literal has more than 20 significant digits. The literal is refused only when the two results differ:
    1.  Remove every `_`. Text that starts with `0x`, `0o` or `0b`, in either case, passes check 2.
    2.  Join the digits before and after the point, without the exponent. Remove leading zeros.
    3.  If no digit after the 20th is other than `0`, the literal passes check 2.
    4.  `p` is the integer of the first 20 digits. `s` is the exponent, minus the number of digits after the point, plus the number of digits left after step 2, minus 20. Both are computed as `bigint`.
    5.  The literal passes check 2 when `Number(p + "e" + s)` and `Number((p + 1) + "e" + s)` have the same bits. Otherwise it is refused, with a message that asks for at most 20 significant digits.
3.  **Not printed as a name.** In a function body, a literal of any form, also hexadecimal, octal or binary, is refused when its text contains `_`, its value is Infinity, and the compile target is missing or below ES2021 (`(target ?? 0) < 8` in the compiler's enum). The options are those of the project that compiles the file. TypeScript 7.1.2 then prints the name `Infinity` instead of the literal, and a parameter with that name would change the result. A clause is not compiled, so it needs no such check.

The value is `Number(text without "_")`. `lower.ts` compares its bits with those of `Number(node.text)`, the compiler's value. A difference throws a `TypeError`, which gives `INTERNAL_ERROR`. In a trial, 408 literals under 36 configurations had no difference, and check 3 predicted every printed name.

A minus is not part of a literal. `-0` is `negate-number` on the literal `0`.

These texts are test cases:

| Accepted | Refused by check 2 |
|---|---|
| `9007199254740993.0001` | `9007199254740993.00001` |
| `9007199254740992.99999` | `9007199254740994.99999` |
| `9007199254740995.00001` | `1.00000000000000011102` |
| `9007199254740993.00010000001` | `1.00000000000000011103` |
| `9007199254740993.00000000000` | `1.79769313486231580791e308` |
| `3.14159265358979323846264338327950288` | `2.47032822920623272082e-324` |
| `0.1000000000000000055511151231257827021181583404541015625` | `2.2250738585072011360574e-308` |
| `1.79769313486231580801e308` (Infinity), `1.79769313486231580781e308` | `9_007_199_254_740_993.000_01` |
| `2.4703282292062327209e-324`, `2.47032822920623272091e-324` | `0.0100000000000000011102e2`, whose leading zeros do not count |
| `123456789012345678901e400`, `99999999999999999999.9` | |

### A crash of the compiler

`getSourceFile` of TypeScript 7.1.2 crashes when the text up to the end of a number literal has fewer bytes than `String(value)` has characters. `x < 1e20` at the start of a clause is enough. M1 already has this fault for files: the whole run ends with `COMPILER_FAILED`.

*   **Clauses.** `parseClauses` puts 24 spaces in front of the text that it gives to the compiler. The check that the expression covers the whole text uses the padded text. The checks for length, surrogates and a byte order mark still read the original text. No position of the padded file leaves `contracts.ts`. A clause that starts with `#!` is then refused by the compiler (TS18026).
*   **Files.** `crashesCompiler(text)` in the new `src/frontend/precheck.ts` reads the tokens that start in the first 24 UTF-16 units, without a byte order mark, with the scanner of the `typescript` package. It returns true when a number literal among them has the property above. `project.ts` asks it before `getSourceFile` of a target's file, and `subset.ts` before it resolves the declaration of an alias.
    *   Target file: `UNSUPPORTED_SYNTAX`, for this target only, with a message to put a comment in front of the literal.
    *   Alias file: `UNSUPPORTED_TYPE` at the use of the alias, with the same advice and the alias's file, named from the target's folder.
*   **Compiled JavaScript.** Before replay, `addedByCompiler` in `replay.ts` gives the emitted JavaScript to the compiler. Without type annotations a literal stands nearer to the start than in the source: `function g(a: number = 1e20)` passes the check above, but `function g(a = 1e20)` crashes. In the text for the compiler, `addedByCompiler` therefore first removes the match of `/^#!.*/`, which would be a syntax error behind spaces, and then puts 24 spaces in front. The module that Node runs, and its hash, do not change. In a trial with the pinned compiler, the file above and a file that starts with `#!` were both read this way.

The number 24 is the longest text that was seen. That it is the greatest possible is not proved. A regular expression such as `/1e20/` in the first 24 units can be refused without need.

## Contract clauses and evaluation

A clause must be `boolean`. `contracts.ts` refuses every other known type, not only `bigint`.

`evaluate.ts` gets a branch for numbers that uses JavaScript's own operators on JavaScript numbers. The size limit of 1,048,576 bits does not apply. A number expression always has a value. `isDivisionByZero` stays as it is: only `bigint` division throws. A `Value` of type `number` is decoded from its 16 digits through a `DataView`, never through a decimal text.

A returned number breaks a clause when the clause is `false`, as in M1. Results are never compared directly, so NaN and `-0` need no special case in `replay.ts` or `reproduce.ts`.

## Witness search

For a `number` parameter, the values come in this order, without repeats. Two values are the same when their bits are the same, so `0` and `-0` both stay.

1.  Number literals from `requires`, then `ensures`, then the body, in M1's order. A literal `n` gives `n`, `n - 1`, `n + 1` (both computed as JavaScript does), the next lower binary64 value and the next higher one. A unary minus directly before a literal belongs to it. The next higher value of either zero is `5e-324`, and the next lower one is `-5e-324`. The next higher value of the greatest finite number is Infinity. Infinity has itself as next higher, and `-Infinity` has itself as next lower.
2.  `0`, `-0`, `1`, `-1`, NaN, Infinity, `-Infinity`, then `±0.5`, `±2`, `±0.1`, `±2^31`, `±2^53`, `±5e-324`, `±1.7976931348623157e308`, `±2^-1022` (smallest normal) and `±(2^-1022 - 2^-1074)` (greatest subnormal). `±n` means `n`, then `-n`. These are 25 values.

`bigint` parameters use only `bigint` literals, and `number` parameters only number literals. The lists for `bigint` and `boolean` do not change. The order of combinations, the limit of 1,000 and the use in replay are those of M1.

**Silicon's counterexamples.** `model.ts` reads these texts for a number, and nothing else:

| Text | Bits |
|---|---|
| `(_ NaN 11 53)` | `7ff8000000000000` |
| `(_ +zero 11 53)`, `(_ -zero 11 53)` | `0000000000000000`, `8000000000000000` |
| `(_ +oo 11 53)`, `(_ -oo 11 53)` | `7ff0000000000000`, `fff0000000000000` |
| `^\(fp \(_ bv([01]) 1\) \(_ bv(0\|[1-9][0-9]{0,3}) 11\) \(_ bv(0\|[1-9][0-9]{0,15}) 52\)\)$` | `S * 2^63 + E * 2^52 + M` |

In the last row, `\|` stands for a plain `|`. `S`, `E` and `M` are the three captured numbers. `E` must be at most 2046 and `M` below 2^52, and `E` and `M` must not both be 0. Any other text makes the counterexample unusable, as in M1. NaN often only means that the value does not matter. It gets no special treatment, because replay decides.

## Files and replay

### Values

`{"type": "number", "value": "3ff0000000000000"}` is the number 1. The pattern in the schemas is:

```text
^(?!7ff(?!0000000000000$|8000000000000$)|fff(?!0000000000000$))[0-9a-f]{16}$
```

It accepts every finite value, both infinities and one NaN. `witnesses.schema.json`, `replay.schema.json` and `receipt.schema.json` use it. A witness file with another NaN ends the run with `INVALID_WITNESS_FILE`.

In the byte limits of replay inputs, a number counts as 16 characters plus 100.

### Harness

`harness.mjs` decodes a number with a `DataView` and encodes a returned number the same way. When `Number.isNaN` is true, it writes `7ff8000000000000` and does not read the bits. An unknown `type` in an input throws. A returned value that is neither `bigint`, `boolean` nor `number` stays `{"type": "other"}`. The check run of `check-env` stays `7n`.

### Judging

`decision.ts` accepts a returned value whose type is one of the value types. The reasons and the status table do not change. `RUNTIME_ERROR` still comes only from a `bigint` division.

### Receipt and `reproduce`

`claim.profile` is `m2`, and `check-env` prints `"profile": "m2"`. `inputDomain` can have the type `number`. M2 adds no assumption of the verifier: its four IDs stay.

`receipt.schema.json` accepts `m1` and `m2` for `claim.profile`. A bundle of M1 has receipt schema version 1, so `reproduce` answers `UNSUPPORTED` / `UNSUPPORTED_RECEIPT_VERSION` with exit code 2 (see "`reproduce`" in [viper-ts-design.md](viper-ts-design.md)). To repeat such a proof, use the version that made it. `command-output.schema.json` accepts only `m2`, because no saved output is read with it.

`package.json` and `package-lock.json` get the version 0.2.0.

## Solver options

`runner.ts` adds `--proverConfigArgs=smt.relevancy=0` as the last option of every run: for the main program and for the precondition program, with and without the type `number`. The options are recorded in the receipt as in M1.

The options never depend on the program or on a result, and no program is tried a second time with other options.

| 44 number contracts, 60 s each, 470 runs, load average 69 to 211 on 32 cores | M1 options | `smt.relevancy=0` | `smt.case_split=0` | Both |
|---|---|---|---|---|
| Decided | 13 | 35 | 35 | 35 |
| Wrong results | 0 | 0 | 0 | 0 |
| Sum of median CPU time of the 35 | | 328 s | 403 s | 333 s |
| Sum of median wall time of the 35 | | 308 s | 389 s | 321 s |
| Slowest finished run | | 46.4 s | 60.9 s | 48.6 s |

The three settings decide the same 35 contracts. `case_split` adds time and decides nothing more, so it is not used. The M1 options are faster for one kind of false contract: "the quotient of finite numbers is finite" took 5 to 10 s with them and 27 to 39 s with `relevancy`. Both are inside the default time.

A program without a number gets the option too: the approved design says that the same options are used for every run, and that the tool never switches the solver mode on its own (`doc/viper-ts-design.md`). No difference in results was seen for such a program. In a first trial, 12 M1 fixtures took 78 s without and 71 s with it. Then the whole backend suite and the corpus ran with the code before and after this change, with at most two provers and a load average of about 105 to 180 on 32 cores. Every backend test passed on both sides, and each of the 100 corpus cases had its expected result on both sides. Each corpus case ran before and after directly in turns:

| Corpus cases | Wall time before | Wall time after | CPU time before | CPU time after |
|---|---|---|---|---|
| 57 without a number | 1027 s | 950 s | 435 s | 435 s |
| 43 with a number, whose options did not change | 471 s | 496 s | 340 s | 341 s |

The second row shows how much the wall time varies when nothing changes. `reproduce` compares options, so it reports a difference for a bundle of a program without a number that version 0.2.0 made before this change. No version 0.2.0 was released.

**Not decided in 60 s with any setting:** `x + y === y + x`, `x * y === y * x`, `x <= y` implies `x + z <= y + z`, `p * (1 - d) <= p`, the average of two numbers stays between them (bounds that are variables), and a price with a percentage and a maximum discount, and linear interpolation, each as a true and as a false contract.

One clause that runs out of time hides the results of all other clauses of the target, because Silicon then reports only the timeout. M2 does not split clauses. Replay still runs.

## Limits

| Limit | Value | When exceeded |
|---|---|---|
| Length of a number literal in a target function | 10,000 UTF-16 units, with its prefix and separators | `UNSUPPORTED` / `UNSUPPORTED_SYNTAX` for the target |
| Significant digits of a decimal literal | 20, when more digits would allow two values | `UNSUPPORTED` / `UNSUPPORTED_SYNTAX`; `INPUT_ERROR` / `INVALID_CONTRACT` in a clause |

A clause is at most 10,000 units long, so its literals are too. All other limits are those of M1.

Two limits of M1 were measured again with numbers, as Viper programs in the forms above, through the pinned runner with `smt.relevancy=0`, 60 s and a load average of 78 to 104 on 32 cores:

*   **`if` statements in a row.** With `if (x > 7) { r = r + 1; }`, each with another number, `x` from 0 to 1000 and the claim `result >= 0`, 10 took 13 to 19 s, 12 took 22 to 24 s, 14 took 52 s and 16 took 50 s. 20 and 40 ran out of time. With `r = x` in the branch, 325 were proved in 8 s.
*   **200 nested levels.** No program crashed. 200 unary minuses, 200 conditional expressions, and a mixture were proved in 7 to 15 s, and a false claim about the first two was rejected. 200 nested additions or multiplications ran out of time.

## Changes to the M1 text

The last unit makes these changes. Line numbers are those of commit 35ccd50. Only the quoted part of a line changes.

### `doc/viper-ts-design.md`

*   Line 170: “(M2) becomes a 64-bit floating-point value in Z3.” becomes “becomes a 64-bit floating-point value in Z3, as `doc/viper-ts-m2-design.md` describes.”
*   Line 264: “All special values match Node.” becomes “All special values match Node. Every number case of the corpus has its expected result.”
*   Line 281: “about 300 in a row were proved in the default time.” becomes “about 300 in a row on `bigint` were proved in the default time. For `number` see `doc/support.md`.”
*   Line 377: “M2 to M6 each need their own design after M1 is finished” becomes “The design of M2 is `doc/viper-ts-m2-design.md`; it changes some rules below. M3 to M6 each need their own design”
*   Line 383: “must have exactly the type `bigint` or `boolean`.” becomes “must have exactly the type `bigint`, `boolean` or `number`.”
*   Line 385: “M1 rejects them with `UNSUPPORTED_TYPE`.” becomes “Viper-TS rejects them, and the same on `number`, with `UNSUPPORTED_TYPE`.”
*   Line 387: “calls, loops, objects, `number`, default or rest parameters” becomes “calls, loops, objects, default or rest parameters”
*   Line 413: the option list gets `--proverConfigArgs=smt.relevancy=0`, as the last option, for every run (see “Solver options”). “The same options are used for every run.” stays.
*   Line 414: “Negative numbers appear as `(- 5)`.” becomes “Negative `bigint` values appear as `(- 5)`. The forms of `number` are in the M2 design.”
*   Line 487: “every expression has type `boolean` or `bigint`.” becomes “every expression has type `boolean`, `bigint` or `number`.”
*   Line 552: “Each is written before the method, in that order, and only when the program uses it.” becomes “Each is written before the method, in that order, and only when the program uses it. The text of `semantics/number.vpr` comes before them when the program contains a number.”
*   Line 581: “Each clause is saved, unchanged and without added parentheses,” becomes “Each clause is saved with 24 spaces in front, otherwise unchanged and without added parentheses,”
*   Line 589: “that M1 accepts in functions” becomes “that are accepted in functions”
*   Line 595: “For each `bigint` parameter the order is” becomes “The order for `number` is in the M2 design. For each `bigint` parameter the order is”
*   Line 603: “or `{"type": "boolean", "value": true}`.” becomes “, `{"type": "boolean", "value": true}` or `{"type": "number", "value": "3ff0000000000000"}`, the 64 bits of a number.”
*   Line 697: “The last one covers every `/` and `%` inside a `requires` or `ensures` clause.” becomes “The last one covers every `/` and `%` on `bigint` inside a `requires` or `ensures` clause. Dividing numbers gives no obligation.”
*   Line 708: “When the clause's own operator is `+`, `-`, `*`, `<`, `<=`, `>` or `>=`,” becomes “When the clause's own operator is `+`, `-`, `*`, `<`, `<=`, `>` or `>=` on `bigint`,”
*   Line 736: “`m1`, and the IDs” becomes “`m2` (`m1` in bundles of version 0.1.0), and the IDs”
*   Line 738: “(the Viper-TS translator and rules,” becomes “(the Viper-TS translator and rules, with the conversion of number literals and the meaning of `semantics/number.vpr`; Z3's floating-point theory; Node's number arithmetic;”
*   Line 751: “`"profile": "m1",`” becomes “`"profile": "m2",`”
*   Line 805: “A type is not `bigint` or `boolean`,” becomes “A type is not `bigint`, `boolean` or `number`,”
*   Line 858: “`{"ready": true, "profile": "m1",” becomes “`{"ready": true, "profile": "m2",”
*   Line 966: “The program never contains `assume`, `inhale`, a domain,” becomes “Except for the unchanged text of `semantics/number.vpr`, the program never contains a domain. It never contains `assume`, `inhale`,”
*   Line 969: “as `bigint` or `boolean`.” becomes “as `bigint`, `boolean` or `number`.”
*   Line 1005: “Compares every expression rule in `rules.json` with Node.” becomes “Compares every expression rule in `rules.json` without `number` with Node. The others are in `number-values.test.ts`.”
*   Line 1011: “and optionally `args` (extra command options)” becomes “and optionally `categories` (such as `floating-point`), `args` (extra command options)”
*   Line 1014: “The M1 corpus has these 47 cases.” becomes “The M1 corpus has these 47 cases. The cases of M2 are in its design.”
*   Line 1065: “Parameter and result are `number`” becomes “Parameter and result are `number`, and the literal stays `0n`”
*   Line 1098: “The expected reason is `UNSUPPORTED_TYPE` for `not`, `and`, `or` and `conditional`, and `UNSUPPORTED_SYNTAX` for the others.” becomes “For the rules in the table below, the expected reason is `UNSUPPORTED_TYPE` for `not`, `and`, `or`, `conditional`, `literal-bigint`, `less`, `less-equal`, `greater` and `greater-equal`, and `UNSUPPORTED_SYNTAX` for the others. The rules of `number`, with their reasons, are in the M2 design.”
*   Line 1100: “The operator and the number of operands select the rule.” becomes “The operator and the types of the operands select the rule.”
*   Line 1160: “`rule-values.test.ts` fills every expression rule with concrete values:” becomes “`number-values.test.ts` covers the rules with `number`, as the M2 design says. `rule-values.test.ts` fills every other expression rule with concrete values:”

### `doc/support.md`

*   Line 3: “In this version (M1) functions work only with `bigint` and `boolean`.” becomes “In this version (M2) functions work with `number`, `bigint` and `boolean`.”
*   Line 77: “`boolean` and `bigint` parameters and results.” becomes “`number`, `boolean` and `bigint` parameters and results.”
*   Line 81: “`+ - * / %` and `< <= > >= === !==`.” becomes “`+ - * /` and `< <= > >= === !==` on two `number` or two `bigint` values, `%` on two `bigint` values, and `=== !==` on two `boolean` values.”
*   Line 82: “`bigint` and `boolean` literals.” becomes “`number`, `bigint` and `boolean` literals.”
*   Line 86: “A type alias of `bigint` or `boolean` works,” becomes “A type alias of `number`, `bigint` or `boolean` works,”
*   Line 104: “for example that nothing divides by zero.” becomes “for example that no `bigint` is divided by zero.”
*   Line 106: “Guard a division:” becomes “Guard a `bigint` division:”
*   Line 116: “```” becomes “```”, followed by a new paragraph: “A number is written as the 16 lowercase hexadecimal digits of its 64 bits, for example `{"type":"number","value":"3ff0000000000000"}` for 1. See "Numbers".”
*   Line 124: “and nothing divides by zero.” becomes “and no `bigint` is divided by zero.”
*   Line 125: “and it broke a clause or divided by zero.” becomes “and it broke a clause or divided a `bigint` by zero.”
*   Line 152: “JavaScript code that passes a `number` or `undefined` is not covered.” becomes “JavaScript code that passes a string or `undefined` is not covered.”
*   Line 155: “This includes the translation in Viper-TS, its rules,” becomes “This includes the translation in Viper-TS, its rules, the conversion of number literals, the floating-point arithmetic of Z3 and Node,”
*   Line 163: “`number`, strings, objects, arrays, unions, literal types” becomes “Strings, objects, arrays, unions, literal types”, and in the same line “Keep the target to `bigint` and `boolean`.” becomes “Keep the target to `number`, `bigint` and `boolean`.”
*   Line 170: “`!x` or `x && y` on a `bigint`” becomes “`!x` or `x && y` on a `bigint` or `number`”, and in the same line the second cell becomes “For `bigint`: `x === 0n`, `x !== 0n && y !== 0n`. For `number`, where NaN counts as false: `x === 0 \|\| x !== x` for `!x`, and `x !== 0 && x === x` for a truthy `x`.”
*   Line 171: “`**`, bitwise operators, unary `+`” becomes “`**`, bitwise operators, unary `+`, `%` on numbers, `Math`, `Number.isNaN`, `Object.is`”, and in the same line “Write it with `*`, or leave it out.” becomes “Write it with `*`, or see "Numbers".”
*   Line 186: “about 300, depending on the contract and the computer” becomes “about 300 on `bigint`, about 15 that each calculate with a `number`, depending on the contract and the computer”
*   Line 196: “`bigint` literal in a target” becomes “`bigint` or `number` literal in a target”
*   Line 203: “Value while a clause is evaluated on an input” becomes “`bigint` value while a clause is evaluated on an input”
*   Line 226: “**More than about 300 `if` statements in a row** can run out of time.” becomes “**More than about 300 `if` statements in a row**, or about 15 that each calculate with a `number`, can run out of time.”
*   Line 227: “**Multiplication or division of two variables**” becomes “**Multiplication or division of two `bigint` variables**”

After line 116 and its new paragraph comes this new section:

> ### Numbers
>
> A `number` is the exact 64-bit value that JavaScript uses. A contract holds for every value of the type, also NaN, Infinity and `-0`, unless `requires` excludes it.
>
> The names `NaN` and `Infinity` and functions such as `Number.isNaN` cannot be used. Write instead:
>
> | Meaning | Write |
> |---|---|
> | `x` is NaN | `x !== x` |
> | `x` is not NaN | `x === x` |
> | `x` is finite | `x - x === 0` |
> | Infinity, `-Infinity` | `1 / 0`, `-1 / 0` |
> | `x` is `-0` | `x === 0 && 1 / x < 0` |
> | NaN as a value | `0 / 0` |
>
> - **A comparison with NaN is false, also `===`.** `result !== 0 / 0` is always true and checks nothing. Write `result === result`. `!(x > y)` is not the same as `x <= y`.
> - **Results are rounded.** `0.1 + 0.2 === 0.3` is false. `x + 1 > x` is false for `9007199254740992`.
> - **Two types in one operator are refused**, such as `x + 1n`. A number is not a condition: write `x !== 0 && x === x`, which, as JavaScript does, is false for `0`, `-0` and NaN.
> - **TypeScript refuses some comparisons.** After `const a = 5`, `a === 6` is the type error TS2367. Write `const a: number = 5`.
> - **Literals.** A decimal literal with more than 20 significant digits is refused when JavaScript engines may read it differently. Under `target` ES2020 or without a `target`, a literal with `_` that is too large for a number, such as `1_0e400`, is refused.
> - **A number literal at the start of a file** can crash the compiler, for example `const MAX = 1e18;` in the first line. Such a target is refused. A type alias that is imported from such a file is refused too. Put a comment in front of the number.
>
> #### Slow contracts
>
> Proofs about numbers take longer than about `bigint`. These worked in the default time: maximum, limits (clamp), absolute value, the average of two numbers with fixed bounds, and branches with fixed bounds. These did not: `x + y === y + x`, `x <= y` implies `x + z <= y + z`, percentages with a maximum discount, interpolation, and long chains of additions or multiplications, such as 200 in one expression.
>
> - Give each number fixed bounds in `requires`, for example `x >= 0 && x <= 1000000`.
> - One slow clause hides the results of the others. Check it alone, with a contract file of its own. One contract file cannot name a function twice.
> - Raise `--timeout-ms`.
>
> A false contract can still give `VIOLATION` when its proof runs out of time, if one of the inputs that are tried breaks it. Put inputs that you suspect into the witness file. This prints the digits of a number:
>
> ```sh
> node -e 'const b = Buffer.alloc(8); b.writeDoubleBE(0.1); console.log(b.toString("hex"))'
> ```
>
> A receipt shows an input and a returned value in the same form. This prints the number for the digits, here `7`:
>
> ```sh
> node -e 'console.log(Buffer.from("401c000000000000", "hex").readDoubleBE())'
> ```
>
> NaN is always `7ff8000000000000`.

### `README.md`

*   Line 8: “says what M1 supports” becomes “says what M2 supports”
*   Line 58: “The commands are part of milestone M1.” becomes “The commands came with milestone M1. Milestone M2 added `number`.”

The roadmap item in line 130, "Qualify native binary64", stays open, like the item for Boolean and BigInt, because line 8 claims no qualified proof backend.

## Files

Paths are relative to the repository. "Unit" is the unit under "Order of work" that changes the file.

| File | Action | Unit | What and why |
|---|---|---|---|
| `src/values.ts` | Create | 1 | The one definition of `VALUE_TYPES` (`bigint`, `boolean`, `number`), `ValueType` and `Value`, and `numberBits`, `numberText`, `numberOf`, `nextLower` and `nextHigher`, with one NaN. It imports nothing, so code that runs before the tool check can use it. |
| `src/frontend/number-literal.ts` | Create | 1 | The checks and the value under "Literals". |
| `src/frontend/precheck.ts` | Create | 1 | `crashesCompiler`. |
| `src/frontend/subset.ts` | Modify | 1, then 6 | `number` in written types, number literals, rule selection by types, the check before an alias is resolved. Re-exports `ValueType`. The type message becomes `the type must be bigint, boolean or number, or an alias of one`. `checkFunction` gets a last parameter with the fields `readable` and `printsSeparatedLiterals` of `ProjectTarget`. Until unit 6 it also has the optional field `types`, the accepted types, which defaults to `bigint` and `boolean`. It holds for written types and for literals: without `number` in it, a number literal is `UNSUPPORTED_SYNTAX` and has no type, as in M1. Unit 6 removes the field. |
| `src/frontend/contracts.ts` | Modify | 1, then 6 | The 24 spaces, and every clause type other than `boolean` refused. Until unit 6 `checkClauses` has the same optional field `types` in a last parameter, with the same default and meaning. |
| `src/frontend/project.ts` | Modify | 1 | The check before `getSourceFile`. `ProjectTarget` gets `readable(path)`, false for a file that would crash the compiler, and `printsSeparatedLiterals`, true when the target is missing or below ES2021. |
| `src/evidence/replay.ts` | Modify | 1 | The 24 spaces, and no `#!` line, in the text that `addedByCompiler` gives to the compiler. |
| `src/lower/ir.ts` | Modify | 1 | A literal's value can be a JavaScript number. |
| `src/lower/lower.ts` | Modify | 1 | `ruleFor` by types, number literals, the comparison with the compiler's value. |
| `src/silver/emit.ts` | Modify | 1, then 2 | Unit 1: the new `ruleFor`. Unit 2: `JSNumber`, the prelude, the bits of a literal, the two conditions under "Obligations and positions". |
| `src/evaluate.ts` | Modify | 3 | The number branch. |
| `src/evidence/witness.ts` | Modify | 3 | The candidates of a number. A minus before a number literal. |
| `src/evidence/model.ts` | Modify | 3 | The counterexample texts of a number. |
| `src/evidence/harness.mjs` | Modify | 3 | Decode and encode. |
| `src/evidence/container.ts` | Modify | 3 | Uses `Value` from `values.ts` instead of its own copy. |
| `src/backend/runner.ts` | Modify | 1 | The solver option. |
| `src/analysis.ts` | Modify | 1, then 4 | Unit 1: passes the two new target fields to `checkFunction`. Unit 4: profile `m2`. |
| `src/evidence/receipt.ts` | Modify | 4 | `Value` from `values.ts`; `profile` is `"m1" \| "m2"`. |
| `src/decision.ts` | Modify | 4 | The returned type is one of `VALUE_TYPES`. |
| `src/toolchain.ts` | Modify | 4 | Profile `m2` in the report. |
| `semantics/number.vpr` | Create | 1 | The prelude. |
| `semantics/rules.json` | Modify | 1 | The 13 rules. |
| `schemas/rules.schema.json` | Modify | 1 | `number` as a type. |
| `schemas/receipt.schema.json`, `schemas/replay.schema.json`, `schemas/witnesses.schema.json` | Modify | 1 | The number value. In the receipt also the type in `inputDomain` and the profiles. |
| `schemas/command-output.schema.json` | Modify | 4 | Profile `m2`. |
| `schemas/corpus.schema.json` | Modify | 5 | `categories`: an optional list without repeats, whose only value is `floating-point`. |
| `corpus/manifest.json`, `corpus/cases/<id>/` | Modify, create | 5 | The cases below. |
| `tests/corpus/harness.ts`, `tests/corpus/corpus.test.ts` | Modify | 5 | At least 100 cases, at least 15 with `floating-point`, among them at least one of each group. `REPRODUCED` also has `true-number-abs` and `false-number-abs-nan`. |
| `.github/workflows/ci.yml` | Modify | 6 | 180 minutes instead of 90 for the job `proof`, which runs the backend, corpus and replay tests. |
| `package.json`, `package-lock.json` | Modify | 6 | Version 0.2.0. |
| `doc/viper-ts-design.md`, `doc/support.md`, `README.md` | Modify | 6 | The changes above. |

`src/cli.ts`, `src/verify.ts`, `src/reproduce.ts`, `src/json.ts`, `src/evidence/bundle.ts`, `src/silver/obligations.ts`, the runner in Scala, `semantics/bigint.vpr`, `toolchain.lock.json` and the other schemas do not change.

## Tests

### Unit tests

| File | Action | Unit | What |
|---|---|---|---|
| `tests/unit/m1-programs.test.ts`, `tests/unit/fixtures/m1-programs.json` | Create | 1 | The SHA-256 of the main program, the precondition program and the obligation list of each function in `examples.ts` and of each M1 corpus target that reaches the emitter. The hashes are made with the code of commit 35ccd50, before any other change. The program and obligation hashes were later renewed for the typed temporaries of R-SEM-04; the precondition hashes are still the first ones. The key is the symbol of the example, or the corpus case ID and the symbol of the target. The test goes through the entries of `m1-programs.json` only, and fails when an example, a case or a target of an entry is missing. Examples and cases without an entry are ignored, so units 2 and 5 can add some. The test never writes the file. |
| `tests/unit/values.test.ts` | Create | 1 | Bits and text of each special value, one NaN, neighbors at 0, `-0`, the greatest finite number, both infinities and the border of the subnormals. The schema pattern accepts the values in "Values" and refuses `7ff8000000000001`, `7ff0000000000001`, `fff8000000000000`, uppercase and 15 digits. |
| `tests/unit/number-literal.test.ts` | Create | 1 | The table under "Literals"; decimal, hexadecimal, octal, binary, exponent and separator forms against `eval` in Node; 10,000 and 10,001 units; check 3 with `1_0e400` and with `0xF_F` followed by 300 times `f`: refused with a missing target and ES2020, accepted with ES2021 and ES2022. Without the `_`, both are accepted with each target. |
| `tests/unit/number-prelude.test.ts` | Create | 1 | `number.vpr` has two domains, each with an interpretation; twelve functions, each with an interpretation; and no `axiom` or other line. The functions named in `rules.json` and the two of the literal form are exactly these twelve. |
| `tests/unit/subset.test.ts` | Modify | 1, then 6 | The coverage table and neighbors below, each refused form under "Goal and scope", an alias of `number`, an alias from a file that starts with a long literal. M1's cases for `number` change as listed below this table. Unit 1 passes all types, and one more case shows that without `types` a number parameter and a number literal are refused. Unit 6 removes that case and `types`. |
| `tests/unit/contracts.test.ts` | Modify | 1, then 6 | `.5 < x`, `x<1e5`, `x < 1e20`, `1e21 + 1e21 > x` are read; a clause of type `number` is refused; `x === 1` with a `bigint` is refused; `#!` is refused; 10,000 units still pass. Unit 1 passes all types, and one more case shows that without `types` the clause `1 < 2` is refused. Unit 6 removes that case and `types`. |
| `tests/unit/project.test.ts` | Modify | 1 | A target file that starts with `const MAX=1e18;` ends only its target. `printsSeparatedLiterals` follows the referenced project that compiles the file. |
| `tests/unit/replay.test.ts` | Modify | 1 | A file that starts with `function g(a: number = 1e20): number { return a; }`, followed by an exported function on `bigint`, can be replayed. So can a file that starts with `#!/usr/bin/env node`. |
| `tests/unit/lower.test.ts` | Modify | 1 | One case for each number rule; mixed operands throw. |
| `tests/unit/fixtures/lowered.ts` | Modify | 1, then 6 | Unit 1: passes all types to `checkFunction` and `checkClauses`. Unit 6: no longer passes `types`. |
| `tests/unit/emit.test.ts`, `tests/unit/fixtures/examples.ts` | Modify | 2 | Number examples for each rule and statement, added only at the end of `SOURCE` and of `EXAMPLES`, because the hashed obligations contain positions in `SOURCE`; the program above; the positions below; the prelude is there exactly when the program has a number, for both programs, and is equal to the file. After it is removed, no program contains `domain` or `axiom`. No `==` or `!=` has a number operand. `numberLiteral`, called directly, accepts 0 and 2^64 - 1 and throws for -1 and 2^64. |
| `tests/unit/evaluate.test.ts` | Modify | 3 | Each operator on all pairs of the 19 values below against Node, with `Object.is`. |
| `tests/unit/witness.test.ts` | Modify | 3 | The exact lists for no literal, `5`, `-0` and `1e400`; a function with a `bigint` and a `number`; `0` and `-0` both kept. |
| `tests/unit/model.test.ts` | Modify | 3 | Each row of the counterexample table; `E` = 2047, `M` = 2^52, both 0, and a decimal text are refused. |
| `tests/unit/receipt.test.ts`, `tests/unit/decision.test.ts`, `tests/unit/toolchain.test.ts`, `tests/unit/cli.test.ts` | Modify | 4 | Profile `m2`; an `m1` receipt is accepted; a returned number that breaks a clause is a violation. |
| `tests/unit/value-types.test.ts` | Create | 6 | For each of `VALUE_TYPES`: an emitter name, an evaluated literal and variable, candidates, a counterexample text that is read, and a value that returns unchanged through `harness.mjs` with a module that returns its argument. A type without one of these fails the test. |

In `subset.test.ts`, `return 1;` moves from the refused syntax to the refused types, and `number parameter` leaves the refused types. The test that lists every rejected location no longer has `1` in its list. The neighbors `return 5;`, `x < 5`, `x <= 5`, `x > 5` and `x >= 5` on `bigint` now give `UNSUPPORTED_TYPE`. The test "the first check in the order gives the reason, and every location is returned" uses `x: number` for its third rejection; the parameter becomes `x: string`.

The measured positions for `emit.test.ts`, with number parameters `x`, `y`, `z` as `v0` to `v2` and the boolean `p` as `v5`:

| Clause | Text at Silicon's position |
|---|---|
| `x < y` | `js_num_lt(v0_x, v1_y)` |
| `-x < y` | `js_num_lt(js_num_neg(v0_x), v1_y)` |
| `result !== x` | `!js_num_eq(r_result, v0_x)` |
| `!(x !== y)` | `!(!js_num_eq(v0_x, v1_y))` |
| `(x !== y) === p` | `(!js_num_eq(v0_x, v1_y)) == v5_p` |
| `(x < y) && p` | `js_num_lt(v0_x, v1_y) && v5_p` |
| `p \|\| (x !== y)` | `v5_p \|\| (!js_num_eq(v0_x, v1_y))` |
| `((x !== y) && p) \|\| (x > z)` | `((!js_num_eq(v0_x, v1_y)) && v5_p) \|\| js_num_gt(v0_x, v2_z)` |
| `(x !== y) ? p : (y <= z)` | `(!js_num_eq(v0_x, v1_y)) ? v5_p : js_num_leq(v1_y, v2_z)` |
| `(p ? x : y) < z` | `js_num_lt((v5_p ? v0_x : v1_y), v2_z)` |

### Backend tests

All of these belong to unit 2, except `runner.test.ts` (unit 1).

**The 19 values:** NaN, `0`, `-0`, `1`, `-1`, `0.1`, `0.2`, `3`, `5`, `2^53`, `2^53 + 2`, Infinity, `-Infinity`, `±5e-324`, `2^-1022`, `2^-1022 - 2^-1074`, and `±1.7976931348623157e308`.

*   **`tests/backend/number-prelude.test.ts`** (create) tests `number.vpr` alone. For all pairs of the 19 values and each function, Node computes the result, and a claim compares it with Viper's `==`, which tells `0` from `-0` and accepts NaN. This is the only place where `==` is used on numbers. A method has at most 100 claims, because one method with 4,784 claims overflowed Java's stack. In a trial, all 3,268 claims were proved in one run of 17 s.

    Then one fault is made, and the claims for that function run again. At least one must be rejected. A fault changes the file in one place; the last two, "NaN in `<=`" and "Zero in unary minus", leave the file as it is and change the claims. In a trial, every one of these faults was rejected:

    | Fault | Change |
    |---|---|
    | Another rounding | `RNE` becomes `RTZ`, and `RNE` becomes `RNA`, for each of `fp.add`, `fp.sub`, `fp.mul` and `fp.div`: 8 programs |
    | Remainder for division | `fp.div RNE` becomes `fp.rem` |
    | Equality of values | `fp.eq` becomes `=` |
    | Sign lost | `fp.neg` becomes `fp.abs` |
    | Bits read as an integer | `(_ to_fp 11 53)` becomes `(_ to_fp 11 53) RNE` |
    | NaN in `<=` | `js_num_leq(a, b)` becomes `!js_num_gt(a, b)` |
    | Zero in unary minus | `js_num_neg(a)` becomes `js_num_sub(js_num(js_bits64(0)), a)` |

*   **`tests/backend/number-values.test.ts`** (create) takes every number rule the whole way from TypeScript to Silicon. `rule-values.test.ts` keeps the M1 rules and leaves out signatures with `number`.
    *   **An exact claim** about an expression `e` with Node's value `v` is: `(e) !== (e)` for NaN; `(e) === 0 && 1 / (e) === 1 / v` for a zero; `(e) === v` otherwise. `e === v` alone cannot confirm NaN and does not see the sign of a zero. NaN is written as `(0 / 0)`, Infinity as `1e400`, a negative value with a minus.
    *   **Constants:** each rule with all pairs of the 19 values, at most 100 clauses for a method. Zero divisors are included. One wrong value for each rule must be rejected.
    *   **Parameters:** each rule with the two parameters `a` and `b`, fixed by exact claims in `requires`, for the pairs (`0.1`, `0.2`), (`0`, `-0`), (NaN, `1`), (greatest finite, greatest finite), (`5e-324`, `3`), (`2^53`, `1`) and (Infinity, `-Infinity`). The same with one wrong value for each. These are 91 true claims and 91 false ones: `literal-number` has no operands, and `conditional-number` has two expressions. A wrong value is `1` for NaN, the other zero for a zero, `0` for an infinity, `v / 2` or, when that is 0, `1` for others, and the opposite for a boolean. In an earlier trial with 70 claims of these forms, all true ones were proved in one run of 65 s, and all false ones were rejected. The false ones need one program for each rule, because together they ran out of 120 s. The slowest, division, took 72 s, so the limit is 600 s.
    *   **Wrong rules:** each rule is replaced by the next one of the 13 with the same signature, and after the last one by the first. For `negate-number` it is the unchanged operand, for `conditional-number` the swapped branches, for `literal-number` the next higher value, and `-0` written as `0`. At least one result must be rejected.
    *   **Literals:** `0`, `5.`, `.5`, `1.50`, `1e3`, `1E+3`, `1e-7`, `0x1F`, `0XfF`, `0o17`, `0b11`, `1_000_000`, `0.1`, `9007199254740993`, `5e-324`, `1e-400`, `1.7976931348623157e308`, `1e400`.
    *   **Nesting:** `x` behind 200 unary minuses, and 199 conditional expressions `x > n ? (...) : x` inside each other, which with their conditions are 200 levels. Both require `x === x`. `result === x` must be proved for both. `result === -x` for the first and `result === 0` for the second must be rejected.
    *   **Solver option:** six true and six false contracts, those of the corpus cases below without the prefix `true-number-` or `false-number-`, written into the test. True: `abs`, `ties-even`, `overflow`, `zero-sign`, `nan-value`, `negative-zero`. False: `abs-nan`, `max-swapped`, `less-equal`, `zero-sign`, `negate-zero`, `subtract-self`. Each runs with the solver option and without it, 60 s each. For the runs without it, a stand-in for Java takes the option out of the runner's configuration and starts Java. With the option, each must have its expected result. Without it, a timeout is allowed and the opposite result fails the test; at least one true and one false contract must be decided. In a trial, all twelve were decided with both settings, in 3 to 12 s.
*   **`tests/backend/statement-values.test.ts`** gets the number version of the cases `declare`, `assign`, `block`, `if`, `return` and `assigned_parameter`, with `0` for `0n` and so on, the values `0.1`, `-0`, NaN, Infinity and `-5e-324`, exact claims, and the same faults.
*   **`tests/backend/proof.test.ts`, `fixtures/shapes.ts`, `fixtures/together.ts`**: each number form inside each other form, by position. In these programs every match of ` interpretation (\([^\n]*?"\)|"[^"\n]*")`, for the two domains and the twelve functions, is replaced by spaces of the same length, because only positions count. The word `interpretation` goes too. This mode is in the test helper only and never proves a claim. The ten clauses in the table above also run with the real meaning, as they did in a trial. So do three functions with a `bigint` division among number forms, one each in the body, in `ensures` and in `requires`. No number shape holds such a division, so the number shapes run once. `together.ts` writes the prelude once.
*   **`tests/backend/rules.test.ts`**: `number-mapping.vpr` stays as it is.
*   **`tests/backend/runner.test.ts`** (unit 1): the exact list of options.

### Replay tests

Unit 3: `tests/replay/container.test.ts` sends NaN, `-0`, both infinities, `5e-324` and `0.1` through the real container and gets the same digits back, and a module that returns a NaN with other bits gives `7ff8000000000000`.

Unit 6: `tests/replay/replay.test.ts` shows a violation that needs `-0`, one that needs NaN, and one from the witness file after a timeout. `tests/replay/reproduce.test.ts` repeats one proved and one false number bundle, finds an edited number witness and a removed solver option, and gives `undecided` with a `toolchain` difference for a receipt with the profile `m1` and version 0.1.0.

### Corpus

M2 adds 42 cases, so the manifest had 100. It now has 157: 4 more written cases, and 53 adapted from Test262. Each new case has the category `floating-point` and the `origin` `written`. `reject-number` stays and has no category. Parameters and results are `number` unless stated. All functions are named `f` and exported, all files are `src.ts`, and `tsconfig.json` is that of `true-abs` unless stated.

**True contracts, expected `PROVED`:**

| ID | Function | Contract |
|---|---|---|
| `true-number-abs` | `return x < 0 ? -x : x` | `x !== x \|\| result >= 0`; `x !== x \|\| result === x \|\| result === -x` |
| `true-number-max` | `if (a > b) { return a; } return b;` | requires `a === a && b === b`; `result >= a && result >= b`; `result === a \|\| result === b` |
| `true-number-clamp` | `if (x < lo) { return lo; } if (x > hi) { return hi; } return x;` | requires `x === x`, `lo <= hi`; `result >= lo && result <= hi`; `!(lo <= x && x <= hi) \|\| result === x` |
| `true-number-average` | `return (a + b) / 2` | requires `a >= 0 && a <= 1_000_000`, `b >= 0 && b <= 1_000_000`; `result >= 0`; `result <= 1_000_000` |
| `true-number-shipping` | `if (weight === 0) { return 0; } let cost = weight * 2; if (distance > 100) { if (weight > 10) { cost = cost + distance * 0.5; } else { cost = cost + 20; } } return cost;` | requires `weight >= 0 && weight <= 1000`, `distance >= 0 && distance <= 10_000`; `result >= 0`; `result <= 7000` |
| `true-number-mixed` | `n: bigint`, `vip: boolean`, `rate: number`. `if (n <= 0n) { return 0; } if (vip && n / 2n > 5n) { return rate * 0.5; } return rate + 1;` | requires `rate >= 0 && rate <= 100`; `result >= 0`; `n > 0n \|\| result === 0`; `result <= 101` |
| `true-number-decimal-sum` | `return 0.1 + 0.2` | `result === 0.30000000000000004`; `result !== 0.3` |
| `true-number-nan` | `return x !== x` (returns `boolean`) | `!result \|\| !(x < 0 \|\| x >= 0)`; `result \|\| x < 0 \|\| x >= 0` |
| `true-number-nan-value` | `return 0 / 0` | `result !== result`; `!(result === 0 / 0)` |
| `true-number-zero-sign` | `return 1 / x` | requires `x === 0`; `result === 1 / 0 \|\| result === -1 / 0` |
| `true-number-negative-zero` | `return -0` | `result === 0`; `1 / result === -1 / 0` |
| `true-number-overflow` | `return x + x` | requires `x >= 1e308`; `result === 1 / 0` |
| `true-number-underflow` | `return x / 2` | requires `x === 5e-324`; `result === 0` |
| `true-number-subnormal` | `return 2.2250738585072014e-308 - 2.225073858507201e-308` | `result === 5e-324`; `result > 0` |
| `true-number-ties-even` | `return x + 1` | requires `x === 9007199254740992 \|\| x === 9007199254740994`; `x === 9007199254740994 \|\| result === 9007199254740992`; `x === 9007199254740992 \|\| result === 9007199254740996` |
| `true-number-literals` | `return 0x1F + 0o17 + 0b11 + 1_000 + .5 + 1e3 + 5.` | `result === 2054.5`; `9007199254740993 === 9007199254740992`; `0.1 === 0.1000000000000000055511151231257827021181583404541015625` |
| `true-number-infinity` | `const most = 1.7976931348623157e308; return x >= -most && x <= most;` (returns `boolean`) | `result === (x - x === 0)` |
| `true-number-square` | `return x * x` | requires `x === x`; `result >= 0` |
| `true-number-statements` | `let r = x; { let r = 5; r = r + 1; } x = 7; return r;` | requires `x === x`; `result === x` |

**False contracts, expected `VIOLATION` / `POSTCONDITION_VIOLATED`:**

| ID | Function | Contract | An input that breaks it |
|---|---|---|---|
| `false-number-abs-nan` | As `true-number-abs` | `result >= 0` | NaN |
| `false-number-max-swapped` | `if (a > b) { return b; } return a;` | requires `a === a && b === b`; `result >= b` | `0`, `1` |
| `false-number-average` | As `true-number-average` | Its `requires`; `result >= a` | `1`, `0` |
| `false-number-decimal-sum` | `return 0.1 + 0.2` | `result === 0.3` | No parameters |
| `false-number-increment` | `return x + 1` | requires `x >= 0 && x <= 1e300`; `result > x` | `1e300` |
| `false-number-zero-sign` | `return 1 / x` | requires `x === 0`; `result === 1 / 0` | `-0` |
| `false-number-self-equal` | `return x === x` (returns `boolean`) | `result` | NaN |
| `false-number-not-less` | `return !(x < y)` (returns `boolean`) | `result === (x >= y)` | `0`, NaN |
| `false-number-less-equal` | `return x <= y` (returns `boolean`) | `result === !(x > y)` | `0`, NaN |
| `false-number-overflow` | `return x * 2` | requires `x - x === 0`; `result - result === 0` | The greatest finite number |
| `false-number-underflow` | `return x / 2` | requires `x > 0`; `result > 0` | `5e-324` |
| `false-number-negate-zero` | `return 0 - x` | requires `x === 0`; `1 / result === 1 / -x` | `0` |
| `false-number-subtract-self` | `return x - x` | requires `x === x`; `result === 0` | Infinity |
| `false-number-not-equal` | `return x !== y` (returns `boolean`) | `result === (x < y \|\| x > y)` | `0`, NaN |
| `false-number-discount` | `let discount = price * percent / 100; if (discount > 50) { discount = 50; } return price - discount;` | requires `price >= 0 && price <= 1_000_000`, `percent >= 0 && percent <= 100`; `result >= 0` | `11.884899125710964`, `100` |

`false-number-discount` has the `args` `--timeout-ms 10000` and a `witnesses.json` with `4027c5117f8a600b` and `4059000000000000`. Its proof runs out of time, and replay then finds the violation.

**Unsupported or invalid:**

| ID | Function | Expected |
|---|---|---|
| `reject-number-remainder` | `return (r %= y)`, the assignment used as a value. Until `%` on `number` got its rules: `return x % y`, `UNSUPPORTED_TYPE` | `UNSUPPORTED_SYNTAX` |
| `reject-number-condition` | `return x ? 1 : 2` | `UNSUPPORTED_TYPE` |
| `reject-number-nan-name` | `return x < 0 ? Number.NaN : x`; the global `NaN` is a built-in (`viper-ts-builtins-design.md`) | `UNSUPPORTED_SYNTAX` |
| `reject-number-literal-digits` | `return x + 9007199254740993.00001` | `UNSUPPORTED_SYNTAX` |
| `reject-number-separator-infinity` | The parameter is named `Infinity`. `return 1_0e400`. `tsconfig.json` has no `target`. | `UNSUPPORTED_SYNTAX` |
| `reject-number-literal-start` | The file starts with `const MAX=1e18;`, without a comment before it. The function is `return x`. | `UNSUPPORTED_SYNTAX` |
| `reject-number-vacuous` | `return x`, requires `x !== x` and `x === 0`; `result === x` | `VACUOUS_CONTRACT` |

Each of these except the last has the contract `result === result`.

**Inconclusive:**

| ID | Function | Contract | Expected |
|---|---|---|---|
| `open-number-commutative` | `return x + y` | requires `x === x && y === y`; `result === y + x \|\| result !== result`; `args` `--timeout-ms 2000` | `INCONCLUSIVE` / `TIMEOUT` |

`open-number-commutative` and `open-short-time-limit` expect `INCONCLUSIVE` / `TIMEOUT`, and have the set `allowed` of `INCONCLUSIVE`, `NOT_PROVED` and `PROVED`: their claims are true, so a faster computer may decide them, and `VIOLATION` stays wrong. With `INCONCLUSIVE`, the reason stays `TIMEOUT`. `open-undecided-precondition` has no set. Its precondition asks for positive cubes whose sum is a cube. There are none, and the solver is not expected to prove that or to find a witness, however long it runs.

**What was tried.** Each of the 36 cases that need a proof or a precondition program was written as a Viper program with the forms above, from its TypeScript text, and run through the pinned runner with `smt.relevancy=0`, at a load average of about 110. All 19 true ones were proved, in 6 to 23 s. Fourteen false ones were rejected, in 6 to 13 s. `false-number-discount` and `open-number-commutative` ran out of 10 s. `open-number-commutative` was run again: three runs with 2 s ran out of time, and so did one with 600 s, which used 561 s of CPU time. The case allows 2 s, so a faster computer is not expected to decide it. The precondition program of `reject-number-vacuous` was proved in 5 s. In Node, no candidate breaks a true contract, and every false one is broken by an input that replay runs. That was before `verify` accepted `number`. After unit 6 switched it on, all 100 cases of the corpus ran through `verify` on 23 December 2026 at load averages between about 80 and 130, and every case gave its expected result. Two earlier runs, at a load average of 90 to 220 and before the start of the container got its own time limit, missed the violation of 1 and of 7 `bigint` cases of M1: six gave `NOT_PROVED`, one a `replay` difference in `reproduce`, and the case of the first run left no receipt. Each passed alone. No run gave a false `PROVED`.

The floating-point subjects of SPEC-DRAFT §11 are covered as follows: decimal sum by `decimal-sum`; `2^53 + 1` and ties by `ties-even` and `increment`; NaN by `nan`, `self-equal` and `not-less`; zeros by `zero-sign`, `negative-zero` and `negate-zero`; overflow, underflow, subnormals and infinities by the cases with these names; literals by `literals`; and equality of values against `===` by `nan-value`.

Test262 is covered by the cases whose IDs start with `t262-`, added to the corpus after M2. Test262 checks these operators and statements with top-level statements that throw, so each case restates assertions as a function with a contract and writes the members of `Number` that M2 refuses as `0 / 0`, `1 / 0` and literals. `corpus/test262.json` names the commit and, for each file of the folders that were looked at, its cases or why it does not apply. No file of the folders about the conditional operator on numbers applies. For the folders of `%`, `assignment`, `block`, `const`, `if`, `let`, `return` and `block-scope`, a script gave 1,030 files their reason from the path, the front matter and the code, without a reading of the file. A review then found wrong reasons. The 122 left-out files of `block-scope`, `block`, `const`, `if`, `let` and `return` that are neither negative tests nor about destructuring have since been read, as have the files that the review named. The other reasons from the script have not been checked against their files. `tests/unit/test262.test.ts` runs the contract of each case in the pinned Node.

**Qualification.** The gate `scalar.number` is open, as are `scalar.bool` and `scalar.bigint`, which M1 enabled without review records. "Capability gates and qualification" in `doc/viper-ts-design.md` says what a gate needs. All 157 cases have a review record, and in the runs that `semantics/qualification.json` records, nothing failed and all 36 rules are qualified. One replay test was skipped, one that the qualification permits to skip.

**Independent check.** SPEC-DRAFT §11 asks for it. When the cases of unit 5 are written, and before unit 6 runs them, a person or agent who wrote neither the cases nor this table checks each of the 42: the claim against ECMAScript, the expected result, and each input that breaks a contract, by running the function in Node. The commit message or pull request text that brings in unit 5 names who checked and each correction.

### Rule coverage

| Rule ID | True case | False case | Rejected neighbor | Reason |
|---|---|---|---|---|
| `literal-number` | `true-number-literals` | `false-number-decimal-sum` | `return 9007199254740993.00001;` | `UNSUPPORTED_SYNTAX` |
| `conditional-number` | `true-number-abs` | `false-number-abs-nan` | `return x ? x : y;` | `UNSUPPORTED_TYPE` |
| `negate-number` | `true-number-negative-zero` | `false-number-negate-zero` | `return +x;` | `UNSUPPORTED_SYNTAX` |
| `add-number` | `true-number-decimal-sum` | `false-number-increment` | `return x + 1n;` | `UNSUPPORTED_TYPE` |
| `subtract-number` | `true-number-subnormal` | `false-number-subtract-self` | `x -= y; return x;` | `UNSUPPORTED_SYNTAX` |
| `multiply-number` | `true-number-square` | `false-number-overflow` | `return x ** y;` | `UNSUPPORTED_SYNTAX` |
| `divide-number` | `true-number-zero-sign` | `false-number-underflow` | `return x % y;` | `UNSUPPORTED_TYPE` |
| `less-number` | `true-number-nan` | `false-number-not-less` | `return x < 5n;` | `UNSUPPORTED_TYPE` |
| `less-equal-number` | `true-number-clamp` | `false-number-less-equal` | `return x <= 5n;` | `UNSUPPORTED_TYPE` |
| `greater-number` | `true-number-max` | `false-number-max-swapped` | `return x > 5n;` | `UNSUPPORTED_TYPE` |
| `greater-equal-number` | `true-number-infinity` | `false-number-not-less` | `return x >= 5n;` | `UNSUPPORTED_TYPE` |
| `equal-number` | `true-number-nan-value` | `false-number-self-equal` | `return x == y;` | `UNSUPPORTED_SYNTAX` |
| `not-equal-number` | `true-number-nan` | `false-number-not-equal` | `return x != y;` | `UNSUPPORTED_SYNTAX` |

## Order of work

All units go to the branch `m2/number`. It goes to `main` only after unit 6. Unit 1 comes first and alone. Units 2 to 5 then run in parallel, each in its own worktree from the result of unit 1. Units 2 to 5 change no file in common: the file tables name the unit of each file. Unit 6 comes last.

| Unit | Content | Done when |
|---|---|---|
| 1. Types, rules and frontend | First the hashes in `m1-programs.json`. Then the files of unit 1. Where the wider types stop the build in a file of a later unit, unit 1 adds only a type from `values.ts` or a branch that throws `number is not built yet`. | `npm run build` and `npm run test:unit` pass, `runner.test.ts` passes, and `m1-programs.test.ts` passes. `verify` still refuses a number parameter with `UNSUPPORTED_TYPE`, a number literal in a function with `UNSUPPORTED_SYNTAX`, and one in a clause with `INVALID_CONTRACT`. |
| 2. Viper output | `emit.ts`, `emit.test.ts`, `examples.ts`, the backend tests except `runner.test.ts` | Build and unit tests pass. `npm run test:backend` passes. |
| 3. Values | `evaluate.ts`, `witness.ts`, `model.ts`, `harness.mjs`, `container.ts` and their tests | Build and unit tests pass. `container.test.ts` passes with Podman and with Docker. |
| 4. Receipt and profile | `analysis.ts`, `receipt.ts`, `decision.ts`, `toolchain.ts`, `command-output.schema.json` and their tests | Build and unit tests pass. |
| 5. Corpus | Manifest, cases, schema, harness, CI times | The tests of the harness and the manifest check pass, and the independent check under "Corpus" is recorded. The cases run in unit 6. |
| 6. Together | Merges 2 to 5. Removes the field `types` from `subset.ts`, `contracts.ts` and the three test files that pass it, so `number` is accepted. The tests of unit 6, the version, the document changes. | Build, unit, backend, replay and corpus tests all pass. The search `git grep "not built yet" src` finds nothing. |

Between units 1 and 6, `test:backend` fails in worktrees without unit 2, and `test:corpus` fails everywhere, because `rules.json` names cases and forms that come later. Only the checks in the table count for a unit.

**M2 is finished when** all tests above pass, no false or refused case returned `PROVED`, the independent check of the 42 corpus cases is recorded, `m1-programs.test.ts` still has its first precondition hashes (the program and obligation hashes were renewed for the typed temporaries of R-SEM-04), and every changed sentence above is in the documents.

## Known limits

These are in the new text of `doc/support.md`:

*   Contracts that relate results of several operations on variables often run out of time.
*   One slow clause hides the others.
*   More than about 15 `if` statements in a row that each calculate with a number can run out of time.
*   A literal with more than 20 significant digits, a very large literal with `_` under an old target, and a long literal at the start of a file can be refused.
*   `%`, `Math`, `Number` members and mixed operands are refused.

## Risks

| Risk | What is done |
|---|---|
| A rule has a meaning other than JavaScript's | Two test files compare each rule with Node, for constants and for parameters. Each named fault must be found. |
| Z3's floating-point code has a defect | It is listed under `trusted-tools`. The pinned version runs all comparisons with Node. |
| `smt.relevancy=0` gives a wrong result | None in 470 runs. The option changes only how Z3 searches. All backend and corpus tests use it, and `number-values.test.ts` compares twelve contracts with and without it. |
| An error has a position that matches no obligation | The result is `RESULT_INCONSISTENT`, never `PROVED`. The position tests cover each pair of forms. |
| Corpus proofs run out of time in CI | True cases have a limit of 600 s, and the slowest took 23 s on a busy computer. The CI job has 180 minutes. Without `number` it took 16 minutes on GitHub; its time with `number` has not been measured. |
| The compiler crashes on a form that the checks miss | The run ends with `COMPILER_FAILED`. No proof is affected. |
| Another NaN reaches a file | The harness writes one NaN, and every schema refuses the others. |

**Not established:** limits above 60 s for the nine undecided contracts (only `open-number-commutative`, a form of the first one, was tried with 600 s), times on a quiet computer, counterexample texts other than those listed, and other TypeScript versions.

## What would stop M2

Work stops and returns to the author when one of these is observed:

*   A true claim about a rule is rejected, or a false one is proved, by the pinned tools, and the cause is not a fault in the test.
*   Silicon gives a number form a position that depends on more than the form and its operands' own text.
*   A number contract gives different decided results with and without `smt.relevancy=0`.
*   The program or the obligations of an M1 function change.
*   Node's result for an accepted literal differs from the value in the program.
