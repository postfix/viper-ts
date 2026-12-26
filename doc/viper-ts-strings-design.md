# Viper-TS: strings and tagged values

**Status:** approved with changes, 25 December 2026; the changes are in. The design is in the code; `scalar.string` and `scalar.tagged` are closed in this version.
**Base:** commit 661438c, which has one operand representation per rule ID. This document states only what is added or changed. It builds the open part of R-SEM-03: "`===` on strings and on tagged values".

"The spec" is `doc/SPEC-DRAFT.md`. A **tagged value** is a value whose kind is known only at run time: here a value of one base type, `null` or `undefined`. A **literal union** is a type such as `"on" | "off"`.

## What the spec requires

| Spec text | What it means here | In this design |
|---|---|---|
| §2: `scalar.string`, `scalar.tagged`, M5, "UTF-16 sequence subset; constrained tagged alternatives including null/undefined where explicitly modeled" | two capabilities with gates | steps 1 to 10 |
| §2: "M5–M6 may be deferred from v1 with an explicit support matrix" | v1 can be released without them, if the matrix says so | `doc/support.md` states what is built and what is not |
| §5: "An unsupported rule must reject before emitting a proof" | every form not listed here is refused | "Refused forms" |
| §5: "Track separate capability IDs for token, operand representation, typing and effect combinations" | see "Capability IDs" | every rule ID has one representation |
| §5.1 string: "Sequence of integers constrained to `0..65535`, or a qualified equivalent" | Z3's sequences of 16-bit vectors: the same range, by the type | "Strings" |
| §5.1 string: "`.length` returns JS `number` derived from length with bounds for the admitted domain" | required meaning of `.length` in M5 | step 7 |
| §5.1 string: "equality compares code units" | `===`, `!==`: no normalization, lone surrogates differ | steps 1 to 3 |
| §5.1 string: "Concatenation preserves order and surrogates" | required meaning of `+` on two strings in M5 | step 8 |
| §5.1 string: "`charAt`/indexing and conversions are deferred" | later | refused |
| §5.1 null: "Explicit discriminant and payload/representation relation, preserving distinct values" | a tag variable and a payload variable; `null`, `undefined` and every value differ | "Tagged values" |
| §5.1 null: "No conflation with Viper `null` or an arbitrary uninitialized local" | JavaScript `null` is a tag number, never Viper `null` | "Tagged values" |
| §5.1 null: "Exhaustive cases and valid tags proved; unmodeled variants rejected" | the tag is in the declared set, narrowing is proved, other unions are refused | "Obligations", "Refused forms" |
| R-SEM-03: "`===` dispatches to representation-specific strict equality (... string equality and appropriate tag handling)" | the open part | "Equality" |
| R-SEM-03: "`==` is rejected", "`+` cannot default to arithmetic if it may concatenate" | stays | rules select by operand types |
| R-SEM-03: "External type annotations are conditional domain assumptions" | a parameter's union is an assumption in the receipt | "Assumptions" |
| R-SEM-05: "Void/undefined returns require qualified representation" | `T \| undefined` as a result is qualified here; `void` is not | `return;` and `: void` stay refused |
| §6.1: record fields hold "primitive values initially" | a string is primitive | string fields are accepted |
| §8.1: "code-unit arrays or lossless string encoding, explicit null/undefined tags" | the file format | "Values in files" |
| §11: "Lone surrogates, surrogate pairs length 2, concatenation, null vs undefined, invalid tag, legitimate narrowing, malformed UTF-16 serialization" | corpus and tests | "Tests"; length and concatenation cases come with steps 7 and 8 |
| §12: "Unsupported until full corresponding rule matrix, source-case tests and independent review pass" | a gate opens only after all of it | step 10 |

The spec does not name discriminated unions of object types, unions of two base types, or unions with a record type. It does not name literal types; a literal union is accepted here because it is the constrained form of a tag that TypeScript code uses most.

