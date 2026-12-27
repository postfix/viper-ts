# Viper-TS M6: arrays

--------------------------------------------------------------------------------

**Date:** 2026-12-26
**Status:** Draft. No product code. A spec review follows.
**Base:** branch `next/constants` at ba059ae: M4 (loops, calls), M5 (strings, tagged values) and `Math`, module constants and inferred result types. This document states only what M6 adds or changes. "The spec" is `doc/SPEC-DRAFT.md` at commit 0a97ef7. M6 is built after M5 is through.

**Trials** are hand-written Viper programs and Z3 queries in the scratch folder `m6-trials/`, outside the repository. A name such as `W-alias-It` is the file `vpr/W-alias-It.vpr`; `out-*.log` holds the answers, and `*.py` the generators and `prelude/` the drafts of the two new prelude files. The names `X1-*`, `Y-*` and `Z-*` are the trials of the revision after the first review. They ran through the pinned runner with the options of this version, on 26 December 2026. The unit that writes a test copies the programs it needs into the repository.

## Goal and scope

A user can prove contracts of functions that take, read, write, create and pass arrays: ordinary dense JavaScript arrays whose length does not change. The capability is `heap.array`. Two array parameters can always be the same object.

**M6 accepts** (each with the group of its element type):

*   Parameters and local variables of an array type: `T[]`, `Array<T>`, `readonly T[]`, `ReadonlyArray<T>`, and a tuple `[T, ..., T]` or `readonly [T, ..., T]` whose members have one type. `T` is `bigint`, `boolean`, `number`, `string`, a nullable value type of M5, a union of string literals, or a record type of M3. These form three groups, see "Three groups".
*   `a.length`, `a[e]`, `a[e]!`, `a[e] = v`, and on number and bigint elements `a[e] += v`, `a[e]++` and the other forms of [viper-ts-updates-design.md](viper-ts-updates-design.md).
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

## Three groups

The work is built and qualified in three groups. Each has its own capability and gate (spec 216 allows a gate until a part is qualified), and nothing is dropped.

| Group | Element types | Capability | Needs |
|---|---|---|---|
| Plain | `bigint`, `boolean`, `number`, `string` | `heap.array` | `scalar.number`; `control.loop` for loops |
| Tagged | `T \| null`, `T \| undefined`, both, and unions of string literals | `heap.array.tagged` | `heap.array`, `scalar.tagged` |
| Records | a record type of M3, also with fields of M5 | `heap.array.record` | `heap.array`, `heap.record` |

The plain group is complete without the two others: its sections, rules, corpus cases and steps name no tagged value and no record. It is built, reviewed and opened first. While a group's gate is closed, a target that needs it ends `UNSUPPORTED_TYPE` at the first such array type.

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
| D10 | `!` on an element access is dropped in the lowering. `a[e]!` has the declared element type, so a tagged element used as its base value needs the M5 obligation `narrowing`. `!` anywhere else stays refused. | `!` changes what TypeScript believes and not what is stored: on `(bigint \| null)[]` it removes `null`, which no bound shows. For an element type without `null` and `undefined` the obligation `index_bounds` shows the value (spec 54, 108). |
| D11 | `readonly` and `as const` promise nothing about other names of the array. | As D14 of the M3 design. |
| D12 | No array method, no `for...of`. | Spec 240 (no prototype behavior, no `push`, `pop` or spread) and 54 (no unqualified library calls). |
| D13 | Every loop keeps full permission and states by a line what it does not write. | Half a permission for a loop that only reads fails in a loop around it and around a call: the inner header asks for a whole one. |
| D14 | In the set form ("Arrays of records"), a read of a field needs the object to be in a ghost set of the readable objects, and a write needs it to satisfy a formula that says which objects the effects let the method write. The M3 clause "or none of the record parameters" is not used there. | An element read yields an object that is no parameter. With the M3 clause, `return a[0].value` would pass with an effect on the elements only. |
| D15 | Only an object that was there at entry can be stored in an array of the caller. | Spec 224: object escape is deferred. |

## Types

`readArrayType` in `src/frontend/records.ts` reads a written type as `readRecordType` does, from the syntax tree and the symbols, and follows type aliases. `Array` and `ReadonlyArray` count only when their symbol is that of the library files of the pinned compiler, as for `Math` in the M5 design. A variable without a written type takes the type of its value; a literal takes the one type of its elements.

Two array types are **the same representation** when their element types are equal, and for records when their modeled fields have equal names and types. `readonly` and tuple length do not count. Two types **can hold a common value** when one value type of the two element types is in both, or both are records. D7 refuses two different representations that can hold a common value. So `number[]` beside `string[]` is accepted: by the assumption of declared types, one object is both only when it is empty, and then no access exists.

A tuple of `n` members adds `js_length(a) == n` to the domain of its parameter.

**The element type of the typed form is the declared one**, with or without `noUncheckedIndexedAccess`. With that option TypeScript writes `Cell | undefined` for `a[i]` on `Cell[]`; the typed form says `Cell`, as the obligation `index_bounds` shows that the element is there. So the source says `a[i]!.value` under the option, and `const c = a[i]!;` gives `c` the type `Cell`. Without `!`, the compiler refuses `a[i].value` itself. A test of `a[i]` against `undefined` on a record element is refused, as for any record.

**Literal unions** (`("a" \| "b")[]`) are accepted in the tagged group: the element is a `string` with the domain of M5. Two element types with different sets of literals are different representations (D7).

## Prelude

Three new files. A program with an array has, in this order, `number.vpr`, `length.vpr` (for `js_num_u`), the domain of `math.vpr` (for `js_math_trunc`), `array.vpr` and `index.vpr`, and `element.vpr` when a clause reads an element (see "Clauses"). The emitter adds them where it adds the other prelude files, and every list of prelude files that enters a digest gets the three new names.

`semantics/array.vpr`:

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

This is the only axiom. It says that two locations are equal only when array and key are equal. It is consistent, as pairs are a model of it. Without it, a write to `a[0]` could not be told apart from `a[1]`.

`semantics/index.vpr`, the whole text (`4751297606873776128` is the bit pattern of `4294967295`):

