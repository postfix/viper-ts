# Viper-TS M6: arrays

--------------------------------------------------------------------------------

**Date:** 2026-12-26
**Status:** Draft. No product code. A spec review follows.
**Base:** branch `next/constants` at ba059ae: M4 (loops, calls), M5 (strings, tagged values) and `Math`, module constants and inferred result types. This document states only what M6 adds or changes. "The spec" is `doc/SPEC-DRAFT.md` at commit 0a97ef7. M6 is built after M5 is through.

**Trials** are hand-written Viper programs and Z3 queries in the scratch folder `m6-trials/`, outside the repository. A name such as `W-alias-It` is the file `vpr/W-alias-It.vpr`; `out-*.log` holds the answers, and `*.py` the generators. They ran through the pinned runner with the options of this version, on 26 December 2026. The unit that writes a test copies the programs it needs into the repository.

## Goal and scope

A user can prove contracts of functions that take, read, write, create and pass arrays: ordinary dense JavaScript arrays whose length does not change. The capability is `heap.array`. Two array parameters can always be the same object.

**M6 accepts:**

*   Parameters and local variables of an array type: `T[]`, `Array<T>`, `readonly T[]`, `ReadonlyArray<T>`, and a tuple `[T, ..., T]` or `readonly [T, ..., T]` whose members have one type. `T` is `bigint`, `boolean`, `number`, `string`, a nullable value type of M5, or a record type of M3.
*   `a.length`, `a[e]`, `a[e] = v`, and on number and bigint elements `a[e] += v`, `a[e]++` and the other forms of [viper-ts-updates-design.md](viper-ts-updates-design.md).
*   `a === b`, `a !== b`, `p ? a : b`, `const c = a;`, `c = a;`.
*   A literal `[e1, ..., en]`, also with `as const`, as the whole initial value of a variable or the whole right side of an assignment to a variable. `n` is 0 to 32.
*   Array variables as arguments of a call.
*   `a.length`, `a[e]`, `old(a[e])`, `old(a.length)` and `a === b` in clauses and invariants, and `effects` on elements.

**Still refused:**

| Code | Reason code |
|---|---|
| Array of arrays, array of a mixed union of records, a tuple with members of different types, optional or rest members | `UNSUPPORTED_TYPE` |
| Typed arrays (`Float64Array` and the others), `ArrayLike<T>`, `Iterable<T>`, a class that extends `Array` | `UNSUPPORTED_TYPE` |
| An array as the result type | `UNSUPPORTED_TYPE` |
| An array in a field of a record | `UNSUPPORTED_TYPE` |
| Every method call on an array (`push`, `pop`, `shift`, `unshift`, `splice`, `slice`, `concat`, `sort`, `reverse`, `fill`, `indexOf`, `includes`, `join`, `map`, `filter`, `reduce`, `forEach`, `some`, `every`, `find` and the rest), `Array.from`, `Array.isArray`, `new Array(...)` | `UNSUPPORTED_SYNTAX` |
| `for...of`, `for...in`, spread, destructuring, `delete`, `in`, `a?.[e]`, a literal with a hole or longer than 32, a literal anywhere else | `UNSUPPORTED_SYNTAX` |
| `a.length = e`, `a["name"]`, `a[s]` with `s` of another type than `number` | `UNSUPPORTED_SYNTAX` or the compiler's `TYPE_ERROR` |
| A literal that gets an array type the values cannot show, such as `const c = [];` without a written type | `UNSUPPORTED_TYPE` |

In a clause each of these gives `INVALID_CONTRACT`.

`push`, `pop`, resizing, `delete`, spread, holes, coercive indexing and prototype behavior are outside the spec's array subset (§6.3). A method call and `for...of` read `Array.prototype`, which is prototype behavior.

## Spec requirements