`===` alone does not complete `scalar.string`: `.length` and concatenation have a required meaning in M5. Steps 7 and 8 build them.

## Accepted forms

| Where | Accepted |
|---|---|
| Types of parameters, results, locals | `string`; a string literal type; a literal union; `T \| null`, `T \| undefined`, `T \| null \| undefined` with `T` one of `bigint`, `boolean`, `number`, `string` or a literal union; aliases and imports of these, and unions of aliases that together give such a type |
| Record fields | `string`, a string literal type, a literal union |
| Expressions, in bodies and clauses | string literals in quotes, `null`, `undefined` (only the global one), `===`, `!==`, `c ? a : b`, and `old` of a string field |
| Statements | declaration, assignment, `return`, call argument, object literal field, field write |

A base value, `null` or `undefined` can stand wherever a tagged type that holds it is expected. A tagged value can stand where its base type is expected (an operand of `+`, `<`, `!`, a condition, an argument, a field); the program then proves that it holds a value ("Narrowing"). TypeScript's narrowing is not trusted.

A variable without a written type whose value is only `null` or `undefined` is refused (TypeScript lets its type change).

## Refused forms

In a clause each gives `INVALID_CONTRACT`.

| Form | Reason code | Message |
|---|---|---|
| `a + b` with a string (until step 8, and always with a non-string) | `UNSUPPORTED_TYPE` | `add does not accept string and string` (existing form, with the real types) |
| `<`, `<=`, `>`, `>=` with a string | `UNSUPPORTED_TYPE` | `less does not accept string and string` |
| `s.length` (until step 7) | `UNSUPPORTED_SYNTAX` | `the length of a string is not supported` |
| Another property of a string | `UNSUPPORTED_TYPE` | `a string has no fields` (existing) |
| A method call, `s.charAt(0)` | `UNSUPPORTED_SYNTAX` | `only a call name(...) of a function is supported` (existing) |
| A template, `s[0]`, `typeof x` | `UNSUPPORTED_SYNTAX` | `<SyntaxKind> is not supported` (existing) |
| `??`, `==`, `!=` | `UNSUPPORTED_SYNTAX` | `this operator is not supported` (existing) |
| A string, `null` or `undefined` as a condition | `UNSUPPORTED_TYPE` | `expected boolean, not string` (existing form) |
| A union of two base types; `null` or `undefined` alone as a type; number, bigint or boolean literal types; template literal types | `UNSUPPORTED_TYPE` | `a union type holds one of bigint, boolean, number, string or string literals, and null or undefined` |
| A union with a record type, such as `Cell \| null` | `UNSUPPORTED_TYPE` | `a record type cannot be in a union` |
| One field name that can be `null` or `undefined` in one record type and not, or otherwise, in another | `UNSUPPORTED_TYPE` | the existing conflict message |
| One field name with two different string types in two record types | `UNSUPPORTED_TYPE` | the existing conflict message |
| `x?: T`, `return;`, `: void`, `?.` | unchanged | unchanged |
| A string literal over 1,000 code units; a literal union over 100 members | `UNSUPPORTED_SYNTAX` | states the limit |

A field with a nullable type is primitive too ("Fields that can be `null` or `undefined`"). Numeric and boolean literal types, unions of two base types (they need `typeof`), discriminated unions of object types and records in unions stay refused; the spec asks for none of them by name.

## Strings

**Representation.** A string is a value of the solver's own sequence theory over 16-bit vectors, reached through interpreted domains as `number.vpr` reaches Float64. They stand in `semantics/string.vpr`, which a program has only if it has a string:

```
domain JSUnit interpretation (SMTLIB: "(_ BitVec 16)") {
  function js_unit(i: Int): JSUnit interpretation "(_ int2bv 16)"
}
domain JSString interpretation (SMTLIB: "(Seq (_ BitVec 16))") {
  function js_str_one(u: JSUnit): JSString interpretation "seq.unit"
  function js_str_cat(a: JSString, b: JSString): JSString interpretation "seq.++"
  function js_str_len(a: JSString): Int interpretation "seq.len"
  function js_str_empty(): JSString interpretation "(as seq.empty (Seq (_ BitVec 16)))"
}
```