```viper
domain JSIndex {
  function js_of_index(k: Int): JSNumber
  function js_to_index(x: JSNumber): Int
}
define js_ix_rep(x) (js_num_eq(x, js_of_index(js_to_index(x))) && 0 <= js_to_index(x) && js_to_index(x) <= 4294967295)
function js_ix_literal(k: Int): Bool
  ensures result
  ensures 0 <= k && k <= 4294967295 ==> js_of_index(k) == js_num_u(js_bits64(k)) && js_to_index(js_of_index(k)) == k
function js_ix_length(n: Int): Bool
  ensures result
  ensures 0 <= n && n <= 4294967295 ==> js_num_eq(js_math_trunc(js_of_index(n)), js_of_index(n)) && js_num_geq(js_of_index(n), js_num(js_bits64(0))) && js_num_leq(js_of_index(n), js_num(js_bits64(4751297606873776128))) && js_to_index(js_of_index(n)) == n && js_num_lt(js_num(js_bits64(0)), js_of_index(n)) == (0 < n)
function js_ix_whole(x: JSNumber): Bool
  ensures result
  ensures js_num_eq(js_math_trunc(x), x) && js_num_geq(x, js_num(js_bits64(0))) && js_num_leq(x, js_num(js_bits64(4751297606873776128))) ==> js_ix_rep(x)
  ensures js_num_eq(x, js_num(js_bits64(0))) ==> js_to_index(x) == 0
function js_ix_compare(x: JSNumber, n: Int): Bool
  ensures result
  ensures js_ix_rep(x) && 0 <= n && n <= 4294967295 ==> js_num_lt(x, js_of_index(n)) == (js_to_index(x) < n) && js_num_leq(x, js_of_index(n)) == (js_to_index(x) <= n)
function js_ix_add(x: JSNumber, k: Int): Bool
  ensures result
  ensures js_ix_rep(x) && 0 <= k && js_to_index(x) + k <= 4294967295 ==> js_ix_rep(js_num_add(x, js_of_index(k))) && js_to_index(js_num_add(x, js_of_index(k))) == js_to_index(x) + k
function js_ix_sub(x: JSNumber, k: Int): Bool
  ensures result
  ensures js_ix_rep(x) && 0 <= k && k <= js_to_index(x) ==> js_ix_rep(js_num_sub(x, js_of_index(k))) && js_to_index(js_num_sub(x, js_of_index(k))) == js_to_index(x) - k
  ensures js_ix_rep(x) && js_to_index(x) < k && k <= 4294967295 ==> js_num_lt(js_num_sub(x, js_of_index(k)), js_num(js_bits64(0)))
```

Each fact is a Viper function without a body that returns `true` and states an implication as a further postcondition. The emitter writes its application where the fact is needed: `assert js_ix_whole(i)` in a body, and as the first conjunct of a `requires`, `ensures` or `invariant`. So a fact is instantiated only for the values that stand in the application. `rep(x)` below is `js_ix_rep(x)`.

**Justification and tests** (R-VIP-01). The model is `js_of_index(k) = to_fp_unsigned(k)` and `js_to_index(x) = fp.to_ubv(x)` toward zero.

| Fact | What shows it in the model |
|---|---|
| `js_ix_literal`, the `-0` part of `js_ix_whole` | Z3 4.13.3, `facts.smt2`: `unsat` |
| `js_ix_length`, the rest of `js_ix_whole`, `js_ix_compare` | Z3, `lemmas2.smt2` and `lemmas3.smt2`: `unsat` |
| `js_ix_add`, `js_ix_sub`, with a symbolic step | **Not Z3**: `unknown` after 600 s. The argument is IEEE 754: a sum or difference whose exact value is an integer of magnitude at most 2^53 is that value, without rounding, and both operands are integers below 2^32. |
| `js_ix_add`, `js_ix_sub`, with a fixed step | Z3, `steps.smt2`: `unsat` for the steps 1, 2, 3, 7, 32 and 4294967295 |
| `js_ix_sub` below zero, symbolic step | Z3, `facts.smt2`: `unsat` |

`tests/backend/index-facts.test.ts` runs the queries with the pinned Z3, the step ones for 1, 2, 3, 7, 32 and 4294967295, and compares each fact with Node at `0`, `-0`, `1`, `2^31`, `2^32 - 2`, `2^32 - 1`. The facts are trusted and are listed in the TCB review of M6.

**What the emitter may write.** The M4 design ("Calls") and the header of `src/silver/emit.ts` forbid `assume`, `inhale`, other domains and functions or methods without a body, but for the callees, as with any of these Silicon can report success for a false contract. M6 adds exactly these exceptions, and no other:

*   the unchanged texts of `semantics/array.vpr` and `semantics/index.vpr`, with their two domains, the one axiom and the body-less fact functions;
*   the functions of `semantics/element.vpr`, each with its body and precondition, unchanged;
*   the body-less method `js_init_array_<type>_<n>`, one for each type and length that the program uses, and its call `js_init_array_<type>_<n>(c)` only on the line directly after `c := new()`, for the same `c`. Its `ensures` lines are exactly those of "Literals"; in the tagged group each slot has two permissions, tag and value.

In the records group one more: the stop, `while (true) invariant true` with an empty body, only as the last statement of a block `if (nd<n> && 0 <= j<n> && j<n> < js_length(c))` whose other statement is the one `assert`.

`inhale` and `assume` stay forbidden everywhere. `textProblem` in `src/silver/text.ts` returns a problem for a call of such a method on any other line, and it accepts a loop without a number only as a stop, with its `nd<n>` and `j<n>` used in no other block. `tests/unit/emit.test.ts` counts one stop for each array argument, field and call site that needs one, and compares the texts of the prelude files and each body-less method with the allowed texts and refuses every other function or method without a body.

## Indexes

An access `a[e]` with a non-literal `e` of type `number` lowers to:

```viper
t := <e>
assert js_ix_whole(t) && js_ix_compare(t, js_length(a))
assert !(!js_num_eq(t, js_of_index(js_to_index(t))) || 0 > js_to_index(t)
  || js_to_index(t) >= js_length(a))                  // obligation index_bounds
x := js_slot(a, js_to_index(t)).js_el_number
```

The bound is written as a negated disjunction and not as a conjunction: Silicon reports a failed conjunction at the part that fails, and the obligation is then not found at its position.

With the text of `array.vpr` and `index.vpr` as above, read, fill, countdown, swap, literal and twelve reads are proved and their false forms rejected (`Z-*`, `out-Z.log`).

*   **`-0`** is the key 0: `a[-0]` is `a[0]` (`ToString(-0)` is `"0"`).
*   **A fraction, a negative number, NaN, an infinity** make the obligation false (`N-fraction_false`, `N-negative_false`).
*   **`a.length`** is `js_of_index(js_length(a))`, a `number`.
*   **A whole number by `Math.trunc`:** `Math.trunc(i) === i` with the domain of `semantics/math.vpr` gives the fact its premise (`U-trunc`, 3 s).
*   **A literal** index that is no array index, such as `1.5` or `-1`, gives the obligation with `false`.

**A length that the source gives as a constant.** `a.length` is `js_of_index(js_length(a))`, and no fact says which number that is for a known length, so `return t.length;` with `result === 2` would not be proved for a tuple `t` of two members. The emitter writes `js_ix_literal(n)`, for a constant `n` from 0 to `4294967295`:

*   as a conjunct of the `requires` line of a tuple parameter of `n` members, also in a callee header;
*   as an `assert` after the `js_init_array_*` of a literal of `n` elements;
*   where a length is compared with the constant `n` and the comparison is written on integers (`comparesLengths`): as the first conjunct of that clause or invariant, or as an `assert` before it in a body.

Each is one more instance of a trusted fact. The building unit's backend tests are the first proof of these three forms; no trial ran them.

