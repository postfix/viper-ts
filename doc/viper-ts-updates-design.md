# Design: `++`, `--` and compound assignments

This document specifies the increment, decrement and compound assignment forms that spec R-SEM-04 rejects "until individually specified". Every form that is not listed under "Accepted forms" stays refused.

## Why

A scan of real projects found 110 functions on plain values with a loop. 99 of them use `++` or an operator such as `+=` ([corpus/real-world.md](../corpus/real-world.md)).

## Accepted forms

| Form | Type of the target and of `e` | Means | Rules |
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

**Place.** A statement of its own, or the update of a `for`. Brackets around the whole update of a `for` are accepted, as around an assignment there.

## Refused

All are `UNSUPPORTED_SYNTAX`, except where the table says otherwise.

| Refused | Note |
|---|---|
| Any form above as a value: `y = x++`, `g(++x)`, `return x += 1n`, `while (i++ < n)`, a clause of a contract | The message names the operator and the two accepted places. |
| `**=`, `<<=`, `>>=`, `>>>=`, `&=`, `\|=`, `^=`, `??=` | Their binary operators are not supported. The message is `the operator **= is not supported`, with the operator that stands there, at each place. |
| A form in the `init` of a `for`; two updates joined by a comma | Neither is one of the two places. |
| `(x++);`, `(x) += 1n`, `(a.f)++` | As for `(x = e);` and `(x) = e`. |
| A `const` as the target | The same message as for `const c = 1n; c = 2n;`. |
| Another type: a `boolean` or a record with `++`; `%=` on `number`; a string | `UNSUPPORTED_TYPE` |

## Lowering

`lower.ts` turns each form into the typed form of the assignment in the column "Means". Nothing after `lower.ts` knows the short form. So effects, loops, temporaries, the Viper program, `textProblem`, the trace and the evaluation of clauses treat it as that assignment, and no rule in `semantics/` is new.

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

Each node that the lowering makes for an update has the span of the whole update. The read of the target has the span of the target, and so does the `write_effect` of a field.

## Tests

| Claim | Test |
|---|---|
| Accepted and refused forms, with their messages and rules | `tests/unit/updates.test.ts` |
| The lowered program is that of the long form | `tests/unit/updates.test.ts` |
| Node, the typed form and the trace agree on random functions | `tests/unit/updates.test.ts` |
| Silicon proves Node's result and rejects a wrong one, for each operator and type, with aliases and calls; the emitted program agrees with Node on random functions | `tests/backend/update-values.test.ts` |
| Whole runs, with a replayed violation in a loop with `i++` | corpus cases `true-update-*`, `false-update-*`, `open-update-*` |

## Proposed, not built: replay of a target that its file does not export

**Today.** A false claim about a function that its file does not export, such as `countTrailingZeros` of math.gl, is not replayed: `NOT_PROVED`, "`countTrailingZeros` is not exported". [viper-ts-design.md](viper-ts-design.md) asks for this under "Replay eligibility". [SPEC-DRAFT.md](SPEC-DRAFT.md) does not: §8.1 asks for the compiler's output for the unchanged source and a trusted harness, and R-SEC-04 for a module that runs nothing when it is loaded.

**Proposal.** For such a target, the bytes of `module.mjs` are the JavaScript that the compiler wrote, unchanged, and behind them one line:

```js

export { countTrailingZeros };
```

The harness then calls it by that name, as it does today with an exported name.

- **When.** Only when `exportOf` finds no name, and every other rule of "Replay eligibility" holds, on the JavaScript without the line. If the file already exports something else under the name of the target (`export { g as f }`, `export { f } from "./x.js"`), the refusal stays: a second export of one name is a syntax error.
- **Which name.** The name of the function declaration in the source, which is the contract's `symbol`. The line is built only from a name that is an identifier. The compiled JavaScript is still never read to choose a function. If it had no function of that name, Node would refuse to load the module, and the replay fails with no verdict.
- **Only the target's file.** The other files of a replay across files are not changed. They import by name, so one more export changes none of their imports.

**Receipt.** `replay.executionIdentity` gets the optional field `addedExport`, with the name, in `receipt.schema.json` and `replay.schema.json`. `moduleSha256` stays the hash of the bytes that ran. The compiler's own JavaScript is those bytes without the last line, which `addedExport` determines.

**Reproduce.** It compiles the frozen source again, adds the line by the same rule and compares `executionIdentity`, with `addedExport`. A bundle that claims the field for an exported target, or omits it for one that is not, differs. A bundle without the field means what it means today.

**Security.** The line declares no code and runs none. The name comes from the source tree, not from the compiled text or from the contract file as free text. The project cannot see the new export: the replayed files have no `export *`, no `import()` and no namespace import, and the harness alone imports the module by namespace. A target that no code of the project can call is judged as any other: the claim is about the function on every input that its contract allows.

**Changes, if accepted.** "Replay eligibility" and the receipt fields in viper-ts-design.md; `eligibility` in `src/evidence/replay.ts`; the module bytes and identity in `src/evidence/container.ts`; the two schemas; `reproduce`. Tests: the line and the field for a target that is not exported, each kept refusal, an edited `addedExport` in a bundle, and a replayed violation of a function that is not exported, in a container.