A literal is a balanced tree of `js_str_cat` over `js_str_one(js_unit(c))`, the empty string `js_str_empty()`. `===` is Viper's `==` on `JSString`, `!==` its negation. The values of the sort are exactly the sequences of UTF-16 code units, lone surrogates and pairs included, so no range is stated and none is assumed. The solver options are those of every run.

Rejected: Viper's `Seq[Int]`. With `smt.relevancy=0` it gave no answer on true claims about literals of 2 and 5 units (probes of 25 December 2026).

**Literal values.** The value is decoded from the source text by the ECMAScript escape grammar, in the body and in clauses, and compared with the compiler's `text`, as number literals are. A difference is refused. So no transport through the compiler process can turn two lone surrogates into one value. (A trial: the TypeScript 7.1.2 client kept `\uD800` and `\uDC00`, and its JavaScript kept the escapes.)

## Tagged values

**Static type.** The type of an expression is a base type (`bigint`, `boolean`, `number`, `string`), a nullable base (`bigint?` and so on), or `nullish` (the expressions `null` and `undefined`). The **declared domain** of a parameter, result, variable or field says whether `null` and `undefined` are allowed, and which strings a literal union allows. A literal union alone has the static type `string`: it is not a tagged value.

**Representation.** A variable `x` of a nullable type is two Viper variables: a tag `Int` (0 value, 1 `null`, 2 `undefined`) and a payload of the base type. The payload of `null` and `undefined` is arbitrary and is read only under `tag == 0`. No domain, axiom or datatype is used. The typed form (`ir.ts`) keeps one node; `emit.ts` writes the two parts.

**Equality.**

| Operands | Viper |
|---|---|
| two strings | `a == b` |
| nullable `a`, nullable `b` of one base | `(at == bt && (at != 0 \|\| eq(av, bv)))` |
| nullable `a`, base `b` | `(at == 0 && eq(av, b))` |
| `a`, literal `null` or `undefined` | `at == 1`, `at == 2`; for a base-typed `a` in a clause: refused |
| `null` with `null`, `undefined` with `undefined`, one with the other | `true`, `true`, `false` |
| different bases | refused |

`eq` is the equality of the base: `==` for `bigint`, `boolean`, `string`; `js_num_eq` for `number`, so `NaN !== NaN` and `0 === -0` also inside a tagged value. `!==` is the negation.

The program writes the comparison of two tagged values as `(at == bt ? (at != 0 ? true : eq(av, bv)) : false)`, and `!==` with the results exchanged: Silicon reports a failed part of a conjunction, which is no obligation. A clause in which a `/` or `%` on bigints, or a use of a tagged value as its base type, stands inside such a comparison or a conditional of tagged values is refused (`INVALID_CONTRACT`), because its check would stand under the tag, where the program cannot state it.

**Narrowing.** Where a base type is needed, the typed form has a node `narrow`. It is a Viper function with a body and one precondition, one for each base type, for example `function js_narrow_int(t: Int, v: Int): Int requires t == 0 { v }`. Silicon checks the precondition at each use, in bodies and in clauses, also behind `&&`, `||` and `?:`, the same way as a `bigint` division. `temporaries.ts` treats `narrow` as an operation that must be skipped where JavaScript does not read it. The four functions stand in `semantics/tagged.vpr`, and a program has those that it uses. The obligation `narrowing` has a `clauseId` exactly in a clause; one rejected in clauses only ends with `CONTRACT_NOT_WELL_DEFINED`, as a division does.