**What a user can prove about an index.** Keys are known for literals; for a value that the preconditions or a branch show to be whole (`Math.trunc(i) === i`, from the M5 design) and in range; for a counter; for a counter or `a.length` plus or minus a literal. An index computed from two variables, such as `i * w + j`, has no key, so the access is `NOT_PROVED`. `doc/support.md` says this.

**Counters.** A local of type `number` is a counter when every value written to it is a whole literal from 0 to `4294967295`, `a.length`, `a.length` plus or minus a whole literal, or itself plus or minus a whole literal (also by `++`, `--`, `+=`, `-=`). The syntax decides it. For a counter the emitter writes `js_ix_literal` or `js_ix_length` at each initialization, `js_ix_literal(c)` and `js_ix_add` or `js_ix_sub` before each step, and for each loop that changes it the invariant `rep(i) || js_num_lt(i, +0)`. So the countdown `for (let i = a.length - 1; i >= 0; i--)` is an ordinary loop: inside it `i >= 0` gives `rep(i)`, and after the last step `i` is below 0, also for an empty array. Trials: that loop with steps 1 and 2 is proved, and `assert false` in its body is rejected (`Y-sub1`, `Y-sub2`, `Y-add3` for a value plus 3). A counter that leaves the range upward breaks the invariant, so the loop is not proved. The line is checked like every other; a wrong line can only lose a proof (M4 D3).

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

A write of an element is a plain field write: `js_slot(a, k).js_el_number := v;`.

Trials (`W-alias-*`, `N-alias*`, `N-six`): `a[0] = 1; return b[0];` is proved with the true two-case contract and rejected with `result === old(b[0])`, in 2 to 4 s. Six arrays, one of them written, are proved in 6 s. Twelve reads of three arrays through four index parameters take 7 s (`K2-twelve`).

## Nullable and literal-union elements

This is the tagged group. An element of type `T | null`, `T | undefined` or both is two fields, as a field of M5: `js_el_tag_<type>: Int` and `js_el_<type>_value`, with the tags of M5. Both fields have the permission line and the frame line of an element field, over the same set.

| Where | Line |
|---|---|
| domain of an array parameter, and a callee's `requires` and `ensures` | `forall k: Int :: {js_slot(a, k)} 0 <= k && k < js_length(a) ==> <tag is 0 or one that the type has>` |
| each loop that writes such elements of `a` | the same line, `declared_type_entry` and `declared_type_kept` |
| the end, for each root with `write` | the same line, `declared_type` |
| a literal | `declared_type` for each element |

A written value is a tagged value of the static type, and the compiler's narrowing is not trusted, so these lines and not the types keep the domain. A read gives the pair; a use as the base value is `js_narrow_<type>(tag, value)` with the obligation `narrowing`, also after `!` (D10). A literal-union element has one field `js_el_string`, and its line says which strings it can be.

Trials: `return a[0]!` on `(bigint | null)[]` is rejected and accepted with `requires` that the element is no `null` (`Y-null_bang_false`, `Y-null_bang`); a write of a value that can be `undefined` into a `(bigint | null)[]` fails the domain line (`Y-null_write_false`); a call and a loop keep the domain (`Y-null_loop`, with `assert false` rejected in the body and at the end).

## Arrays of records

This is the records group. The elements are references, `js_slot(a, k).js_el_ref`. A record parameter can be one of them, and two parameters can hold the same objects. **The form is chosen for the call closure.** A target uses the *set form* when it, or a function that it calls, directly or through others, has an array of records as a parameter or a variable. Every method of its program, each callee header included, is then in the set form: every record access uses the sets and the formula below in place of the conditional permissions and the access check of M3. A target whose closure has no array of records keeps its program byte for byte.

A callee of such a program can have a closure without an array of records, and then it is proved in its M3 form. Its header in the caller's program is still written in the set form. That header says no more than the M3 proof: the callee writes only its write roots and records that it creates, which the access checks of its own program show, so every other object is unchanged. A record parameter needs no `!= null` line where it has a modeled field: `p in js_objs_f` gives it.

| Set | Holds at entry | Used for |
|---|---|---|
| `js_objs_<f>` | the record parameters that have `f`, and the elements of the array parameters that have it | permission: `forall o: Ref :: {o.f} o in js_objs_f ==> acc(o.f)` |
| `js_readable_<f>` | at least the roots of an effect on `f`: record parameters, and the entry elements of roots with an `elements` effect on `f` | `assert o in js_readable_f` before each read |
| `js_recs` | the record parameters and the entry elements of all array parameters | the escape check |

**Writing** has no set. For each field the emitter has the formula `written_f(o)`, one part for each writer:

```viper
o == p                                                              // a record root with write
|| (exists k: Int :: {js_slot(a, k)} 0 <= k && k < js_length(a)
      && old(js_slot(a, k).js_el_ref) == o)                          // an elements field root with write
```

*   **Before a write:** `assert written_f(x) || x in js_new`. `js_new` is a local set of the records that the method created, exactly: `Set[Ref]()` at the start and a union at each literal. A loop that creates records has the line `forall o: Ref :: {o in js_new} o in js_new ==> !(o in js_objs0_f) && o in js_objs_f`.
*   **The frame**, in place of D6 of the M3 design: `ensures forall o: Ref :: {o.f} o in js_objs0_f && !written_f(o) ==> o.f == old(o.f)`, with `js_objs0_f` the set at entry. A loop has the same line since its label, a callee header has it over its own parameters. A loop that writes no field `f` has it without the second condition.
*   **Entry:** besides the lines above, `forall k: Int :: {js_slot(a, k)} 0 <= k && k < js_length(a) ==> js_slot(a, k).js_el_ref in js_objs_f`, for each array parameter and each field, and the same for `js_recs`.
*   **A new record** is added to the local `js_objs_f`, `js_readable_f` and `js_new`, and not to `js_recs`.
*   **Storing** (`a[e] = r`, D15): `assert (a != p0 && a != p1) || r in js_recs`, with the array parameters of this element type. Every record value of a method is in `js_recs union js_new`. A new record is not in `js_recs`, so it cannot be stored in an array of the caller (`Y-store`, `Y-store_new_false`). It can be stored in an array that the function created. The obligation is `record_escape`.
*   **A call** passes the caller's `js_objs_f` and `js_readable_f`. The header's `requires` says that what the callee reads is in the readable set, and the caller proves it. What the callee writes must be writable for the caller. For a record argument `r`: `assert written_f(r) || r in js_new`. For each array argument `c` of a root with `write`, the same for each element, in a **stop**, a branch that ends, so that no quantified fact stays:

```viper
var nd3: Bool          // never assigned
var j3: Int            // never assigned
if (nd3 && 0 <= j3 && j3 < js_length(c)) {
  assert written_f(js_slot(c, j3).js_el_ref) || js_slot(c, j3).js_el_ref in js_new
  while (true)
    invariant true
  {
  }
}
```

    **Each stop has its own `nd` and `j`:** one for each array argument, field and call site. After a stop the method knows that its condition is false. With shared variables a second stop is never reached where the first array is at least as long as the second, so `w0(a); w0(b);` with no write effect on `b` is accepted (`Y-s-eq_shared_wrong`; with own variables `Y-s-eq_false` rejects it). With the check as a plain `assert forall ... exists`, Z3 ran out of memory: the kept fact makes new slot terms without end.