| Line | What it says | Where it is met |
|---|---|---|
| 48, 50 | `heap.array`, M6: proven dense fixed-length arrays, tracked index permissions, valid indexes and bounds, no sparse behavior; qualified before enabled | This document |
| 149, 150 | Clauses; effects are an upper limit; "Array footprints require a separately versioned extension and qualification; no arbitrary user permission formula" | "Effects" |
| 159, 163 | A representation relation for each value; every assumption has a source | "Assumptions" |
| 161 | Clauses must be well-defined; a concrete entry witness with aliases and special numbers | "Clauses", "Inputs" |
| 198, 202 | `===` by representation; evaluation order | "Typed form", "Order" |
| 206, 208 | Loop invariants; calls transfer footprints; no assumed frame | "Loops", "Calls" |
| 216 | Direct fields of records, no nested mutable object graphs until qualified | "Arrays of records"; arrays of arrays stay refused |
| 222 | Deduplicate by actual location; every alias case; never add `a != b` | "Permissions" |
| 224 | No undeclared write; read fields unchanged; object escape and returned heap objects deferred | "Effects"; no array result |
| 240 | Ordinary dense arrays of fixed length, own data elements, qualified element representation | "Types", "Assumptions" |
| 240 | Reference identity, length and per-index mutable locations; quantified permissions or another sound location encoding, no copy into a `Seq` | "Permissions", "Alternatives" |
| 240 | Length is a valid JS length; exact conversion of indexes from binary64, also `-0` and integer bounds | "Indexes" |
| 240 | Out-of-range reads are `undefined`; prove every access inside the array; a failed bound is a domain-admission failure unless a violation is replayed; `Seq` only for immutable snapshots | "Obligations and statuses" |
| 244, 246 | Versioned prelude; each axiom justified, tested and reviewed; every obligation mapped | "Prelude", "Obligations" |
| 291, 293 | Replay runs the compiled code; no concrete run, no `VIOLATION` | "Replay" |
| 338 | Corpus group "Arrays" | "Corpus" |
| 341 | (a) to (e) for each rule | "Tests" |
| 354 | M6 stays unsupported until the rule matrix, source-case tests and independent review pass | "Capability" |

## What the real functions need

Counted on 26 December 2026 with a scanner of the syntax (`m6-trials/count.mjs`, `an.py`) over the downloaded sources of the search of [corpus/real-world.md](../corpus/real-world.md). The scanner sees written types and no inferred ones, so every number is an estimate.

Of the 1,283 functions on plain values, 179 use `[`...`]` in the body (element access or array literal). Each of them also has another obstacle.

Of all 15,899 top-level functions with a parameter in these sources:

| What | Functions |
|---|---|
| use arrays | 8,556 |
| have an array parameter (`T[]` 1,284 uses, `readonly T[]` 764, typed arrays 373, tuples 111, `ArrayLike` 42) | 2,136 |
| return an array | 1,080 |
| read an element; write one; use `.length`; have a literal | 4,849; 1,905; 2,487; 2,838 |
| call an array method that builds or searches; a method with a callback; `for...of`; a method that changes the length | 1,973; 1,716; 1,067; 1,062 |
| use arrays and have no array obstacle in signature or operations | 875 |

Of these 875: 561 read and neither write nor build; 135 write an element; 155 have a literal; 247 have a loop; 183 have array parameters and 11 only tuples (681 index something that no written parameter type shows, such as a module table or a named type); 44 have two array parameters or more, and 8 of them write. Element types of their array parameters: `number` 144, a named type 89, `string` 13, `boolean` 3, `bigint` 2. Of the 740 with an element access, 639 use only an index that is a literal, a name, `i++`, or a name plus or minus a literal.

So reads of `number` arrays with a name or literal index come first, then loops, then writes, literals and arrays of records. The next things that would refuse most are outside this design: array results (216 functions have no other blocker), array methods (206) and `for...of` (102). Array results need transfer of ownership, which the spec defers (line 224).

## Decisions

| | Decision | Reason |
|---|---|---|
| D1 | An array is a Viper `Ref`. Its element `k` is the location `js_slot(a, k)`, with `k` an `Int`. Each element representation has one field, `js_el_<type>`. | Spec 240: identity and per-index mutable locations. Two names of one array give the same term and so the same location. |
| D2 | For each element field, one quantified permission over a set of locations, `forall l: Ref :: {l.f} l in ls ==> acc(l.f)`. Each array of the target states that its locations are in the set. No conditional permission and no alias partition. | Spec 222: one permission for each actual location, whatever is equal. The receiver is the bound variable, so Silicon needs no inverse function. The other quantified form runs out of memory for two arrays, also without aliasing (see "Alternatives that were measured"). |
| D3 | The length is the domain function `js_length(a): Int`, assumed `0 <= js_length(a) <= 4294967295`. It is no field. | No accepted statement changes a length, so it needs no permission and no frame. |
| D4 | A `number` index becomes a key through two uninterpreted functions, `js_of_index: Int -> number` and `js_to_index: number -> Int`, and facts that functions of the prelude state about single values. | An interpreted conversion between `Int` and binary64 does not end. Quantified axioms about the two functions took 65 to 120 s or did not end. The facts stated per use take 3 to 8 s. See "Indexes". |
| D5 | An index that is a literal in the source becomes its key at compile time. | No conversion is needed. |
| D6 | Every access needs `0 <= k < js_length(a)` and the index equal to `js_of_index(k)`. A failure is the obligation `index_bounds`. No out-of-range read or write is modeled. | Spec 240. |
| D7 | Arrays of two different element representations that can hold a common value are refused as the types of two bindings of one target, and as argument and parameter of a call. | TypeScript passes a `number[]` where a `(number \| null)[]` is expected. With two fields, a write through the wider view would not be seen through the narrower one, which is a false proof. |
| D8 | An array is never a result, and no record field holds one. | Spec 224. |
| D9 | A literal allocates with `new()`, and a function of the prelude gives the new array its length and one permission for each element. The set of locations grows by these `n` locations. | No quantifier, and the old locations stay as they are. Proved (`K2-literal`). |
| D10 | `a[e]!` is accepted on an element access only. `noUncheckedIndexedAccess` changes the written type that TypeScript gives an element, and the typed form follows it. | The `!` is not used as evidence: the obligation `index_bounds` proves the value (spec §2.1 refuses the other use). Open point O3. |
| D11 | `readonly` and `as const` promise nothing about other names of the array. | As D14 of the M3 design. |
| D12 | No array method, no `for...of`. | Spec 240 (no prototype behavior, no `push`, `pop` or spread) and 54 (no unqualified library calls). |