**Records in unions (not built).** If they are added: `p: Cell | null` is a tag and a `Ref`. The permission is `ptag == 0 ==> acc(p.f)`, the alias condition of two roots is `ptag == 0 && qtag == 0 && p == q`, and Viper `null` never stands for JavaScript `null`.

## Assumptions and obligations

The declared domain of an input is an assumption. It is a `requires` line: `xt == 0 || xt == 2` for `T | undefined`; `s == L1 || s == L2`, with the literals as sort values, for a literal union, under the tag for a nullable one; the same for a field, after its permission. The receipt lists it in `inputDomain` with origin `type-annotation`. The precondition program has the same lines.

Two record types that declare one field name must declare the same domain. Otherwise two aliased roots would assume two different sets, and that alias case would be proved from a contradiction.

The domain must also be proved where it is relied on:

| Place | New obligation kind |
|---|---|
| use of a tagged value as its base | `narrowing` |
| the result, and each written field with a domain, at the end | `declared_type` (an `ensures` line; a caller assumes it from the header of the callee) |
| an argument of a call | `call_requires` (existing), for the domain of the callee's parameter |
| a variable or field with a domain that a loop assigns | `declared_type_entry`, `declared_type_kept` (automatic invariant) |

## Why no false `PROVED` can come from it

1. Strings: the sort has one value for each sequence of code units, and no other.
2. Literals come from the source bytes and must agree with the compiler.
3. Tags: equality and narrowing never read a payload unless the tag is 0.
4. A type assertion or TypeScript's narrowing is never an assumption. Only the declared types of inputs are, and the receipt lists them.
5. No new `assume`, `inhale` or axiom. The new domains are interpreted: their functions are the solver's own, as for Float64.
6. Gates: the needed capabilities come from the rules and from the types of parameters, result, locals, temporaries and modeled fields. Today `analysis.ts` passes only parameters and result, so a record field could reach a rule of a closed capability.
7. Z3's sequence theory and Silicon's passing of the interpretations to it are part of the trusted backend. Where the solver gives no answer the result is `NOT_PROVED` or a timeout. False claims on strings are backend tests.

The other direction, a false `VIOLATION`: an input outside a declared domain must never count. `checkInput` refuses it, and witness search, Silicon's suggestions and replay all pass `checkInput`.

## Capability IDs

A gate exists per capability, and a rule ID per token and operand representation (`semantics/rules.json`, field `representation`; the bare ID is that of `bigint`). Statements, fields and calls have an ID per representation too, so the new types need theirs.

**New gates:** `scalar.string`, `scalar.tagged`. **New representations:** `string`, `tagged`.

| Capability | Rules |
|---|---|
| `scalar.string` | `literal-string`, `equal-string`, `not-equal-string`, `conditional-string`, `declare-string`, `assign-string`, `return-string`, `call-string`, `read-field-string`, `write-field-string`; step 7 `length-string`; step 8 `add-string`, `add-assign-string` |
| `scalar.tagged` | `literal-null`, `literal-undefined`, `equal-tagged`, `not-equal-tagged`, `conditional-tagged`, `declare-tagged`, `assign-tagged`, `return-tagged`, `call-tagged`, `wrap-tagged` (a value used as a tagged value), `narrow`; step 9 `read-field-tagged`, `write-field-tagged` |

Each type also has `argument-*` and `initial-field-*` rules. The rules of a call and of an argument need `call.closed`, those of a field need `heap.record`; a function with a value of a new type needs its gate through the type.

The digest of a rule of `scalar.string` covers `semantics/string.vpr`, as that of a number rule covers `number.vpr`. A string field needs `heap.record` and `scalar.string`. A nullable string needs both new gates. `rules.schema.json` gets the new type names, also the nullable ones that `read-field-tagged` has as results; `qualification.schema.json` gets eight capabilities instead of six. Both gates stay closed until step 10, so everything new is refused for users until then.

## Values in files