*   **The `js_recs` that a call passes** bounds what the callee can store into its arrays. A callee that can write elements of `c` could store into `c` any record that it gets. So, unless every such argument is a *created* array (a variable to which only literals and created arrays are ever written, by the syntax), the caller asserts that every record argument and every element of every array argument is in `js_recs`, and passes `js_recs`. Otherwise it passes `js_recs union js_new`, so a new record can go to a call: the callee can store it only into arrays that the caller created. For this each array has the line that its elements are in `js_recs` (a parameter) or in `js_recs union js_new` (a created array), at entry, in loops and after calls (`Y-esc`, `Y-esc_new_false`, `Y-s-build`, `Y-s-build_false`).
*   **What a callee gets for a literal:** the elements of a `[p]` that the callee builds are in its `js_objs_f` already, as `p` is (`Y-s-callee`). A caller with no array of its own that calls such a callee is in the set form by the rule above.
*   **A field of an element,** `a[e].f` or `a[e]!.f`, can be read and written in a body: the element goes into a temporary first, and the field access is that of a record variable.
*   **After a call** the caller knows what the header says: the frame above, the element fields unchanged outside the written roots, and for each array parameter of the callee that its elements are in `js_objs_f` and `js_recs` again. Without these lines the next read of an element ends `insufficient.permission`.
*   **A loop** states the permission lines, `js_objs0_f subset js_objs_f`, for each array that it reads or writes that its elements are in `js_objs_f` (and in `js_recs` for parameters), `x in js_objs_f` for each record variable that it assigns, and the frame. A loop that creates records also states that `js_readable_f` keeps its old members and holds `js_new`, or a new record cannot be read after the loop. The formula speaks about the elements at entry, so a loop that writes no element keeps `js_slot(a, k).js_el_ref == old(...)` by its frame line. After a loop that writes `f`, the values of `f` in writable objects, also in new ones, are known only from invariants.
*   **D4 of the M3 design** (`modeledFields`) gets the element record types of parameters and variables as record types of the target. So `{ value: number }[]` beside a `{ value: number | null }` parameter is `UNSUPPORTED_TYPE`.
*   **The alias walk of the M4 design** gets one more place, E, for all array elements. E starts with every record parameter. `a[e] = r` and a literal add the pairs of `r` to E; `x = a[e]` gives `x` the pairs of E and E itself; a call that can write elements adds its record arguments to E. So the walk never says that a read element differs from an object that it can be.

Trials: `p.value = 1; return a[0].value;` is proved with the case `a[0] === p` and rejected without it (`N-record`, `N-record_false`); a read of an element's field without a field effect is rejected (`Y-read_false`). With the formula, a loop that writes each element's field keeps a record that is no element, and the claim without that condition, a write of another record and `assert false` in the body are rejected (`Y-w-loop*`, `Y-w-check_false`, 3 to 4 s); two written arrays with a new record in each round take 14 to 16 s (`Y-w-two*`). With the stops and one set form for the closure, two calls, a callee with only a record parameter, a new record given to a callee that builds `[p]`, and that callee itself are proved, and each false form and `assert false` are rejected (`Y-s-*`, `out-S.log`, `out-S2.log`), in 12 to 30 s on a loaded computer.

## Literals

`c = [e1, ..., en];` evaluates the elements from left to right into temporaries and then:

```viper
c := new()
js_init_array_<type>_<n>(c)     // abstract method: ensures js_length(c) == n and one acc for each slot
assert js_ix_literal(n)
                               // For each slot when a parameter has the same element type
assert acc(js_slot(c, 0).js_el_<type>)
assert !(js_slot(c, 0) in js_locs)
js_slot(c, 0).js_el_<type> := t1
...
js_locs := js_locs union Set(js_slot(c, 0), ...)
```

`new()` gives a reference that differs from all references that the method knows, so the array is a new object. The permission assertion checks the initializer's postcondition before the disjointness check. A loop that allocates gets the automatic line `js_locs0 subset js_locs`, where `js_locs0` is the value before the loop. Its frame lines are over `js_locs0`. When the only elements that it writes are of arrays that it allocates, the line is `forall l :: {l.f} l in js_locs0 ==> l.f == old[l_loopN](l.f)`. Trial: a loop that allocates and writes an array in each round keeps the elements of a parameter, and `assert false` behind it is rejected (`U-loopalloc`, 4 s).

## Effects

Effects on elements are new entries of `contracts.json`, in files with `"schemaVersion": 2` (spec 150). A version 1 file keeps its meaning and bytes and takes none of them. A version 2 file takes all three forms:

| Entry | Root | Allows | Since |
|---|---|---|---|
| `{ "root": "p", "field": "value", "mode": m }` | a record parameter | read, or read and write, of `p.value` | version 1, unchanged |
| `{ "root": "a", "elements": true, "mode": m }` | an array parameter | read, or read and write, of `a[k]` | version 2 |
| `{ "root": "a", "elements": true, "field": "value", "mode": m }` | an array of records | read, or read and write, of `a[k].value` for the objects that are elements of `a` at entry; and reading `a[k]` | version 2, records group |

So a write of `a[0].value` needs the third form with `write` and no second entry; storing into `a[0]` needs the second form with `write`. `a.length` and `a === b` need no effect.

| Contract | Error `INVALID_CONTRACT`, at |
|---|---|
| `elements` in a version 1 file, or `elements` not `true` | the entry (schema) |
| a root that is no parameter, or neither record nor array | `root` |
| `elements` on a record root | `root` |
| `field` without `elements` on an array root | `field` |
| `field` on an array whose elements are not records, or a field that M3 refuses | `field` |
| the same `root`, `elements` and `field` twice, also with another `mode` | the second entry |

**In a clause** `a[e]` needs an entry of the second or third form for `a`, and `a[e].value` one of the third form for `a` and `value`, as D7 of the M3 design. `claim.effects` lists each entry as in the file, with its `id`: `{ "id": "effects[1]", "root": "a", "elements": true, "field": "value", "mode": "write" }`.

**Checks on elements**, as D5 of the M3 design:

*   Before each element access, an `assert` that the array is an array that the function created, or is a root with the needed effect: `(a != p0 && a != p1) || a == p0`. Only a parameter, a copy, a conditional and a literal give an array, so "none of the parameters" means "created here".
*   For each root without a `write` entry of the second form, so also a root with only the third form and `mode` `write`, which may read `a[k]` and not store into it: it counts as `read` here. `ensures` that its elements are unchanged when it is none of the written roots: `a != w ==> forall k ... js_slot(a, k).f == old(js_slot(a, k).f)`.
*   Fields of element records: the sets of "Arrays of records".

