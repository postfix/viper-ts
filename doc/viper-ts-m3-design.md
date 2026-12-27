# Viper-TS M3: records

--------------------------------------------------------------------------------

**Author:** Janis Vizulis
**Date:** 2026-12-24
**Status:** Draft
**Base:** `doc/viper-ts-design.md` ("the M1 design") and `doc/viper-ts-m2-design.md` ("the M2 design") at commit e593458. This document states only what M3 adds or changes. Everything else in them stays in force. "The spec" is `doc/SPEC-DRAFT.md` at commit 0a97ef7.

Three changes to `main` must be merged before unit 1 starts: receipt version 2, typed temporaries (`src/lower/temporaries.ts`), and the confinement and project input rules. This document names their files and fields as they stood on 2026-12-24. Where a name differs after the merge, the merged name counts; the rules here do not change.

The **start commit** is `main` directly after these three merges and before unit 1. The typed temporaries change the Viper programs, so every comparison with an earlier program or hash in this document means the start commit, not e593458.

## Goal and scope

A user can prove contracts of functions that read, write, compare and create records: objects with a fixed set of fields. The capability is `heap.record`. Two record parameters may always be the same object. The contract says which fields the function may read and write, and the proof covers that promise too.

**M3 accepts**, in addition to M2:

*   Parameters and local variables of a record type. See "Record types".
*   Reading `a.f` and writing `a.f = e;`, where `a` is a parameter or a local variable and `f` holds a `bigint`, `boolean` or `number`.
*   `a === b` and `a !== b` on two records, and `p ? a : b` with two records.
*   `const c = a;` and `c = a;` with a record, which gives the same object a second name.
*   An object literal such as `{ value: x, open: true }` or `{ value }`, as the whole initial value of a variable or the whole right side of an assignment to a variable.
*   `effects` in the contract, and `a.f` and `old(a.f)` in clauses.

**Still refused:**

| Code | Reason code |
|---|---|
| A record as the result type | `UNSUPPORTED_TYPE` |
| A used field that holds an object, a string, a union or a literal type, or that is optional | `UNSUPPORTED_TYPE` |
| Classes, `extends`, type parameters and arguments (also `Readonly<T>`, `Record`, `Pick`), unions (also `\| null`), intersections, mapped types, indexed access, `typeof`, tuples, arrays, enums, `object`, `{}` and every other type without a property, `any`, `unknown`, `N.Cell`, `import("./c.ts").Cell`, and an interface with more than one declaration, as the type of a parameter or variable | `UNSUPPORTED_TYPE` |
| A record as a condition, or as an operand of anything except `===`, `!==` and the two sides of `? :` | `UNSUPPORTED_TYPE` |
| `a["f"]`, `a?.f`, `a!.f`, `as`, `satisfies`, `<T>a`, destructuring, `delete`, `in`, `new`, `a.f += e`, `a.f++`, `a.f = b.f = e` | `UNSUPPORTED_SYNTAX` |
| `(p ? a : b).f` and `{ value: 1n }.value`. Write `const c = p ? a : b;` first. | `UNSUPPORTED_SYNTAX` |
| In a literal: spread, methods, `get`, `set`, a name that is computed, quoted or numeric, the same name twice, and `__proto__` in every form | `UNSUPPORTED_SYNTAX` |
| A literal anywhere else, such as in a comparison, a `return` or a side of `? :` | `UNSUPPORTED_SYNTAX` |

In a clause each of these gives `INVALID_CONTRACT`. So does a literal, because a clause cannot create an object.

Records as results, records in fields and arrays are left out because the spec defers them (sections 6.1, 6.2 and 6.3).

## Spec requirements

| Requirement | Where it is met |
|---|---|
| §2: fixed-shape records, own data fields, identity, allocation, read and write, alias preservation, explicit footprints | "Record types", "Rules", "Permissions and checks" |
| §4.2: `effects` with `root`, `field` and `mode`, as an upper limit on access to the caller's fields; write includes read; permissions only from effects; `old` is the state at entry | "Effects", "Clauses" |
| §5, R-SEM-03: `===` on records is reference identity | Rules `equal-record` and `not-equal-record` |
| R-SEM-04: operands once, from left to right, target before the right side | "Order of evaluation" |
| R-SEM-05: parameters that the body assigns are copies | The copies of M1, now also for records. Clauses see the parameter. |
| R-CON-01: the domain of object inputs | "Assumptions" |
| R-CON-02: a checked input, with aliases and special numbers kept | "Inputs", "Witness search" |
| R-CON-03: source and origin of every assumption | "Assumptions" |
| §6.1: `Ref`, fields, freshness, no inference of different objects from different types, conflicting field types refused, object model for callers | "Record types", "Assumptions", D3, D4 |
| R-HEAP-01: footprint for each access, location by object, every alias case | "Permissions and checks", "Alias cases". One proof covers all cases (author decision, 2026-12-22). |
| R-HEAP-02: no undeclared write, no net change and no write of a read field, frame, permissions returned | The checks on access, the frame clauses, and one `permission_return` obligation for each effect |
| §6.2: the example `update`, true and false | `true-heap-update`, `false-heap-update` |
| R-VIP-01: only whitelisted rules, escaped names | "Rules", "Names" |
| R-VIP-02: an obligation for each effect and permission check, with position and origin | "Obligations" |
| R-VIP-03, R-VIP-04: pinned runner, structured result, real backend | Unchanged. "Counterexamples" adds a runner test. |
| §8: statuses and receipt fields | "Statuses", "Receipt" |
| §8.1: object table and reference IDs, observed writes, no effect claim without full observation | "Inputs", "Replay" |
| R-EVD-01, R-EVD-02 | "Receipt", "`reproduce`" |
| R-SEC-04: the harness is no protection against code in its own realm | "Replay" |
| §11: heap group, and (a) to (e) for each rule | "Corpus", "Backend tests", "Rule coverage" |
| §12, M3: both alias cases, domain stated, writes and frame, allocation, exhaustive alias cases, refutation with one shared object | "M3 is finished when" |

## Decisions

| | Decision | Reason |
|---|---|---|
| D1 | A record is a Viper `Ref`. Each modeled field is one Viper field. | §6.1. Two names for one object then see the same values. |
| D2 | One conditional permission for each declared field and root, `--exhaleMode=1`, one method for all alias cases. Writes and reads are plain Viper statements. | Author decision, 2026-12-22. See "Alternatives that were measured". |
| D3 | Nothing except a `requires` clause or a proved fact ever says that two records differ. Not the types, and not the compiler's error TS2367. | One object can have both of two unrelated types. In a trial, TypeScript accepted `f(o, o)` for `{v, x}` and `{v, y}`. This also holds when fields that the target does not use exclude a shared object; the assumptions say so. |
| D4 | Two record types of one target that both declare a modeled field must give it the same type. Otherwise the target is `UNSUPPORTED_TYPE`. | §6.1 asks to refuse ambiguous representations. |
| D5 | Every access in the body is checked by an `assert` of its own: the object is one of the declared roots of this field, or none of the record parameters. | Viper's own error for a missing permission on a read has an empty counterexample. This check gives one, and one text serves reads and writes. |
| D6 | The frame of each `read` effect is an own `ensures`, compared with Viper's `==`, also for numbers. | JavaScript's `===` would miss a change from `0` to `-0` and refuse an unchanged NaN. This is the only exception to D1 of the M2 design. |
| D7 | A clause may read `a.f` only when the contract declares an effect on exactly this root and field. | The clause then always has its permission. The message can name the effect to add. |
| D8 | An undeclared access in the body is not refused before the proof. It becomes a rejected obligation, and replay can show it. | One path for direct and aliased access, and the user gets a concrete input. |
| D9 | `VIOLATION` gets the reason `EFFECT_VIOLATED`. | §8 lists effects among the claims that a replay can violate. |
| D10 | Entry values are copied into local variables at the start of the body. They exist only for the counterexample. | Silicon's `variables` format never lists the contents of fields. Extra parameters would work too, but would add clauses to the precondition. |
| D11 | The runner, its JAR, its hash and all solver options stay. | The present format shows which references are equal, in every trial. |
| D12 | An input is a list of arguments and a table of objects. Files keep the plain list for targets without a record parameter. | §4.3 and §8.1. Old witness files and receipts stay valid. |
| D13 | Receipt version 2 and every other `schemaVersion` stay. The profile of new runs is `m3`; `m1` and `m2` can still be read. | No field changes its meaning, as in M2. Nothing has been released. |
| D14 | `readonly` is not a promise that a field stays the same. | TypeScript lets a `readonly` view and a changeable view refer to one object. |
| D15 | No limit is set by the time of a proof: everything within "Limits of one target" is tried, and a slow proof ends as `INCONCLUSIVE`. The limits there bound only memory and the size of the evidence, far above the sizes that are proved, so that a run has a receipt. "What a run writes and keeps" names the cases in which it has none. | A limit at a proof's size would refuse functions that are proved; no limit let a small project end `verify` with no receipt for any target (R-SEC-01). `doc/support.md` names the sizes that worked. |
| D16 | Interfaces with `extends`, and types with an index signature beside fields, are refused in M3. | The first needs the fields of every base type, the second allows dynamic names (§2.1). Both can be added later without changing a proof. |
| D17 | A field name is one IR node and never a variable. | The M1 scan asks the compiler for the symbol of every identifier. For `{ value }` that symbol is the property, not the variable. See "Shorthand". |

## Record types

`readRecordType(node, checker, known, readable)` in the new `src/frontend/records.ts` reads a type node, as `writtenType` does for scalars: from the syntax tree and the symbols, never from the compiler's type.

1.  Remove parentheses. A `TypeLiteral` is a record type. A `TypeReference` with an `Identifier` and no type arguments is followed to its symbol, which must have exactly one declaration. A type alias without type parameters is followed, at most 100 in a row. An interface without type parameters and without `extends` is a record type. The file of each declaration must pass `readable(path)`. Everything else is refused.
2.  Each member must be a `PropertySignature` or a `MethodSignature` whose name is an `Identifier` other than `__proto__`. Any other member refuses the type: accessors, index, call and construct signatures, and quoted, numeric and computed names. At least one member must be a `PropertySignature`. So `{}`, an empty interface and a type with only methods are refused: TypeScript accepts the value `1n` for all three.
3.  The result maps each name to one of these: a value type with `readonly` or not, `optional`, `other type`, or `method`. The written type of a property is read by `writtenType`. A field that is not modeled may be anything; `{ value: bigint; name: string }` is accepted when only `value` is used. A modeled field whose name is longer than 1,000 UTF-16 units is `UNSUPPORTED_SYNTAX`, because the schemas of a receipt and of an input hold no longer name.

**Modeled fields.** A field name is modeled in a target when the body reads or writes it, a literal in the body has it, or an effect names it. An effect counts here only when its `root` is a record parameter whose type declares `field` as a `bigint`, `boolean` or `number` that is not optional. Any other effect is an error of the contract, see "Effects". For each modeled name, every record type in the target that declares it must give it a written `bigint`, `boolean` or `number`, not optional, and all must give the same one. The record types of a target are those of its parameters and of its variables, written or taken from a literal. The modeled fields are ordered by comparing names as UTF-16 text with `<`, and numbered from 0.

**Types of variables.** A variable with a written type has that record type. One without takes the type of its value: that of the variable, or, for a literal, a record type with the literal's fields and the types of their values. `p ? a : b` needs the same record type on both sides: the same declaration, or two types whose names and value types are all equal. A read or write uses the record type of the variable before the point, never the compiler's narrowed type.

**Rejections:**

| Cause | Reason | Span |
|---|---|---|
| A parameter or variable with a type that rule 1 or 2 refuses | `UNSUPPORTED_TYPE` | The type node. The message names the cause, and the file of the declaration when it is another one. |
| `a.f` where the type of `a` does not declare `f`, such as `a.constructor`, or where `f` is optional, a method or of another type | `UNSUPPORTED_TYPE` | The name after the point |
| Two record types that disagree about a modeled field that is not already reported by the row above | `UNSUPPORTED_TYPE` | The type node of the second parameter or variable |
| `p ? a : b` in the body with two different record types | `UNSUPPORTED_TYPE` | The whole conditional expression |
| `a.f = e` or a literal field where `e` has another type | `UNSUPPORTED_TYPE` | `e` |
| Anything refused in a literal | `UNSUPPORTED_SYNTAX` | The member of the literal |
| The other forms under "Still refused" | As listed there | The node |

A write to a `readonly` field is the compiler's error TS2540, so the run ends with `TYPE_ERROR`. A field read and a literal each count as one level of nesting.

The order of checks stays: syntax, names, types, returns, then the contract. In the contract, effects come before clauses. `checkFunction` gets `root` and `field` of `contract.effects`, because they can make a field modeled. A non-empty `effects` list no longer gives `UNSUPPORTED_SYNTAX`. A non-empty `invariants` list still does.

## Rules

`semantics/rules.json` gets these six rules after those of M2, in this order. All have the capability `heap.record` and `helper` `null`. No existing rule changes. `record` becomes a type in the signatures.

| Rule ID | `syntax` | Operands → result | Viper text | `ecmascript` |
|---|---|---|---|---|
| `read-field` | `null` | `record` → `bigint`; `record` → `boolean`; `record` → `number` | `{0}.{1}` | `sec-property-accessors` |
| `equal-record` | `===` | two `record` → `boolean` | `({0} == {1})` | `sec-equality-operators` |
| `not-equal-record` | `!==` | two `record` → `boolean` | `({0} != {1})` | `sec-equality-operators` |
| `conditional-record` | `null` | `boolean`, two `record` → `record` | `({0} ? {1} : {2})` | `sec-conditional-operator` |
| `write-field` | `null` | None: a statement rule | `null` | `sec-assignment-operators` |
| `allocate-record` | `null` | None: a statement rule | `null` | `sec-object-initializer` |

Since M4 each rule ID has one operand representation: `read-field`, `write-field` and the later `initial-field` are the IDs for `bigint`, and `read-field*`, `write-field*` and `initial-field*` stand for them with those for `boolean` and `number`, each with its one signature (`semantics/rules.json`).