| Value | Form |
|---|---|
| string | `{"type": "string", "value": "<4 lowercase hex digits for each code unit>"}`, `""` for the empty string |
| `null` | `{"type": "null"}` |
| `undefined` | `{"type": "undefined"}` |

Hex keeps every code unit: no escape, no UTF-8 encoding, no normalization, no character that controls a terminal. A length that is not a multiple of 4 or another character is refused.

- **Schemas:** `witnesses`, `receipt`, `replay`, `corpus`: the three forms. `receipt`: `inputDomain` entries get `nullable` (`null`, `undefined`) and `literals`; the new obligation kinds; profile `m5` for a target that uses a new type. Other targets keep their profile and receipt. `schemaVersion` stays.
- **Contracts:** the format is unchanged; clauses may use the new expressions.
- **Sizes:** a string value has at most 10,000 code units. The limit of 128 KiB for one input stays. A comparison of two strings costs evaluation work by their length.
- **`evaluate.ts`:** `undefined` already means "no value". JavaScript `undefined` and `null` get their own marker objects, and no code may take them for a record (`typeof null` is `"object"`).
- **Harness and trace:** decode and encode strings unit by unit, with built-ins saved before the call of the target.
- **Witness candidates:** the literals of clauses, bodies and callees, `""`, `"a"`, `"\uD800"`, the members of a literal union; `null` and `undefined` where the domain allows them; different strings first for two parameters.
- **Silicon counterexamples:** a sequence value is not decoded; such a model gives no input. Candidates remain.
- **Corpus harness:** `tests/corpus/harness.ts` encodes the new values.

## `.length` and concatenation (steps 7 and 8)

- `.length` is the binary64 value of the integer length, of any string expression. The typed form has a node `length`; a record field named `length` stays a field. The conversion is `js_num_u(b: JSBits64): JSNumber interpretation "(_ to_fp_unsigned 11 53) RNE"`, used as `js_num_u(js_bits64(js_str_len(s)))`. It stands in its own file, `semantics/length.vpr`, so that no number rule changes. Needs `scalar.number`.
- No string has more than 2^53 - 1 code units (ECMA-262). A program of a function that reads `.length` states `js_str_len(x) <= 9007199254740991` for each string input, and the receipt says so. The header that stands for a callee does not state it, so no caller has to prove it.
- `a + b` on two strings is `js_str_cat(a, b)`. JavaScript throws `RangeError` over its engine's maximum length; that is a resource failure (§1.1) and is recorded as an assumption. `+=` on a string is the same concatenation, with its own rule ID as every update has. JavaScript converts `null` and `undefined` to text there (`undefined + "b"` is `"undefinedb"`), and the subset has no implicit coercion (`SPEC-DRAFT.md`). So a side of `+` or `+=` whose type allows `null` or `undefined` has the narrowing obligation that it is a string there, as R-SEM-03 asks ("proved runtime operand representation"): a precondition or a guard that shows it lets the proof succeed. When the obligation is rejected, the target is `NOT_PROVED` and its message says that the operand may be `null` or `undefined` and that the conversion to text is not modeled; replay runs the JavaScript, and only a broken contract is a `VIOLATION`. The evaluation of clauses and traces builds no string of more than 65,536 code units; a longer one has no value, as a bigint over its limit has none.

**What stops the solver.** One claim in each probe, Silicon with the options of a run:

| Probe | Result |
|---|---|
| Sequence theory alone, length facts on `Int`: a non-empty string has a positive length, length 0 means empty, an appended string is longer | all proved, about 2 s; the false claim rejected |
| Conversion alone, on an `Int` from 0 to 2^53 - 1, as `int2bv` and `to_fp_unsigned`: three lengths, never negative, positive above 0 | proved in 2 s, 4 s and 9 s; a false claim rejected in 7 s |
| The same, strictly monotone | timeout after 40 s |
| Conversion through `to_real` | cannot be stated: Silicon has no snapshot wrapper for a domain interpreted as `Real`, and the run ends with an internal error |