**One `permission_return` obligation for each element type,** however many array roots of that type have an effect. All arrays of one element type share the field `js_el_<type>` and the location set `js_locs_<type>`, and the method gives the permission back in one `ensures forall l` line. A second such line would exhale the same permissions twice. The `clauseId` of the obligation is the first element effect on an array of that type. This differs from the M3 design, which asks for one obligation for each effect: the check of a receipt (`validateReceipt`) counts, for element effects, one for each element type that has one. A `frame` obligation stays one for each `read` effect, as each has its own `ensures`.

## Clauses

A clause can use `a.length`, `a[e]`, `old(a[e])`, `old(a.length)`, `a === b`, and in the records group `a[e].f`. `old(a.length)` equals `a.length`.

A clause that reads `a[e]` must be well-defined (spec 161): the index is inside the array in every state that satisfies the earlier clauses and the domain. This is the obligation `contract_index`, checked like `contract_division`. A plain read of the location is not such a check. An index that is no whole number, or is negative, has no key, and nothing states what `js_to_index` gives for it. A simple translation of a constant gives it key 0, as a body does, and `a[1.5]` then reads a real element where JavaScript reads `undefined`: in an `ensures` that is a false proof. So a clause reads an element through a function of `semantics/element.vpr`, one for each element type:

```viper
function js_ix_key(x: JSNumber): Int
{
  js_num_eq(x, js_of_index(js_to_index(x))) && 0 <= js_to_index(x) ? js_to_index(x) : -1
}

function js_ix_get_bigint(a: Ref, k: Int): Int
  requires !(0 > k || k >= js_length(a))
  requires acc(js_slot(a, k).js_el_bigint, wildcard)
{
  js_slot(a, k).js_el_bigint
}
```

The file has one such function for each field that a clause can read, all with the same two preconditions on the location they read:

| Group | Function | Result |
|---|---|---|
| plain | `js_ix_get_<type>(a, k)` | `js_slot(a, k).js_el_<type>` |
| tagged | `js_ix_tag_<type>(a, k)` | `js_slot(a, k).js_el_tag_<type>` |
| tagged | `js_ix_value_<type>(a, k)` | `js_slot(a, k).js_el_<type>_value` |
| records | `js_ix_get_ref(a, k)` | `js_slot(a, k).js_el_ref` |

The plain group writes the first row; each later group adds its rows when it is built. A tagged element in a clause is the pair of the two functions with the same key, and it is used as a tagged field of M5 is, with `narrowing` for a use as the base value. A record element is `js_ix_get_ref(a, k)`, and `a[e].f` is the field of that reference, `js_ix_get_ref(a, k).f`, or its two tagged fields. The read of `f` needs the set permission of the records group: the reference is in `js_objs_f` by the entry line for elements. `old(a[e].f)` puts the whole expression in `old`. No trial has run the tagged or records functions in a clause; the steps that build them must run one, with the index `1.5` rejected.

A constant index passes its key, `-1` for a constant that is no index; any other index passes `js_ix_key(x)`. For an `x` that is no index the test of `js_ix_key` cannot be proved, as it is false in the model of the facts, so the precondition fails. A failed precondition is `contract_index`.

*   The index facts are written as the first conjuncts of the clause, and only for an index that reads no element and cannot fail: they stand outside whatever guards the read. A fact is `true`, so it does not strengthen a `requires`.
*   So an index that reads an element, as in `a[b[0]]`, has no facts, and such a clause ends `CONTRACT_NOT_WELL_DEFINED` also where it is well-defined. `doc/support.md` says so.
*   In a clause the array of `a[e]` is a name. `old(a)[0]` is refused; `old(a[0])` says it. `old(a[0]).f` is refused too; `old(a[0].f)` says it.
*   **A read below a tagged comparison is refused.** The strings design writes a tagged `===`, `!==` or `? :` as a conditional on the tags, so what stands below it is checked only when the tags let it be evaluated: with `n` `undefined`, `n !== a[1.5]` would be true without a check of the read, and in Node it is false. So in such a comparison or conditional, a read of an element with a plain type and a plain field `a[e].f` are refused with `INVALID_CONTRACT`, as a division there is. A tagged element and a tagged field may stand there, as their tag is read first and without a condition.
*   **One obligation for each read.** A tagged element is written as several calls for one read in the source. Its `contract_index` stands at the first call of `js_ix_tag_<type>`; the other calls of that read have none.
*   So `requires i >= 0 && i < a.length && Math.trunc(i) === i` comes before a clause with `a[i]`.

There is no quantifier. A contract can speak about single elements and not about all of them. A loop that writes `a[i]` for every `i` can prove that each access is in bounds, and nothing about the values afterwards. Open point O1: the design after M6, and `doc/support.md` names it as not supported.

## Loops

A loop needs, in addition to the M4 lines:

*   For each element field that the target uses and that the loop or its callees access: `forall l :: {l.f} l in js_locs_f ==> acc(l.f)`, always a whole permission (D13).
*   For each array root whose elements it reads or writes: the `within` line.
*   For each array variable that it assigns: `c != null` and `0 <= js_length(c) && js_length(c) <= 4294967295`. Without them a call `f(c)` after the loop fails its precondition.
*   For each counter that it changes: `rep(i) || js_num_lt(i, +0)`, and the facts.
*   For each element field, a frame line since `label l_loopN` of M4. A loop that writes no element of the field: `forall l: Ref :: {l.f} l in js_locs_f ==> l.f == old[l_loopN](l.f)`. A loop that writes elements of the roots `a`, `b`, also through a callee: the same with `&& js_slot_a(l) != a && js_slot_a(l) != b`. A written variable that the loop assigns cannot be named; then there is no line for that field.

All lines are checked at the start and after each round.

Trials: a sum over `a.length` is proved and `i <= a.length` rejected (`L-sum`, `L-sum_offbyone_false`); a loop that writes every `a[i]` leaves `b[0]` unchanged when `a != b` and the claim without `a != b` is rejected (`Z-fill`, `Z-fill_false`); a read-only loop inside a read-only loop, and a call of a reading function in a read-only loop, are proved with the frame line, in 10 and 7 s (`Y-nested`, `Y-loopcall`), and `assert false` in the inner body and after the call is rejected.

## Calls

The header of a callee gets the same ghost sets and lines. Its `ensures` must say what stays as it was, as the caller's sets are havocked by the call:

```viper
ensures forall l: Ref :: {l.f} l in js_locs_f && js_slot_a(l) != w ==> l.f == old(l.f)
```

with `w` the written roots of the callee, and without the condition when it writes none. The caller passes its set, which holds the locations of all its arrays, so no permission is lost and none is assumed. The call checks of M4 (`call_requires`, `call_effect`) apply to element effects.