For `read-field`, `{1}` is the name of the Viper field. `ruleFor(null, ["record"], resultType)` selects it. The three signatures differ only in their result, so `resultType` is required, as for literals. In the state at entry, `emit.ts` writes `old({0}.{1})`.

**Names.** Everything is numbered, so two source names can never give one Viper name.

| Part | Name |
|---|---|
| Modeled field number `n` | `f<n>_<name>`, with the same replacement of characters as for variables |
| Entry value of field `n` of parameter `i` | `s<i>_<n>` |
| Record parameter, local, copy, temporary | `v<i>_a`, `v<i>_c`, `c<i>_a`, `t<n>`, with the type `Ref` |

**Typed form.** `src/lower/ir.ts` gets:

*   `Variable.type` is `ValueType | "record"`.
*   Expression `field`: `object` (a variable), `field` (name), `type`, `state` (`"entry"` or `"current"`), `span`.
*   Expression `allocate`: `fields` (a list of `name` and `value` in source order), `type: "record"`, `span`.
*   Statement `write`: `object` (a variable), `field`, `value`, `span`, and `targetSpan`, the span of `a.f`.
*   `FunctionIr.fields`: `name` and `type` of the modeled fields, in order. `FunctionIr.effects`: `parameter` (index), `field`, `mode`, `id` (`effects[n]`), `span`, in the order of the contract. Each record parameter has `fields`, the modeled names that its type declares.

**`old` must not be dropped.** `lower.ts` now drops `old(e)`, because M2 has no memory. With records that would read the final heap. `lower.ts` therefore lowers `e` with the state `entry`: every `field` in it gets `state: "entry"`. In the body and in `requires` the state is `current`. In `ensures`, outside `old`, it is `current`, which there means the final heap. A parameter or variable has no state, because parameters are never assigned in Viper.

**Shorthand.** For `{ value }`, `lower.ts` asks `checker.getShorthandAssignmentValueSymbol(node)` for the variable, where `node` is the `ShorthandPropertyAssignment` and not its name. The answer goes through the same map from symbols to variables as every other name. When there is no symbol, or it is no known variable, `lower.ts` throws a `TypeError`. It never looks a variable up by its text. In a trial with the pinned compiler and two variables named `value`, one in an inner block, the call gave the right variable for both literals. With the name as its argument it gave nothing, and `getSymbolAtLocation` gave the property.

**Order of evaluation.** `temporaries.ts` changes as follows.

*   A field read is an operation. Its value goes into a temporary, so it is read once, at its place.
*   `canThrow` becomes `mustBeSkipped`: true for a `bigint` division and for a field read, also below another operation. So `a === b && a.value > 0n` becomes an `if`, and `a.value` is read only when JavaScript reads it. Without this, the check of the read would ask for an effect that the code does not use.
*   In `a.f = e`, the value of `e` is computed first and the write comes last. The object is a variable, and no expression can assign a variable, so reading the reference before or after `e` gives the same object. This keeps R-SEM-04. M4 must keep it when `e` can contain a call: a call cannot assign the caller's variables either.
*   In a literal, the values are computed in source order, then the object is created, then its fields are set in source order.
*   `ofType` and `taken` get an entry `record`. The conditional expression on records is one operation, because its sides are variables.

**Statements:**

| TypeScript | Viper |
|---|---|
| `x = a.f` | the check of `a.f`, `t0 := a.f0_f`, `x := t0` |
| `a.f = e` | what computes `e` into `t0`, the check of `a.f` for writing, `a.f0_f := t0` |
| `x = { f: e1, g: e2 }` | what computes `e1` and `e2`, `t2 := new(f0_f, f1_g)` with the fields in modeled order, `t2.f0_f := t0`, `t2.f1_g := t1`, `x := t2` |

The writes that initialize a new object have no check and no obligation.

## Permissions and checks

For a target, let the **record parameters** be all parameters of a record type, also those without an effect. The **roots** of a field are the parameters with an effect on it, in the order of the declaration. The **writers** of a field are its roots with mode `write`.

The program is, in this order: the text of `number.vpr` when a number is used, as in M2 (a modeled field of type `number` counts as a use); the division helpers; one line `field f<n>_<name>: <type>` for each modeled field; the method. The method has these lines before the body:

1.  `requires <p> != null` for each record parameter, one line each.
2.  For each modeled field in order, for each of its roots `p` in order: `requires acc(p.f)` for the first root, and for a later one `requires (p != q1 && p != q2) ==> acc(p.f)` with every earlier root `q`.
3.  The user's `requires`, in order.
4.  `ensures` with exactly the lines of step 2.
5.  The **frame**: for each effect with mode `read`, in the order of step 2, `ensures (p != w1 && p != w2) ==> (p.f == old(p.f))` with every writer `w` of `f`. Without a writer it is `ensures (p.f == old(p.f))`.
6.  The user's `ensures`, in order.

The body starts with the declarations of the entry values, then of the locals and temporaries, then `s<i>_<n> := p.f` for each effect in the order of step 2, then the copies of assigned parameters, then the statements.

**The check of an access** to `x.f` stands directly before it:

```viper
assert (x == r1 || x == r2 || (x != p1 && x != p2 && x != p3))
```

`r1`, `r2` are the roots of `f` for a read, and its writers for a write. `p1` to `p3` are all record parameters, also those without this field. Without a root the text is `assert ((x != p1 && x != p2 && x != p3))`. Without a record parameter the last part is `true`. The check is written for every access, also where it is plainly true, so every access has an obligation.

The last part means "created in this function". That is right only while **every value of type `Ref` is a parameter, a copy of one, or the result of `new` in this method**. In M3 no other source exists: no field holds a reference, there are no calls, and a record cannot be returned. `emit.ts` has a function `newRef` as the only place that writes `new`, and `emit.test.ts` checks for every example that a `Ref` variable is assigned only from another `Ref` variable, a conditional of two, or `new`. The M4 design shows why the last part stays right: a call returns no record, and a callee cannot keep one.

**Why each part is needed.** Each of these was tried, and leaving it out let Silicon prove a false program:

| Left out | False program that is then proved |
|---|---|
| The condition on the second permission | `result === old(b.value)` for `update`: two full permissions on one object are impossible, so the alias case disappears |
| The comparison with every earlier root, not only the first | A third parameter that equals the second is lost |
| The check of a write | A write through a `read` parameter that is undone later. The frame clause does not see it. |
| The check and the frame | A write through a `read` parameter |
| `==` in the frame, with `js_num_eq` instead | A change from `0` to `-0` in a `read` field |

**The example of the spec** (§6.2) gives this program. It was proved in 2.4 s, wall time with the start of Java. With the clause `result === old(b.value)` it was rejected in 2.1 s, with `v0_a` and `v1_b` equal. In the trial, the names of fields and entry values had no numbers.

```viper
field f0_value: Int
method m_update(v0_a: Ref, v1_b: Ref) returns (r_result: Int)
  requires v0_a != null
  requires v1_b != null
  requires acc(v0_a.f0_value)
  requires (v1_b != v0_a) ==> acc(v1_b.f0_value)
  ensures acc(v0_a.f0_value)
  ensures (v1_b != v0_a) ==> acc(v1_b.f0_value)
  ensures (v1_b != v0_a) ==> (v1_b.f0_value == old(v1_b.f0_value))
  ensures ((v0_a == v1_b) ? (r_result == (old(v1_b.f0_value) + 1)) : (r_result == old(v1_b.f0_value)))
{
  var s0_0: Int
  var s1_0: Int
  var t0: Int
  var t1: Int
  s0_0 := v0_a.f0_value
  s1_0 := v1_b.f0_value
  assert (v0_a == v0_a || v0_a == v1_b || (v0_a != v0_a && v0_a != v1_b))
  t0 := v0_a.f0_value
  t1 := (t0 + 1)
  assert (v0_a == v0_a || (v0_a != v0_a && v0_a != v1_b))
  v0_a.f0_value := t1
  assert (v1_b == v0_a || v1_b == v1_b || (v1_b != v0_a && v1_b != v1_b))
  t0 := v1_b.f0_value
  r_result := t0
  goto l_end
  label l_end
}
```

**The precondition program** has steps 1 to 3, the entry values, and `assert false`. The entry values are assigned before the `assert`.

A target without a record keeps the program and the obligations that it has at the start commit, byte for byte. `m1-programs.test.ts` checks it.

## Alias cases

*   **All cases in one proof.** For `n` roots there are 2, 5, 15, 52, 203 and 877 ways to be the same object for `n` = 2 to 7. In each of them, the conditions of step 2 hold for exactly one root of each object, the first one. So the method holds one full permission for each real location, never two, and no case is excluded. In a trial every case of 2, 3 and 4 roots was shown to stay possible (22 methods).
*   **Parameters of different types** can be one object. They share the condition for every field that both declare effects on.
*   **A parameter without an effect** has no permission. It still counts in the check of an access, so a write through it is accepted only when it is one of the writers.
*   **Reassigned parameters.** `a = b; a.value = 1n;` writes through the copy `c0_a`. The check compares `c0_a` with the parameters `v0_a` and `v1_b`, which keep their entry values.
*   **Known relations.** `requires a === b` lets a function read `b.value` with an effect on `a.value` only. `requires a !== b` removes the shared case and appears in the receipt as a precondition.

## Obligations

| Kind | One for each | `clauseId` | `sourceSpan` | `origin` | Error of Silicon that rejects it |
|---|---|---|---|---|---|
| `postcondition` | `ensures` clause | `ensures[n]` | The clause | `contract` | `postcondition.violated` |
| `frame` | Effect with mode `read` | `effects[n]` | The string value of `field` in `contracts.json` | `contract` | `postcondition.violated` |
| `permission_return` | Effect | `effects[n]` | The string value of `field` in `contracts.json` | `contract` | `postcondition.violated` with `insufficient.permission` |
| `read_effect` | Field read in the body | None | `a.f` | `source` | `assert.failed` |
| `write_effect` | Field write in the body | None | `a.f`, the left side | `source` | `assert.failed` |

All need the same position, and all except `permission_return` the reason `assertion.false`. The two division kinds stay as they are. The order of kinds is `postcondition`, `frame`, `permission_return`, `read_effect`, `write_effect`, `source_division`, `contract_division`. IDs and order within a kind stay as in M1.

**Every access has its obligation.** `analysis.ts` collects the accesses from the lowered body, before the temporaries: a `read_effect` for each field read and a `write_effect` for each field write, with the `sourceSpan` of the table. Clauses, the values at entry and the writes that fill a new object have none. The walk names every node of the typed form, so a new node does not compile until it is named there. `decide` gets this list and the effects of the contract, both required, and compares the accesses as a multiset with the `read_effect` and `write_effect` obligations.

No two obligations of one kind have the same `silverSpan`: one error, and one line, would then stand for both. `decide` and `validateReceipt` refuse such a list. A difference in any of these checks is `TOOL_ERROR` / `RESULT_INCONSISTENT`.

**Returned permissions.** `emit.ts` records a `permission_return` obligation while it writes the `ensures` line of step 4 for that effect. Silicon alone cannot show that such a line is missing: in a trial, a program without both lines was proved. So `validateReceipt` asks for exactly one obligation for each effect, `emit.test.ts` compares the text at each `silverSpan`, and `heap-faults.test.ts` calls the method and then writes the fields. A rejected `permission_return` is treated like a rejected `frame`: replay is due, and without a violation the result is `NOT_PROVED` / `OBLIGATION_REJECTED`, as §8 of the spec says for permissions. No statement of M3 gives a permission away, so only a fault of Viper-TS or a condition that Z3 cannot decide is expected to cause it.

**Positions.** `silverSpan` of a check is the asserted text without all of its outer brackets, for example `v1_b == v0_a || (v1_b != v0_a && v1_b != v1_b)`, and `v0_a != v0_a` for a check with one comparison. The span of a frame is the text after `ensures `, without outer brackets when it has no condition. The span of a returned permission is the whole text after `ensures `, `acc(v0_a.f0_value)` or `(v1_b != v0_a) ==> acc(v1_b.f0_value)`; a trial gave both. When two of them are missing, Silicon reports the first. A clause that is only a field read is the whole read, `v0_a.f0_open` or `old(v0_a.f0_open)`. A left operand that is a field read starts at `v0_a` or at `old(`. A trial with 14 clause forms, two frames and the checks above gave exactly these positions, and `+` and `<` on `bigint` fields kept the M1 rule for left operands. `proof.test.ts` must confirm them for the emitted text.

**Errors that match nothing** give `RESULT_INCONSISTENT`, as in M1: a clause that is not well formed (`not.wellformed`), a failed read or write (`assignment.failed`). Only a fault of Viper-TS can cause them, because the checks and D7 come first. They can never become `PROVED`.

One rejected obligation can hide others, as in M1. In a trial Silicon reported a failed check of a write and a failed clause together, so the first does not always hide the second.

## Contracts

### Effects

`contracts.schema.json` already has the format. `checkEffects` in the new `src/frontend/effects.ts` refuses with `INVALID_CONTRACT`, and gives the span of the string value (`stringSpans` in `contracts.ts` already records it):

| Problem | Span |
|---|---|
| `root` is not a parameter, or is a parameter that is not a record | `root` |
| `field` is not declared in the record type of `root` | `field` |
| `field` is declared there as optional, as a method or with a type other than `bigint`, `boolean` and `number`, such as `r a.name` for `{ value: bigint; name: string }` | `field` |
| The same `root` and `field` a second time, also with another `mode` | `field` of the second entry |

`mode` `write` includes reading. `write` on a `readonly` field is allowed: the list is an upper limit, and an alias can write the field. An effect that the function does not use is allowed. An effect names a parameter as it is at entry, also when the body assigns that parameter.

### Clauses