## Types

`readArrayType` in `src/frontend/records.ts` reads a written type as `readRecordType` does, from the syntax tree and the symbols, and follows type aliases. `Array` and `ReadonlyArray` count only when their symbol is that of the library files of the pinned compiler, as for `Math` in the M5 design. A variable without a written type takes the type of its value; a literal takes the one type of its elements.

Two array types are **the same representation** when their element types are equal, and for records when their modeled fields have equal names and types. `readonly` and tuple length do not count. Two types **can hold a common value** when one value type of the two element types is in both, or both are records. D7 refuses two different representations that can hold a common value. So `number[]` beside `string[]` is accepted: by the assumption of declared types, one object is both only when it is empty, and then no access exists.

A tuple of `n` members adds `js_length(a) == n` to the domain of its parameter.

## Prelude

New file `semantics/array.vpr`. A program has it only when the target uses an array.

```viper
domain JSArray {
  function js_slot(a: Ref, k: Int): Ref
  function js_slot_a(r: Ref): Ref
  function js_slot_k(r: Ref): Int
  function js_length(a: Ref): Int
  axiom js_slot_injective {
    forall a: Ref, k: Int :: {js_slot(a, k)}
      js_slot_a(js_slot(a, k)) == a && js_slot_k(js_slot(a, k)) == k
  }
}
```

This is the only quantified axiom. It says that two locations are equal only when array and key are equal. It is consistent, as pairs are a model of it. Without it, a write to `a[0]` could not be told apart from `a[1]`.

`semantics/index.vpr` holds the two uninterpreted functions and their facts:

```viper
domain JSIndex {
  function js_of_index(k: Int): JSNumber
  function js_to_index(x: JSNumber): Int
}
```

Each fact is a Viper function without a body that returns `true` and states one implication as a second postcondition. The emitter writes its application where the fact is needed: `assert js_ix_whole(i)` in a body, and as the first conjunct of a `requires`, `ensures` or `invariant`. So a fact is instantiated only for the values that stand in the application.

Below, `rep(x)` is `fp.eq(x, js_of_index(js_to_index(x))) && 0 <= js_to_index(x) <= 4294967295`, and `len(n)` is `0 <= n <= 4294967295`.

| Function | Fact |
|---|---|
| `js_ix_literal(k)` | `len(k)` gives `js_of_index(k)` equal to the number of `k`, and `js_to_index(js_of_index(k)) == k` |
| `js_ix_length(n)` | `len(n)` gives: `js_of_index(n)` is a whole number from `+0` to `4294967295`, `js_to_index(js_of_index(n)) == n`, and `+0 < js_of_index(n)` exactly when `0 < n` |
| `js_ix_whole(x)` | `x` whole and `0 <= x <= 4294967295` gives `rep(x)`; `x` equal to `+0` (so also `-0`) gives `js_to_index(x) == 0` |
| `js_ix_compare(x, n)` | `rep(x)` and `len(n)` give `x < js_of_index(n)` exactly when `js_to_index(x) < n`, and the same for `<=` |
| `js_ix_next(x)`, `js_ix_prev(x)` | `rep(x)` with a key below the maximum (above 0) gives `rep(x + 1)` (`rep(x - 1)`) with the key plus (minus) 1 |

The same form with a literal step `c` other than 1 is `js_ix_step(x, c)`.