**A callee's `requires` that reads an element** is asserted at the call with the arguments in place of the parameters, and so it needs what a clause in the callee has: the index facts for its indexes as first conjuncts, and the reads through the functions of "Clauses". An argument is a variable or a literal; a literal index is a constant and passes its key. A read that fails there belongs to the `call_requires` obligation of that clause at that call. Its error stands at the read inside the `assert`, and `obligations.ts` compares exact positions for this kind, so it gets one rule more: `application.precondition` at a position inside the text of that `assert` belongs to its `call_requires`. The target is `NOT_PROVED`. The callee's own target has already shown `contract_index`, so this happens only when an earlier clause fails at the call or a fact is missing. A literal is no argument; give it a name first. Trials: after `set0(a)`, `b[0]` is unchanged with `a != b` and the claim without it is rejected (`N-call`, `N-call_false`, 4 s).

## Order of evaluation

`a[e]` evaluates `a`, then `e`, then checks the bound, then reads. An element read below `&&`, `||` or `?:` is one that JavaScript can skip, so `temporaries.ts` puts it and its check into the `if`, as a field read (`mustBeSkipped`): `i < a.length && a[i] > 0n` asks for the bound only when the left side holds. `a[e] = v` evaluates `a`, `e`, `v`, then checks and writes, so a call in `v` that writes `a` is seen by the write. `a[e] += v` evaluates `a`, `e`, reads, evaluates `v`, writes. A literal evaluates its elements from left to right before the allocation.

## Typed form and rules

New IR nodes: `element` (array, index), `array-length`, `array-literal`; the statement `write-element`; types `{ array: ElementType }`. The name is `array-length` and not `length`, which is the string node of `ir.ts`; `comparesLengths` in `lengths.ts` also takes it, so that `a.length === b.length` is written on integers. An array variable is a `variable` node of array type.

| Source | Plain group (`heap.array`) | Tagged group (`heap.array.tagged`) | Records group (`heap.array.record`) |
|---|---|---|---|
| `a[e]` | `read-element`, `read-element-boolean`, `read-element-number`, `read-element-string` | `read-element-tagged` | `read-element-record` |
| `a[e] = v` | `write-element`, `write-element-boolean`, `write-element-number`, `write-element-string` | `write-element-tagged` | `write-element-record` |
| literal | `allocate-array`, `initial-element`, `initial-element-boolean`, `initial-element-number`, `initial-element-string` | `initial-element-tagged` | `initial-element-record` |
| `a.length` | `array-length` | — | — |
| declaration, assignment | `declare-array`, `assign-array` | — | — |
| `===`, `!==`, `? :` | `equal-array`, `not-equal-array`, `conditional-array` | — | — |
| argument | `argument-array` | — | — |

As for fields, an ID without a suffix is that of `bigint`. An update such as `a[e] += v` uses the rule of the update with `read-element*` and `write-element*`.

## Obligations and statuses

New kinds: `index_bounds` (each access in a body), `contract_index` (each element read of a clause), `record_escape`, and the loop lines `loop_index_entry` and `loop_index_kept` for counters. `read_effect`, `write_effect`, `frame`, `permission_return`, `declared_type`, `narrowing` and the call kinds cover elements too.

A failed `index_bounds` is a failure to admit the domain (spec 240), not a violation: the status is `NOT_PROVED` with reason `INDEX_NOT_IN_BOUNDS`, and the message says `the index was not shown to be a whole number from 0 to below the length`. A failed `record_escape` is `NOT_PROVED` / `OBLIGATION_REJECTED`, as nothing that replay can see is broken. Replay runs the original code and reports `VIOLATION` only when the run breaks a clause or an effect:

*   **A clause that reads outside an array, or a hole, has no value** and never counts, as a clause that divides by zero. `evaluate.ts` gives it `no-value`. So a failed `contract_index` never gives `VIOLATION`.
*   **A returned value outside the declared result type** (`undefined` from a read outside, `null` for `bigint` through `!`) is no usable result, as today (`judgeable` in `replay.ts`). The contract was never proved about such a value: its `index_bounds` or `narrowing` obligation is rejected first, so the target is `NOT_PROVED` with that reason and never `PROVED`.

## Assumptions

| ID | Text, for parameter 0 `a` | Origin |
|---|---|---|
| `domain[0]` | `a is an ordinary array: not a proxy, a typed array or an instance of a subclass of Array. It may be the same object as another parameter` | `type-annotation` |
| `domain[0].elements` | `every index below a.length is an own data property of a with a value of type number; a has no holes among them` | `type-annotation` |
| `domain[0].elements.writable` | `the elements of a are writable` | `contract` |
| `domain[0].elements.value` | records group: the M3 text for each element object and each modeled field; tagged group: the M5 text for each element | `type-annotation` |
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

The harness builds each array as `[]` with one `defineProperty` for each index: writable, enumerable and configurable. The second run wraps each array in one `Proxy` whose traps note the operation, the array and the index or `length`. After the run it gives, for each array, `length` and the values at the indexes that are own keys below it.

*   An access without an effect is `VIOLATION` / `EFFECT_VIOLATED`, as in M3. An access of `length` needs no effect. A field access on an object is allowed by an entry for a root that is this object, or that held it as an element at entry.
*   After a write outside the array, the clauses are read on what JavaScript then has: `a.length` is the new length, and a read of a missing index has no value (see "Obligations and statuses").

The eligibility of a file for replay is unchanged: the accepted forms call no code.

## Receipt and `reproduce`

`schemaVersion` of the receipt stays 2. A target with an array has the profile `m6`, the sentence of `math.vpr`, and this sentence more in the assumption `trusted-tools`: `The same holds for the meaning of semantics/array.vpr, semantics/element.vpr and semantics/index.vpr, with the facts that relate array keys to numbers, and for the methods js_init_array_*, which give a new array its length and one permission for each element`. Other targets keep theirs, byte for byte. `claim.effects` lists element effects in the form of the contract. `inputDomain` lists an array parameter as `{ "type": "array", "element": "number" }`, with `"length": n` for a tuple. `reproduce` compares them as today. The bundle gets the prelude files inside the generated program, not as files.

## Capability

Each of the three capabilities is closed until its rules are qualified, by the procedure of M2. While it is closed, a target that needs it ends `UNSUPPORTED_TYPE` at the first array type, and shows no reason that only an open gate can give. `CapabilityId`, `rules.schema.json`, `qualification.schema.json`, `FOLDERS` (`built-ins/Array/length`, `language/expressions/array`, `language/expressions/property-accessors`, `language/expressions/strict-equals`) and `ALL_CAPABILITIES` learn the three IDs.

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

**Who can be written, in the records group**

| Form | Result | Verdict |
|---|---|---|
| A ghost set `js_writable` with the lower bound only | a true contract about a record that is no element is lost in a loop (the first run of `R3.py`, `out-Y2.log`) | rejected |
| The set with both bounds, the upper one by `exists` or by a witness function | loop: out of memory (`Y-rloop`, `X1-rloop`); call: the prover crashes with `exists` (`Y-callup`) | rejected |
| The formula as an `assert forall ... exists` at a call | out of memory (`Y-w-call`, first form) | rejected |
| The call check in a branch that ends with `inhale false` and one `nd` for all checks | the second check is never reached: an undeclared write is accepted (found by the review) | rejected: false proof |
| The formula in the check and the frame, one stop with its own variables for each call check | 3 to 30 s | chosen |