*   `a.f` needs a parameter `a` and an effect on `a` and `f`, with either mode. Otherwise the message is, for example, `ensures[0]: b.value needs { "root": "b", "field": "value", "mode": "read" } in effects`.
*   In `requires`, `a.f` is the value at entry. In `ensures` it is the value at the end, and `old(a.f)` the value at entry. `old(a)` is `a`.
*   A parameter is the reference that the caller passed, also after `a = b` in the body.
*   `a === b`, `a !== b` and `p ? a : b` work on records of any two record types. The compiler does not see clauses, so TS2367 cannot occur there. In a clause, both sides of `p ? a : b` can have different record types, because the result can only be compared.
*   `===` between a record and another type is refused.

## Assumptions

TypeScript accepts callers that break the object model of §6.1. In a trial with the pinned compiler, `strict` and no cast, it accepted for `{ value: bigint }`: a frozen object, a getter, a class with accessors, a `Proxy`, `Object.create(other)`, an object whose field had been deleted through another type, and data from `JSON.parse`. For `update`, two proxies of one object break the true contract, and so does `b = Object.create(a)`. The claim therefore states the model, on `PROVED` and on `VIOLATION` alike.

`assumptionsOf` also gets the effects, and adds these entries. **A target without a record parameter keeps all its texts**, in every profile. `validateReceipt` compares the stored assumptions with the texts of the running version, so a changed text would make an honest `m2` receipt invalid.

| ID | Text, for parameter 0 `a` and field `value` | Origin |
|---|---|---|
| `domain[0]` | `a is an ordinary object: not null, an array, a function, a proxy or another exotic object. It may be the same object as another parameter` | `type-annotation` |
| `domain[0].value` | `a.value is an own data property that holds a value of type bigint, not a getter and not inherited` | `type-annotation` |
| `domain[0].value.writable` | `a.value is writable` | `contract`, with source `contracts.json` |
| `no-interference` | `no other code changes the records, their property descriptors or their prototypes during the call` | `verifier` |

There is one `domain[i].<field>` for each modeled field that the type of the parameter declares, also one that the body reads without an effect. `writable` is there for each effect with mode `write`. The entries of one parameter follow each other, fields in modeled order. `no-interference` comes last, after the preconditions, and only when the target has a record parameter.

For a target with a record parameter, and only for it, `typed-callers` has this text: `for each parameter, every caller passes a value that inputDomain describes: a value of the listed type, or an object with the listed fields. Other fields of a declared record type are neither checked nor assumed, so two parameters count as possibly one object also when their types exclude it. The compiler does not check this for all callers`.

This matters for types such as `interface Metres { unit: "m"; value: bigint }` and `interface Feet { unit: "ft"; value: bigint }`. `unit` is not modeled. No object has both types, and TypeScript refuses `f(o, o)` with TS2345. D3 still keeps the shared case, so `result === old(b.value)` after `a.value = 1n` ends as a `VIOLATION` with one object that has only `value`. With the old text, the receipt would exclude its own witness. In the same way, `requires a === b` on these types is not vacuous. The user's remedy is `a !== b` in `requires`, which the receipt then lists as a precondition.

The prototype, other fields and extensibility do not matter for own data fields, as Node confirmed, so nothing is assumed about them. No text may say that a check of an object's shape protects a function.

## Inputs

`src/evidence/input.ts` (new) has the one internal form:

```ts
interface Input { arguments: (Value | { type: "record"; ref: string })[]; objects: InputObject[] }
interface InputObject { id: string; fields: Record<string, Value> }
```

IDs are `o0`, `o1`, ... in the order in which the arguments first use them. Every object is used. The fields of an object are exactly the modeled fields that the types of its parameters declare, together.

**In files.** A target without a record parameter keeps the list of values. A target with one has the object, here two parameters that are one object:

```json
{ "arguments": [{ "type": "record", "ref": "o0" }, { "type": "record", "ref": "o0" }],
  "objects": [{ "id": "o0", "fields": { "value": { "type": "bigint", "value": "-1" } } }] }
```

This holds for the witness file, `replay.json`, the harness and the two `witness` fields of the receipt. `witnesses.schema.json`, `replay.schema.json` and `receipt.schema.json` get the same definitions `reference`, `object` and `input`. The pattern of `ref` and `id` is `^o(0|[1-9][0-9]{0,3})$`. A field name has 1 to 1,000 characters and is not `__proto__`.

`checkInput(input, parameters)` checks what a schema cannot: number and types of arguments, IDs in order and without repeats, every reference and every object used, and the exact fields with their types. A wrong input in the witness file ends its target with `INVALID_WITNESS_FILE`; the message names the missing or extra field. In the other files it makes the bundle invalid.

**Size.** `inputText` counts each scalar argument as today, each reference as 100, each object as 100, and each field as its name, its value and 100. The limits of 128 KiB and 8 MiB stay.

The final heap has a limit of its own, because it is written into the receipt: `heapText` counts its objects and fields in the same way, and all of them together may have 128 KiB. A longer heap gives no usable result, as a longer returned value does today. Five statements `a.value = a.value * a.value;` turn 10,000 digits into 319,969.

**Equal inputs.** The key that `replay.ts` uses to skip repeats becomes the SHA-256 of the canonical JSON of the whole input. Today it is built from the values only, so it would skip an input with one shared object as a repeat of one with two equal objects. `witnessDigest` is the hash of the same canonical JSON. For a list of values it does not change.

### Signatures

Unit 1 writes these, and changes every caller and test to them. Units 2 to 5 use them as they are. `Parameter` is the type in `subset.ts`: `{ name, type: ValueType }`, or `{ name, type: "record", fields: { name, type }[] }` with the modeled fields that its type declares. `claim.inputDomain` has the same form.

```ts
// src/evidence/input.ts
type FileInput = Value[] | Input;                       // the form in files, receipts and the harness
fromFile(file: FileInput): Input;                       // a list gives objects: []
toFile(input: Input): FileInput;                        // the list when no argument is a record
checkInput(input: Input, parameters: readonly Parameter[]): string | null;
inputText(input: Input): number;                        // moves here from witness.ts, with isTooLarge
isTooLarge(input: Input): boolean;
heapText(heap: readonly InputObject[]): number;

// src/evaluate.ts; `heap` is the final heap, [] for a target without records
satisfies(requires: readonly Clause[], input: Input): boolean;
brokenClause(ensures: readonly Clause[], input: Input, returned: Value, heap: readonly InputObject[]): string | null;

// src/silver/emit.ts
entryName(parameter: number, field: number): string;    // s<i>_<n>
modelParameters(fn: FunctionIr): ModelParameter[];      // the only source of names for reading a counterexample

// src/evidence/model.ts; `entry` is null for a modeled field without an effect
type ModelParameter = { name: string; type: ValueType }
  | { name: string; type: "record"; fields: { name: string; type: ValueType; entry: string | null }[] };
readCounterexample(model: Record<string, string> | undefined, parameters: readonly ModelParameter[]): Input | null;

// src/evidence/witness.ts
readWitnesses(bytes: Uint8Array, targets: readonly { file: string; symbol: string }[]): Promise<Input[][]>;
checkWitnesses(inputs: readonly Input[], parameters: readonly Parameter[]): string | null;
candidates(fn: FunctionIr): Generator<Input>;
satisfiesInTurns(requires: readonly Clause[], input: Input): Promise<boolean>;
findInput(fn: FunctionIr, userInputs: readonly Input[], model: readonly ModelParameter[],
  runPrecondition: () => Promise<ProgramRun>): Promise<InputSearch>;
```

*   `InputSearch` gets `input?: Input`, the found input itself. `nonVacuity.witness` is `toFile(input)`. `analysis.ts` compares `search.input` with the recorded input by identity and gives it to replay, because `toFile` makes a new value.
*   `replayTarget(options: ReplayOptions): Promise<ReplayReport>` stays. In `ReplayOptions`, `model: readonly ModelParameter[]` replaces `viperNames`, `witness` and `recorded` are `Input`, and `userInputs` is `readonly Input[]`.
*   `FileInput` is the type of `ReplayRequest.inputs[]`, `ReplayRun.input`, `NonVacuity.witness`, `Replay.witness` and the argument of `witnessDigest`.
*   In `Recorded` of `verify.ts`, `witness` and `replayWitness` are `Input`. `recordedOf` in `reproduce.ts` makes them with `fromFile`.
*   An `Outcome` with `returned` or `threw` can also have `heap` (`InputObject[]`), `accesses` (`{ operation, object, field }[]`) and `agree`.

### Evaluation

`evaluate.ts` gets references. `concrete(input)` makes one JavaScript object for each input object, with a map of its entry values, and gives equal references the same one. `===` on records then compares these objects. A `field` with the state `entry` reads the entry map. With the state `current` it reads the final map in `ensures` and the entry map in `requires`. Reading a field that the map lacks throws, because D7 excludes it. A `bigint` in a field has the size limit of a `bigint` parameter.

### Witness search

Without a record parameter the order of M2 stays exactly. With one, `candidates` works on **slots**: for each parameter in order, the parameter itself when it is a scalar, or each of its modeled fields in order when it is a record. Each slot has the value list of its type. The literals for these lists also come from field writes and object literals of the body.

An **alias case** assigns each record parameter a number: the first gets 0, and each next one a number from 0 to one more than the greatest before it. Equal numbers mean one object. The cases are ordered as lists of numbers, greatest first, so `0,1,2` comes first and `0,0,0` last. When several parameters share an object and declare one field, the value of the first of them counts.

1.  **Different values.** Each slot takes the first value of its list that no earlier slot of the same type took; when there is none, the value at the position that counts those slots, starting again at 0 behind the end of the list. A slot's list can lack values that its preconditions rule out ("Witness search" of the design). This one choice of values is combined with every alias case, in order.
2.  **All values.** The choices of values in the order of M1, by the sum of positions, over all slots. Each is combined with every alias case, in order, before the next choice.

An input that was already given is left out and does not count. The limit of 1,000 inputs stays. With 7 roots, step 1 uses 877 of them. A witness that the search misses is still found by the precondition program, and a missed violation leaves `NOT_PROVED`. No proof depends on the search.

### Counterexamples

`readCounterexample` gets the names from `modelParameters`. For a record it accepts only the text `^\$Ref!val!(0|[1-9][0-9]*)$`. Equal texts are one object. The fields come from `s<i>_<n>`, read as the M1 and M2 forms of their type. A modeled field without an effect is not in the model and gets `0`, `true` or `0`, the first value of its type's fixed list: `readCounterexample` does not get the literals of the function, and no clause can read the field under this name. Where another parameter of the same object has an effect on the field, its entry value counts. The counterexample is unusable when a parameter or an entry value is missing, when a text has another form, such as `$Ref.null`, or when one location gets two different values.

`runner.test.ts` gets a program with two `Ref` parameters. It fixes this text, equal texts for one object, and the entry values, so a new Silicon version cannot change them unseen.

## Replay

The eligibility check stays as it is. It is the barrier against forged results: only functions and types in the file, a target inside the subset, and checked JavaScript. In a trial, code that replaced `Array.prototype.push` made a write disappear from the record of accesses. A target of the subset cannot do that. No text may call the harness or a `Proxy` a protection (R-SEC-04).

**Harness.** Before its first call of the target, `harness.mjs` copies the built-in functions that it needs: `Proxy`, `Reflect.get`, `Reflect.set`, `Reflect.ownKeys`, `Reflect.getOwnPropertyDescriptor` and `Object.defineProperty`. Loading the module runs no code of the project, as the eligibility check ensures. For an input with objects it runs the function twice:

1.  With plain objects. Each is `{}`, with one own property for each field, made with `defineProperty`: writable, enumerable and configurable. One object for each ID.
2.  With a new equal set of objects, each inside one `Proxy`. The `get` and `set` traps note the operation, the object and the field, then do the operation on the object. Every other trap notes `other`.

It prints one line with `returned` or `threw` of run 1, `heap` (after run 1, the fields of each object by ID, read through their descriptors), `accesses` (from run 2: each different `operation`, `object`, `field` once, in the order in which it first happened), and `agree`: whether result or error and the final heap of both runs are equal, numbers by their bits. For an input without objects it prints the line of today.

Because each access is listed once, the list is never longer than twice the number of fields.

**Judging.** The host validates each line against `replay.schema.json`. An input has no usable result when `agree` is false, an access is `other`, an object or field is not of the input, a field of the heap is missing or has another type, the heap is longer than 128 KiB, or a field differs from its entry value without a `write` in `accesses`. A thrown error other than a division by zero gives no usable result either, also when an undeclared access came before it, because the proof does not model that error (spec §8.1). A returned value longer than 128 KiB does the same. Otherwise the first of these that applies is the violation:

1.  A thrown division by zero: `division-by-zero`, as today.
2.  The first `ensures` clause that is false, evaluated with the entry heap and the final heap.
3.  The first access that no effect allows: `undeclared-access`. An access to field `f` of object `o` is allowed when an effect on `f` has a root whose argument is `o`, with mode `write` for a write. This compares objects, so a write through an alias of a writer is allowed. A write is a violation also when it does not change the value.

Objects that the function creates are not in the input, so they are never noted.

**Statuses.** The table "How a status is chosen" stays. Row 3 also covers an undeclared access. The new reason code is `EFFECT_VIOLATED`, with status `VIOLATION` and scope target. Rejected `frame`, `permission_return`, `read_effect` and `write_effect` obligations without a violation give `NOT_PROVED` / `OBLIGATION_REJECTED`. An input without a usable result is never a violation, also when its line shows an undeclared access. When no other input shows the access, replay is `failed` and a run with that rejected obligation ends as `NOT_PROVED`.

| Situation | Result |
|---|---|
| `update` with `result === old(b.value)` | `VIOLATION` / `POSTCONDITION_VIOLATED`, with both arguments `o0` |
| `a.value = a.value` with a `read` effect | `VIOLATION` / `EFFECT_VIOLATED` |
| The same in a file that cannot be replayed | `NOT_PROVED` / `OBLIGATION_REJECTED` |
| Ten branches that each write one of two records | `INCONCLUSIVE` / `TIMEOUT`, or `VIOLATION` when replay finds one |
| `requires` `a === b` and `a.value > b.value` | `INPUT_ERROR` / `VACUOUS_CONTRACT` |

## Receipt

