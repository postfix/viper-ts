# Design: `++`, `--` and compound assignments

This document specifies the increment, decrement and compound assignment forms that spec R-SEM-04 rejects "until individually specified". Every form that is not listed under "Accepted forms" stays refused.

## Why

A scan of real projects found 110 functions on plain values with a loop. 99 of them use `++` or an operator such as `+=` ([corpus/real-world.md](../corpus/real-world.md)).

## Accepted forms

| Form | Type of the target and of `e` | Means | Rules of the long form |
|---|---|---|---|
| `x++`, `++x` | `bigint` | `x = x + 1n` | `add`, `literal-bigint` |
| `x++`, `++x` | `number` | `x = x + 1` | `add-number`, `literal-number` |
| `x--`, `--x` | `bigint` | `x = x - 1n` | `subtract`, `literal-bigint` |
| `x--`, `--x` | `number` | `x = x - 1` | `subtract-number`, `literal-number` |
| `x += e` | `bigint` or `number` | `x = x + e` | `add`, `add-number` |
| `x -= e` | `bigint` or `number` | `x = x - e` | `subtract`, `subtract-number` |
| `x *= e` | `bigint` or `number` | `x = x * e` | `multiply`, `multiply-number` |
| `x /= e` | `bigint` or `number` | `x = x / e` | `divide`, `divide-number` |
| `x %= e` | `bigint` | `x = x % e` | `remainder` |
| `x &&= e` | `boolean` | `x = x && e` | `and` |
| `x \|\|= e` | `boolean` | `x = x \|\| e` | `or` |

**Target** `x` is one of the targets of `=`:

- a `let` variable. The rule is `assign`.
- a parameter. It gets the copy that any assigned parameter gets. The rule is `assign`.
- a field `a.f`, where `a` is a parameter or a local variable. The rules are `read-field` and `write-field`.

These three rules, and those of the column "Rules" above, stand for the ID of the type: `assign-number`, `read-field-boolean` and so on (`semantics/rules.json`).

**Place.** A statement of its own, or the update of a `for`. Brackets around the whole update of a `for` are accepted, as around an assignment there.

## Refused

All are `UNSUPPORTED_SYNTAX`, except where the table says otherwise.

The [operators design](viper-ts-operators-design.md) adds `&=`, `|=`, `^=`, `<<=`, `>>=` and `>>>=` for the operand types of their operators, with the same places and order.

| Refused | Note |
|---|---|
| Any form above as a value: `y = x++`, `g(++x)`, `return x += 1n`, `while (i++ < n)`, a clause of a contract | The message names the operator and the two accepted places. |
| `**=`, `??=` | Their binary operators are not supported. The message is `the operator **= is not supported`, with the operator that stands there, at each place. Until `**` on `bigint` got its rules, from when `**=` is accepted there. |
| A form in the `init` of a `for`; two updates joined by a comma | Neither is one of the two places. |
| `(x++);`, `(x) += 1n`, `(a.f)++` | As for `(x = e);` and `(x) = e`. |
| A `const` as the target | The same message as for `const c = 1n; c = 2n;`. |
| Another type: a `boolean` or a record with `++`; `%=` on `number`; a string | `UNSUPPORTED_TYPE` |

## Lowering

`lower.ts` turns each form into the typed form of the assignment in the column "Means". Nothing after `lower.ts` knows the short form. So effects, loops, temporaries, the Viper program, `textProblem`, the trace and the evaluation of clauses treat it as that assignment.

## Rule IDs

Spec §5 asks for separate capability IDs for the token, so each update also counts under an ID of its own, beside the rules of the operator, of the literal and of the write: `increment` for `++`, `decrement` for `--`, before or after the target, and `add-assign`, `subtract-assign`, `multiply-assign`, `divide-assign`, `remainder-assign`, `and-assign` and `or-assign`. On a `number` the IDs end in `-number`; there is no `remainder-assign-number`, and `and-assign` and `or-assign` take only a `boolean`. They are statement rules in `semantics/rules.json`, of the capability of their representation.

Two places read the syntax tree before the lowering and must count an update as an assignment:

- the check in `subset.ts`, which marks the variable as assigned for the invariants of the loops;
- the search for assigned parameters in `lower.ts`, which decides which parameters get a copy. A missed copy would let a clause read the new value where it means the value at entry.

## Evaluation order

1. The object `a` is a variable, so it is evaluated once and no expression can change it.
2. The old value of the target is read before `e` is evaluated. In `a.f += g(a)` the field is read before the call of `g`, also when `g` writes `f`. The temporaries of the left operand give this order.
3. `e` is evaluated once.
4. The result is written to the target.

`x &&= e` and `x ||= e` evaluate `e` only where JavaScript does.

## Effects

`a.f += e` reads `f` and writes `f`: it needs the obligations `read_effect` and `write_effect`, so the contract needs a `w` effect on `a.f`.

`a.f &&= e` and `a.f ||= e` need the `w` effect also in a run where JavaScript does not write. There the lowered form writes the value that the field has.

## Division and remainder

`x /= e` and `x %= e` on `bigint` have the `source_division` obligation of `x / e` and `x % e`. Its source span is that of the whole operation, `x /= e`, as it is for `x / e`.

## Spans

Each expression that the lowering makes for an update, with the literal of `++` and `--`, has the span of the whole operation, such as `x /= e`, without the semicolon of the statement. The assignment or the field write has the span that such a statement has with `=`. The read of the target has the span of the target, and so does the `write_effect` of a field.

## Tests

| Claim | Test |
|---|---|
| Accepted and refused forms, with their messages and rules | `tests/unit/updates.test.ts` |
| The lowered program is that of the long form | `tests/unit/updates.test.ts` |
| Node, the typed form and the trace agree on random functions | `tests/unit/updates.test.ts` |
| Silicon proves Node's result and rejects a wrong one, for each operator and type, with aliases and calls; the emitted program agrees with Node on random functions | `tests/backend/update-values.test.ts` |
| Whole runs, with a replayed violation in a loop with `i++` | corpus cases `true-update-*`, `false-update-*`, `open-update-*` |

## Replay of a target that its file does not export

A false claim about such a function, such as `countTrailingZeros` of math.gl, was not replayed: `NOT_PROVED`, "`countTrailingZeros` is not exported". It is replayed now. The module is the compiler's JavaScript with the line `export { countTrailingZeros };` behind it, and `replay.executionIdentity.addedExport` names the added export. The rules are in [viper-ts-design.md](viper-ts-design.md), "Replay eligibility". This does not change what SPEC-DRAFT.md asks: §8.1 asks for the compiler's output for the unchanged source, whose bytes stay in front, and R-SEC-04 for a module that runs nothing when it is loaded, which the line does not.