**Not measured:** `smt.relevancy` other than 0 for the rejected forms. The options are the same for every run and the value 0 was set for `number` (M2 design), so a change would re-qualify every rule.

## Files

| File | Change |
|---|---|
| `semantics/array.vpr`, `semantics/index.vpr`, `semantics/element.vpr` | New |
| `src/frontend/records.ts`, `subset.ts`, `contracts.ts`, `effects.ts`, `capabilities.ts` | Array types, accesses, literals, clauses, effects version 2, the gates |
| `src/lower/ir.ts`, `lower.ts`, `loops.ts`, `temporaries.ts`, `lengths.ts` | The new nodes, loop lines, skipped reads, length comparisons |
| `src/silver/emit.ts`, `text.ts`, `obligations.ts`, `map.ts` | Viper text and obligations |
| `src/values.ts`, `evaluate.ts`, `decision.ts`, `analysis.ts` | Values, statuses |
| `src/evidence/input.ts`, `witness.ts`, `model.ts`, `replay.ts`, `trace.ts`, `container.ts`, `harness.mjs`, `harness-worker.mjs`, `receipt.ts`, `bundle.ts`, `contract.ts` | Inputs, replay, receipt |
| `schemas/contracts.schema.json`, `resolved-contract`, `witnesses`, `replay`, `receipt`, `obligations`, `rules`, `qualification` | The new forms |
| `semantics/rules.json`, `traceability.json`, `qualification.json` | Rules, links, gate |

## Tests

**Each rule** has (a) a true corpus case, (b) a false one, (c) a comparison with Node, (d) a wrong translation that a backend test rejects, and (e) a refused neighbor, and the Test262 files of its folders.

| Area | Must show |
|---|---|
| Wrong translations | a clause that reads an element by its location without the function, with the index `1.5`; two stops that share `nd` and `j`, with arrays of equal length (records); a length not tied to the array; `a[-0]` as another key than `a[0]`; a loop frame that names the written root's locations as unchanged; a callee header without the unchanged line; two representations of one array accepted; a fact with `<` for `<=`; a literal that reuses an old location |
| Vacuity | for each true backend program, separate programs with `assert false` at its end, at the end of each loop body, in each branch, after each call and after each allocation; each is rejected. The part of a stop behind its `assert` is exempt: it ends there by design. A contradiction inside a body or a branch is not seen at the end. A permission taken twice is accepted by Silicon and proves everything; one trial generator made that mistake. |
| Against Node | every element rule, in a body and in a clause, over indexes `0`, `-0`, `1`, `0.5`, `1.5`, `-1`, NaN, `Infinity`, `length - 1`, `length`; element values as for their types. In a clause, Node's evaluation gives a value and the proof accepts the clause as well-defined only for a whole index inside the array. |
| Facts | `index-facts.test.ts`, see "Prelude" |
| Unit | each refused row of "Goal and scope"; a plain element or field read below a tagged comparison or conditional; D7 for parameters, variables and arguments; `contract_index`; each row of the two tables of "Effects"; programs of targets without arrays unchanged byte for byte |
| Replay | one shared array, `-0` and NaN as elements, an out-of-range write, an undeclared write, a hole |

**Corpus.** These cases and their expected results are fixed before the campaign (spec 341). `a`, `b` are `bigint[]` unless written; "read a" and "write a" are effects on the elements; every function with a literal index has `requires` that the array is long enough.

| Case | Function body and effects | Contract | Expected |
|---|---|---|---|
| `true-get` | `(a, i: number) return a[i];` read a | requires `Math.trunc(i) === i && i >= 0 && i < a.length`; ensures `result === a[i]` | `PROVED` |
| `true-negzero` | `return a[-0];` read a | ensures `result === a[0]` | `PROVED` |
| `false-fraction` | `return a[0.5];` read a | ensures `a.length > 0` | `NOT_PROVED` / `INDEX_NOT_IN_BOUNDS` |
| `false-past-end` | `return a[a.length];` read a | ensures `a.length > 0` | `NOT_PROVED` / `INDEX_NOT_IN_BOUNDS` |
| `true-clause-guard` | `(a, i: number) return 0n;` read a | requires `a.length > 0`, `i !== 0 \|\| a[i] === a[0]` | `PROVED` |
| `bad-clause-requires` | the same function | requires `i === 1.5 && a.length > 1`, `a[i] === a[i]` | `NOT_PROVED` / `CONTRACT_NOT_WELL_DEFINED` |
| `bad-clause-ensures` | the same function | requires `i === 1.5 && a.length > 1`; ensures `a[i] === a[i]` | `NOT_PROVED` / `CONTRACT_NOT_WELL_DEFINED` |
| `bad-clause-invariant` | a loop that changes only its counter, read a | requires `a.length > 1`; invariant `a[1.5] === a[1.5]` | `NOT_PROVED` / `CONTRACT_NOT_WELL_DEFINED` |
| `bad-clause-old` | `return 0n;` read a | requires `a.length > 1`; ensures `old(a[1.5]) === old(a[1.5])` | `NOT_PROVED` / `CONTRACT_NOT_WELL_DEFINED` |
| `bad-clause-tagged-compare` | `(a, n: bigint \| undefined) return 0n;` read a | requires `a.length > 1`; ensures `n !== a[1.5]` | `INVALID_CONTRACT` |
| `bad-clause-past-end` | `return 0n;` read a | ensures `a[a.length] === a[a.length]` | `NOT_PROVED` / `CONTRACT_NOT_WELL_DEFINED` |
| `false-not-whole` | `true-get` without `Math.trunc` | same precondition, empty `ensures` | `NOT_PROVED` / `INDEX_NOT_IN_BOUNDS` |
| `true-alias` | `a[0] = 1n; return b[0];` write a, read b | ensures `(a === b && result === 1n) \|\| (a !== b && result === old(b[0]))` | `PROVED` |
| `false-alias` | the same | ensures `result === old(b[0])` | `VIOLATION` |
| `true-frame-element` | `a[0] = 1n; return 0n;` write a, length above 1 | ensures `a[1] === old(a[1])` | `PROVED` |
| `false-frame-element` | the same | ensures `a[0] === old(a[0])` | `VIOLATION` |
| `false-undeclared` | `a[0] = 1n; return 0n;` read a | ensures `a.length > 0` | `VIOLATION` / `EFFECT_VIOLATED` |
| `true-sum` | a loop to `i < a.length` that adds, read a | ensures `a.length === old(a.length)` | `PROVED` |
| `false-sum-past-end` | the same with `i <= a.length` | the same | `NOT_PROVED` / `INDEX_NOT_IN_BOUNDS` |
| `true-countdown` | the loop from `a.length - 1` down to 0, read a | the same, no condition on the length | `PROVED` |
| `true-fill-other` | a loop that writes `a[i] = 0n`, then `return 0n;` write a, read b | requires `a !== b`; ensures `b[0] === old(b[0])` | `PROVED` |
| `false-fill-alias` | the same without the `requires` | the same ensures | `VIOLATION` |
| `true-literal` | `const c = [1n, 2n]; c[0] = a[0]; return c[1];` read a | ensures `result === 2n` | `PROVED` |
| `false-literal` | the same | ensures `result === 1n` | `VIOLATION` |
| `true-call` | `set0(a); return b[0];` write a, read b | requires `a !== b`; ensures `result === old(b[0])` | `PROVED` |
| `false-call-alias` | the same without the `requires` | the same ensures | `VIOLATION` |
| `true-tuple` | `(t: [bigint, bigint]) return t[1];` read t | ensures `result === t[1]` | `PROVED` |
| `unsupported-*` | `push`; a literal with a hole; `a.length = 0`; `for...of`; spread; `Float64Array`; an array result; `number[]` beside `(number \| null)[]` | — | the code of "Goal and scope" |
| `true-bang` (tagged) | `(a: (bigint \| null)[]) return a[0]!;` read a | requires `a[0] !== null`; ensures `result === a[0]` | `PROVED` |
| `false-bang` (tagged) | the same; a witness with a `null` element | ensures `result < 0n \|\| result > 0n \|\| result === 0n` | `NOT_PROVED` (`narrowing`) |
| `true-record` (records) | `(a: Cell[], p: Cell) p.value = 1n; return a[0]!.value;` write p.value, read a.value | ensures `(a[0] === p && result === 1n) \|\| (a[0] !== p && result === old(a[0].value))` | `PROVED` |
| `false-record` (records) | the same | ensures `result === old(a[0].value)` | `VIOLATION` |
| `false-element-field` (records) | `return a[0]!.value;` read a, and no field entry | ensures `a.length > 0` | `VIOLATION` / `EFFECT_VIOLATED` |
| `false-two-calls` (records) | `w(a); w(b); return 0n;` with `w(x: Cell[])` requiring `x.length > 0` and doing `const c = x[0]!; c.value = c.value; return 0n;`; write a.value, read b.value | requires `a.length === b.length && a.length > 0`; ensures `a.length > 0` | `VIOLATION` / `EFFECT_VIOLATED` |
| `false-escape` (records) | `const o = { value: 1n }; a[0] = o; return 0n;` write a | ensures `a.length > 0` | `NOT_PROVED` (`record_escape`) |