**Justification and tests** (R-VIP-01). These facts are theorems of IEEE 754 for `js_of_index(k) = to_fp_unsigned(k)` and `js_to_index(x) = fp.to_ubv(x)` toward zero, so a model exists. Z3 4.13.3 proved each of them in that form (`lemmas2.smt2`, `lemmas3.smt2`: `unsat` for every negation, and a `sat` check that the premises can hold). `tests/backend/index-facts.test.ts` runs these queries with the pinned Z3 and also compares each fact with Node at `0`, `-0`, `1`, `2^31`, `2^32 - 2`, `2^32 - 1`. The facts are trusted: each is listed in the TCB review of M6.

## Indexes

An access `a[e]` with a non-literal `e` of type `number` lowers to:

```viper
t := <e>
assert js_ix_whole(t) && js_ix_compare(t, js_length(a))
assert js_num_eq(t, js_of_index(js_to_index(t))) && 0 <= js_to_index(t)
  && js_to_index(t) < js_length(a)                    // obligation index_bounds
x := js_slot(a, js_to_index(t)).js_el_number
```

For the read, fill, countdown, swap, literal and twelve-read programs, the same program with `assert false` at its end is rejected (`V-*`).

*   **`-0`** is the key 0: `a[-0]` is `a[0]` (`ToString(-0)` is `"0"`).
*   **A fraction, a negative number, NaN, an infinity** make the obligation false (`N-fraction_false`, `N-negative_false`).
*   **`a.length`** is `js_of_index(js_length(a))`, a `number`.
*   **A whole number by `Math.trunc`:** `Math.trunc(i) === i` with the domain of `semantics/math.vpr` gives the fact its premise (`U-trunc`, 3 s).
*   **A literal** index that is no array index, such as `1.5` or `-1`, gives the obligation with `false`.

**What a user can prove about an index.** Keys are known for literals; for a value that the preconditions or a branch show to be whole (`Math.trunc(i) === i`, from the M5 design) and in range; for a counter; for a counter or `a.length` plus or minus a literal. An index computed from two variables, such as `i * w + j`, has no key, so the access is `NOT_PROVED`. `doc/support.md` says this.

**Counters.** A local of type `number` is a counter when every value written to it is a whole literal from 0 to `4294967295`, `a.length`, or itself plus or minus a whole literal (also by `++`, `--`, `+=`, `-=`). The syntax decides it. For a counter the emitter writes `js_ix_literal` or `js_ix_length` at each initialization, the step fact before each step, and for each loop that changes it the invariant `rep(i)`. A counter that leaves the range breaks that invariant, so the loop is not proved. The line is checked like every other; a wrong line can only lose a proof (M4 D3).

## Permissions

For each element field `f` that the target uses, the method takes a ghost parameter `js_locs_<f>: Set[Ref]` and copies it into a local of the same role:

```viper
requires forall l: Ref :: {l.js_el_number} l in js_locs ==> acc(l.js_el_number)
requires forall k: Int :: {js_slot(a, k)} 0 <= k && k < js_length(a) ==> js_slot(a, k) in js_locs
requires js_ix_length(js_length(a)) && 0 <= js_length(a) && js_length(a) <= 4294967295
...
ensures forall l: Ref :: {l.js_el_number} l in js_locs ==> acc(l.js_el_number)
```

The second and third line stand once for each array parameter. `a != null` is one more line. Nothing says that two arrays differ. When `a` and `b` are one object, `js_slot(a, k)` and `js_slot(b, k)` are one term, and the set holds it once. When they differ, the axiom separates them.

A write needs no new mechanism: `js_slot(a, k).js_el_number := v;`.

Trials (`W-alias-*`, `N-alias*`, `N-six`): `a[0] = 1; return b[0];` is proved with the true two-case contract and rejected with `result === old(b[0])`, in 2 to 4 s. Six arrays, one of them written, are proved in 6 s. Twelve reads of three arrays through four index parameters take 7 s (`K2-twelve`).

## Arrays of records

The elements are references: `js_slot(a, k).js_el_ref`. The fields of such objects need permissions too, and a record parameter can be one of the elements. So in a target with an array of records, the record fields also use the set form, one set for each field, in place of the conditional permissions of M3:

```viper
requires forall o: Ref :: {o.value} o in js_objs_value ==> acc(o.value)
requires p in js_objs_value
requires forall k: Int :: {js_slot(a, k)} 0 <= k && k < js_length(a) ==> js_slot(a, k).js_el_ref in js_objs_value
```

A target without an array of records keeps its M3 program byte for byte. Trials: with `p.value = 1; return a[0].value;`, the contract with the case `a[0] === p` is proved and the one without it rejected (`N-record`, `N-record_false`, 3 s); a loop that writes and reads the field of each element is proved in 4 s (`N-record_loop`).

