# Viper-TS: strings and tagged values

**Status:** approved with changes, 25 December 2026; the changes are in. No product code of this design yet.
**Base:** commit 661438c, which has one operand representation per rule ID. This document states only what is added or changed. It builds the open part of R-SEM-03: "`===` on strings and on tagged values".

"The spec" is `doc/SPEC-DRAFT.md`. A **tagged value** is a value whose kind is known only at run time: here a value of one base type, `null` or `undefined`. A **literal union** is a type such as `"on" | "off"`.

## What the spec requires

| Spec text | What it means here | In this design |
|---|---|---|
| §2: `scalar.string`, `scalar.tagged`, M5, "UTF-16 sequence subset; constrained tagged alternatives including null/undefined where explicitly modeled" | two capabilities with gates | steps 1 to 10 |
| §2: "M5–M6 may be deferred from v1 with an explicit support matrix" | v1 can be released without them, if the matrix says so | `doc/support.md` states what is built and what is not |
| §5: "An unsupported rule must reject before emitting a proof" | every form not listed here is refused | "Refused forms" |
| §5: "Track separate capability IDs for token, operand representation, typing and effect combinations" | see "Capability IDs" | every rule ID has one representation |
| §5.1 string: "Sequence of integers constrained to `0..65535`, or a qualified equivalent" | the representation | "Strings" |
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
| A field that can be `null` or `undefined` (until step 9) | `UNSUPPORTED_TYPE` | `the field k can be null or undefined, which is not supported` |
| One field name with two different string types in two record types | `UNSUPPORTED_TYPE` | the existing conflict message |
| `x?: T`, `return;`, `: void`, `?.` | unchanged | unchanged |
| A string literal over 1,000 code units; a literal union over 100 members | `UNSUPPORTED_SYNTAX` | states the limit |

A field with a nullable type is primitive too. It is refused until step 9, because each such field doubles its permissions and loop lines. Numeric and boolean literal types, unions of two base types (they need `typeof`), discriminated unions of object types and records in unions stay refused; the spec asks for none of them by name.

## Strings

**Representation.** A string is a Viper `Seq[Int]` of its UTF-16 code units. A literal is `Seq(104, 105)`, the empty string `Seq[Int]()`. `===` is Viper's `==` on the sequences, `!==` its negation. Lone surrogates and pairs need no special case: `"\uD800"` is `Seq(55296)`, `"😀"` is `Seq(55357, 56832)`.

**Range.** The program states no `0..65535` for a string. The spec allows a "qualified equivalent" (§5.1) of a sequence with that range, and this is the argument that makes it one. No admitted rule, clause form or `.length` can tell the two apart.

- The admitted operations on a string are: a literal, whose units come from the source and are in the range; `==` and `!=`; `? :`; a copy (declaration, assignment, `return`, call, field read and write); a literal union, which is equality with literals; `.length`; and `++`. None reads one unit. Each uses only the equality of whole sequences, their length and the order of concatenation.
- No false `PROVED`: every JavaScript string is a sequence of the program, so a proof over all sequences holds for all strings.
- No claim that is true of strings is false of the program: take values that break a claim, with units outside the range. Replace units one by one by a function that keeps every unit in the range. For each of the finitely many pairs of unequal strings of one length, the function keeps the two units at one place where they differ unequal; 65,536 units are enough for that. Lengths and concatenations commute with such a replacement, literals do not change, and unequal strings stay unequal. So strings in the range break the claim too.

A quantifier for the range would only add timeouts. Values in files are limited to the range by their format.

The argument holds only while no rule reads a unit. A unit test lists every rule whose representation or signature has `string`, and fails on any other: a later rule that reads a unit (`charAt`) fails it until the range is added to the program and to this section.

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

**Narrowing.** Where a base type is needed, the typed form has a node `narrow`. It is a Viper function with a body and one precondition, one for each base type, for example `function js_narrow_int(t: Int, v: Int): Int requires t == 0 { v }`. Silicon checks the precondition at each use, in bodies and in clauses, also behind `&&`, `||` and `?:`, the same way as a `bigint` division. `temporaries.ts` treats `narrow` as an operation that must be skipped where JavaScript does not read it.

**Records in unions (not built).** If they are added: `p: Cell | null` is a tag and a `Ref`. The permission is `ptag == 0 ==> acc(p.f)`, the alias condition of two roots is `ptag == 0 && qtag == 0 && p == q`, and Viper `null` never stands for JavaScript `null`.

## Assumptions and obligations

The declared domain of an input is an assumption. It is a `requires` line: `xt == 0 || xt == 2` for `T | undefined`; `s == Seq(..) || s == Seq(..)` for a literal union, under the tag for a nullable one; the same for a field, after its permission. The receipt lists it in `inputDomain` with origin `type-annotation`. The precondition program has the same lines.

Two record types that declare one field name must declare the same domain. Otherwise two aliased roots would assume two different sets, and that alias case would be proved from a contradiction.

The domain must also be proved where it is relied on:

| Place | New obligation kind |
|---|---|
| use of a tagged value as its base | `narrowing` |
| the result, and each written field with a domain, at the end | `declared_type` (an `ensures` line; a caller assumes it from the header of the callee) |
| an argument of a call | `call_requires` (existing), for the domain of the callee's parameter |
| a variable or field with a domain that a loop assigns | `declared_type_entry`, `declared_type_kept` (automatic invariant) |

## Why no false `PROVED` can come from it

