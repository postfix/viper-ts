# Gobra audit

This audit lists the parts of [Gobra](https://github.com/viperproject/gobra) that Viper-TS reuses or rejects. All Gobra paths refer to commit `baa53cceb32035d0edf36bad9f132a92a16d8d06` and are relative to `src/main/scala/viper/gobra/`.

**License.** The Gobra files listed here carry the Mozilla Public License 2.0 (MPL-2.0) header. Gobra's `LICENSE` names exceptions for other folders only. Adapted files in Viper-TS stay under MPL-2.0, keep the notice and are listed in [NOTICE](../NOTICE). The license text is in [runner/LICENSE](../runner/LICENSE).

**Method.** The entries come from reading the Gobra source at that commit. Gobra's code and tests were not run. For the files over 250 lines that are not adapted (float, string, slice and struct encodings), only the parts that the reason names were read.

## Reused

### Silicon call

| | |
|---|---|
| Gobra file | `backend/Silicon.scala` |
| Viper-TS file | `runner/src/main/scala/viperts/runner/SiliconRun.scala` |
| License | MPL-2.0 |

**Kept:** the order of calls on Silicon's frontend: create it with a `Reporter`, `initialize` with command-line options, `verify` the program, `stop`.

**Changed or rejected:**

*   Gobra passes an already built program. The runner reads a `.vpr` file with Silver's `ViperAstProvider`, with plugins off, and reports parse, type and consistency errors as `input_error`.
*   Gobra uses `SiliconFrontendAPI`. The runner builds the same combination, `SiliconFrontend` with `ViperFrontendAPI`, with a logger that writes nothing.
*   Gobra turns a missing Z3 Java library into a failure with an empty error list. The runner turns an exception from Silicon into an error entry, and an empty list gives `internal_error`.
*   Gobra calls `stop` only when `verify` returns. The runner also calls it after an exception, once `initialize` has succeeded.
*   The runner collects the names of checked methods and functions from Silver's entity messages.
*   Gobra's overall success and failure messages, `Future`, `EitherT` and its execution context are left out.

**Tests:**

*   `runner/src/test/scala/viperts/runner/ResultJsonTest.scala` covers the outcome rules and the JSON form of errors. It does not call `SiliconRun`.
*   `tests/backend/runner.test.ts` covers the built JAR with the real Silicon and Z3: success, failed proof, counterexample, input errors, missing Z3, memory limit and time limits.

### `bigint` division and remainder

| | |
|---|---|
| Gobra file | `translator/encodings/IntEncoding.scala`, functions `goIntDiv` and `goIntMod` |
| Viper-TS files | `semantics/bigint.vpr`, `tests/backend/fixtures/bigint-division.vpr` |
| License | MPL-2.0 |

**Kept:** both function bodies and the precondition `r != 0`:

```viper
(0 <= l) ? l \ r : -((-l) \ r)
(0 <= l || l % r == 0) ? l % r : l % r - ((0 <= r) ? r : -r)
```

**Changed:** the functions are written as Viper text, not built as syntax trees, and are named `js_bigint_div` and `js_bigint_mod`. The `decreases` clauses are left out, because Viper-TS runs Silicon without plugins.

**Rejected from the same file:** the rest of `IntEncoding`. Its bitwise operators are functions without a body, so they state nothing about the result. Shifts, default values and the encoding of shared integers are not used.

**Tests:**

*   `tests/backend/fixtures/bigint-division.vpr` claims the results for `-7 / 2`, `7 / -2`, `-7 % 2` and `7 % -2`, and has one false claim. These are the two sign combinations with different signs.
*   `tests/backend/rules.test.ts` (design, M0; not written when this audit was made) runs that file and compares all four sign combinations and exact division with Node.
*   The rules are not enabled until those tests pass.

## Rejected

No code from these parts is in Viper-TS, so no Viper-TS test covers them. All files are under MPL-2.0.

| Gobra file | What it does | Why it is rejected |
|---|---|---|
| `backend/BackendVerifier.scala` | Turns a Silicon result into a Gobra result | It keeps only errors of type `VerificationError`. Other errors are checked by an assertion that a build can remove. The runner keeps every error and classifies it (`ResultJson.scala`, tested by `ResultJsonTest.scala`). The splitting of one program into several is not used either. |
| `reporting/BackTranslator.scala`, `reporting/DefaultErrorBackTranslator.scala`, `reporting/BacktranslatingReporter.scala` | Map Silicon errors back to Go source (error dispatch) | They depend on source information that Gobra's encoders attach to the program it builds. Viper-TS writes a `.vpr` text file and matches the position and error ID of each error to an obligation (M1, `src/silver/obligations.ts`). |
| `translator/encodings/FloatEncoding.scala` | Go floating-point types | A float is a Viper `Int`, and the arithmetic functions have no body, so little about a result can be proved. In the design, `number` becomes a 64-bit floating-point value in Z3 (M2). |
| `translator/encodings/StringEncoding.scala` | Go strings | A string is an `Int` identifier, and its length counts Go bytes. A JavaScript string is a sequence of UTF-16 code units. |
| `translator/encodings/slices/SliceEncoding.scala` | Go slices | Slices have a length and a capacity, which JavaScript arrays do not have. |
| `translator/encodings/structs/` | Go structs, as values or shared locations | A JavaScript object is always a reference. The design uses a Viper reference with one field for each property (M3). |
| The other parts of the Gobra frontend and translator | Go to Viper | The design neither forks Gobra nor translates TypeScript to Go. |

## Not decided

**Shared-array locations** (`translator/encodings/arrays/SharedArrayComponentImpl.scala`, `translator/library/arrays/ArraysImpl.scala`, MPL-2.0). `ArraysImpl` generates a Viper domain with a location function for an array and an index, with an axiom that makes it injective. The README names it as a candidate for mutable arrays (M6). Nothing is adapted, and no Viper-TS test covers it. M6 needs its own design.