## Literals

`c = [e1, ..., en];` evaluates the elements from left to right into temporaries and then:

```viper
c := new()
js_init_array_<type>_<n>(c)     // abstract method: ensures js_length(c) == n and one acc for each slot
js_slot(c, 0).js_el_<type> := t1
...
js_locs := js_locs union Set(js_slot(c, 0), ...)
```

`new()` gives a reference that differs from all references that the method knows, so the array is a new object. A loop that allocates gets the automatic line `js_locs0 subset js_locs`, where `js_locs0` is the value before the loop. When the only elements that it writes are of arrays that it allocates, the frame line is `forall l :: {l.f} l in js_locs0 ==> l.f == old[l_loopN](l.f)`. Trial: a loop that allocates and writes an array in each round keeps the elements of a parameter, and `assert false` behind it is rejected (`U-loopalloc`, 4 s).

## Effects

`effects` entries for elements are a new form of the sidecar, in `contracts.json` with `"schemaVersion": 2` (spec 150). Version 1 keeps its meaning and its bytes.

```json
{ "root": "a", "elements": true, "mode": "write" }
{ "root": "a", "elements": true, "field": "value", "mode": "write" }
```

The first is an upper limit on access to the elements of the parameter `a`; `write` includes `read`. The second is one on the field `value` of the objects that are elements of `a` at entry. Checks, as D5 and D6 of the M3 design:

*   Before each element access, an `assert` that the array is a new array of the function, or is a root with the needed effect: `a == p0 || a == p2`.
*   For each root with `read` only, `ensures` that its elements are unchanged, under the condition that it is none of the written roots: `a != w ==> forall k ... js_slot(a, k).f == old(js_slot(a, k).f)`.
*   For element record fields, the ghost set `js_writable_value: Set[Ref]` with `requires` that the record roots with that effect and the entry elements of the roots with that effect are in it, and an `assert o in js_writable_value` before a write. The method knows nothing else about the set, so the assert holds only for those objects. Trial: a write through an element of the declared array passes and one through an element of another array is rejected (`U-effect`, `U-effect_false`, 3 s).

## Clauses

A clause can use `a.length`, `a[e]`, `old(a[e])`, `old(a.length)`, `a === b`, and `a[e].f`. `old(a.length)` equals `a.length`.

A clause that reads `a[e]` must be well-defined (spec 161): the index is inside the array in every state that satisfies the earlier clauses and the domain. This is the obligation `contract_index`, checked like `contract_division`. The emitter writes the index facts as the first conjuncts of the clause. So `requires i >= 0 && i < a.length && Math.trunc(i) === i` comes before a clause with `a[i]`.

There is no quantifier. A contract can speak about single elements and not about all of them. A loop that writes `a[i]` for every `i` can prove that each access is in bounds, and nothing about the values afterwards. Open point O1.

## Loops

A loop needs, in addition to the M4 lines:

*   For each element field that it reads or writes: `forall l :: {l.f} l in js_locs_f ==> acc(l.f)`.
*   For each array root whose elements it reads or writes: the `within` line.
*   `rep(i)` and the facts for each counter.
*   For each element field that it writes: the frame line `forall l: Ref :: {l.f} l in js_locs_f && js_slot_a(l) != a && js_slot_a(l) != b ==> l.f == old[l_loopN](l.f)`, with `a`, `b` the array roots written in the loop. A variable that the loop assigns is not named; then there is no frame line for that field.
*   A loop that writes no element of a field takes `acc(l.f, 1/2)` in its invariant. The other half stays outside, so the values are unchanged.

`label l_loopN` is that of M4. All lines are checked at the start and after each round.

Trials: a sum over `a.length` is proved and `i <= a.length` rejected (`L-sum`, `L-sum_offbyone_false`, 5 s); a loop that writes every `a[i]` leaves `b[0]` unchanged when `a != b` (`K2-fill`, 7 s) and the claim without `a != b` is rejected (`K2-fill_false`); a countdown from `a.length` and the last element are proved (`K2-down`, `K2-last`). With the half-permission line, an element is unchanged after a loop that only reads (`U-half`, 4 s).

## Calls

The header of a callee gets the same ghost sets and lines. Its `ensures` must say what stays as it was, as the caller's sets are havocked by the call:

```viper
ensures forall l: Ref :: {l.f} l in js_locs_f && js_slot_a(l) != w ==> l.f == old(l.f)
```