Further: the four or more real functions that the last step finds in the sources, with licence, by the procedure of `corpus/real-world.md`, each with its expected result fixed before its run.

## Order of work

Each step is one commit or more, with RED and GREEN runs, gates closed until a group is qualified. Done when the step's tests pass and `npm run test:unit` fails only where an earlier step failed.

**Plain group** (`heap.array`):

1. Array types of parameters, `a.length`, `===`, the prelude, the gate, unit tests of all refusals.
2. `a[e]` reads: index facts, `index_bounds`, `index-facts.test.ts`, backend tests against Node, and `read` effects on elements (contracts version 2, the plain `elements` form), which come with the reads as no read is accepted without one.
3. Clauses with elements, `contract_index`, inputs, witness search and replay for arrays.
4. Loops: counters, loop lines, frame.
5. Writes, and the `write` mode of element effects.
6. Literals, also in loops.
7. Calls with arrays; receipt and `reproduce`.
8. Corpus, reviews, Test262, `doc/support.md`, traceability, real functions, measurements, qualification; the gate `heap.array` opens.

**Then the tagged group:** 9. Tagged and literal-union elements, their corpus cases, qualification.

**Then the records group:** 10. First the proof time of record targets is measured, with hand-written programs of growing size, before the code is built; then the sets and the formula, effects on element fields, `record_escape`, the alias walk and D4; 11. calls with element records, corpus, qualification.

Steps 1 to 3 cover reading without loops, step 4 reading in loops (561 of the 875 only read, 247 have a loop), step 5 the 135 writers, step 6 the 155 with literals. Array parameters of numbers, strings and booleans are 160 of the typed ones and of a named type 89, which steps 10 and 11 cover.

## Open points

Nothing in the spec is lowered by them. O3 of the first draft (`a[e]!`) is decided in D10.

| | Point | Proposal |
|---|---|---|
| O1 | Contracts cannot speak about all elements. The spec allows quantifiers only "with a separately specified, well-defined logical syntax and qualification" (§4.2) and does not ask for them. Without them a loop that fills or sorts proves only bounds and single elements. | Deferred: a design of its own after M6, a bounded `forall` over indexes of one array, named in `doc/support.md`. |
| O2 | Array results, 216 functions with no other array blocker, need transfer of ownership, which the spec defers (224). | Keep refused in M6. |
| O4 | Module constant arrays (`const T = [1, 2] as const`) stay refused by the M5 decision that a literal array is no literal initializer and can be changed through a cast. | No change in M6. |
| O5 | D7 refuses `number[]` beside `(number \| null)[]`. A later version could prove the two cases apart. | Keep refused. |

## Changes to other documents

`doc/viper-ts-m4-design.md` ("**`emit.ts` must never write**") and the header of `src/silver/emit.ts` get the exceptions of "What the emitter may write". The M4 design also says "Only the name of the method and the numbers of the fields differ from the callee's own program", and `tests/unit/emit.test.ts` checks that. It no longer holds for a callee proved in its M3 form inside a program in the set form ("Arrays of records"): the sentence and the test get this exception. The test at `tests/unit/emit.test.ts` that bans `while` in a program without a loop learns the stop of the records group. That test and `tests/unit/strings-emit.test.ts` refuse `domain` and `axiom` outside the number and string preludes: an array example added to them strips the allowed preludes first, and the patterns stay as strict.

`doc/viper-ts-design.md`: "Shared objects" names the set form for arrays; Alternative E is taken for arrays. `doc/support.md`: the accepted and refused forms, the index rule, the assumptions, the limits, and that no contract can speak about all elements (O1). `README.md`: the arrays row of the table and the plan line.

## Risks

| Risk | Effect | Mitigation | What remains |
|---|---|---|---|
| A trusted fact is wrong | False proof | Proved by Z3 in a model except the symbolic step facts, which rest on IEEE 754 exactness; compared with Node; reviewed | The reading of the model; the two step facts for a step that the tests do not try |
| The quantified permission is incomplete for more arrays or larger functions | True contracts are not proved | Measure in the last step with 16 arrays; `INCONCLUSIVE`, never a weaker check | Sizes above the measured ones |
| Z3 runs out of memory as in the rejected forms | No result | The chosen form made no inverse functions; the vacuity and backend tests run it | Allocation in loops and element effects each had few small trials |
| In the records group, a small change of the emitted form makes Z3 instantiate without end (four forms did) | No result; never a proof | Emit the trialed forms; the backend tests run them | Larger targets than the trials |
| A user cannot state that an index is whole without `Math.trunc` | Refused proofs | `scalar.math` is M5; `doc/support.md` shows the line | — |