So the sequence theory is not the obstacle. The conversion is: a claim that needs that it keeps the order does not end.

**Comparisons stay on `Int`.** `===`, `!==`, `<`, `<=`, `>` and `>=` of two lengths, or of a length and a finite integral number constant, are written on `js_str_len` without the conversion. This is an equivalence and needs no axiom:

- A JavaScript length is at most 2^53 - 1, and inputs require it.
- Every integer from 0 to 2^53 is exactly one binary64 value. So the conversion is injective and strictly increasing there, and it gives no NaN and no -0.
- Therefore a comparison of two converted lengths has the value of the same comparison of the integers. For an integral constant, compare with its exact integer; -0 is compared as 0.
- A sequence of the solver can be longer than 2^53 - 1. A proof then covers more values than a program has, so `PROVED` stays true. A violation is replayed before it is reported.

Arithmetic on a length, a length that is stored or passed, and a comparison with a value that is not such a constant still use the conversion. Node agrees on 306,916 pairs of 554 integers up to 2^53; step 7 adds these cases as tests.

Each of the two steps gets its own short review before code.

## Probes

Run on 25 December 2026 with the unchanged options of every run, under the prover lock, at a load average of 45 to 150, so times vary by a factor of two. An empty program took 3 to 4 s.

| Claims | Result | Time of one program |
|---|---|---|
| `==`, `!=`, variables and lengths of literals of 1, 2, 5, 100, 200, 500 and 1,000 units, `"\uD800"` against `"\uDC00"` | true ones proved, each false one rejected | to 100 units 3 to 5 s; 1,000 units 6 to 8 s balanced, 12 to 17 s nested |
| A literal union in `requires`, a string field with `old` and framing (10 claims) | as expected | 6 s |
| Concatenation: associativity, the empty string as unit, `"a" + s === "a"` exactly for the empty `s`, cancelling, lengths, a surrogate pair of length 2 (16 claims) | as expected | 5 s |
| Numbers, a record with a number and a string field and a loop in one method | proved; two false variants rejected | 4 to 6 s |
| The twelve number contracts of `number-values.test.ts` with the two domains and a string parameter added | the same outcomes | the same as without |
| `.length` of a literal, of the empty string and of equal strings; false lengths | as expected | 8 to 25 s |
| `.length` claims on a string that is not fixed | three true claims not proved, see above | 20 s to timeout |