with `w` the written roots of the callee. The caller passes its set, which holds the locations of all its arrays, so no permission is lost and none is assumed. The call checks of M4 (`call_requires`, `call_effect`) apply to element effects. A literal is no argument; give it a name first. Trials: after `set0(a)`, `b[0]` is unchanged with `a != b` and the claim without it is rejected (`N-call`, `N-call_false`, 4 s).

## Order of evaluation

`a[e]` evaluates `a`, then `e`, then checks the bound, then reads. `a[e] = v` evaluates `a`, `e`, `v`, then checks and writes, so a call in `v` that writes `a` is seen by the write. `a[e] += v` evaluates `a`, `e`, reads, evaluates `v`, writes. A literal evaluates its elements from left to right before the allocation.

## Typed form and rules

New IR nodes: `element` (array, index), `length`, `array-literal`; statements `write-element`; types `{ array: ElementType }`. An array variable is a `variable` node of array type.

| Rule ID | Source | Viper |
|---|---|---|
| `read-element`, `read-element*` | `a[e]` | `js_slot(a, k).js_el_<type>` |
| `write-element`, `write-element*` | `a[e] = v` | statement |
| `array-length` | `a.length` | `js_of_index(js_length(a))` |
| `allocate-array`, `initial-element*` | literal | statement |
| `equal-array`, `not-equal-array`, `conditional-array` | `===`, `!==`, `? :` | `==`, `!=`, `? :` on `Ref` |
| `argument-array` | argument | — |

`*` stands for one ID for each element type, as for fields. All have the capability `heap.array`. The capability also needs `scalar.number`; `control.loop` for loops and `heap.record` for records.

## Obligations and statuses

New kinds: `index_bounds` (each access in a body), `contract_index` (each element read of a clause), and the loop lines `loop_index_entry` and `loop_index_kept` for `rep(i)`. `read_effect`, `write_effect`, `frame`, `permission_return` and the call kinds cover elements too.

A failed `index_bounds` is a failure to admit the domain (spec 240), not a violation: the status is `NOT_PROVED` with reason `INDEX_NOT_IN_BOUNDS`, and the message says `the index was not shown to be a whole number from 0 to below the length`. Replay runs the original code. It reports `VIOLATION` only when the run breaks a clause or an effect: an out-of-range read gives `undefined`, and an out-of-range write grows the array, and either can make a clause false. A failed `contract_index` never gives `VIOLATION`, as a clause that divides by zero does not.

## Assumptions

| ID | Text, for parameter 0 `a` | Origin |
|---|---|---|
| `domain[0]` | `a is an ordinary array: not a proxy, a typed array or an instance of a subclass of Array. It may be the same object as another parameter` | `type-annotation` |
| `domain[0].elements` | `every index below a.length is an own data property of a with a value of type number; a has no holes among them` | `type-annotation` |
| `domain[0].elements.writable` | `the elements of a are writable` | `contract` |
| `domain[0].elements.value` | the M3 text for each element object and each modeled field | `type-annotation` |
| `no-interference` | the M3 text, with "arrays" beside "records" | `verifier` |

TypeScript accepts callers that break this: a sparse array, `Object.freeze([1])`, a proxy, a getter at an index. The claim states the model on `PROVED` and on `VIOLATION` alike. Nothing is assumed about `Array.prototype`: an own data property is read without it, and no accepted form calls a method.

## Inputs

An input's object table gets a second kind of object:

```json
{ "arguments": [{ "type": "record", "ref": "o0" }, { "type": "record", "ref": "o0" }],
  "objects": [{ "id": "o0", "elements": [{ "type": "number", "value": "3ff0000000000000" }] }] }
```

A reference keeps the form of M3. `checkInput` checks that an object has `elements` exactly when its parameter is an array, that each element has the element type, that a tuple has its length, that two arguments with one object have the same representation, and that the text stays in the limits of M3: each element counts as its value and 100.

**Candidates** for the witness search: lengths 0, 1, 2 and 3; elements from the candidates of their type; for two array parameters of one representation, also one shared object. **Counterexamples:** Silicon lists no domain functions, so the start of the method copies `js_length(a)` into a local for each array parameter, as M3 D10 does for fields. Elements come from candidates and witness files.

## Replay

The harness builds each array as `[]` with one `defineProperty` for each index: writable, enumerable and configurable. The second run wraps each array in one `Proxy` whose traps note the operation, the array and the index or `length`. After the run it reads, for each array, `length` and `Reflect.ownKeys`. A final array with a hole or a key that is no index below the length gives no usable result, unless a clause is false on the values that are there by the semantics of JavaScript (`evaluate.ts` then gives a read outside the array the value `undefined`).

An access without an effect is `VIOLATION` / `EFFECT_VIOLATED`, as in M3. The eligibility of a file for replay is unchanged: the accepted forms call no code.

