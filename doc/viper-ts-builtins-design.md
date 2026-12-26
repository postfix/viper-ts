# Exact built-ins of `number`

R-SEM-01: "Decimal/Math operations, conversions, `Object.is` and Number predicates are separate rules; reject until qualified." This design says which of them get rules and how. Each has an exact meaning in ECMAScript. It changes the [M5 rest design](viper-ts-m5-rest-design.md) ("`Math`", "A changed `Math`") and builds nothing of the spec's deferred capabilities. No code yet.

## Accepted

Each form is a direct access or call, as for `Math.<name>`, in bodies, clauses and invariants.

| Form | Meaning (ECMA-262) | Viper |
|---|---|---|
| `NaN`, `Infinity` | the global value properties | the number literal with the bits `0x7FF8000000000000`, `0x7FF0000000000000` |
| `Number.MAX_SAFE_INTEGER` | 2^53 - 1 | the literal with the bits `0x433FFFFFFFFFFFFF` |
| `Number.isNaN(x)` | `x` is a Number that is NaN | `!js_num_eq(x, x)` |
| `Number.isFinite(x)` | `x` is a Number that is not NaN or an infinity | `fp.isNaN` and `fp.isInfinite` both false |
| `Number.isInteger(x)` | finite, and its value is an integer | `isFinite(x)` and `fp.eq(fp.roundToIntegral RTN x, x)` |
| `Number.isSafeInteger(x)` | an integer with magnitude at most 2^53 - 1 | `isInteger(x)` and `fp.leq(fp.abs x, MAX_SAFE_INTEGER)` |
| `Object.is(a, b)` | SameValue | on two numbers: both NaN, or `fp.eq(a, b)` and `fp.isNegative(a) == fp.isNegative(b)`; on two bigints, booleans, strings or records: the rule of `===` |
| `Math.imul(a, b)` | ToUint32 of both, the product modulo 2^32, as a signed 32-bit integer | `js_of_int32(bvmul(js_to_int32(a), js_to_int32(b)))` |
| `Math.fround(x)` | NaN, zeros and infinities stay; else the nearest binary32 value, ties to even, as a Number | `to_fp 11 53 RNE (to_fp 8 24 RNE x)` |

`Object.is` is written with `fp.isNaN`, `fp.eq` and `fp.isNegative` and not with the term equality of the solver: R-SEM-01 forbids to take that equality for one of JavaScript. `js_int32` and `js_to_int32` are those of the bit operators (`semantics/bits.vpr`, branch of the operators), so `imul` is built after them.

## Arguments

*   The predicates take a `number`, or a tagged value whose type has `number`. ECMAScript does not convert here: for a value that is no number the predicate is `false`. So on a tagged value the meaning is "the tag is number, and the payload passes"; no narrowing and no obligation is made.
*   `Object.is` takes two operands that `===` accepts, with the same base type. Operands of different base types are refused, as for `===`, although the answer would be `false`. On a tagged operand with the base `number` it compares the tags as `===` does and the payloads by SameValue.
*   `imul` takes two `number` arguments, `fround` one. TypeScript reports other types.
*   Another number of arguments, `...`, `?.`, `Number["isNaN"]`, a predicate as a value (`const p = Number.isNaN`) are refused (`UNSUPPORTED_SYNTAX`; in a clause `INVALID_CONTRACT`), as for `Math`.

Not included: the global `isNaN` and `isFinite`, which convert their argument; `Number(x)`, `parseInt`, `parseFloat`, `Number.EPSILON`, `MAX_VALUE`, `MIN_VALUE`, `MIN_SAFE_INTEGER` and the other members. Each can follow the same pattern.

## Shadowed and replaced globals

The compiler's symbol decides, never the text.

*   **`NaN`, `Infinity`.** The name is accepted when every declaration of its symbol at that place is in the library files of the pinned compiler. A parameter, local, import, module constant or `declare global` of that name is not the global one. The global properties are not writable and not configurable, so no code can replace them: no search of the project and no assumption.
*   **`Number`, `Object`.** The name is judged in the same way, and so is the member: each declaration of `isNaN`, `is` and so on is in the library files, so an augmentation of `NumberConstructor` or `ObjectConstructor` is refused. The global bindings `Number` and `Object` are writable, and `Object.is` is, so the name can mean another object at run time. The search of "A changed `Math`" runs for each of these names that the target uses, itself or through callees, with one difference: besides `Name.<member>`, a direct call of the global as a conversion (`Number(x)`, `Object(x)`) and `new` of it are uses that change nothing. Any other use of the name as a value refuses the target (`Number may be changed at <file>:<line>`), as do the uses of the global object that refuse `Math`.
*   `Number.MAX_SAFE_INTEGER` cannot be replaced as a property, but `Number` can, so it needs the search too.
*   The receipt gets the assumption `intrinsic.number` or `intrinsic.object`, with the text of `intrinsic.math` for that name. `imul` and `fround` are members of `Math` and use `intrinsic.math`.

`x instanceof Object` and other uses of `Object` as a value anywhere in the project therefore refuse a target that uses `Object.is`. That is the price of the search; such a target can write the comparison out.

## Clauses, witnesses, replay

Clauses take the same forms; the checker of clauses and the evaluator of a witness compute them with the built-ins of Node, which the user's code cannot reach. Replay runs the compiled file, so nothing changes there. A witness search adds the values it already tries for `number`, which hold NaN, both zeros, both infinities and 2^53.

## Capability and rules

A new capability `scalar.builtins`, closed until qualified, so that `scalar.math` keeps its qualification. Rules: `global-nan`, `global-infinity`, `number-max-safe-integer`, `number-is-nan`, `number-is-finite`, `number-is-integer`, `number-is-safe-integer`, `object-is-number`, `object-is-tagged`, `math-imul-number`, `math-fround-number`, and for `Object.is` on other types the rule of `===`. Profile `m5`. New file `semantics/builtins.vpr`; a program has it only when it uses one of these.

## Tests

*   Value tests against Node for each rule, with NaN, both zeros, both infinities, subnormals, 2^31, 2^32, 2^53 - 1, 2^53, 3.4028235677973366e38 (`fround` overflow) and ties of `fround`.
*   One wrong translation for each rule that a value test rejects: `Object.is` as `fp.eq`; `isInteger` without `isFinite`; `fround` with another rounding.
*   Unit tests: each shadowed name; each replaced form (`globalThis.Number = …`, `Object.is = …`, `Object.defineProperty(Number, …)`, `(Number as any).isNaN = …`, `declare global`); tagged arguments; the gate closed.
*   Probe before the build: that Silicon takes the two `to_fp` interpretations with `(_ FloatingPoint 8 24)`, and that `bvmul` over `js_int32` is solved within the limit.

## Order

1.  `NaN`, `Infinity`, `Number.MAX_SAFE_INTEGER` and the four predicates.
2.  `Object.is`.
3.  `Math.fround`; `Math.imul` after the bit operators are on the same branch.