Silicon hands the sort and the function names to Z3 as written (read from the solver's input). A literal is balanced, and the limit of 1,000 units stays. A rejected claim on a `JSString` variable is reported with `--counterexample=variables` as any other.

Open: the position that Silicon reports for a failed `js_narrow_*` precondition (before step 6).

## Tests

For each rule: a true and a false corpus case with independent review, a refused neighbour, a wrong translation that a backend test rejects, and the Test262 files that apply.

- **Against Node** (`rule-values.test.ts`): all pairs of `""`, `"a"`, `"b"`, `"ab"`, `"\0"`, `"\uD800"`, `"\uDC00"`, `"\uD800\uDC00"`, `"\u00E9"`, `"e\u0301"`; all pairs of `null`, `undefined` and values of each base, with `NaN`, `0`, `-0`.
- **True:** `result === s` for identity on a literal union; `x === undefined ? result === 0n : result === x`; `"\uD83D\uDE00" === "😀"`.
- **False:** `"\u00E9" === "e\u0301"`; `"\uD800" === "\uDC00"`; `null === undefined` through two parameters; `result === x` for the identity on `number | null` (false for `NaN`); `result > 0n` for a result `bigint | undefined` (a narrowing obligation).
- **Replay:** a violation that needs a lone surrogate, one that needs `undefined`, and none from an input outside a literal union.
- **Malformed:** odd hex length, uppercase, a value outside a declared domain in a witness file.
- **Changed tests:** none of the present refusal tests changes its verdict; `return "a"` in a `bigint` function gets a type message.
- **With the gates closed:** nothing that was proved before is refused. A refused program can get another reason code, since its new types now pass the type check before the gate refuses them. A parameter or a local named `undefined` is a variable as any other, by its symbol, and is never the value. The two sides of `? :` can be records that differ in the types of a field, unless the function uses that field.

## Fields that can be `null` or `undefined` (step 9)

A field `f: T | null` is two Viper fields, the tag `f0t_f` and the payload `f0_f`, each with the permission of `f`. The domain of the tag is assumed and proved as for a field with a literal union. A read, a write and a field of an object literal are two assignments.

- **One obligation for each effect.** A returned permission has two lines and its obligation is at the line of the payload. Every method takes and gives both, so the tag cannot be lost alone; an error at its line matches no obligation and ends the check without a proof.
- **Frame.** A field that only a reader names keeps both parts in one line, `!(tag != old(tag) || payload != old(payload))`. Silicon splits a conjunction and gives its error at a part, which is no obligation.
- **Loops.** The automatic invariants of a written field (permission, frame) are one for the tag and one for the payload.
- **Replay.** A field can end with another type of its domain than it began with. A counterexample of Silicon with such a field is not read; the witness search gives the inputs.

**Cost, measured.** One function with two record parameters that may be one object; its loop writes `n` fields of the first and copies each into the second. One Silicon run each on the development computer, start of the solver included.

| Fields `n` | `bigint`: lines, time | `bigint \| null`: lines, time |
|---|---|---|
| 1 | 43, 3.8 s | 61, 7.0 s |
| 4 | 94, 4.4 s | 160, 11.3 s |
| 8 | 162, 6.2 s | 292, 15 to 18 s at a load of 28 to 49 |

A nullable field costs about two base fields in lines. The time grows faster than the lines: with 8 such fields on two records, measured again in the same session, it was 15.3 to 18.2 s against 3.6 to 4.4 s for base fields.

## Order of work

Small commits, each with its RED and GREEN run. The probes of the representation are done. Gates stay closed until step 10.

1. Types and values: `string` in `values.ts`, schemas, `evaluate.ts`, input checks, harness, witness candidates. The file form of a string is built (`stringText`, `stringOf`). The type itself comes with the capability `scalar.string`: a new member of `ValueType` needs its capability (`capabilities.ts` and the three schemas that list capabilities, closed, since `qualification.json` has no gate for it), its Viper type name and its temporaries.
2. `records.ts`, `subset.ts`, `lower.ts`: `string`, literals with the source decoding, `===`, `!==`, `?:`, string fields, gates from all types.
3. `emit.ts`, model, trace, receipt: strings end to end.
4. Literal unions: domains, assumptions, `declared_type` obligations, loop lines.
5. Nullable types: tags, equality, `wrap-tagged`.
6. `narrow`.
7. `.length`.
8. Concatenation.
9. Fields that can be `null` or `undefined`, with the measured cost.
10. All corpus cases and their reviews, Test262, support matrix, traceability, qualification runs; then the gates open.

## Where this meets other work

| File | Other branch | Meeting point |
|---|---|---|
| `src/silver/emit.ts`, `obligations.ts` | next/evidence | node ID on each written line; two lines for one tagged statement; new obligation kinds |
| `src/analysis.ts`, `src/evidence/receipt.ts`, `replay.ts`, `schemas/receipt.schema.json`, `obligations.schema.json` | next/evidence | profile, `inputDomain`, resolved contract, receipt version |
| `src/evidence/container.ts`, harness files | next/evidence, next/confine | replay files and their digests |
| `src/toolchain.ts`, `src/frontend/project.ts` | next/confine | profile name; JavaScript of the project |
| `semantics/traceability.json`, `doc/support.md` | both | text merges |

`next/evidence` adds its design first; steps 3 and 4 start from its merged `emit.ts` and receipt if it lands earlier.