## Receipt and `reproduce`

`schemaVersion` of the receipt stays 2. A target with an array has the profile `m6`; other targets keep theirs, byte for byte. `claim.effects` lists element effects in the form of the contract. `inputDomain` lists an array parameter as `{ "type": "array", "element": "number" }`, with `"length": n` for a tuple. `reproduce` compares them as today. The bundle gets `array.vpr` and `index.vpr` inside the generated program, not as files.

## Capability

`heap.array` is closed until its rules are qualified, by the procedure of M2. While it is closed, a target that needs it ends `UNSUPPORTED_TYPE` at the first array type, and shows no reason that only an open gate can give. `CapabilityId`, `rules.schema.json`, `qualification.schema.json`, `FOLDERS` (`built-ins/Array/length`, `language/expressions/array`, `language/expressions/property-accessors`, `language/expressions/strict-equals`) and `ALL_CAPABILITIES` learn it.

## Limits of one target

At most 16 array parameters and variables, 32 elements in a literal, and 200 element accesses in the body and the clauses. They bound the program's size; the sizes that are proved in the default time are measured in the last step and written into `doc/support.md`.

## Alternatives that were measured

Times are of Silicon, one run each, on a computer with other work.

**Location form**

| Form | Result | Verdict |
|---|---|---|
| `forall k: Int :: {js_slot(a, k)} ... acc(js_slot(a, k).f)`, one for each array, conditional on `b != a` | one array: 5 to 8 s. Two arrays: `out of memory` after 9 to 25 s, also with `Int` elements and also with `requires a != b` (`Q-cond-*`, `V1-distinct`) | rejected |
| The same without the injectivity axiom | Silicon refuses the permission: not injective (`V2-noaxiom`) | rejected |
| Two bound variables, `forall x: Ref, k: Int` over a set of arrays | the prover crashes (`Q-set-*`) | rejected |
| Keys of sort binary64 or bit vector of 32 bits | a single read runs out of memory (`F-get`, `B-get`, `N-key-fp`, `N-key-bv32`) | rejected |
| A field with the whole contents, `a.els: Seq[T]` | 2 to 9 s, aliasing works (`S-alias-*`) | rejected: one location for the array, not one for each index (spec 240) |
| One quantified permission over a set of locations (D2) | 2 to 4 s | chosen |

The likely cause of the first row, not shown by a proof: with the pinned option `smt.relevancy=0`, the inverse functions that Silicon makes for two quantified permissions over `js_slot` terms instantiate each other without end.

**Index conversion**

| Form | Result | Verdict |
|---|---|---|
| `bv2int(fp.to_ubv(i))` and `to_fp_unsigned(int2bv(k))` | a single read does not end in 120 s (`I-get`) | rejected |
| Uninterpreted functions with quantified axioms for order, surjectivity and the step | a single read 19 to 65 s or no end in 60 to 90 s; a sum loop 34 to 82 s or no end in 120 s | rejected |
| Facts stated per use (D4) | read, loop, fill, swap, countdown: 3 to 8 s | chosen |
| Keys of the number itself (`js_slot(a, x)`, `x` binary64) | out of memory (`F-*`) | rejected |
| An `Int` variable in place of a counter | not tried | rejected: spec 5.1 forbids an integer in place of `number` |

**Not measured:** `smt.relevancy` other than 0 for the rejected forms. The options are the same for every run and the value 0 was set for `number` (M2 design), so a change would re-qualify every rule.

## Files

| File | Change |
|---|---|
| `semantics/array.vpr`, `semantics/index.vpr` | New |
| `src/frontend/records.ts`, `subset.ts`, `contracts.ts`, `capabilities.ts`, `replaced.ts` (unchanged) | Array types, accesses, literals, clauses, effects version 2, the gate |
| `src/lower/ir.ts`, `lower.ts`, `loops.ts` | The new nodes and loop lines |
| `src/silver/emit.ts`, `text.ts`, `obligations.ts`, `map.ts` | Viper text and obligations |
| `src/values.ts`, `evaluate.ts`, `decision.ts`, `analysis.ts` | Values, statuses |
| `src/evidence/input.ts`, `witness.ts`, `model.ts`, `replay.ts`, `harness.mjs`, `receipt.ts`, `bundle.ts`, `contract.ts` | Inputs, replay, receipt |
| `schemas/contracts.schema.json`, `resolved-contract`, `witnesses`, `replay`, `receipt`, `obligations`, `rules`, `qualification` | The new forms |
| `semantics/rules.json`, `traceability.json`, `qualification.json` | Rules, links, gate |

## Tests