`schemaVersion` stays 2. These parts get more values; none changes its meaning:

*   `claim.profile`: `m3`. The schema accepts `m1`, `m2` and `m3`. `check-env` prints `m3`, and `command-output.schema.json` accepts only `m3`.
*   `claim.features`: the new rule IDs and `heap.record`. A target needs `heap.record` when a parameter or a variable has a record type.
*   `claim.inputDomain`: for a record, `{ "name": "a", "type": "record", "fields": [{ "name": "value", "type": "bigint" }] }`, with the modeled fields of its type in order.
*   `claim.effects`: `{ "id": "effects[0]", "root": "a", "field": "value", "mode": "write" }` for each entry, in the order of the contract. The list is empty for `m1` and `m2`.
*   `claim.assumptions`: as above.
*   `obligations[].kind`: the four new kinds. `origin` is `contract` exactly when there is a `clauseId`.
*   `nonVacuity.witness` and `replay.witness`: the input form.
*   `replay.concreteOutcome`: for a target with a record parameter, `returned` is joined by `heap` and `accesses`, in the form that the harness prints.
*   `replay.effect`: `{ "operation": "write", "object": "o0", "field": "value" }`, only for an undeclared access. `replay.clauseId` is then `null`. When it is missing, `absent` has a reason for it only in a target with a record parameter: `no undeclared access` beside a violation, and otherwise the text that `replay.clauseId` has. A target without one gets no such entry, because `validateReceipt` compares `absent` exactly and an `m2` receipt lacks it.
*   `replay.json`: `violates` can be `undeclared-access`. The pattern becomes `^((requires|ensures)\[(0|[1-9][0-9]*)\]|division-by-zero|undeclared-access)$`. A run gets the optional `heap`, `accesses` and `agree`.

`validateReceipt` checks in addition:

*   Each witness passes `checkInput` for `claim.inputDomain`.
*   Effect IDs are in order. Each root is a record of `inputDomain`, each field is one of its fields, and no pair occurs twice.
*   There is one `frame` obligation for each effect with mode `read`, and no other.
*   There is exactly one `permission_return` obligation for each effect. The `clauseId` of these two kinds is the ID of an effect, and that of every other kind is the ID of a clause.
*   `read_effect` and `write_effect` have no `clauseId`.
*   There is a `write_effect` exactly when `claim.features` has a `write-field` rule of any type, and a `read_effect` only with a `read-field` rule of any type. The receipt has no body, so this is all that it can say about the accesses; clauses read fields without an obligation.
*   No two obligations of one kind have the same `silverSpan`.
*   A target with a record parameter has profile `m3`. One field name has one type in all records of `inputDomain` (D4). No field name is `__proto__` or longer than 1,000 characters.
*   No witness and no final heap is longer than 128 KiB.
*   A replayed violation has `heap` and `accesses` exactly for a returned value of a target with a record parameter; a thrown error has neither. The heap has the objects, fields and types of the witness. Each access names a field of one of these objects, and a field that differs from its entry value has a `write` in `accesses`.
*   The reason `EFFECT_VIOLATED` and the field `replay.effect` are there together or not at all. Two receipts keep `replay.effect` without the reason: scope `run`, where the reason of the run replaces the target's own, and a `TOOL_ERROR` for a replayed violation that contradicts the proof. The object is in the witness, the access is in `accesses`, no effect of the claim allows it, and it is the first such access in `accesses`.

`checkTargets` in `bundle.ts` compares `claim.effects` with `contracts.json`, as it does for the clauses.

**Sizes of a receipt.** A receipt, like every file of a bundle, can come from another person. What reading it costs grows with its values more than with its bytes: 100 MiB of `{},` in one list made `reproduce` end for want of memory. So before a JSON file is parsed, its `{`, `[`, `,` and `:` outside strings are counted (the values below), and the different names of its keys. The source files of a bundle are not parsed and do not count.

| Limit of a bundle | Value | Why `verify` stays within it |
|---|---|---|
| Values of `receipt.json` | 8,000,000 | A target is admitted by an estimate that is never below what it gets, and the targets of a run have 6,000,000 together. A target that ends has at most 101 diagnostics. Beside the targets are at most 303 diagnostics and 100,000 source files with their digests, which have less than 1,500,000 |
| Values of one other JSON file | 16,000,000 | `fit.ts` cuts a larger one |
| Values of all JSON files | 80,000,000 | `fit.ts` cuts results and replay records until the other files have 72,000,000. What cannot be cut has less than 25,000,000: the obligations (less than in the receipt), the contract and witness files (1 MiB each), `links.json`, and 200 results cut to 64 KiB |
| Different key names of each file, added up | 3,000,000 | The names of fields are at most 4,096 for a target and a file, and `receipt.json` has less than 1,000,000 names. `fit.ts` cuts the counterexamples of failed proofs that bring the others over 2,000,000 |

A writer counts the same way and refuses a bundle over a limit, and the reader ends with `CORRUPT_EVIDENCE` before it parses the file. The check of `validateReceipt` and `JSON.parse` run without a turn of the event loop, so Ctrl-C waits for them. In trials with 4 GiB of memory, forged bundles under these limits and over them, of up to 450 MiB, were answered in at most 16 seconds, with at most 7 seconds without a turn and at most 2.1 GiB of memory. The longest times without a turn, 6.3 to 6.7 seconds, were for one object of 2.9 million different key names, in `receipt.json` or in `links.json`; the other texts stayed at 5 seconds or less. Each check of `validateReceipt` therefore takes time about linear in the receipt: it makes a set or a map of one list before it walks another one, and `checkInput` refuses an object with fewer fields than its parameter declares before it walks them. A record of `inputDomain` also has each field name once, and `inputDomain` has at most 256 record parameters with at most 4,096 fields together. As a second barrier the schema limits these lists. No limit is below what `verify` can write:

| List | `maxItems` | Derived from |
|---|---|---|
| `claim.inputDomain` | 65,536 | A target function has at most 262,144 UTF-16 units, and a parameter takes at least 4, as `a:T,` |
| `fields` of a record parameter | 4,096 | The limit of a target on the fields of all record parameters. No `verify` before that limit could write a record claim, because `heap.record` was closed |
| `claim.effects` | 4,096 | The limit of a target |
| Witness: the values or `arguments` | 1,310 | An input has at most 128 KiB, and each argument counts at least 100 |
| Witness: `objects`, and `heap` | 256 | One object at most for each record parameter |
| Fields of one object (`maxProperties`) | 1,285 | 128 KiB, and each field counts at least 102 |
| `accesses` | 2,570 | Each read and each write of each of at most 1,285 fields of the heap, once |
| Entries of an `absent` (`maxProperties`) | 64 | The receipt has about 20 fields that can be absent at one place |

`replay.json` has no such limits: it also holds what a run without a usable result printed.

### `reproduce`

Nothing changes in the way it works. When the recorded witness is found again, what the search for an input left untried is not compared: `verify` can say that an input of the witness file needs more work than the limit, and `reproduce`, which tries the recorded witness first, does not come to it. A replay witness must cause the same violation: for an undeclared access, the same operation, object and field. The object form is compared like every other witness. In the recorded `replay.json`, each input passes `checkInput` for `claim.inputDomain`, and the first run whose `violates` is not `null` is, with a `violation_found`, the run of its witness with the same outcome and `violates`, and there is no such run with any other replay status; otherwise the target has a `bundle` difference. A bundle of receipt version 2 with profile `m1` or `m2` gives a `toolchain` difference and `undecided`, with exit code 3 as for every result of `reproduce` but `match` (§9 of the spec).

For this, `validateReceipt` must accept an old receipt byte for byte; otherwise `reproduce` answers `TOOL_ERROR` / `CORRUPT_EVIDENCE` with a `bundle` mismatch and exit code 3 before it compares the tools. Two changes would break that, and M3 avoids both: a new text of an assumption, and a new reason in `absent`, for a target without a record parameter. In a trial on 60 stored version 2 receipts, all valid today, the first made 52 invalid and the second 50.

`package.json` and `package-lock.json` get the version 0.3.0.

## Capability

`heap.record` is closed until its rules are qualified, by the procedure of M2. `CapabilityId`, `OF_TYPE` (`record`), `rules.schema.json`, `qualification.schema.json` (four capabilities), `openGatesOfCopy` and the table `FOLDERS` learn it. While it is closed, a target with a record gives `UNSUPPORTED_TYPE` when a parameter has a record type, and `UNSUPPORTED_SYNTAX` otherwise. The other gates and rules are not affected by M3's rules, but every change to `src/` needs the recorded runs again.

`FOLDERS`: `read-field` has `expressions/property-accessors` and `types/reference`; `write-field` has `expressions/assignment`; `allocate-record` has `expressions/object` and `types/object`; `equal-record`, `not-equal-record` and `conditional-record` have the folders of `equal`, `not-equal` and `conditional`.

## Measurements

All programs were written by hand after the rules above and run through the pinned runner with the present options, one at a time, on a shared 32-core computer. Times are wall times of single runs and include the start of Java. None of these runs went from TypeScript to a receipt.

**The final form of this document**, on 2026-12-24 at a load average of 27 to 40, with checks of reads and writes, frame and entry values together: 28 programs, all as expected, 1.7 to 3.9 s. They cover `update` (true, false, `a !== b` required), its precondition program, an impossible precondition, a write through a reader (also undone later, and with a known alias), an undeclared read (also with a known alias), a new object on one branch, two fields, a number field, and the first alias benchmark. In it, the first of `n` roots writes and the last one reads:

| Roots | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|
| True contract | 1.9 s | 2.8 s | 2.3 s | 3.0 s | 2.7 s | 2.6 s |
| False contract | 1.9 s | 2.2 s | 2.8 s | 2.7 s | 3.2 s | 3.9 s |

Each false contract gave a usable model in which the first and the last root were one object. The 40 programs of the true and false corpus cases have the same form; see "What was tried" under "Corpus".

**Returned permissions**, on the same day at a load average of about 37: 9 programs after `a.value = 1n; return 0n;` with the effects of `update` and the clause `result === 0n`, 2.0 to 2.9 s. Without both `ensures acc(...)` lines the method alone was proved. A second method that calls it and then writes both fields was proved with both lines, and rejected when either or both were missing. A permission that the body gave away was rejected at its `ensures` line.

**Limits**, from 85 other programs with the same permissions, frame and check of writes, without checks of reads and entry values, with 60 s. The load average was above 100 for some and 5 to 34 for others:

| Form | Proved | Timeout |
|---|---|---|
| Every one of `n` roots writes the same field once | 3: 7.9 s; 4: 15.9 s | 5 |
| One writer, `k` fields, 3 roots | 16: 19.4 s; 32: 65.7 s, which includes the start of Java | |
| One writer, `k` fields, 4 roots | 8: 19.6 s; 16: 45.6 s | 32 |
| Writes in a row through one writer | 80: 1.9 s | |
| Writes in a row through three writers in turn | 10: 45.9 s | 14 |
| New objects in one function | 40: 10.5 s | |
| `if` statements that each write through one of two writers | 6: 7.2 s; 8: 46.7 s | 10 |
| `if` statements that each write one record | 20: 41.1 s | 40 |

Ten such `if` statements took 2.0 s when `requires` said that the two records differ. The cause of the slow cases is not known.

**Not measured:** the limits above with the checks of reads, times over 60 s except where stated, and 5 or more roots with every alias case shown possible one by one. `tests/replay/` runs `verify` on records from TypeScript to a receipt; its times are not recorded here.

**The alias benchmark with the emitted programs** (`tests/backend/aliases.test.ts`, which prints these times), on 2026-12-24 at commit d2a850f, one run, on the same computer at a load average of 23 to 33. Times are wall times of single runs and include the start of Java:

| Roots | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|
| One writer, true contract | 5.3 s | 3.2 s | 4.6 s | 3.1 s | 2.5 s | 2.9 s |
| One writer, false contract | 3.6 s | 3.2 s | 3.3 s | 3.5 s | 4.5 s | 6.7 s |
| All write, true contract | 2.1 s | 2.3 s | 5.4 s | | | |
| All write, false contract | 2.0 s | 2.2 s | 7.6 s | | | |

The 22 alias cases of 2 to 4 roots, in one program, were each refuted by a counterexample of exactly this case; that run took 111 s, and the whole file 184 s.

**Many `if` statements with two written records, emitted programs**, the same day at a load average of 14 to 29. Each `if` adds 1 to `value` of `a` or of `b`: with `else` each `if` writes `a` in one branch and `b` in the other (contract `result === 0n`), without `else` the `if`s write `a` and `b` in turn (contract `a.value >= old(a.value)`).

| `if` statements | 6 | 8 | 10 | 10 with `a !== b` | 12 |
|---|---|---|---|---|---|
| With `else` | 3.7 s | 6.0 s | 14.7 s | 2.7 s | |
| Without `else` | 3.0 s | 5.9 s | 20.0 s | 2.2 s | 105.8 s |

### Alternatives that were measured

| Alternative | Result |
|---|---|
| Separate proofs for each alias case (Alternative D of the M1 design) | Not measured as a whole. The case "all different" alone took 2.0 s where the joint proof needed more than 60 s. It would need 52 proofs for five roots. The binding decision is conditional permissions, so M3 keeps them and documents the limit. |
| `--conditionalizePermissions` | Five roots that all write: 60.9 s for the true contract; six ran out of time. Not enough to change the options of every run. |
| A helper method for each write | Right in 14 of 14 programs, and 40 writes through three writers took 46 s. But five writers and eight branches ran out of time, and the program gets a call. |
| `assert perm(x.f) == write` before each access | Works and gives a model. It needs a second check for writes through a reader. The chosen text does both. |
| Entry values as extra parameters | Works. It adds clauses to the precondition. |

## Limits of one target

Parameters, fields, effects and accesses multiply each other in the checks, the program and the receipt. Without limits, a project of less than 1 MiB of source and contract made `verify` run out of memory: no target got a receipt and the temporary folder stayed. Each limit ends its target with `UNSUPPORTED` / `UNSUPPORTED_SYNTAX` and a message that names it; the other targets are judged as before. The same project made the receipt or the programs of a run longer than a bundle holds, which again left no target a result; the limits of a run end the targets that do not fit. Everything within them is tried. The largest sizes that are proved are 8 records and 32 fields.