1. Strings: the program quantifies over more sequences than there are strings, never fewer.
2. Literals come from the source bytes and must agree with the compiler.
3. Tags: equality and narrowing never read a payload unless the tag is 0.
4. A type assertion or TypeScript's narrowing is never an assumption. Only the declared types of inputs are, and the receipt lists them.
5. No new `assume`, `inhale`, domain, axiom or function without a body.
6. Gates: the needed capabilities come from the rules and from the types of parameters, result, locals, temporaries and modeled fields. Today `analysis.ts` passes only parameters and result, so a record field could reach a rule of a closed capability.
7. Silicon's sequence axioms are part of the trusted backend. Where they are incomplete the result is `NOT_PROVED`. False claims on sequences are backend tests.

The other direction, a false `VIOLATION`: an input outside a declared domain must never count. `checkInput` refuses it, and witness search, Silicon's suggestions and replay all pass `checkInput`.

## Capability IDs

A gate exists per capability, and a rule ID per token and operand representation (`semantics/rules.json`, field `representation`; the bare ID is that of `bigint`). Statements, fields and calls have an ID per representation too, so the new types need theirs.

**New gates:** `scalar.string`, `scalar.tagged`. **New representations:** `string`, `tagged`.

| Capability | Rules |
|---|---|
| `scalar.string` | `literal-string`, `equal-string`, `not-equal-string`, `conditional-string`, `declare-string`, `assign-string`, `return-string`, `call-string`, `read-field-string`, `write-field-string`; step 7 `length-string`; step 8 `add-string` |
| `scalar.tagged` | `literal-null`, `literal-undefined`, `equal-tagged`, `not-equal-tagged`, `conditional-tagged`, `declare-tagged`, `assign-tagged`, `return-tagged`, `call-tagged`, `wrap-tagged` (a value used as a tagged value), `narrow`; step 9 `read-field-tagged`, `write-field-tagged` |

A string field needs `heap.record` and `scalar.string`. A nullable string needs both new gates. `rules.schema.json` gets the new type names; `qualification.schema.json` gets eight capabilities instead of six. Both gates stay closed until step 10, so everything new is refused for users until then.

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

- `.length` is the binary64 value of `|s|`. Inputs require `|s| <= 2^53 - 1`. The conversion is a new function of `number.vpr` (`(_ to_fp_unsigned 11 53) RNE` on the 64 bits of the length). Needs `scalar.number` and a probe.
- `a + b` on two strings is Viper's `a ++ b`. JavaScript throws `RangeError` over its engine's maximum length; that is a resource failure (§1.1) and is recorded as an assumption.

Each gets its own short review before code, with probes.

## Probes

Run first, under the prover lock, each under 60 s. If 1 or 2 fails, stop and report.

1. Silicon with the project's options (`smt.relevancy=0`): true and false `==` and `!=` on `Seq` literals and variables, also `"\uD800"` against `"\uDC00"`, a literal-union `requires`, and a sequence in a field with `old`.
2. The longest literal whose proof stays under 5 s; lower the 1,000 limit to it.
3. The position that Silicon reports for a failed `js_narrow_*` precondition.

**Result of probe 1, 25 December 2026: failed.** With `smt.relevancy=0`, Silicon reaches no answer within 15 s for two true claims: `a == Seq(111, 110)` implies `a != Seq(111, 102, 102)`, and a precondition `a == Seq(1, 2, 3, 4, 5)` implies the same as postcondition. Without the option it proves them in 4 s and 6 s, start of Java included. One-unit literals, variables and the false claims tried gave the expected answer with and without it. Probes 2 and 3 are open. The representation or the options must be decided before step 1.

## Tests

For each rule: a true and a false corpus case with independent review, a refused neighbour, a wrong translation that a backend test rejects, and the Test262 files that apply.

- **Against Node** (`rule-values.test.ts`): all pairs of `""`, `"a"`, `"b"`, `"ab"`, `"\0"`, `"\uD800"`, `"\uDC00"`, `"\uD800\uDC00"`, `"\u00E9"`, `"e\u0301"`; all pairs of `null`, `undefined` and values of each base, with `NaN`, `0`, `-0`.
- **True:** `result === s` for identity on a literal union; `x === undefined ? result === 0n : result === x`; `"\uD83D\uDE00" === "😀"`.
- **False:** `"\u00E9" === "e\u0301"`; `"\uD800" === "\uDC00"`; `null === undefined` through two parameters; `result === x` for the identity on `number | null` (false for `NaN`); `result > 0n` for a result `bigint | undefined` (a narrowing obligation).
- **Replay:** a violation that needs a lone surrogate, one that needs `undefined`, and none from an input outside a literal union.
- **Malformed:** odd hex length, uppercase, a value outside a declared domain in a witness file.
- **Changed tests:** none of the present refusal tests changes its verdict; `return "a"` in a `bigint` function gets a type message.

## Fields that can be `null` or `undefined` (step 9)

A field `f: T | null` is two Viper fields, the tag and the payload, each with the permission of `f`. The domain of the tag is assumed and proved as for a field with a literal union. Before the step is done, measure and report the cost: the lines and the proof time of one program with 1, 4 and 8 such fields on two records, in a loop, against the same program with base fields. Until then such a field is refused.

## Order of work

Small commits, each with its RED and GREEN run. Gates stay closed until step 10.

1. Probes. Types and values: `string` in `values.ts`, schemas, `evaluate.ts`, input checks, harness, witness candidates.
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