**Each rule** has (a) a true corpus case, (b) a false one, (c) a comparison with Node, (d) a wrong translation that a backend test rejects, and (e) a refused neighbor, and the Test262 files of its folders.

| Area | Must show |
|---|---|
| Wrong translations | a length not tied to the array; `a[-0]` as another key than `a[0]`; a loop frame that names the written root's locations as unchanged; a callee header without the unchanged line; two representations of one array accepted; a fact with `<` for `<=`; a literal that reuses an old location |
| Vacuity | for each true backend program, the same program with `assert false` at its end is rejected. A permission taken twice is accepted by Silicon and proves everything; one trial generator made that mistake. |
| Against Node | every element rule over indexes `0`, `-0`, `1`, `0.5`, `-1`, NaN, `Infinity`, `length - 1`, `length`; element values as for their types |
| Facts | `index-facts.test.ts`, see "Prelude" |
| Unit | each refused row of "Goal and scope"; D7 for parameters, variables and arguments; `contract_index`; effects version 1 and 2; programs of targets without arrays unchanged byte for byte |
| Replay | one shared array, `-0` and NaN as elements, an out-of-range write, an undeclared write, a hole |

**Corpus.** At least these groups, each with true and false cases where they apply: same array through two parameters; length and index bounds, also `-0`; fraction and negative index; a loop with a frame of another array; literals; arrays of records with a record parameter; a call; a tuple; refused `push`, holes, `length` write, `for...of`, spread, typed array; an array result. Real functions: the four or more that the last step finds in the sources, with licence, by the procedure of `corpus/real-world.md`.

## Order of work

Each step is one commit or more, with RED and GREEN runs, gates closed until step 9. Done when the step's tests pass and `npm run test:unit` fails only where an earlier step failed.

1. Array types of parameters, `a.length`, `===`, the prelude, `heap.array` gate, unit tests of all refusals.
2. `a[e]` reads: index facts, `index_bounds`, `index-facts.test.ts`, backend tests against Node.
3. Clauses with elements, `contract_index`, inputs, witness search and replay for arrays.
4. Loops: counters, loop lines, frame.
5. Writes and element effects, contracts version 2.
6. Literals, also in loops.
7. Arrays of records, with `js_writable_value`.
8. Calls with arrays; receipt and `reproduce`.
9. Corpus, reviews, Test262, `doc/support.md`, traceability, real functions, measurements, qualification; then the gate opens.

Steps 1 to 3 cover reading without loops, step 4 reading in loops (561 of the 875 only read, 247 have a loop), step 5 the 135 writers, step 6 the 155 with literals, step 7 those with record elements.

## Open points

These need the coordinator or the author. Nothing in the spec is lowered by them.

| | Point | Proposal |
|---|---|---|
| O1 | Contracts cannot speak about all elements. The spec allows quantifiers only "with a separately specified, well-defined logical syntax and qualification" (§4.2) and does not ask for them. Without them a loop that fills or sorts proves only bounds and single elements. | A design of its own after M6: a bounded `forall` over indexes of one array. |
| O2 | Array results, 216 functions with no other array blocker, need transfer of ownership, which the spec defers (224). | Keep refused in M6. |
| O3 | D10 accepts `a[e]!`, because the proof and not the `!` shows the value. §2.1 refuses "non-null assertions used as evidence". | Accept; the reviewer checks the reading. |
| O4 | Module constant arrays (`const T = [1, 2] as const`) stay refused by the M5 decision that a literal array is no literal initializer and can be changed through a cast. | No change in M6. |
| O5 | D7 refuses `number[]` beside `(number \| null)[]`. A later version could prove the two cases apart. | Keep refused. |

## Changes to other documents

`doc/viper-ts-design.md`: "Shared objects" names the set form for arrays; Alternative E is taken for arrays. `doc/support.md`: the accepted and refused forms, the index rule, the assumptions, the limits. `README.md`: the arrays row of the table and the plan line.

## Risks

| Risk | Effect | Mitigation | What remains |
|---|---|---|---|
| A trusted fact is wrong | False proof | Each is proved by Z3 in a model, compared with Node, and reviewed | The reading of the model |
| The quantified permission is incomplete for more arrays or larger functions | True contracts are not proved | Measure in the last step with 16 arrays; `INCONCLUSIVE`, never a weaker check | Sizes above the measured ones |
| Z3 runs out of memory as in the rejected forms | No result | The chosen form made no inverse functions; the vacuity and backend tests run it | Allocation in loops, half permissions and element effects each had one small trial |
| A user cannot state that an index is whole without `Math.trunc` | Refused proofs | `scalar.math` is M5; `doc/support.md` shows the line | — |