| Limit | Value | Checked |
|---|---|---|
| Effects of a contract | 4,096 | Before anything of the function is read |
| Record parameters | 256 | After the parameter types, before the body |
| Modeled fields | 4,096 | Before the fields are collected |
| Fields of all record parameters together, a shared type counted for each parameter | 4,096 | Before any list for each parameter |
| Names of those fields: for each, the UTF-16 units of the parameter's name and the field's | 262,144 | With the row above |
| Text of the Viper program of one target | 64 MiB, the limit of one file of a bundle, which holds it. The runner has no limit of its own. | Before each part is added to the text |
| Text of the Viper programs of one run | 256 MiB, half of all files of a bundle. They stay in memory until the bundle is written. | Before a program is kept |
| Bytes of one target in `receipt.json`, as estimated before its proof | 16 MiB | Before the first proof of the target |
| Values of all targets in `receipt.json`, as estimated | 6,000,000 together. A receipt has about 20 bytes to a value or more, so the bytes are reached first | Before the first proof of a target |
| Bytes of all targets in `receipt.json`, without the long values of their results | 80 MiB together, of which the last 8 MiB are for targets of at most 1 MiB; the file may have 185 MiB | Before the first proof of a target |
| Clauses (`requires` and `ensures`) | 1,000 for a target, 10,000 for a run, the targets with the fewest taken first | Before any clause is parsed |

The arithmetic:

*   The receipt and the assumptions have one entry for each field of each record parameter, with both names. At most 4,096 entries and 262,144 units of names make several MiB for one target: one that reads a record of 4,096 fields has 4.9 MiB. The bound on effects and modeled fields alone would allow 256 × 4,096 entries of up to 1,000 units each.
*   100 such targets would not fit `receipt.json`, and a run without a receipt loses every result. So before the first proof of a target, `verify` estimates what the target adds: the bytes of its claim and of its obligations, each at its longest, and an upper bound of the rest, which is the members that run, two witnesses, and the heap, accesses and returned value of a replay, all of the shape that `inputDomain` and the return type give. A target over 16 MiB ends, and so does one that does not fit what the targets before it have left of 80 MiB. A target that ends keeps nothing of its program or obligations.
*   What decides about a target depends only on the input: project, contracts and options. The targets before it count with their estimates and not with what their proofs and replays gave, which can differ in `reproduce`. The 80 MiB leave out the long `bigint` values of the results, at most 512 KiB for a target: counted for each target, about 85 small targets would fill a limit that 100 of them pass. For each target that is still to come, 64 KiB are kept, because it can end with its diagnostics alone.
*   16 MiB: a target of the largest sizes that are proved has less than 1 MiB. A function of 262,144 units can have 40,000 obligations, which are about 30 MiB, far above the sizes that are proved. 80 MiB for the targets and 75 MiB for the long values of 100 targets leave 30 MiB of the 185 for what the run has beside its targets.
*   The last 8 MiB of the 80 are for targets of at most 1 MiB, and the same holds for the 256 MiB of programs. So large targets that stand before a small one cannot take its place: a small target is lost only when the targets before it have more than 72 MiB and the small ones among them filled the rest.
*   Each clause is parsed as a file of its own. 50,000 clauses took 26 seconds and 0.9 GB, and 250,000 ended without a receipt at 2.9 GB. A contract of one function has a few clauses.
*   The output escapes the characters that could control a terminal as `\uXXXX`, so one byte of a message can print as six. Six times what the limits above allow (100 targets × 40 KiB of diagnostics, 1 MiB of the run's, and the names of a contract file of 1 MiB) is under 40 MB. 100 targets with messages of DEL characters gave about 20 MB. Nothing that Viper-TS does reads the output back, so it needs no smaller limit.
*   `replay.json` is written without spaces. `contracts.json` and `witnesses.json` have 1 MiB at most, and `links.json` depends on the project only.
*   One field list is kept for each record type and not one for each parameter, and each record type is looked at once. The work of the checks then grows with the declarations, not with their number times that of the fields.
*   The check of an access names every record parameter and every root of its field, at most 256 of each. A function of 262,144 units can hold about 40,000 accesses, so the text can still reach gigabytes, which is why the program is counted while it is written.
*   The permissions of one field are at most 256 lines of at most 256 comparisons.

## What a run writes and keeps

Every part of the bundle and of the output of `verify`, with who decides how long it is. The programs, logs and results of a run are also what it keeps in memory.

| What | Who controls its size | Bound for one target | Bound for one run | Test (`tests/unit/`) |
|---|---|---|---|---|
| `receipt.json`, `targets[].target` | `contracts.json` | The contract file | 1 MiB | `contracts.test.ts` |
| `targets[].diagnostics` | Names in the project, the contract, the tools | 101 entries, 40 KiB, 500 units each | 4 MiB | `verify.test.ts`: a very long name; the diagnostics of one target have a limit |
| `targets[].claim`, `obligations` | Source and contract | 16 MiB with the rest of the target | 80 MiB for all targets | `verify.test.ts`: too long a receipt; a target over its share |
| `targets[].backend` | Members of the program; the runner, which is a trusted tool | In the 16 MiB | In the 80 MiB | `verify.test.ts`: a result does not fit |
| `nonVacuity.witness`, `replay.witness`, `replay.concreteOutcome`, `trace.input`, `trace.first.state` | Contract, witness file, proofs, function | 768 KiB | 75 MiB beside the 80 | `verify.test.ts`: a returned value counts; `bundle.test.ts`: a receipt over 64 MiB |
| `targets[].nonVacuity` and `replay`, the other fields, and `absent` | Fixed texts | In the 16 MiB | In the 80 MiB | `receipt.test.ts` |
| `diagnostics` of the run | The compiler, paths of the project | | 303 entries, 1 MiB | `verify.test.ts`: the diagnostics of one target have a limit |
| `inputs.dependencyDigests`, `artifacts` | The number and names of the source files | 8 files | 100,000 files, paths of 4,096 bytes; `receipt.json` 185 MiB | `bundle.test.ts`: paths |
| `inputs`, `options`, `toolchain`, `confinement`, the run's `absent` | Host and lock file | | Some KiB | `receipt.test.ts` |
| Output on standard output | Contract file, and the diagnostics of the run and of each target | | Under 40 MB: 100 targets, each with its diagnostics as in the receipt, and the run's diagnostics | `verify.test.ts`: a very long name |
| `contracts.json`, `witnesses.json` | The user | | 1 MiB each | `verify.test.ts`: a contract file that breaks its size |
| `source/`, `links.json` | The project | | 64 MiB of source; `links.json` 64 MiB | `snapshot.test.ts`, `bundle.test.ts` |
| `toolchain.json` | Lock file | | Some KiB | `verify.test.ts` |
| `program.vpr`, `precondition.vpr` | Source and contract | 64 MiB | 256 MiB together | `verify.test.ts`: the programs of one run |
| `obligations.json` | Source and contract | Less than the target in the receipt | Less than 80 MiB | `verify.test.ts`: a target over its share |
| `log.txt`, `precondition-log.txt` | The runner's output | 16 MiB each | 64 KiB each when the total is over | `verify.test.ts`: a long log |
| `runner-result.json`, `precondition-result.json` | The errors and counterexamples of a proof | 64 MiB each | One error when the proof failed and the total is over | `verify.test.ts`: a long result |
| `replay.json` | The inputs (8 MiB of text) and what the function printed (16 MiB) | 64 MiB | The run of a violation, or none, when the total is over | `verify.test.ts`, `reproduce.test.ts`: a replay record |
| All files | | | 512 MiB | `bundle.test.ts`: a total over the limit |

When the files together would be over 512 MiB, or a limit on the values or key names of the JSON files ("Sizes of a receipt"), `src/evidence/fit.ts` makes them smaller in the order of the last column but one: replay records, then logs, then results. It changes no status or reason, and a line of each changed target says what was left out. A cut `replay.json` or result also has `"cut": true`, which older readers refuse as an unknown field and older files do not have. A log has a line in the place of its middle, and so does a result that is not whole JSON, which stays unreadable. A `match` does not confirm these marks or the lines about files that were cut: `reproduce` compares them with nothing, so a bundle whose whole files are marked as cut can give `match`. A replay without a violation whose runs are left out is `failed`. `reproduce` compares such a line with nothing, and takes the replay as one that did not finish.

A run has no receipt only in these cases:

*   The list of the source files or of the links does not fit: more than the limits of the paths of a bundle, `links.json` over 64 MiB, or `receipt.json` over 185 MiB, which needs more than 30 MiB beside the targets. `EVIDENCE_WRITE_FAILED`.
*   The files are over 512 MiB also after all that can be left out: programs of 256 MiB, 64 MiB of source, a full receipt and the runs of many violations with values of 128 KiB together. `EVIDENCE_WRITE_FAILED`.
*   The bundle cannot be written: `--out` exists, the disk is full, or the run is interrupted.
*   `verify` is ended for want of memory, for example by a source file of many megabytes (`doc/support.md`).
*   The command line is not understood: `INVALID_ARGUMENTS`.
*   An error that nothing else handles: the last handler of `src/cli.ts` prints `TOOL_ERROR` / `INTERNAL_ERROR`.

## Known limits

These go into `doc/support.md`:

*   Up to 8 records of which one is written, 4 records that are all written, and 80 writes through one record worked in the default time.
*   Expect timeouts from 5 records that all write the same field, about 10 writes in turn through three records, about 8 branches that write one of two records, and 32 fields with 4 records.
*   What helps: `a !== b` in `requires` when that is meant, a function split in two, a longer `--timeout-ms`.
*   After `a.flag = true; b.flag = false;`, TypeScript reports TS2367 for `a.flag === false`, because it does not see that `a` and `b` can be one object. The run then ends with `TYPE_ERROR`. Write `!a.flag`.
*   TypeScript reports TS2367 for `a === b` when the two types have different required fields. Such a comparison works in a clause but not in the function.
*   Records are not results, fields hold only `bigint`, `boolean` and `number`, and a target with records says nothing about frozen objects, getters, proxies and inherited fields.
*   Two parameters count as possibly one object even when fields that the function does not use exclude it, such as `unit: "m"` and `unit: "ft"`. A `VIOLATION` can then rest on an object that no typed caller can pass. Write `a !== b` in `requires`.

## Files

Paths are relative to the repository. "Unit" is the unit under "Order of work" that changes the file.

| File | Action | Unit | What and why |
|---|---|---|---|
| `src/frontend/records.ts` | Create | 1 | `RecordType`, `readRecordType`, the comparison of two record types, the modeled fields. |
| `src/frontend/effects.ts` | Create | 1 | `checkEffects`, and the test whether an effect covers a root and field. |
| `src/frontend/subset.ts` | Modify | 1 | The accepted forms, their rejections and spans, the types of record variables. `Parameter.type` can be `record`, with `fields`. Field names never go to `identifier`. |
| `src/frontend/contracts.ts` | Modify | 1 | Spans of effects. `a.f`, records and `old` in clauses, after `checkEffects`. |
| `src/frontend/capabilities.ts` | Modify | 1 | `heap.record`. |
| `src/evidence/input.ts` | Create | 1 | `Input`, `checkInput`, the two file forms, the canonical JSON, `inputText`, `heapText`. |
| `src/verify.ts` | Modify | 1 | `Recorded` takes inputs. |
| `src/lower/ir.ts` | Modify | 1 | The nodes under "Typed form". |
| `src/lower/lower.ts` | Modify | 1 | `ruleFor` with `record`. In unit 1 the new nodes throw `records are not built yet`. |
| `src/evidence/receipt.ts` | Modify | 1, then 4 | Unit 1: the types, because units 2 to 4 share them. Unit 4: `assumptionsOf` and the checks. |
| `semantics/rules.json`, `semantics/qualification.json` | Modify | 1 | The six rules. The gate `heap.record`, closed. |
| `schemas/rules.schema.json`, `schemas/qualification.schema.json`, `schemas/receipt.schema.json`, `schemas/obligations.schema.json`, `schemas/replay.schema.json`, `schemas/witnesses.schema.json` | Modify | 1 | The values under "Inputs", "Receipt" and "Capability". |
| `src/lower/lower.ts`, `src/lower/temporaries.ts` | Modify | 2 | Lowering, the variable of a shorthand, the entry state, "Order of evaluation". |
| `src/silver/emit.ts` | Modify | 1, then 2 | Unit 1: `entryName` and `modelParameters`. Unit 2: fields, permissions, checks, frame, `new`, entry values, both programs. |
| `src/silver/obligations.ts` | Modify | 2 | The four kinds, their order, and the reason in the comparison. |
| `src/evaluate.ts` | Modify | 1, then 3 | Unit 1: "Signatures". Unit 3: references and the two heaps. |
| `src/evidence/witness.ts` | Modify | 1, then 3 | Unit 1: "Signatures". Unit 3: slots, alias cases, the witness file. |
| `src/evidence/model.ts` | Modify | 1, then 3 | Unit 1: "Signatures". Unit 3: references and entry values. |
| `src/evidence/harness.mjs` | Modify | 3 | Objects, two runs, accesses. |
| `src/evidence/container.ts` | Modify | 1, then 3 | Unit 1: "Signatures". Unit 3: the input form and the new line. |
| `src/evidence/replay.ts` | Modify | 1, then 3 | Unit 1: "Signatures". Unit 3: the key of an input, judging with the final heap and the accesses. |
| `src/analysis.ts` | Modify | 1, then 4 | Unit 1: "Signatures". Unit 4: passes effects, fields and names on. Profile, `effects`, `inputDomain`, the accesses of the body. |
| `src/decision.ts` | Modify | 4 | `EFFECT_VIOLATED`. A rejected `permission_return` makes replay due, like a rejected `frame`. |
| `src/reproduce.ts` | Modify | 1 | "Signatures". |
| `src/evidence/fit.ts` | Create | 4 | What is left out of the saved files when all of them are over the limit of a bundle. |
| `src/evidence/bundle.ts`, `src/reproduce.ts` | Modify | 4 | The comparison of effects and of an undeclared access, and the checks of the recorded `replay.json`. |
| `src/toolchain.ts`, `schemas/command-output.schema.json` | Modify | 4 | Profile `m3`. |
| `schemas/corpus.schema.json` | Modify | 5 | The category `heap`. |
| `corpus/manifest.json`, `corpus/cases/<id>/`, `corpus/test262.json` | Modify, create | 5 | The cases below and the four folders of Test262. |
| `tests/corpus/harness.ts`, `tests/corpus/corpus.test.ts` | Modify | 5, then 6 | Unit 6: the test that each copy in `tests/backend/fixtures/heap.ts` equals its corpus case. Unit 5: At least 200 cases, at least 15 with `heap`, among them one of each group except `open`. `heap.` is a prefix of capabilities. `REPRODUCED` also has `true-heap-update` and `false-heap-update`. |
| `package.json`, `package-lock.json` | Modify | 6 | Version 0.3.0. |
| `.github/workflows/ci.yml` | Modify, if needed | 6 | The time of the job `proof` stays 180 minutes. If its first run takes more than 120, it becomes 240. |
| `doc/viper-ts-design.md`, `doc/viper-ts-m2-design.md`, `doc/viper-ts-m3-design.md`, `doc/support.md`, `README.md` | Modify | 6 | "Changes to other documents", and the measured benchmark in this one. |

The runner in Scala, `toolchain.lock.json`, `semantics/bigint.vpr`, `semantics/number.vpr` and the other schemas do not change.

## Tests

### Unit tests

| File | Action | Unit | What |
|---|---|---|---|
| `tests/unit/m1-programs.test.ts`, `tests/unit/fixtures/m1-programs.json` | Unchanged | All | The hashes are those of the start commit in every unit. |
| `tests/unit/records.test.ts` | Create | 1 | Each accepted declaration: interface, literal, inline, alias of an alias, imported type, `readonly`, unused fields of other types, unused method. Each refused one in "Still refused". Merged interfaces, an interface beside a `const` or a namespace, a name `__proto__`, 101 aliases, `{}`, an empty interface and a type with only a method. Modeled fields in order. |
| `tests/unit/effects.test.ts` | Create | 1 | Each row under "Effects" with its span, also with an escaped string. An effect on a string field, an optional field and a method of a record. `write` on a `readonly` field and an unused effect pass. |
| `tests/unit/subset.test.ts` | Modify | 1 | Each accepted form, each refused form with reason and span, the six neighbors below, `a.constructor`, `a.v\u0061lue`, `{ value }` where a variable and a field have one name, two types that disagree, a conditional of two different record types, with its span. `{ value: bigint; name: string }` with an effect on `name` passes here, because the contract check refuses it. The case "effects and invariants are not supported" keeps only `invariants`. |
| `tests/unit/contracts.test.ts` | Modify | 1 | A field without an effect, and the message. `old(a.value)`, `old(a) === a`, `result === a`, `a === 1n`, `a["value"]`, a literal, a parameter that is not a record. |
| `tests/unit/input.test.ts` | Create | 1 | Both forms. Each fault: repeated ID, wrong order, unknown and unused object, missing and extra field, wrong type, `__proto__`. The canonical JSON differs between one shared and two equal objects. |
| `tests/unit/values.test.ts` | Modify | 1 | The three profiles. |
| `tests/unit/evaluate.test.ts`, `tests/unit/witness.test.ts`, `tests/unit/model.test.ts`, `tests/unit/replay.test.ts`, `tests/unit/value-types.test.ts`, `tests/unit/verify.test.ts`, `tests/unit/reproduce.test.ts` | Modify | 1 | The calls use "Signatures", with `objects: []`. No assertion about a value changes. |
| `tests/unit/lower.test.ts` | Modify | 2 | Each new node. `old` gives the state `entry`, also below operators. An assigned record parameter gets a copy, and clauses use the parameter. `{ value }` in a block that declares its own `value`, and outside of it, uses the right variable. |
| `tests/unit/temporaries.test.ts` | Modify | 2 | A log of the order in which fields are read in Node equals the order in the typed form, for `&&`, `\|\|`, `? :`, a write whose right side reads the same field, and a literal. |
| `tests/unit/emit.test.ts`, `tests/unit/fixtures/examples.ts` | Modify | 2 | The program above, byte for byte. Each rule and statement, added at the end of the lists. Roots of three types, a parameter without an effect, no record parameter, two names that become equal after the replacement of characters. A `Ref` is assigned only from a `Ref` variable, a conditional or `new`. The text at the `silverSpan` of each `permission_return` is a whole `ensures acc(...)` line, with and without a condition. No program contains `assume`, `inhale` or `exhale`. Viper's `==` on two numbers is only in frame clauses. |
| `tests/unit/alias-cases.test.ts` | Create | 2 | For 2 to 7 roots and each of the 2, 5, 15, 52, 203 and 877 cases, the conditions in the program are evaluated: exactly one holds for each object. |
| `tests/unit/obligations.test.ts` | Create | 2 | Each kind matches only its error, reason and position. Each error under "Errors that match nothing" stays unmatched. |
| `tests/unit/evaluate.test.ts` | Modify | 3 | `old` against the final heap, identity, a shared object, `-0` and NaN in fields. |
| `tests/unit/witness.test.ts` | Modify | 3 | The exact first inputs for one, two and three records, the order of alias cases, no repeats, 1,000 inputs, and the unchanged order without records. |
| `tests/unit/model.test.ts` | Modify | 3 | Shared and separate objects, `$Ref.null`, a missing entry value, two values for one location, a field without an effect. |
| `tests/unit/replay.test.ts` | Modify | 3 | Each cause of "no usable result", with a final heap of exactly 128 KiB and one byte more. The three violations and their order. A write through an alias of a writer is allowed. A write of the same value through a reader is a violation. A file with a class, a call at the top level or an import stays refused. |
| `tests/unit/decision.test.ts`, `tests/unit/receipt.test.ts`, `tests/unit/bundle.test.ts`, `tests/unit/reproduce.test.ts`, `tests/unit/toolchain.test.ts`, `tests/unit/cli.test.ts`, `tests/unit/verify.test.ts` | Modify | 4 | Each new check with one receipt that breaks it. The assumptions of a proof and of a violation are the same. A changed effect and a removed assumption are found. A missing and a second `permission_return` are refused. A rejected one gives `NOT_PROVED` without a violation, and `VIOLATION` when replay finds one for a clause that was rejected in the same run. |
| `tests/unit/fixtures/m2-bundles/` | Create | 4 | Two whole bundles that `verify` wrote at the start commit, one `PROVED` and one `VIOLATION`, without a change by hand. |
| `tests/unit/analysis.test.ts` | Create | 4 | The accesses of each node of the typed form. |
| `tests/unit/receipt.test.ts`, `tests/unit/reproduce.test.ts` | Modify | 4 | `validateReceipt` accepts the receipts of both stored bundles. `reproduce` on each gives the `toolchain` difference and exit code 3. No assumption excludes the witness: the `VIOLATION` of `false-heap-tagged-types` with one shared object is accepted with the text of `typed-callers` for records and refused with the other text. |
| `tests/unit/value-types.test.ts` | Modify | 6 | `record` has an emitter name, slots, a counterexample text and a way through the harness. |
| `tests/unit/qualification.test.ts`, `tests/unit/helpers/qualification.ts`, `tests/unit/helpers/gates.ts` | Modify | 1, then 6 | The capability and the folders. Unit 6: the tests that qualify the rules. |

### Backend tests

All belong to unit 2, except `runner.test.ts` (unit 1). Unit 5 creates the corpus folders at the same time, so these tests do not read them: `tests/backend/fixtures/heap.ts` (create) holds the TypeScript, effects and contract of every case under "True contracts" that has a record parameter, and of each false case that is named here, copied from the tables under "Corpus". Unit 6 adds a test to `tests/corpus/corpus.test.ts` that each copy has the source, effects and clauses of its corpus case.

*   **`tests/backend/runner.test.ts`**: the text of references, see "Counterexamples".
*   **`tests/backend/heap-values.test.ts`** (create) takes TypeScript to Silicon and compares with Node. For the true functions of `fixtures/heap.ts` with one to three record parameters, and for every alias case with two sets of values, Node gives the result and the final fields. One method fixes the input in `requires` and claims exactly these values, numbers as in the M2 design. It must be proved. The same with one wrong value must be rejected.
*   **`tests/backend/heap-faults.test.ts`** (create) changes the emitted text in one place. The correct program must have the right result and the changed one the wrong result, which shows that the program detects the fault:

    | Fault | Program |
    |---|---|
    | The second permission without its condition | `false-heap-update` |
    | The third permission compared only with the first root | Three roots that are all `w`, requires `a !== b` and `b === c`, body `b.value = 1n; return 0n;`, false claim `c.value === old(c.value)` |
    | `v0_a != v1_b` added to `requires` | `false-heap-update` |
    | `old` left out of a clause | `false-heap-old` |
    | A write sent to the other root | `true-heap-swap` |
    | No check of a write | `false-heap-write-restored` |
    | No check of a write and no frame | `false-heap-write-reader`, with `a.value = 1n` as the body |
    | `js_num_eq` in the frame | A number field with `requires b.value === 0`, read effect, no check of the write, and `b.value = 0` |
    | The parameter `v0_a` in place of `new(...)` | `false-heap-allocate-same` |
    | The first `ensures acc(...)` left out, then the second | `(a: Cell, b: Cell)` `a.value = 1n; return 0n;` with `w a.value`, `w b.value` and `result === 0n`, behind a second method that has the same `requires`, calls the first one and then writes `0` to `a.value` and `b.value`. The correct program is proved. The changed one is rejected in the second method only, with `assignment.failed` and `insufficient.permission`. Both roots write: a frame of `b.value` would read the field whose permission is gone, and Silicon would already find the first method ill-formed (`not.wellformed`, then `call.failed` in the second). |

    The second method exists only in this test. A program of `emit.ts` contains only calls of proved functions, see the M4 design.

*   **`tests/backend/aliases.test.ts`** (create) is the alias benchmark. For 2 to 7 roots, with one writer, it proves the true contract and rejects the false one. For 2 to 4 roots it does the same when every root writes once. For 2 to 4 roots it shows, for each alias case, that a false claim is rejected with a counterexample of exactly this case. The time limit is 600 s for each run. The test prints each time. Unit 6 writes them into "Measurements".
*   **`tests/backend/proof.test.ts`, `fixtures/shapes.ts`, `fixtures/together.ts`**: the new expression forms inside each other form, by position, and these clauses with their real meaning: `a.open`, `old(a.open)`, `a === b`, `a !== b`, `!a.open`, `a.value < 0n`, `old(a.value) < 0n`, `old(a.value) + 1n === a.value`, `(p ? a : b) === a`, `a === b ? a.open : old(b.open)`, and a frame and a returned permission with and without a condition.
*   **`tests/backend/statement-values.test.ts`**: `write-field` and `allocate-record`, with the faults "write left out", "fields of a literal exchanged" and "one object for two literals".
*   **`tests/backend/rule-values.test.ts`**: `read-field`, `equal-record`, `not-equal-record` and `conditional-record`, each with a wrong rule: another field of the same type, `!=`, `==`, and exchanged sides.

### Replay tests

Unit 3: `tests/replay/container.test.ts` sends one shared object, two objects, `-0` and NaN in fields, and a field named `then`, `toJSON` and `constructor` through the real container, with Podman and with Docker.

Unit 6: `tests/replay/replay.test.ts` shows a violation that needs one shared object, an undeclared write of the same value, an undeclared read, and one from the witness file after a timeout. `tests/replay/reproduce.test.ts` repeats one proved and one false bundle, and finds a reference changed from `o0` to `o1`, a changed effect and a removed assumption.

### Corpus

M3 adds 70 cases to the 157, each with the category `heap`. The 40 true and false functions pass the pinned compiler with `strict`. The functions are named `f` and exported, the files are `src.ts`, and `tsconfig.json` is that of `true-abs`. `Cell` is `interface Cell { value: bigint }`; in the cases marked "number", its field is a `number`. The result is `bigint` unless stated. Effects are written as `w a.value` and `r b.value`.

**True contracts, expected `PROVED`:**

| ID | Function | Effects and contract |
|---|---|---|
| `true-heap-update` | `(a: Cell, b: Cell)` `a.value = a.value + 1n; return b.value;` | `w a.value`, `r b.value`; `a === b ? result === old(b.value) + 1n : result === old(b.value)` |
| `true-heap-swap` | `(a: Cell, b: Cell)` `const t = a.value; a.value = b.value; b.value = t; return 0n;` | `w a.value`, `w b.value`; `a.value === old(b.value)`; `b.value === old(a.value)` |
| `true-heap-same-object` | `(a: Cell, b: Cell)` `a.value = 5n; return b.value;` | `w a.value`, `r b.value`; requires `a === b`; `result === 5n` |
| `true-heap-local-alias` | `(a: Cell)` `const c = a; c.value = c.value + 1n; return a.value;` | `w a.value`; `result === old(a.value) + 1n` |
| `true-heap-branch-write` | `(a: Cell, b: Cell, p: boolean)` `if (p) { a.value = 1n; } else { b.value = 2n; } return a.value;` | `w a.value`, `w b.value`; `!p \|\| result === 1n`; `p \|\| a === b \|\| result === old(a.value)`; `p \|\| a !== b \|\| result === 2n` |
| `true-heap-allocate` | `(a: Cell)` `const c = { value: a.value }; c.value = c.value + 1n; return c.value;` | `r a.value`; `result === old(a.value) + 1n`; `a.value === old(a.value)` |
| `true-heap-fresh-identity` | `(a: Cell): boolean` `const c: Cell = { value: 1n }; const d: Cell = { value: 1n }; return c !== d && c !== a;` | No effects; `result` |
| `true-heap-two-fields` | `interface Account { balance: bigint; open: boolean; owner: string }`, `(a: Account, n: bigint)` `if (a.open && n > 0n) { a.balance = a.balance + n; } return a.balance;` | `w a.balance`, `r a.open`; `a.open === old(a.open)`; `!(old(a.open) && n > 0n) \|\| result === old(a.balance) + n`; `old(a.open) && n > 0n \|\| result === old(a.balance)` |
| `true-heap-number-frame` | number, `(a: Cell, b: Cell)` `a.value = b.value; return 0n;` | `w a.value`, `r b.value`; `old(b.value) === old(b.value) \|\| a.value !== a.value` |
| `true-heap-two-types` | `interface Left { id: bigint; value: bigint }`, `interface Right { tag: bigint; value: bigint }`, `(a: Left, b: Right)` `a.value = 2n; b.value = 3n; return a.value;` | `w a.value`, `w b.value`; `a === b ? result === 3n : result === 2n` |
| `true-heap-reassigned-parameter` | `(a: Cell, b: Cell)` `a = b; a.value = 7n; return b.value;` | `r a.value`, `w b.value`; `result === 7n`; `a === b \|\| a.value === old(a.value)` |
| `true-heap-guarded-read` | `(a: Cell, b: Cell)` `if (a === b && a.value > 0n) { return 1n; } return 0n;` | `r b.value` only; `result === (a === b && b.value > 0n ? 1n : 0n)` |
| `true-heap-conditional` | `(a: Cell, b: Cell, p: boolean)` `const c = p ? a : b; c.value = 9n; return p ? a.value : b.value;` | `w a.value`, `w b.value`; `result === 9n` |
| `true-heap-early-return` | `(a: Cell)` `if (a.value < 0n) { a.value = 0n; return 0n; } return a.value;` | `w a.value`; `result >= 0n`; `a.value === result` |
| `true-heap-three` | `(a: Cell, b: Cell, c: Cell)` `a.value = 1n; return b.value + c.value;` | `w a.value`, `r b.value`, `r c.value`; `result === (a === b ? 1n : old(b.value)) + (a === c ? 1n : old(c.value))` |
| `true-heap-maybe-fresh` | `(a: Cell, p: boolean)` `let c = a; if (p) { c = { value: 1n }; } c.value = 5n; return c.value;` | `w a.value`; `result === 5n`; `a.value === (p ? old(a.value) : 5n)` |
| `true-heap-shorthand` | `(n: bigint)` `const value = n + 1n; const c = { value }; return c.value;` | No effects; `result === n + 1n` |
| `true-heap-shorthand-shadowed` | `(n: bigint, p: boolean)` `const value = n; let c: Cell = { value }; if (p) { const value = n + 1n; c = { value }; } return c.value;` | No effects; `result === (p ? n + 1n : n)` |
| `true-heap-tagged-types` | `interface Metres { unit: "m"; value: bigint }`, `interface Feet { unit: "ft"; value: bigint }`, `(a: Metres, b: Feet)` `a.value = 1n; return b.value;` | `w a.value`, `r b.value`; requires `a !== b`; `result === old(b.value)` |

**False contracts.** Expected `VIOLATION` / `POSTCONDITION_VIOLATED`, except where the last column names another reason:

| ID | Function | Effects and contract | An input that breaks it |
|---|---|---|---|
| `false-heap-update` | As `true-heap-update` | `result === old(b.value)` | One object |
| `false-heap-always-same` | As `true-heap-update` | `result === old(b.value) + 1n` | Two objects |
| `false-heap-swap-lost` | `a.value = b.value; b.value = a.value; return 0n;` | Both `w`; `b.value === old(a.value)` | Two objects with `0`, `1` |
| `false-heap-write-reader` | `(a: Cell)` `a.value = a.value; return 0n;` | `r a.value`; `result === 0n` | Any. `EFFECT_VIOLATED` |
| `false-heap-write-restored` | `(a: Cell)` `const t = a.value; a.value = t + 1n; a.value = t; return 0n;` | `r a.value`; `a.value === old(a.value)` | Any. `EFFECT_VIOLATED` |
| `false-heap-undeclared-write` | `interface Pair { count: bigint; value: bigint }`, `(a: Pair)` `a.count = 0n; return a.value;` | `r a.value`; `result === old(a.value)` | Any. `EFFECT_VIOLATED` |
| `false-heap-undeclared-read` | `(a: Cell, b: Cell)` `a.value = 1n; return b.value;` | `w a.value`; `a.value === 1n` | Two objects. `EFFECT_VIOLATED` |
| `false-heap-old` | As `true-heap-local-alias` | `result === old(a.value)` | Any |
| `false-heap-distinct` | `(a: Cell, b: Cell): boolean` `return a !== b;` | No effects; `result` | One object |
| `false-heap-final-state` | `(a: Cell)` `a.value = 1n; return 0n;` | `w a.value`; `a.value === old(a.value)` | `0` |
| `false-heap-allocate-same` | `(a: Cell): boolean` `const c = { value: a.value }; return c === a;` | `r a.value`; `result` | Any |
| `false-heap-two-types` | As `true-heap-two-types` | `result === 2n` | One object |
| `false-heap-zero-sign` | number, `(a: Cell): number` `a.value = 0; return a.value;` | `w a.value`; requires `a.value === 0`; `1 / result === 1 / old(a.value)` | `-0` |
| `false-heap-branch-write` | As `true-heap-branch-write` | `a.value === 1n` | `p` is `false` |
| `false-heap-three` | As `true-heap-three` | Requires `a !== b`; `c.value === old(c.value)` | `a` and `c` are one object |
| `false-heap-division` | `(a: Cell, n: bigint)` `return n / a.value;` | `r a.value`; `a.value === old(a.value)` | `0`. `RUNTIME_ERROR` |
| `false-heap-conditional` | As `true-heap-conditional` | `a.value === 9n` | Two objects, `p` is `false` |
| `false-heap-shorthand` | `(n: bigint)` `const value = n; const c = { value }; c.value = c.value + 1n; return c.value;` | No effects; `result === n` | Any |
| `false-heap-fresh-write` | As `true-heap-maybe-fresh` | `a.value === old(a.value)` | `0`, `p` is `false` |
| `false-heap-shorthand-shadowed` | As `true-heap-shorthand-shadowed` | `result === n` | `p` is `true` |
| `false-heap-tagged-types` | As `true-heap-tagged-types` | Without `requires` | One object with `0` |

In `false-heap-three`, the effect on `c` is `r c.value`: the claim is false because `a.value` may be written.

**Unsupported or invalid.** Unless stated, the function is `(a: Cell): bigint` with `return a.value;`, the effect `r a.value` and the clause `result === a.value`:

| ID | Change | Expected |
|---|---|---|
| `reject-heap-nested` | `interface Box { inner: Cell }`, `(a: Box)` `const c = a.inner; return 0n;`, no effects, `result === 0n` | `UNSUPPORTED_TYPE` |
| `reject-heap-optional` | `{ value?: bigint }`, `(a)` `if (a.value === 0n) { return 0n; } return 1n;`, `result >= 0n` | `UNSUPPORTED_TYPE` |
| `reject-heap-class` | `class Cell { value: bigint = 0n }` | `UNSUPPORTED_TYPE` |
| `reject-heap-extends` | `interface Base { value: bigint }`, `interface Cell extends Base {}` | `UNSUPPORTED_TYPE` |
| `reject-heap-generic` | `(a: Readonly<Cell>)` | `UNSUPPORTED_TYPE` |
| `reject-heap-union` | `(a: Cell \| null, b: Cell)` `return b.value;`, `r b.value`, `result === b.value` | `UNSUPPORTED_TYPE` |
| `reject-heap-index-signature` | `{ value: bigint; [name: string]: bigint }` | `UNSUPPORTED_TYPE` |
| `reject-heap-conflict` | `(a: Cell, b: { value: number })` | `UNSUPPORTED_TYPE` |
| `reject-heap-returned` | `(a: Cell): Cell` `return a;`, no effects, `result === a` | `UNSUPPORTED_TYPE` |
| `reject-heap-condition` | `return a ? 1n : 0n;`, no effects, `result === 1n` | `UNSUPPORTED_TYPE` |
| `reject-heap-element-access` | `return a["value"];` | `UNSUPPORTED_SYNTAX` |
| `reject-heap-compound` | `return a.value += 1n;`, `w a.value`. Until [viper-ts-updates-design.md](viper-ts-updates-design.md): `a.value += 1n;` as a statement | `UNSUPPORTED_SYNTAX` |
| `reject-heap-spread` | `const c = { ...a }; return c.value;` | `UNSUPPORTED_SYNTAX` |
| `reject-heap-computed-name` | `const c = { ["value"]: 1n }; return c.value;`, `result === 1n` | `UNSUPPORTED_SYNTAX` |
| `reject-heap-getter` | `const c = { get value() { return 1n; } }; return c.value;`, `result === 1n` | `UNSUPPORTED_SYNTAX` |
| `reject-heap-proto` | `const c = { __proto__: a, value: 1n }; return c.value;`, `result === 1n` | `UNSUPPORTED_SYNTAX` |
| `reject-heap-readonly-write` | `{ readonly value: bigint }`, `a.value = 1n; return 0n;`, `w a.value`, `result === 0n` | `TYPE_ERROR` |
| `reject-heap-effect-root` | The effects `r a.value` and `r c.value` | `INVALID_CONTRACT` |
| `reject-heap-effect-twice` | `r a.value` and `w a.value` | `INVALID_CONTRACT` |
| `reject-heap-effect-missing` | No effects | `INVALID_CONTRACT` |
| `reject-heap-vacuous` | `(a: Cell, b: Cell)`, `r a.value`, `r b.value`; requires `a === b` and `a.value > b.value` | `VACUOUS_CONTRACT` |

**From Test262**, at the pinned commit, under `test/language/`. Each restates the named assertions as a function with a contract, as the cases of M2 do:

| ID | Files |
|---|---|
| `t262-true-heap-reference` | `types/reference/S8.7_A1.js`, `S8.7_A7.js` (a write through a second name, with a declared field) |
| `t262-true-heap-equality`, `t262-false-heap-equality` | `expressions/strict-equals/S11.9.4_A7.js` (#5 and the part with `{}`); the false one claims that two new objects are equal |
| `t262-true-heap-inequality` | `expressions/strict-does-not-equals/S11.9.5_A7.js` (the same parts) |
| `t262-true-heap-read` | `expressions/property-accessors/S8.12.3_A3.js` (#1) |
| `t262-true-heap-write` | `expressions/assignment/S8.12.5_A2.js` (#4), `types/reference/8.7.2-6-s.js` (with a declared field) |
| `t262-true-heap-literal` | `expressions/object/S11.1.5_A1.4.js` (#5), `S11.1.5_A2.js` (primitive values), `11.1.5_5-4-1.js` (the value). Objects whose values have different types give their fields different names, because D4 refuses one name with two types |
| `t262-true-heap-shorthand` | `expressions/object/prop-def-id-valid.js` |
| `t262-true-heap-reserved-names` | `expressions/object/ident-name-prop-name-literal-default.js`, `ident-name-prop-name-literal-if-escaped.js` and `expressions/assignment/member-expr-ident-name-case-escaped.js` (reserved words as field names, also with an escape) |

`corpus/test262.json` gets the folders `expressions/object`, `expressions/property-accessors`, `types/reference` and `types/object`, 1,255 files, with a case or a reason for each. Entries that now say that a file needs objects or properties are decided again. The files about accessors, inheritance, missing fields, `__proto__` and frozen objects get the reason "outside the assumptions about records", with the assumption's ID.

**What was tried.** Each of the 40 true and false functions ran in Node 24.24.0 with every alias case and small sets of values (0, 1, -1 and 3, or 0, -0, 1 and NaN), 2 to 320 inputs for each, with a record of its accesses. No input broke a true contract or its effects. Every false one was broken in the way that the table says. Each was also written as a Viper program after the rules of this document and run through the pinned runner on 2026-12-24, at a load average of about 20 to 55. All 19 true ones were proved, in 1.6 to 2.9 s. All 21 false ones were rejected at the obligation that the table stands for, in 1.7 to 2.9 s, each with a counterexample that has every reference and entry value. The functions of the 21 refused cases were given to the pinned compiler with `strict`. Only `reject-heap-readonly-write` has an error, TS2540, so the others reach the checks of Viper-TS. The M2 `checkFunction` was then used to look for syntax that is refused before the type: of the cases that expect `UNSUPPORTED_TYPE`, none has any, apart from field accesses, which M3 accepts. `null` in a body would be such syntax. The reasons that M3 will give were not run, nor were the cases from Test262.

Unit 5 runs `checkFunction`, `checkEffects` and `checkClauses` of unit 1 on every refused case that ends there, which needs no prover, and compares the reason.

**Independent check.** Before unit 6 runs the cases, a person or agent who wrote neither them nor this table checks each of the 70: the claim against ECMAScript, the expected result, and each breaking input in Node. The review records of the manifest name the result.

The heap subjects of §11 are covered as follows: same and different objects by `update`, `same-object`, `distinct` and `tagged-types`; one permission for each location by `three` and `aliases.test.ts`; undeclared write and footprint by the four cases with `EFFECT_VIOLATED`; conflicting types by `conflict`; frame by `reassigned-parameter`, `number-frame` and `write-restored`; freshness by `allocate`, `fresh-identity` and `maybe-fresh`. Accessors, proxies and inherited fields cannot be seen in the source. They are stated as assumptions, and `tests/unit/receipt.test.ts` checks that both statuses carry them.

### Rule coverage

| Rule ID | True case | False case | Rejected neighbor | Reason |
|---|---|---|---|---|
| `read-field` | `true-heap-update` | `false-heap-undeclared-read` | `return a["value"];` | `UNSUPPORTED_SYNTAX` |
| `write-field` | `true-heap-swap` | `false-heap-write-reader` | `a.value += 1n; return 0n;` | `UNSUPPORTED_SYNTAX` |
| `allocate-record` | `true-heap-allocate` | `false-heap-allocate-same` | `const c = { ...a }; return 0n;` | `UNSUPPORTED_SYNTAX` |
| `equal-record` | `true-heap-guarded-read` | `false-heap-allocate-same` | `return a == b;` | `UNSUPPORTED_SYNTAX` |
| `not-equal-record` | `true-heap-fresh-identity` | `false-heap-distinct` | `return a != b;` | `UNSUPPORTED_SYNTAX` |
| `conditional-record` | `true-heap-conditional` | `false-heap-conditional` | `const c = a ? a : b; return 0n;` | `UNSUPPORTED_TYPE` |

## Order of work

All units go to one branch, which goes to `main` only after unit 6. Unit 1 comes first and alone. Units 2 to 5 then run in parallel, each in its own worktree from the result of unit 1. They change no file in common, and no signature under "Signatures". Unit 6 comes last.

| Unit | Content | Done when |
|---|---|---|
| 1. Types, rules and formats | The files of unit 1, and "Signatures" with every caller, for inputs without objects. Where the wider types stop the build in a file of a later unit, unit 1 adds only a type or a branch that throws `records are not built yet`. | `npm run build`, `npm run test:unit` and `runner.test.ts` pass, except the qualification of the new rules. The two bundles for `fixtures/m2-bundles/` were made at the start commit, before the first change, and are handed to unit 4. With the gate closed, `verify` refuses a record parameter with `UNSUPPORTED_TYPE`. |
| 2. Lowering and Viper output | `lower.ts`, `temporaries.ts`, `emit.ts`, `obligations.ts` and their unit and backend tests | Build and unit tests pass. `npm run test:backend` passes. |
| 3. Inputs and replay | `evaluate.ts`, `witness.ts`, `model.ts`, `harness.mjs`, `container.ts`, `replay.ts` and their tests | Build and unit tests pass. `container.test.ts` passes with Podman and with Docker. |
| 4. Decision and receipt | `analysis.ts`, `decision.ts`, `receipt.ts`, `bundle.ts`, `reproduce.ts`, `toolchain.ts`, `command-output.schema.json` and their tests | Build and unit tests pass. |
| 5. Corpus | Manifest, cases, Test262 list, schema, harness | The tests of the harness and the manifest check pass, each refused case gives its reason in the checks of unit 1, and the independent check is recorded. The cases run in unit 6. |
| 6. Together | Merges 2 to 5. The tests of unit 6, the version, the benchmark in "Measurements", the document changes. Then the recorded runs, and the gate. | Build, unit, backend, replay and corpus tests all pass. `git grep "not built yet" src` finds nothing. |

**M3 is finished when** all tests pass; `true-heap-update` is `PROVED` and `false-heap-update` is a `VIOLATION` whose witness has one object; no false or refused case returned `PROVED`; the alias benchmark for 2 to 7 roots is in this document; the independent check of the 70 cases is recorded; `m1-programs.test.ts` passes with the hashes of the start commit; the six rules are qualified and the gate `heap.record` is open; and every sentence below is in the documents.

## Changes to other documents

Unit 6 makes these changes. Line numbers are those of commit e593458. The three merges move lines, so the quoted text decides. If a quoted text is gone, the new sentence goes to the place that now states the same thing.

### `doc/viper-ts-design.md`

*   Line 189: “A record becomes a Viper reference,” becomes “The rules for records are in `doc/viper-ts-m3-design.md`. In short: a record becomes a Viper reference,”
*   Line 207: “Before a write to `x.f`, prove that `x` is an object created inside the function or is the same object as a root with a declared write to `f`.” becomes “Before a write to `x.f`, prove that `x` is an object created inside the function or is the same object as a root with a declared write to `f`. Before a read, the same for any declared effect on `f`.”
*   Line 213, “Cost”: the whole paragraph becomes “**Cost.** The M3 design has the alias benchmark for two to seven parameters and the sizes that ran out of time. `--conditionalizePermissions` did not help enough and is not used.”
*   Line 248: “breaks the contract or divides by zero” becomes “breaks the contract, divides by zero or uses a field that `effects` does not allow”
*   Line 329: “`--exhaleMode=1` and a benchmark” becomes “`--exhaleMode=1`, and the benchmark in the M3 design”
*   Line 362: a sentence is added: “The benchmark found one such case, many branches that write one of two records. Conditional permissions stay for v1, and `doc/support.md` names the limit.”
*   Line 430: “must have exactly the type `bigint`, `boolean` or `number`.” becomes “must have exactly the type `bigint`, `boolean` or `number`, or, except for a result, a record type as the M3 design describes.”
*   Line 434: “calls, loops, objects, default or rest parameters” becomes “calls, loops, default or rest parameters”
*   Line 439: “(including `effects` and `invariants` that are not empty)” becomes “(including `invariants` that are not empty)”, and “contract clauses” becomes “effects, contract clauses”
*   Line 461: “M3 must choose a format that covers records.” becomes “It also shows which references are equal. The values of fields come from variables that the program sets, see the M3 design.”
*   Line 489: “Text of a value that a replayed function returns” becomes “Text of a value that a replayed function returns, and of all fields after the call together”
*   “Lowering and Viper output”: after the table of Viper forms, a sentence is added: “The nodes and statements for records are in the M3 design.”
*   Line 657: “In M1, a target whose `effects` or `invariants` is not empty gives `UNSUPPORTED_SYNTAX`” becomes “The rules for fields and `effects` are in the M3 design. A target whose `invariants` is not empty gives `UNSUPPORTED_SYNTAX`”
*   Line 663: “The order for `number` is in the M2 design.” becomes “The order for `number` is in the M2 design, and the order for records in the M3 design.”
*   Line 767: “The kinds are `postcondition`, `source_division` and `contract_division`.” becomes “The kinds are `postcondition`, `frame`, `permission_return`, `read_effect`, `write_effect`, `source_division` and `contract_division`. The M3 design describes the second to the fifth.”
*   Line 778: “`postcondition.violated` fits `postcondition`,” becomes “`postcondition.violated` fits `postcondition` and `frame`, with the reason `insufficient.permission` it fits `permission_return`, `assert.failed` fits the two effect kinds,”
*   Line 806: “`m2` (`m1` in bundles of version 0.1.0)” becomes “`m3` (`m1` and `m2` in bundles of versions 0.1.0 and 0.2.0)”
*   Line 807: “one for each parameter” becomes “one for each parameter, with `fields` for a record”
*   Line 808: a sentence is added: “Records add the entries in the M3 design.”
*   Line 809: “`effects` is empty in M1.” becomes “`effects` has `id`, `root`, `field` and `mode`.”
*   Line 874: “the contract has `effects` or `invariants`” becomes “the contract has `invariants`”. The table of reason codes gets the row `VIOLATION`, `EFFECT_VIOLATED`, Target, “Replay saw a read or write of a field that `effects` does not allow”.
*   Line 960: “the same clause, or a division by zero” becomes “the same clause, a division by zero, or the same undeclared access”

### `doc/viper-ts-m2-design.md`

*   D1: “Viper's `==` on two numbers is never written into a program.” becomes “Viper's `==` on two numbers is written only by M3, to compare a field with its value at entry.”

### `README.md`

*   Line 8: “says what M2 supports: functions on `boolean`, `bigint` and `number` values. The rules for all three are qualified, so their capability gates are open. Records, loops and calls are not supported yet.” becomes “says what M3 supports: functions on `boolean`, `bigint` and `number` values and on records of them. The rules for all of them are qualified, so their capability gates are open. Loops and calls are not supported yet.”
*   Line 132: “adds `number`.” becomes “adds `number`, and [doc/viper-ts-m3-design.md](doc/viper-ts-m3-design.md) adds records.”

*   In “Roadmap”, “M1 implements the Boolean/BigInt item and M2 the binary64 item, and the rules of both are qualified” becomes “M1 implements the Boolean/BigInt item, M2 the binary64 item and M3 the item about records, and the rules of all three are qualified”. The boxes stay open, for the reason given there.

### `doc/support.md`

*   Line 3: “In this version (M2) functions work with `number`, `bigint` and `boolean`.” becomes “In this version (M3) functions work with `number`, `bigint` and `boolean`, and with records that hold them.”
*   Line 7: “The three capabilities, `scalar.bool`, `scalar.bigint` and `scalar.number`,” becomes “The four capabilities, `scalar.bool`, `scalar.bigint`, `scalar.number` and `heap.record`,”
*   Line 106: “`effects` and `invariants` must be empty.” becomes “`effects` lists the fields that the function may use, see “Records”. `invariants` must be empty.”
*   Line 205: “JavaScript code that passes a string or `undefined` is not covered.” becomes “JavaScript code that passes a string or `undefined` is not covered. For records, more is assumed: see “Records”.”
*   Line 216: “Strings, objects, arrays, unions, literal types” becomes “Strings, arrays, unions, literal types, and objects other than the records described above”
*   In the table of statuses, `PROVED` and `VIOLATION` also name the effects: “and the function uses only the fields in `effects`”, and “or used a field that `effects` does not allow”.
*   In “Limits”, a new row: `Name of a used field` | `1,000 UTF-16 units` | `UNSUPPORTED_SYNTAX`. Also a new row: `Records that share a field` | `up to 8 with one written, up to 4 that are all written` | `INCONCLUSIVE` / `TIMEOUT`. In the row “Text of one input, or of a returned value”, the first cell becomes “Text of one input, of a returned value, or of all fields after the call”.
*   In “Known problems”, the items of “Known limits” in this document.

After the section “Numbers” comes this new section:

> ### Records
>
> A record is an object with fixed fields that hold `number`, `bigint` or `boolean`:
>
> ```ts
> interface Cell { value: bigint }
> export function update(a: Cell, b: Cell): bigint {
>   a.value = a.value + 1n;
>   return b.value;
> }
> ```
>
> List every field of a parameter that the function reads or writes. `write` includes reading:
>
> ```json
> "effects": [
>   { "root": "a", "field": "value", "mode": "write" },
>   { "root": "b", "field": "value", "mode": "read" }
> ],
> "ensures": ["a === b ? result === old(b.value) + 1n : result === old(b.value)"]
> ```
>
> - **Two parameters can be the same object.** `result === old(b.value)` alone is false, because a caller may pass one object twice. If callers never do that, write `a !== b` in `requires`.
> - **Types do not make two parameters different.** Fields that the function does not use are not looked at. With `interface Metres { unit: "m"; value: bigint }` and `interface Feet { unit: "ft"; value: bigint }`, TypeScript refuses `f(o, o)`, but the result can still be a `VIOLATION` with one object. Write `a !== b` in `requires` here too.
> - **`a.value` in `ensures` is the value at the end**, and `old(a.value)` the value at the start. A clause can read only fields that `effects` lists.
> - **Writing a field that is listed as `read` is a violation**, also when the value stays the same or is restored.
> - **New objects** need no effect: `const c = { value: 1n };`. They can be used only inside the function.
> - **`readonly` does not mean that a field stays the same.** Another parameter can refer to the same object.
> - **Field types.** Other fields, such as a string, may be in the type if the function does not use them. Optional fields, classes, `extends`, `Readonly<T>` and `| null` are refused.
>
> **What is assumed about each record.** It is an ordinary object, each used field is its own plain property with the declared type, written fields are writable, and nothing else changes it during the call. Nothing is assumed about the other fields of its type. TypeScript does not check this. It accepts, for example, `Object.freeze({ value: 1n })`, an object or class with a getter, a `Proxy`, `Object.create(other)`, and data from `JSON.parse`. A proof says nothing about calls with these, and a check of the object's fields does not make them safe.
>
> A witness for a function with records names each object once. Here both parameters are one object:
>
> ```json
> { "arguments": [{ "type": "record", "ref": "o0" }, { "type": "record", "ref": "o0" }],
>   "objects": [{ "id": "o0", "fields": { "value": { "type": "bigint", "value": "1" } } }] }
> ```

## Risks

| Risk | What is done |
|---|---|
| An alias case is lost, and a false contract is proved | The conditions are checked for all cases of 2 to 7 roots. Each case of 2 to 4 roots is refuted by name. The faults in `heap-faults.test.ts` must be detected. |
| "Created in this function" becomes wrong when references get a new source | One place in `emit.ts` writes `new`, a test lists the allowed sources of a `Ref`, and this document names the point for M4. |
| `old` or a field is read in the wrong state | Tests of the typed form, `false-heap-old`, `false-heap-final-state`, and the comparison with Node in `heap-values.test.ts`. |
| An error has no obligation | The result is `RESULT_INCONSISTENT`, never `PROVED`. |
| A permission is not returned, and the proof succeeds all the same | One `permission_return` obligation for each effect, which the receipt needs, and the fault with a second method. |
| A new text makes old receipts invalid | Texts and reasons change only for targets with a record parameter, and two stored `m2` bundles are tested. |
| A caller breaks the object model | Stated as assumptions on every proof and violation, with examples in `doc/support.md`. |
| A field access is not seen in replay | Two runs must agree, and a changed field needs a noted write. Otherwise the input has no usable result. |
| The text of a reference changes in a new Silicon | The decoder refuses it, and `runner.test.ts` fails. |
| Proofs with several written records are slow | `INCONCLUSIVE`, the limits in `doc/support.md`, and `requires` that say more. |
| The three merges change the base | They come first. "Base" says which names count. |

**Since established:** complete runs from TypeScript to a receipt (`tests/replay/replay.test.ts` and `reproduce.test.ts`) and the `Proxy` run inside the real container (`tests/replay/container.test.ts`).

**Not established:** how Silicon prints a reference that does not matter, declarations merged through `declare global` or module augmentation, and other TypeScript versions.

## What would stop M3

Work stops and returns to the author when one of these is observed:

*   A true contract is rejected or a false one is proved by the pinned tools, and the cause is not a fault in the test.
*   An alias case is impossible in the emitted program without a user precondition.
*   Silicon gives equal texts to two different objects, or different texts to one object.
*   Silicon gives a position that depends on more than the form and its operands' own text.
*   The program or the obligations of a function without records differ from those of the start commit.
*   `true-heap-update` or another case of the corpus with at most three records is not proved within 600 s.
