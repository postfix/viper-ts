# Viper-TS M4: loops and calls

--------------------------------------------------------------------------------

**Author:** Janis Vizulis
**Date:** 2026-12-24
**Status:** Built; "M4 is finished when" has the state. Approved for building by the coordinator, 2026-12-24, after two reviews. The first compared the design with the spec and the code and asked whether it can be built. The second looked for a way to a false `PROVED` and, after the fixes, found none in 42 more projects (`review-m4-sound/way/out.txt`), and its last points are in this version.
**Base:** `doc/viper-ts-design.md` ("the M1 design"), `doc/viper-ts-m2-design.md` ("the M2 design") and `doc/viper-ts-m3-design.md` ("the M3 design") at commit 52fd249. This document states only what M4 adds or changes. Everything else in them stays in force. "The spec" is `doc/SPEC-DRAFT.md` at the same commit. `README.md` counts where it differs from the spec.

The branch `fix/run-limits` (read at d8bf31a) is merged before M4 is built. "The run limits" in this document are its rules: "What a run writes and keeps" in the M3 design of that branch, and `src/evidence/fit.ts`.

The branch `fix/replaced-function` is merged before M4 is built too. It adds the check that a function is not the target of an assignment in its file, for every target. This document calls it **the check for replaced functions**.

**The check for replaced functions** is `replacements(fn, checker, target)` in `src/frontend/replaced.ts`, merged at 166fd85. `target` needs the fields `runsAsScript`, `readable`, `runsAsCommonJs` and `packageOf` of `ProjectTarget`, and the call belongs inside `analyze()`. It returns the places that can replace the function of the declaration, and nothing when there are none. For a file that runs as a script it returns that one reason. A target that it refuses ends `UNSUPPORTED_SYNTAX`.

The **start commit** is 52fd249. Every comparison with an earlier program, text or hash in this document means that commit.

**Trials** are hand-written Viper programs and small Node programs in the scratch folder `m4-trials/`. They ran through the pinned runner with the options of this version. A number such as (T04) names the file that starts with it, and `out-*.txt` beside it holds the answer. The folder is outside the repository. The unit that writes a test copies the programs and projects that the test needs into the repository.

## Goal and scope

A user can prove contracts of functions that loop and that call other functions of the project. The capabilities are `control.loop` and `call.closed`. A loop is proved with an invariant that the user writes. A call is proved with the contract of the called function, and only when that function is itself proved in the same run.

**M4 accepts**, in addition to M3:

*   `while (c) body`.
*   `for (init; c; update) body`. `init` is a `let` or `const` declaration as in a statement of its own, so also one with several variables, or one assignment, or nothing. `update` is one assignment to a variable or a field, or nothing. `c` is required. Brackets around `c` and around the assignment in `init` or `update` are accepted and mean nothing. (Around an assignment that is a statement of its own they stay refused, as today.)
*   Loops inside loops and inside `if`.
*   `g(e1, e2)`, where `g` is a function declaration of the project and a target in the same `contracts.json`. It can stand wherever its result type can stand, and as a statement of its own, which drops the result.
*   Record variables as arguments, also for a new object. Two arguments can be one object.
*   A callee in the same file, or one that a named import with a relative path brings in, also through named re-exports.
*   `invariants` in the contract.

**Still refused:**

| Code | Reason code |
|---|---|
| `break`, `continue` or `return` inside a loop, and labels | `UNSUPPORTED_SYNTAX` |
| `do`, `for...in`, `for...of`, `for (;;)`, `var`, the comma operator. `i++`, `i += 1n` and the like are accepted as statements and updates: see [viper-ts-updates-design.md](viper-ts-updates-design.md) | `UNSUPPORTED_SYNTAX` |
| Recursion, direct or through other functions | `UNSUPPORTED_CALL` |
| A callee that is not a target, is in a package or in a file outside the project folder, is declared with `declare`, or has several declarations | `UNSUPPORTED_CALL` |
| A constant of the module that holds a function: `const k = g;`, then `k(n)` | `UNSUPPORTED_CALL` |
| A callee that comes through `export default` of an expression, a default export without a name, `export *`, an import of a package, a path that names a folder (`./`, `./d/`), or a path that only `paths` or `rootDirs` resolves | `UNSUPPORTED_CALL` |
| `a.m()`, also `m.f()` after `import * as m`, `(p ? f : g)()`, `f?.()`, `new F()`, a function in a local variable or a parameter, or passed as an argument, a tagged template | `UNSUPPORTED_SYNTAX` |
| An object literal or a conditional expression with records as an argument. Give it a name first. | `UNSUPPORTED_SYNTAX` |
| A call in a contract clause, except `old` | `INVALID_CONTRACT` |

`break`, `continue` and `return` in a loop are refused because the spec says so (line 206) until a verified lowering supports them. The lowering of this document would carry them: in a trial, a `return` inside a loop was proved when true and rejected when false (T02, T09). A later version can add them without changing a proof.

## Spec requirements

Every sentence of the spec that names loops, calls, closure, recursion, termination or invariants, and those that the end of M4 depends on. The spec does not use the word "decreases".

| Line | What it says | Where it is met |
|---|---|---|
| 19, 29, 33 | The claim holds if the function completes normally. It does not imply termination. | D9, "Termination" |
| 31 | Verified callers establish the precondition and transfer permissions. No unproved external contract is a fact. | "Calls", D10, D12 |
| 46 | M4: `control.loop`, `call.closed` | This document |
| 50 | M1 to M4 are the smallest pilot | "Corpus" |
| 54 | Recursion, closures and dynamic dispatch are rejected. An unsupported construct in the closure is a blocker. | "Still refused", "Status of a caller" |
| 56 | Code that runs when a module loads is inside the boundary | "Which function a name means", rules 6 and 7; "Replay" |
| 98 | One proof for the closure, or an account of every obligation in separate runs | D11, `claim.callees` |
| 106, 110 | Imports and symbols come from the compiler, module resolution is explicit | "Which function a name means", `module-resolution` |
| 112 | Every dependency of a target is verified, with the transitive closure; names are made unique | "Order of a run", "Names" |
| 149, 150 | `old` and parameters mean the entry; effects are an upper limit | "Invariant clauses", D12 |
| 151 | Format of `invariants`, exact loop by its span and the hash of the source, only values in scope, start and preservation, a missing invariant is reported, an empty list for functions without loops | "Contracts", `claim.invariants` |
| 152 | No arbitrary calls in clauses | "Still refused" |
| 159 | Proved call sites are told apart from assumptions about external callers | The `call_*` obligations; `conditionalOn` stays |
| 163 | Anyone may propose an invariant; nobody may invent the summary of a call | Invariants are proved; D10 |
| 200 | "Expressions, control and calls" | "Loops", "Calls" |
| 202 | Order of evaluation, each argument once | "Order of evaluation" |
| 204 | Returns | "Still refused"; `return` outside loops is unchanged |
| 206 | `while` and `for`, partial correctness, no fixed number of iterations, invariants on every path, no hidden assumption about divergence, termination only as its own claim | "Loops", D1, D9 |
| 208 | Calls: closed graph without cycles, arguments once, permissions and effects, a verified callee on the same input, all callees and not just the root, no assumed frame | "Calls", "Order of a run" |
| 222, 224 | Exclusive permissions limit composition; no ownership transfer; no `inhale` of a lost permission | "Why every reference is still known", D11 |
| 246 | An obligation for loop invariants and calls, completeness of the closure | "Obligations" |
| 254 to 262 | Statuses. `PROVED` needs a checked closure and declares partial correctness; `NOT_PROVED` may come from a weak invariant; `UNSUPPORTED` covers the closure. | "Status of a caller", "What a rejected invariant means" |
| 273 | Fields of the claim | "Receipt" |
| 289 | A failed invariant or precondition is not by itself a fault of the source | "What a rejected invariant means" |
| 291, 293, 376 | Replay runs the compiled code; no concrete run, no `VIOLATION` | "Replay" |
| 325 | A closed set of modules for replay | "Replay across files" |
| 336 | Corpus group "Control/contracts" | "Corpus", last table |
| 341 | (a) to (e) for each rule | "Rule coverage", "Backend tests" |
| 343 | 80 cases, floors, at least 5 real functions with licence | "Functions from other projects" |
| 353 | M4: the closure is checked in full; independently verified invariant failures; frozen corpus; standalone command line, reproducibility and security review | "M4 is finished when" |
| 356 to 364 | The seven conditions of a v1 release | All seven are part of M4: "The conditions of a v1 release". Only the tag and the publishing wait. |
| 370 | A manifest of the closure | `claim.callees` |
| 372 | Negative cases for modular proofs | The `false-call-*` and `open-call-*` cases |
| 378 | The release report names requirement, rule, source test cases, expected and actual status, digest of the toolchain, review and artifacts. Traceability is machine-readable. | "Traceability", `corpus/report.json` |

## Decisions

| | Decision | Reason |
|---|---|---|
| D1 | A loop becomes `while (true)`. Its body first computes the condition into temporaries and leaves with `goto` when it is false. | The condition can divide, read fields and call. Viper's `while (c)` takes only an expression without effects, so its checks would have to stand before the loop and again at the end of the body. Two copies of one source operation need two obligations at one place. `goto` out of the loop kept the frame and the facts of the exit in every trial (T02, T04, T17). |
| D2 | `break`, `continue` and `return` in a loop stay refused. | Spec, line 206. |
| D3 | Invariant lines that Viper-TS writes itself give back permissions and keep fields that the loop does not write. Silicon checks each of them like a line of the user. | Without them the user would have to know about permissions. A wrong line can only lose a proof; it cannot make one. |
| D4 | A field that the loop does not touch gets no line. | Its permission then stays outside the loop, and so does its value (T03, T17). |
| D5 | What the loop changes is forgotten, except what an invariant says. | Spec, line 206. Viper does this for every variable that the loop assigns and for every field whose permission the invariant names. |
| D6 | In an invariant, a name means its present value, also for a parameter that the body assigns. `old(e)` is the entry of the function. There is no word for the value at the start of the loop: write `const start = a.value;` before the loop. | The clause must speak about the variable that changes. An extra word would extend the language of the spec. |
| D7 | A loop is found by the exact bytes from its keyword to its end. Two entries for one loop, and an entry without a loop, are `INVALID_CONTRACT`. | Spec, line 151. An entry that nearly fits must not be guessed. |
| D8 | A loop without an entry, or with an empty `clauses`, is `INPUT_ERROR` / `MISSING_INVARIANT`. `true` is an accepted clause. | Spec, line 151: a missing invariant is reported and is no success. The message gives the bytes to copy. |
| D9 | `PROVED` still says nothing about termination. A target whose closure has a loop gets one more assumption, `loops-may-not-end`, which names the loops. | Spec, lines 33 and 206. A function that never ends satisfies every contract (T01), so the reader must see where that is possible. |
| D10 | A caller is proved only after each callee is `PROVED` in the same run. Otherwise no proof of the caller is started. | Spec, lines 31 and 208. A proof that rests on a contract that is false or open says nothing. |
| D11 | The program of a caller has each callee as a method without a body. Its header is written by the same function and from the same typed form as in the callee's own program. | The whole body again would prove everything twice. `inhale` and `exhale` at the call would allow what `emit.ts` must never write. One writer for both texts keeps them the same, and the receipt links both. |
| D12 | Before a call stands one `assert` for each `requires` clause of the callee, and one for each effect. The effect check is that of M3, for the argument. | The proof alone does not see a field that a callee writes and restores. Without the check, a caller that may only read was proved to call such a function (T12). |
| D13 | Recursion is refused for every function on the cycle, and so for all its callers. | Spec, lines 54 and 208. |
| D14 | The closure is read from the text, not from what can run. A call behind `return` counts. | Spec, line 112. No analysis of what is reachable has to be trusted. |
| D15 | The name of a callee is followed twice, by the compiler's symbols and by Viper-TS along the import and export lists. Both must give one declaration. | A wrong callee gives a false proof. Two ways to the answer show a fault in either. |
| D16 | The callee must be written as a target by the user. It is not added by the tool. | It needs a contract, and nobody may invent one (spec, line 163). |
| D17 | A rejected invariant or precondition is checked by a second way: `trace.ts` runs the typed form on concrete inputs and evaluates the clause where it stands. | Spec, line 353, "independently verified invariant failures". It uses neither Viper nor Silicon nor Z3. The user learns whether the clause is false or only too weak. |
| D18 | A clause that is false in the trace gives `NOT_PROVED`, never `VIOLATION`. | Spec, line 289: a wrong invariant is no fault of the source. |
| D19 | Inputs run in rounds of 0.25 s, 1 s and 4 s for each, and then with all the time that is left. | Today the first endless input takes the 30 seconds of all. One fixed limit would lose results that M3 gives: an input that needs two seconds would never have one. |
| D20 | Replay also runs a target whose file imports functions of the project, also when the target itself has no loop and no call. | Without it, every false contract of a function in such a file would end as `NOT_PROVED`. |
| D21 | Loops and calls get no solver option of their own. All options, the runner and its JAR stay. | Author decision. All trials ran with them. |
| D22 | Receipt version 2 stays, and the version is 0.4.0. A target with a loop or a call has the profile `m4`; every other target keeps `m3` and its texts. | As in M3: an old receipt must stay valid byte for byte. |
| D23 | A result is still a value, never a record. | Spec, line 224: transfer of ownership is deferred. It also keeps the check of an access sound, see "Why every reference is still known". |
| D24 | No limit is set by the time of a proof. | D15 of the M3 design. |
| D25 | The trace has no file of its own. What it found is in `receipt.json`, and nowhere else. | The receipt has everything that a file could say, and `reproduce` runs the trace again from the saved source. So the list of the bundle's files, their number and what `fit.ts` leaves out stay as they are. |
| D26 | The v1 release conditions of the spec are conditions of M4. | Spec, lines 353 to 364, and lines 41 and 317 of the M1 design, which make them the exit of M4. |
| D27 | What the compiler finds is not enough: every file between a call and its callee must be one that Node reads in the same way. What cannot be compared is refused. | The compiler and Viper-TS read TypeScript paths and source files. Node reads URLs, real paths and compiled files. In trials both walks agreed and Node still ran another function (`binding/out.txt`). |
| D28 | Before a `PROVED`, the text of the program of every target, also of one without a loop or a call, is read once more for the exit of each loop and for each assignment. | Without the exit, all code after a loop counts as proved. A missing exit gives no error and no missing obligation. |

## Loops

**The Viper form.** For loop number `N`, counted in source order from 0:

```viper
label l_loopN
while (true)
  invariant <automatic lines>
  invariant <the user's clauses>
{
  <what computes the condition, with its checks>
  if (!<condition>) {
    goto l_exitN
  }
  <body>
  <update>
}
label l_exitN
```

*   `init` of a `for` stands before `label l_loopN`. Its variables are in scope in the condition, the body, the update and the invariants, and not after the loop.
*   The invariant holds each time before the condition is computed. After the loop, the invariant and the negated condition hold, and also what computing the condition for the last time changed (T09, a condition that calls).
*   All variables are declared at the start of the method, as in M1.
*   JavaScript makes a new `i` for each round of a `for (let i ...)`. Only a closure can see that, and closures are refused.
*   A loop never counts as a statement that returns. A function that ends in `while (true) { }` needs a `return` behind it, and otherwise ends with `MISSING_RETURN`.
*   A loop is one level of nesting (limit 200).
*   The condition must be a `boolean`, as for `if`.

**Which fields a loop touches.** A field is touched when, in the condition, the body or the update, also in inner loops:

*   it is read, written or created;
*   a callee has an effect on it;
*   a clause of this loop's invariant names it; or
*   the loop assigns a record variable that is declared outside it and whose type declares the field.

The last case is needed. Without the permission line, a variable that got a new object in the loop could not be read after it (T11).

What an inner loop does counts for every loop around it: the fields that are touched in it, also by a clause of its invariant, its writers and the variables that it assigns.

**The automatic lines**, for each touched field `f` in modeled order. The **heads** are, in this order, the roots of `f` in the function (as in M3), then each record variable (`local` or `copy`) that is in scope at the loop and whose type declares `f`, in the order of their declaration. A variable whose name an inner block uses again is one of them, although no clause can name it: without its line, a loop that gives another name of the same object a new one would keep the permission, and the object could not be read through the hidden name after the loop.

1.  **Permission.** For a root, the line of M3: `invariant (p != q1 && p != q2) ==> acc(p.f)` with every earlier root. For a variable `c`: `invariant (c != p1 && c != p2 && c != d1) ==> acc(c.f)` with **every record parameter**, also those without an effect, and every earlier variable among the heads. Without anything to compare, only `acc(...)`.
2.  **Frame.** The **writers in the loop** are the variables through which it writes `f`: the object of a write, and an argument whose parameter has the effect `write` on `f`.
    *   The condition of a frame line names only objects that the loop cannot change. For a root it is that of its line 1. For a variable `c` it is `c != p1 && c != p2` with every record parameter, and no earlier variable: a loop may give an earlier variable another object, and at the start of a round the two can still be one, so that a line which leaves this case out says nothing about `c.f` and cannot be shown after the round. Two heads that are one object then both have a line, which does no harm.
    *   When the loop has no writer of `f`: for each head, that condition, then `==> (x.f == old[l_loopN](x.f))`. For a head that the loop assigns, there is no line.
    *   When every writer is a variable that is in scope at the loop and that the loop does not assign: the same lines with `x != w` for each writer `w` added to the condition, for each head that is not itself a writer.
    *   Otherwise there is no frame line, and the user says in an invariant what stays.
    *   The comparison is Viper's `==`, also for numbers, for the reason of D6 of the M3 design.
3.  **Read check.** For each different field read of a local or an assigned parameter in the user's clauses, the condition of the M3 check of a read: `invariant (c == r1 || (c != p1 && c != p2))`. It stands before the user's clauses, so a clause that reads `c.f` always has the permission.

4.  **Reference.** For each record variable in scope at the loop that the loop assigns and that has no modeled field, `invariant c != null`. Such a variable has no permission line, which alone says that it is an object, and a call asks for that.
5.  **Distinct objects.** For each record variable in scope at the loop that the loop assigns and that has a modeled field, `invariant !(c == o1 || c == o2)`, where the `o` are the record parameters and the other record variables with a common modeled field that `c` cannot be at this loop. A pair of two assigned variables stands in one of their two lines. These lines stand before all other automatic lines. Without the parameters in them, nothing says at the start of a round which objects such a variable is not, and a read or write through it asks for an effect on a parameter. Without the variables in them, the prover tries for the permission lines which variables are one object, and from about eight variables the run ends without an answer. A variable without such an object has no line.

**Which variables can be one object.** A record comes only from a parameter, a variable, a conditional of these, or an object literal; no function returns one. The lowering walks the function in the order of its statements and keeps the pairs of record variables and parameters that can be one object. Every two record parameters can. A literal gives an object that is in no pair. An assignment gives the target the pairs of its source, and the source itself; a conditional gives those of both sides. After an `if`, the pairs of both branches count. At a loop, the pairs are those at its start and those after any round, repeated until none is new. The pairs are per place: a parameter assigned after a loop takes nothing from the lines of that loop, and two variables that pass objects in a circle stay apart. A pair that is not listed is two objects in every run, and the walk uses nothing that the prover does not have there, so each line of 5 holds at the start and after each round. It is checked like every other line. Where two variables really can be one object, no line says otherwise. The walk copies all pairs at each branch and round, so it runs only for a function with at most 256 record locals. A larger function compares its variables with the record parameters only: a variable differs from them when no assignment anywhere in the function gives it a parameter, directly or through other variables. That takes time linear in the assignments.

The user's clauses follow in their order.

**What each part is for.** Without line 5, a loop that passes new objects from one variable to another was not proved without a clause about a parameter, or with eight of them not at all. Without line 2, the value of a field that only another record had written was lost (T17, `bad_touched`). Without the condition in line 2, the line was rejected, because both can be one object (T03, `bad_label_frame`). A label inside an outer loop means the last time it was passed (T04).

**Invariant clauses.** A clause of an invariant has the grammar of `ensures`, with these differences:

*   It may name the parameters and the variables that are in scope directly before the loop, and the variables of the `for`. A name that is declared later or inside the loop is `INVALID_CONTRACT`. An inner name hides an outer one as in the code.
*   A name means the present value. For a parameter that the body assigns this is the copy. In `ensures` the same name means the value at entry; `doc/support.md` says so with an example.
*   `old(e)` may name only parameters, and means their values and fields at entry of the function.
*   `result` is refused.
*   `a.f` for a parameter that is never assigned needs an effect on `a` and `f`, as in M3. `c.f` for a local or an assigned parameter needs that the type of `c` declares `f`; that it may be read is proved with line 3. Line 3 holds without a condition: `c === b || c.value > 0n` is refused by the proof when `c` can be a parameter that has no effect on `value`. The remedy is a `read` effect.

## Termination

`PROVED` means: if the function ends normally, its contract holds. The assumption `termination-not-proved` stays as it is. In addition:

*   A target whose closure has a loop gets the assumption `loops-may-not-end`, see "Assumptions".
*   `while (true) { }` with `ensures` `false` is `PROVED`, with this assumption. A caller of such a function can then prove everything (T17), and has the same assumption. `true-loop-endless` and `true-call-endless` in the corpus check the status and the text together.
*   Such a loop is never a `VIOLATION`, and a replay that is stopped after its time has no result. No text says that the function "does not end": the time limit shows only that it did not end in that time.
*   There is no `decreases` in the contract. A proof of termination would be a claim of its own (spec, line 206).

## Calls

### Which function a name means

`callee(from, name)` in `src/frontend/project.ts` gives the file and the symbol of the one declaration, or a problem. Each rule that fails gives `UNSUPPORTED_CALL` with the span of the name.

1.  The callee expression is an `Identifier`. Every other form is refused in `subset.ts` with `UNSUPPORTED_SYNTAX`.
2.  No parameter or local variable of that name is in scope at the call. `subset.ts` looks this up by text, as for every name.
3.  **By the compiler.** `getSymbolAtLocation(name)`. When its flags have `Alias`, `getAliasedSymbol`. The result has exactly one declaration, a `FunctionDeclaration` with a body. Ask for an aliased symbol only when the flag is set: in a trial the pinned compiler ended with an internal error for a symbol without it (`out-tsprobe.txt`).
4.  **By Viper-TS.** Either the file of the caller has one function declaration of this name at its top level, or it has one named import that brings in the name. An import must have a path that starts with `./` or `../`. A path that ends with `/`, `.` or `..` names a folder and is refused. The path is resolved by `getResolvedModuleFromModuleSpecifier`, and the resolved file must be the one that the path names when `.js` stands for `.ts`, `.mjs` for `.mts`, and a missing extension for `.ts` or `/index.ts`. A path that ends in `.ts` or `.mts` names that file itself. So `paths`, `rootDirs`, `moduleSuffixes` and the `package.json` of a folder cannot redirect it. In that file, follow the one export of that name: a function declaration with `export`, an export list, or `export { a as b } from "./c.js"`. Two exports of the name are refused. At most 100 steps.
5.  Both give the same file and position.
6.  **Nothing replaces the function in its own file.** For the declaration, `replacements` returns nothing, and its file contains no identifier `eval`. `replacements` refuses a direct `eval` only, so `callee` looks for the identifier itself. An assignment to a function is not always an error of the compiler: it reports TS2630 for `g = evil`, but not for `(g as any) = evil`, `(<any>g) = evil`, `(g satisfies unknown) = evil`, `(g as typeof g) = evil`, `[(g as any)] = [evil]`, `for ((g as any) of [evil]) { }` and `(g as any)++`, and each of these replaced `g` at run time. The check removes brackets, `as`, `satisfies`, `<T>` and `!` before it looks at the name, so it does not depend on TS2630. A declaration that the compiler does not write into the JavaScript hides nothing: `namespace N { declare let g: any; g = evil; }` has no error of the compiler, the symbol of the assigned `g` is another one, and Node replaced the function (`m4-trials/binding/out-replaced.txt`). The check must refuse this too, and does not when it compares only symbols. It is one function for targets and callees, and it runs for every callee, in whatever file it stands. A direct `eval` replaced a declared function too (`node/reassign.mjs`).
7.  **Every file on the way is read by Node as it is by the compiler.** The files on the way are that of the caller, each file that re-exports or passes on the name, and that of the declaration. The rules are below. When caller and callee stand in one file, only the rule "Module" of these is applied to the call; the target's own check applies "Output file" to that file. Rule 6 always applies.
8.  The declaration is a target of this `contracts.json`: the same file and symbol. A function in a file outside the project folder, also in an approved folder of `externalRoots`, cannot be one, because no `file` of `contracts.json` can name it. So it cannot be called.

The callee then passes `target()` of its own, so all rules about files, module formats and suppressed errors hold for it too.

**The files on the way.** `target()` checks the file of a target. `callee()` applies these rules to every file on the way, also to one that only re-exports:

| Rule | What it says |
|---|---|
| Format | The rules of `target()` about the kind and the module format: `.ts` or `.mts`, no `.cts`, no declaration file, `"type": "module"` in the nearest `package.json` under a Node module option, no `"type": "commonjs"` in `node_modules`. `target()` and `callee()` call one function for it, `formatProblem`. |
| Path | The path in the import or re-export has no `%`, `?`, `#` or `\`, and `fileURLToPath(new URL(path, pathToFileURL(file)))` gives the same as `resolve(dirname(file), path)`. The first is what Node does. |
| Link | The name that the compiler uses for the file is its real path. |
| Project | The file belongs to the project of the caller, and is not listed by another referenced project. |
| Form | The import or re-export has no attributes (`with`) and no `type`, `defer` or `source`. |
| Errors | No comment of the file is one that the compiler takes as `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`: the word stands behind the start of a comment or of a line, with only slashes, stars and blanks between. A comment that only mentions the word is accepted. The file of a target is refused when it has one of the words anywhere, as before. |
| Other file | Not for the caller. When there is another file with the name that the path has, or with the JavaScript name of the file (`count.js` for `count.ts`), its text is the JavaScript that the compiler writes for this file. |
| Output file | No other source of the opened projects is compiled to the JavaScript file of this one, and no project writes its `tsBuildInfoFile` there. Paths are compared through the real folders and without case. One source that two projects compile is no collision. `target()` applies this rule to the file of every target, also of one without a call: `UNSUPPORTED_COMPILER_OPTIONS`. `modulesOf` applies it to every file of a replay. |
| Module | The file has an `import` or `export` declaration at its top level. |

**Known limit of "Output file".** Viper-TS does not follow a link that leads out of the project folder. An `outDir` that is reached through such a link is compared by its written path, so a second project that names the same folder in another way is not found.

**Ways in which Node can bind something else.** Each was run with the pinned compiler and Node 24.24.0 (`m4-trials/binding/`, `review-m4-sound/`, there with 42 more projects in `way/out.txt`), except the last row. `tests/unit/calls.test.ts` runs the two rows about a referenced project with `tsc -b` and Node:

| Way | What happened | Covered by |
|---|---|---|
| A re-exporting file in a folder with `"type": "commonjs"` sets `module.exports` | Node ran the other function | Format |
| `%62` in a path | Node ran the function of another file: it reads the path as a URL | Path |
| A tab or a line break in a path, or a space at its end | The same: a URL drops them | Path |
| `\` in a path | Both read it as `/`. Refused, because nobody writes it | Path |
| A folder that is a link, and `../count.js` in a file behind it | Node ran the function of another file: it goes up from the real path | Link |
| `moduleSuffixes`, and `package.json` with `main` in a folder | The compiler took another file than the path names | Rule 4 |
| `imports` of a `package.json`, and a package that names itself through `exports`, each with one file for `types` and another for `default` | The compiler took `count.ts`, and Node ran the other function | Rule 4: the path does not start with `./` or `../` |
| `exports` in the `package.json` of a folder, for `./d/index.js` | Neither reads it for a relative path. Both took `d/index.ts`. | Nothing needed |
| `paths` | For `./count.js` the compiler did not use it: both took `count.ts` beside the caller. For `x/count.js` it took the file that `paths` names, and Node found nothing. | Rule 4 refuses the second |
| `rootDirs` | With a `count.ts` beside the caller, both took that one. Without it, the compiler took the one in the other folder, and Node found nothing. | Rule 4 refuses the second |
| `./count.js` where only `count.js.ts` exists | The compiler finds nothing (TS2307), and neither does Node. With a `count.ts` beside it, both took `count.ts`. | The error of the compiler |
| `./count.js` where only `count.tsx` exists | The compiler took it. Node found nothing. | Rule 4 |
| `count.js` as a source file, with `allowJs` | Both took it | Format: only `.ts` and `.mts` |
| A re-export in `b.d.ts`, beside another `b.js` in the output | The compiler followed `b.d.ts`. Node ran the other function. | Rule 4, and Format |
| `let x = c; x = evil; export { x as count }` in a file that imports `c` | Node ran the other function | Rule 3: the symbol leads to a variable |
| A `package.json` with `"type": "commonjs"` in the output folder only | Node refused to load it. It is no source file. | The assumption `module-resolution` |
| `count.js` beside `count.ts`, and Node runs the `.ts` files itself | Node ran the function in `count.js` | Other file |
| Both `count.ts` and `count/index.ts` for `./count` | The compiler took the first. Node refuses such a path. A bundler reads it by its own rules. | The assumption `module-resolution` |
| `with { type: "json" }` | No error of the compiler. Node refused to load it. | Form |
| `export *` from two files that both have the name | TS2308, and Node refused to load it | `export *` is refused |
| `export *` beside a named export of the same name | Both took the named one | Rule 4: the named one is followed |
| Two exports of one name behind `@ts-ignore` | The compiler took the first. Node refused to load it. | Errors, and rule 4 |
| `declare module "./count.js"` in another file, a namespace or an overload of the same name | The symbol has two declarations | Rule 3, and `target()` |
| A cycle of imports in which the function is called before its file has run | The right function ran: Node sets up function declarations before it runs any file | Nothing needed. Only declarations are accepted. |
| Another module that writes to the imported module object, also with `Object.defineProperty` | Node refused the write | Nothing needed. Only the file itself can replace the function: rule 6. |
| Indirect `eval` and `new Function` | They did not reach the function in a module | Module. The word `eval` is refused anyway. |
| A file without `import` and `export`, whose functions are global | Another file replaced the function through `globalThis` | Module |
| A referenced project compiles another `count.ts` to the same output file | `tsc -b` reported nothing, and Node ran the other function | Output file |
| The same, where the first `tsc -b` left the right function: the other `count.ts` is edited and `tsc -b` runs again | `tsc -b` wrote the other function over the right one, and Node ran it | Output file |
| A module of the project that installs hooks for loading, a bundler, a loader, or compiled files that are not those of these sources | Not visible in the files on the way | The assumption `module-resolution` |

Replay loads the files that the compiler wrote, by the table of the host. So it cannot find such a fault, and the rules must.

**What `checkFunction` is given.** `callees` has one entry for each call whose callee is an `Identifier`, also for a call that no path reaches. A call without an entry is a defect of Viper-TS and throws a `TypeError`. An entry is one of these three:

| The entry | When | What the check says at the call |
|---|---|---|
| `{ signature }` | The callee's own check accepted its parameters, its result type and its effects | It checks the arguments. The call has the callee's result type. |
| `{ problem }` | A rule above fails, or the callee is on one cycle with the caller | `UNSUPPORTED_CALL` with this text, at the name |
| `{ refused }` | The callee is a target, but it has no such signature: its file is refused, or its own check refused its syntax, a type or an effect | Nothing. The caller ends by "Status of a caller". |

In the last two cases the call has no type, `undefined`. That is what a refused variable has today: every check that needs the type is silent, so one cause gives one message. The arguments are still checked by themselves. `UNSUPPORTED_CALL` belongs to the step "names" of the order of checks, so a refused construct in the caller comes before it. A callee with a wrong `requires`, `ensures` or invariant still has its signature.

A target whose own file is missing or refused ends as today, before its calls are read. A callee cannot have a missing file, because the compiler found its declaration in one.

### Arguments

*   The number of arguments equals the number of parameters. Spread and `undefined` are refused.
*   A value argument has exactly the type of its parameter. A record argument is a variable. For each field on which the callee has an effect, the type of the argument declares the field with the same value type. Otherwise `UNSUPPORTED_TYPE`, at the argument. The compiler's own check of the call stays.
*   A parameter with a `write` effect may get a variable whose type has the field as `readonly`: D14 of the M3 design.

**Modeled fields.** Each field that an effect of a callee names is modeled in the caller too. All types and callees that use one field name must give it one value type (D4 of the M3 design). A difference is `UNSUPPORTED_TYPE` at the call. The other fields of a callee, which only its own new objects use, are not in the caller's program.

### The Viper form

The program of a caller has, after the fields and before its own method, one method without a body for each different callee, numbered in the order of the first call:

```viper
method m<k>_<name>(<parameters>) returns (r_result: <type>)
  <every requires and ensures line of the callee's own program>
```

Only the name of the method and the numbers of the fields differ from the callee's own program. So the header has the permissions, the frame of each `read` effect and all clauses.

A call `g(e1, e2)` is one operation:

```viper
<what computes e1 and e2, from left to right>
assert <the M3 check of a read or write, for the argument>     // one for each effect of g, in the order of its contract
assert <requires clause of g, with the arguments put in>       // one for each clause, in order
t0 := m<k>_<name>(<arguments>)
```

*   The effect checks come first, so a clause that reads `p.f` has the permission.
*   A failed `assert` counts as true from there on. Silicon then reported no second error at the call or in a later clause that divides (T05, T13, T14).
*   After the call the caller knows what the `ensures` lines say, and nothing else about the fields that the callee may write. Fields without an effect of the callee keep their values.
*   A dropped result goes into a temporary.

**`emit.ts` must never write** `assume`, `inhale`, a domain other than `number.vpr`, or a call to the method that is checked. A method without a body is allowed only for a callee in `fn.callees`. `decide` refuses `PROVED` when one of these callees is not `PROVED` in this run.

**Checked members.** Silicon does not list a method without a body among the checked members (T05: 14 of 17). `Program.members` therefore leaves these methods out. The existing comparison then also shows it when Silicon should ever count one as checked.

### Why every reference is still known

The check of an access ends in "or none of the record parameters", which means "created in this method". The M3 design asks M4 to replace this part before a call can return or receive a record. It stays, for these reasons:

*   **A call returns no record** (D23), and no field holds one. So a call is no new source of a reference in the caller. Every `Ref` is still a parameter, a copy of one, or the result of `new` in this method.
*   **A callee receives references but cannot keep one.** It has no variables outside itself, and no field to put it in. After the call the same names refer to the same objects.
*   **In the callee**, a new object of the caller is a parameter like any other. Its own check compares with its own parameters.
*   **The permission is there.** For a new object the caller has it from `new`, after a loop from the permission line of its variable, and the callee returns it with its `permission_return` lines, which are proved in its own program.

`emit.test.ts` keeps the test of the allowed sources of a `Ref`, and now also checks that no call is assigned to one.

**Two arguments that are one object** need no rule of their own. The caller holds one permission for each real object, the callee asks for one for each different one of its parameters (T05: one object twice, two objects, two parameters in exchanged order). When the callee's lines had no condition, the call with one object was rejected (T12).

### Order of evaluation

*   A call is an operation of `temporaries.ts`. `mustBeSkipped` is true for it, so `p && g(a)` becomes an `if`.
*   Every operand before the call is computed into its temporary before the call. In a trial, reading a field after the call instead proved a false contract (T12).
*   In `a.f = g(a)`, the reference `a` is the same before and after the call, because a call cannot assign a variable of the caller. This answers the open point under "Order of evaluation" in the M3 design.
*   In a literal, a call in a field value runs at its place in source order.

### Order of a run

1.  Each target is found and its calls are resolved. This gives the graph of the calls.
2.  `runOrder` gives every target one place: callees before their callers, and otherwise the lower index first. Without calls this is the order of today. Two functions that call each other, directly or through others, are on one cycle, and so is a function that calls itself. Calls inside a cycle do not count for the order: its members stand where they would stand without these calls, and every caller of a member comes after all members.
3.  Each target takes these steps before the next one starts: its own check, the lowering, its programs, its size against the limits, the status of its callees, the proof. A caller with a callee that has no typed form ends after its own check, by "Status of a caller": see below.
4.  Each call from a member of a cycle to a member of the same cycle is a `{ problem }`. So a member ends with `UNSUPPORTED_CALL`, with one diagnostic for each such call that names both functions. A function that calls a member and is not on the cycle ends by "Status of a caller".
5.  The receipt lists the targets in the order of the contract.

**A callee without a typed form.** The lowering of a caller needs the typed form of each callee (`Callee.fn`). A target has none when a check ended it before its lowering: its file, its syntax, types or calls, a missing invariant, its effects or clauses, a closed capability, or its witnesses. It has none either when one of its own callees has none. Its caller then passes its own check, unless a call is a `{ problem }`, and ends directly behind it by "Status of a caller". It is not lowered, no program is written, and it counts no size, only its diagnostics, like a target that its own check refuses. Whether a target has a typed form depends on the project, the contract and the witness file only, never on a proof.

**A target is judged by the input alone.** The run limits count each target with its estimate, before its proof, so that no result of one target decides whether another one fits. The size of a caller whose callees all have a typed form is therefore counted before their status is looked at. When it then ends without a proof, its estimate stays counted and nothing is added to it. (The branch adds the diagnostics of a target without a claim. Such a caller is the exception, because whether it has a claim depends on a proof.) The targets "before" a target are those before it in the order of step 2, which depends on the project and the contract only. `analysis.test.ts` runs one contract twice, once with a callee that is proved and once with one that times out, and compares which targets are over a limit, among them one behind the caller. It runs a second contract with a callee of each kind without a typed form: a refused construct, a wrong `requires`, and a caller of such a callee. Each caller has its row of "Status of a caller" and no `.vpr` file, and a target behind them that just fits still fits.

### Status of a caller

The caller's own check of syntax, types, contract and invariants comes first and wins, and so does a limit that the caller itself is over. A caller that is not lowered is over none. Then the callees count, in the order of the first call. The first row that fits any callee applies, and no proof of the caller is started:

| A callee is | The caller is |
|---|---|
| `UNSUPPORTED` | `UNSUPPORTED` / `UNSUPPORTED_CALL` |
| `INPUT_ERROR` | `INPUT_ERROR` / `INVALID_CALLEE` |
| `TOOL_ERROR` | `TOOL_ERROR` / `CALLEE_FAILED` |
| `VIOLATION` or `NOT_PROVED` | `NOT_PROVED` / `CALLEE_NOT_PROVED` |
| `INCONCLUSIVE` | `INCONCLUSIVE` / `CALLEE_INCONCLUSIVE` |

One diagnostic names the callee, its status and its reason. Such a caller has no claim, no obligations and no program, like a target that a check refuses. A callee that is `PROVED` has all its own callees `PROVED`, by the same rule, so the whole closure is proved.

## Example

```ts
interface Cell { value: bigint }
export function add(a: Cell, n: bigint): bigint {
  let i = 0n;
  while (i < n) { a.value = a.value + 1n; i = i + 1n; }
  return a.value;
}
export function both(a: Cell, b: Cell): bigint {
  add(a, 2n);
  return add(b, 3n);
}
```

`add` has `requires` `n >= 0n`, the effect `write` on `a.value`, `ensures` `a.value === old(a.value) + n` and `result === a.value`, and the invariant clauses `i <= n` and `a.value === old(a.value) + i`. The middle of its program:

```viper
  v2_i := 0
  label l_loop0
  while (true)
    invariant acc(v0_a.f0_value)
    invariant (v2_i <= v1_n)
    invariant (v0_a.f0_value == (old(v0_a.f0_value) + v2_i))
  {
    t0 := (v2_i < v1_n)
    if (!t0) {
      goto l_exit0
    }
    assert (v0_a == v0_a || (v0_a != v0_a))
    t1 := v0_a.f0_value
    t2 := (t1 + 1)
    assert (v0_a == v0_a || (v0_a != v0_a))
    v0_a.f0_value := t2
    t1 := (v2_i + 1)
    v2_i := t1
  }
  label l_exit0
```

`both` has `write` effects on `a.value` and `b.value`, and `ensures` `a === b ? result === old(b.value) + 5n : result === old(b.value) + 3n`. The first call in its program:

```viper
  assert (v0_a == v0_a || v0_a == v1_b || (v0_a != v0_a && v0_a != v1_b))
  assert (2 >= 0)
  t0 := m0_add(v0_a, 2)
```

Both programs were proved, in 3.6 s and 3.8 s. With `result === old(b.value) + 3n` alone, `both` was rejected in 4.3 s, with `v0_a` and `v1_b` equal in the counterexample (T18).

## Rules

`semantics/rules.json` gets these four rules after those of M3, in this order. All are statement rules: `syntax`, `viper` and `helper` are `null` and `signatures` is empty. No existing rule changes.

| Rule ID | Capability | For | `ecmascript` |
|---|---|---|---|
| `while` | `control.loop` | `while` | `sec-while-statement` |
| `for` | `control.loop` | `for` | `sec-for-statement` |
| `call` | `call.closed` | A call, used or dropped | `sec-function-calls` |
| `import-function` | `call.closed` | A callee from another file | `sec-imports` |

Each rule ID has one operand representation since then. `call` is the call with a `bigint` result; `call-boolean` and `call-number` are the others. Passing an argument has rules of its own, `argument`, `argument-boolean`, `argument-number` and `argument-record`, of `call.closed`, by the type of the argument.

**Names.** Everything is numbered. No source name can give one of these: a source name always follows a letter, a number and `_`, or `m_`.

| Part | Name |
|---|---|
| Start and exit of loop `N` | `l_loop<N>`, `l_exit<N>` |
| Callee number `k` | `m<k>_<name>`, with the same replacement of characters as for variables |

**Typed form.** `src/lower/ir.ts` gets:

*   Statement `loop`: `index`, `form` (`"while"` or `"for"`), `test` (a list of statements), `condition`, `body`, `update` (a list of statements), `invariants` (a list of `Clause`, with the IDs `invariants[i].clauses[j]`), `scope` (the record variables in scope, in the order of their declaration), `span`. The `init` of a `for` is written as statements before it. `test` is empty until `temporaries.ts` puts in it what computes the condition.
*   Expression `call`: `callee` (the index in `FunctionIr.callees`), `arguments`, `type`, `span`.
*   Statement `evaluate`: `value` (a `call`), `span`.
*   `FunctionIr.callees`: `file`, `symbol`, `target` (the index in the contract) and `fn` (the callee's `FunctionIr`), in the order of the first call.

Every walk over the typed form names each node, so a new node does not compile until each walk handles it. This includes the list of literals for the witness search, which then also finds the bounds of loops. For a target with a loop or a call, the literals of the invariants and then those of the callees' `requires` clauses come after those of `ensures` and before those of the body. The order of every other target stays.

## Obligations

| Kind | One for each | `clauseId` | `sourceSpan` | Error and reason of Silicon |
|---|---|---|---|---|
| `invariant_entry` | Invariant clause | `invariants[i].clauses[j]` | The clause | `invariant.not.established`, `assertion.false` |
| `invariant_kept` | Invariant clause | The same | The clause | `invariant.not.preserved`, `assertion.false` |
| `loop_permission_entry`, `loop_permission_kept` | Automatic permission line | None | The loop | The same two errors, `insufficient.permission` |
| `loop_frame_entry`, `loop_frame_kept` | Automatic frame line, read check, reference line and distinct-objects line | None | The loop | The same two errors, `assertion.false` |
| `call_effect` | Effect of the callee at each call | None | The argument | `assert.failed`, `assertion.false` |
| `call_requires` | `requires` clause of the callee at each call | None | The call | `assert.failed`, `assertion.false` |
| `call_transfer` | Call | None | The call | `call.precondition`, every reason |

These come after the kinds of M3 in the order of the list, in the order of this table. A `contract_division` can now have the ID of an invariant clause. A loop reports such a division once for the start and once for the round (T06). Both errors belong to the one obligation.

The three `call_*` kinds also have `callee`: `{ "index": k, "id": "requires[0]" }`, with the index in `claim.callees` and the ID of the callee's clause or effect. `call_transfer` has only `index`. No other kind has this field, and `absent` does not name it.

**Positions** (T06, T14). A line gives the text after `invariant `. A clause loses its outer brackets: `v2_i <= v1_n`. A line with a condition is the whole text, `(v1_b != v0_a) ==> (v1_b.f0 == old[l_loop0](v1_b.f0))`, and so is `acc(v0_a.f0)`. A frame without a condition loses its outer brackets: `b.f0 == old[l_loop0](b.f0)`. An `assert` is the text inside its brackets. `call.precondition` is the whole assignment, `r_result := m0_inc(a)`. The rule of M1 for the start of a left operand holds in invariants too. `proof.test.ts` confirms all of these for the emitted text.

**`call_transfer`** has no expected cause of its own, because the checks come first. It is there so that an error at the call belongs to an obligation, and so that `PROVED` says that the call was judged.

**Every loop and call has its obligations.** `neededOf(fn)` in `analysis.ts` replaces `accessesOf`. It walks the lowered body, before the temporaries and apart from `emit.ts`, and gives:

*   a `read_effect` and a `write_effect` for each access, also in loops, as today;
*   an `invariant_entry` and an `invariant_kept` for each clause of each loop;
*   for each call, a `call_effect` for each effect of the callee, a `call_requires` for each of its `requires` clauses, and one `call_transfer`.

`decide` compares this list with the obligations as a multiset of kind, `sourceSpan`, `clauseId` and `callee`. A difference is `TOOL_ERROR` / `RESULT_INCONSISTENT`.

The automatic lines are not in the list. A missing one takes a fact away and cannot make a proof. `decide` checks only that the lines of each loop come in pairs of start and round with one position, and that each names a loop of the body.

**What the lowering or `emit.ts` leaves out.** `neededOf` reads the lowered body, so it cannot see what is missing there. `decide` therefore also compares with the source and with the finished text. A difference is `TOOL_ERROR` / `RESULT_INCONSISTENT`.

| What | Compared with | Fault that it finds |
|---|---|---|
| The spans of all `call` nodes in the lowered body | The spans of `callsOf`, as a multiset. Both also have calls that no path reaches: the lowering keeps the statements behind a `return`. | A call that the lowering dropped or doubled |
| For each `loop` node: its span, its `form`, the span of the condition, and that of the one statement in `update`, or that there is none | `span`, `node.kind`, `condition` and `update` of its `LoopCheck`, and the entries of `contract.invariants` by span. The lowering takes the brackets off an expression, so both spans are those without outer brackets. | A loop, a condition or an update that the lowering dropped |
| The program text, for each loop `N`: `label l_loopN`, `while (true)`, `if (!<condition>) {`, `goto l_exitN` on the next line, the end of the body and `label l_exitN`, each once and in this order, with the `if` directly in the body. `<condition>` is one name. When the condition of the `loop` node is the literal `true` or `false`, it is that literal and nothing else, because a literal gets no temporary. No other `while` and no other `goto l_exit`. | The numbers and the conditions of the `loop` nodes | An exit that `emit.ts` left out, wrote without `!`, or put into a branch, and an `if (!true)` that no source condition gives, behind which everything would be proved |
| The program text, for each local and copy: the number of lines that begin with its name and ` := ` | The number of `assign` nodes for it in the lowered body, before the temporaries | An assignment that `temporaries.ts` or `emit.ts` left out, such as the update of a `for` |

An update that writes a field is counted already, by its `write_effect`. `textProblem(text, fn)` in the new `src/silver/text.ts` makes the last two comparisons in one pass over the lines of the target's method, and uses nothing of `emit.ts` but the names of the variables. With a literal condition, `if (!true)` proved a false `ensures` behind an endless loop, as it must, and `if (!false)` rejected it (T25). What they do not see is a line at the wrong place or with a wrong value, such as an update before the body or an exit that asks for another temporary. For these the fault tests stay.

**Errors that match nothing** stay `RESULT_INCONSISTENT`: `not.wellformed`, `assignment.failed`, and a division in a callee's clause at the call. The callee is proved, so its clauses are defined wherever the earlier ones hold, and the caller has asserted these before.

**What rejects a proof.** A rejected obligation of a new kind makes replay due, like the others, and ends as `NOT_PROVED` without a violation.

## Contracts

`contracts.schema.json` already has the format of `invariants`. The count of clauses (1,000 for a target, 10,000 for a run) includes the clauses of the invariants. `src/frontend/contracts.ts` gives each clause its ID and the span of its string.

```json
"invariants": [
  { "loop": { "startByte": 99, "endByte": 152 }, "clauses": ["i <= n", "a.value === old(a.value) + i"] }
]
```

`startByte` is the byte of the `w` or `f` of the keyword, `endByte` the byte after the last character of the loop. Both count from the start of the file in UTF-8, with a byte order mark, as `target.byteSpan` in the receipt does. The order of the entries is free.

| Problem | Reason | Span |
|---|---|---|
| A loop has no entry, or its `clauses` is empty | `MISSING_INVARIANT` | The loop. One diagnostic for each such loop, and its message has `"loop": { "startByte": N, "endByte": M }` to copy. |
| An entry is no loop of the target | `INVALID_CONTRACT` | None, in a diagnostic that names the entry. After it comes one for each loop of the function, with the loop as its span and the same text to copy. |
| Two entries for one loop | `INVALID_CONTRACT` | None. The message names both entries. |
| A clause breaks a rule of "Invariant clauses" | `INVALID_CONTRACT` | The clause |

These messages and spans reach the user twice: in the receipt, and in the printed output of `verify`, where each target that has diagnostics has them in `diagnostics`, as the receipt cuts and limits them.

No message is a list: the run limits cut the middle of a message over 500 UTF-16 units, and keep 101 diagnostics or 40 KiB for one target. With more loops than that, the first ones are reported and the last diagnostic says how many are left out.

`MISSING_INVARIANT` is reported after the checks of syntax and types, and before the effects and clauses, for all loops of the target at once. A target without loops needs an empty list.

**The hash of the source** is `target.sourceSha256`. A changed file gives other bytes, so an old position either is no loop any more, or names a loop whose clauses are proved again. `reproduce` works on the saved source. So a position is never used for another text than the one that it was checked for.

## What a rejected invariant means

A rejected invariant can be false, or true and too weak. Silicon does not tell these apart: its counterexample starts from any state that the invariant allows, also from one that no run reaches.

**`src/evidence/trace.ts`** (new) decides this for concrete inputs:

```ts
interface FalseClause {
  kind: "invariant" | "call_requires";
  clauseId: string;                     // invariants[i].clauses[j], or requires[j] of the callee
  callee?: number;                      // the index in fn.callees
  span: SourcePosition;                 // the loop or the call
  iteration: number | null;             // 0 at the first test after each start of the loop; null for a call
  state: { name: string; value: Value }[]; // the scalar variables in scope, or the scalar arguments
}
type Trace = { end: "returned"; value: Value; heap: InputObject[]; first?: FalseClause }
  | { end: "division-by-zero"; first?: FalseClause }
  | { end: "work" | "too-large"; first?: FalseClause };
traceFunction(fn: FunctionIr, input: Input, work: Work): Trace;
```

*   It runs the lowered body, as it is before the temporaries, with `bigint` and `number` of the host, statement by statement, and enters the bodies of callees. It uses `evaluate.ts` for expressions, see below. It never sees the Viper program, Silicon's answer or Z3's model, except for the input that a model suggests.
*   At each test of a loop's condition in the target itself, it evaluates the clauses of the invariant. At each call in the target itself, it evaluates the `requires` clauses of the callee. Clauses inside callees are not evaluated, because the callees are proved.
*   Its limit is work and not time: 5,000,000 units for an input and 50,000,000 for a target, with the units of `evaluate.ts` and 1 for each statement. An endless loop ends as `work`, on every computer at the same point.
*   A callee inside a callee, a statement inside a statement and an operand inside an operator are one level each. At 1,000 levels in total the trace ends as `work`, so that the stack of the process never decides. `trace.test.ts` runs a chain of 100 functions with calls at 200 levels.
*   It runs no code of the project, so it needs no container.

**What `evaluate.ts` must learn.** Today it knows only parameters and `result`, and it throws at `allocate`. In the body there are also locals, copies, calls and new objects. So a variable is asked from an environment, and the trace gives its own:

```ts
interface Environment {
  variable(variable: Variable): Operand | undefined;                  // undefined: a bigint over the size limit
  call?(callee: number, args: Operand[]): Concrete;                   // the index in fn.callees
  allocate?(fields: ReadonlyMap<string, Concrete>): RecordObject;
  noValue?(why: "division-by-zero" | "too-large"): never;             // left out: the expression is undefined, as today
}
evaluate(expression: Expression, environment: Environment, work?: Work): Operand | undefined;
clauseEnvironment(inputs: readonly Operand[], result?: Concrete): Environment;   // the lookup of today
```

*   `evaluate` computes operands, arguments and the values of a literal from left to right, each once, and then calls `call` or `allocate`. A clause has neither, so a call or a new object in it still throws a `TypeError`. `clauseValue`, `satisfies`, `brokenClause`, `argumentsOf` and `Work` keep their signatures and results.
*   `RecordObject` stays. The trace makes each object with a `Map` as `current`, which it changes at a `write`, and with the values at the start of the target as `entry`, which it never changes. A new object has an empty `entry`.
*   For an invariant, a parameter that the body assigns is its `copy`. In `old(e)` it is the `parameter`, whose value never changes. For a `requires` clause of a callee, the environment has the arguments and the objects as they are at the call.
*   With `noValue` the trace tells a division by zero from a number that is too large. It throws a private error, which `traceFunction` turns into `end`.

**When.** After a main proof that makes replay due, and only for a target with a loop or a call. The inputs are those of replay in the same order: the recorded one, those from Silicon, the witness, the user's, then the candidates. The first clause that is false is the result. After it, only the inputs that Node ran are still traced, for the comparison below. The trace also runs when no container ran.

**Rounds.** `iteration` counts from 0 each time the loop is entered. So for an inner loop it is the round since its last start, not the number of all its rounds.

**A clause without a value**, because it divides by zero or has a `bigint` over the size limit, counts neither as true nor as false. The clauses after it are still evaluated, as for `ensures` in replay. That it is not well defined is what its `contract_division` obligation says.

**An input inside a loop.** Silicon's counterexample of a rejected obligation in or after a loop names the state inside the loop, but the parameters and the entry values `s<i>_<n>` are never assigned. In a trial the entry values gave an input from which a real run breaks the clause (T15: entry 49, and `a.value < 50` is false after one round). So the model is read as before, and the input is tried from the start of the function.

**A check of Viper-TS itself.** For each input that both ran, what Node did is compared with the trace:

| Node | Trace | Result |
|---|---|---|
| Returned a value | `returned` | Value and final heap must be equal |
| Threw `Division by zero` | `division-by-zero` | Equal |
| Returned a value | `division-by-zero` | Different |
| Threw `Division by zero` | `returned` | Different |
| Threw another error | Any | Not compared. Memory and the size of a `bigint` in Node can cause it, and the input counts as failed, as today. |
| No result, or one that replay cannot judge | Any | Not compared |
| Any | `work` or `too-large` | Not compared |

A difference gives `TOOL_ERROR` / `RESULT_INCONSISTENT`: one of the two does not mean what the source says. `tests/corpus/` compares each input of each case with a loop or a call in the same way, and there another error of Node against `returned` counts as a difference too.

**Results:**

| What was found | Status and reason |
|---|---|
| Replay breaks `ensures`, the effects, or divides by zero | `VIOLATION`, as today |
| The trace has a false invariant clause | `NOT_PROVED` / `INVARIANT_FALSE` |
| The trace has a false `requires` clause at a call | `NOT_PROVED` / `CALL_PRECONDITION_FALSE` |
| Neither, and every rejected obligation is a `contract_division`, also one in an invariant | `NOT_PROVED` / `CONTRACT_NOT_WELL_DEFINED`, as today |
| Neither, and Z3 gave up on every check that failed (M1 design "How a status is chosen") | `INCONCLUSIVE` / `SOLVER_UNKNOWN` |
| Neither, and another obligation is rejected | `NOT_PROVED` / `OBLIGATION_REJECTED`. The message adds for an invariant: "no tried input makes the clause false, so it may be true and too weak to prove". When the trace is `not_finished`, it also says that some inputs were not followed to their end. |
| Neither, and the time ran out | `INCONCLUSIVE` / `TIMEOUT`, as today |

The rows count from top to bottom. In a trial, an invariant with `10n / i` that is right except for `i === 0n` had only its two division errors (T24). A false clause also counts when the proof ran out of time: no proof of this contract can succeed.

A broken precondition of a callee is no `VIOLATION`. The callee can still do the right thing, and when it does not, the row above finds the wrong result or the division.

## Replay

**Time of one input.** `harness.mjs` runs the inputs in a worker thread, `harness-worker.mjs`, one after another, in rounds:

1.  Each input has 0.25 s. An input without a result in that time is stopped: the main thread ends the worker, starts a new one and goes on with the next input.
2.  Each stopped input runs again from its start and has 1 s.
3.  Each one that was stopped again has 4 s.
4.  Each one that is left has all the time that is left, in order.

The time of a turn starts when the worker says that it is ready, and for the next input in the same worker when the input is sent. So the start of a thread, which takes longer on a busy computer, takes nothing from an input. The trial of the rounds below measured it in this way. The harness prints the line of an input when the input ends. The host takes lines in any order and at most one for each index; a second one is refused like every wrong line.

*   **A stopped input has no line.** So it is what it is today: `noResult` in `replay.json`, "no usable result" in the message, and replay is `failed` when no other input shows a violation. `Outcome` and `replay.schema.json` get no new form for it. `sameRuns` of `reproduce` already compares nothing when one of two runs has `noResult`, so an input that is stopped in one run and returns in the other is no difference. `reproduce.test.ts` tests both directions.
*   A worker has 256 MB of heap. When it ends by itself, for example without memory, the input has no line either and does not run again.
*   About 100 endless inputs use the 30 seconds in the first round. The inputs behind them then have no turn and no result.
*   The limits of the whole container stay, 30 seconds among them. They also cover a worker that cannot be ended.
*   Both runs of an input with objects, the plain one and the one with proxies, happen in one turn.
*   The worker and the main thread are one process. No text may call this a protection (R-SEC-04). The check of the files stays the barrier.

**What this gains and loses against M3** (`node/rounds-main.mjs`, `out-rounds.txt`, with stand-ins that wait):

| Inputs | Result |
|---|---|
| Two endless ones among one of 0.6 s, one of 3 s and three short ones | All five that end had a result, the last after 16 s. In M3 only those before the first endless one had one. |
| 100 endless ones and then a short one | The short one had its result after 29.5 s |
| One of 20 s, and one of 24 s, each alone with short ones | Result after 25.4 s and 29.4 s |
| An endless one and then one of 10 s | No result, as in M3 |

Lost are results of inputs that need more than about 24 seconds, because the earlier rounds take 5.25 s; with more slow inputs beside it, the time that is left for one is shorter. Such an input had a result in M3 when it came early enough. A replay with an input that never ends takes the whole 30 seconds, as today. In earlier trials the end of a worker also worked with 512 MiB and 64 processes and threads, and for a loop that made one `bigint` longer and longer (`node/replay-main.mjs`, `node/memory.mjs`).

**Calls in replay.** A callee gets the same proxies, so its reads and writes are noted. They are judged with the effects of the target.

**Replay across files.** A target whose file imports functions can be replayed, also when the target itself has no loop and no call. The conditions are:

1.  Its file and every file that it reaches through imports has only what "Replay eligibility" of the M1 design allows, and named imports and named re-exports with a relative path.
2.  Each such path resolves by rule 4 of "Which function a name means".
3.  The compiled JavaScript of each file passes the check of today, except that each static import and re-export in it has a path that the source has. So a path that the compiler rewrites (`rewriteRelativeImportExtensions`) is not replayed.
4.  No file belongs to a package or is reached through a link, and the rule "Output file" holds for each.
5.  There are at most 100 files, with that of the target, and each has at most 1,048,576 UTF-16 units.

Only the imports in the compiled JavaScript are followed. An import that the compiler leaves out, because it is only for types, needs no file.

The host writes the target as `module.mjs` and the others as `m1.mjs`, `m2.mjs` and so on, with a table `modules.json` of importing file, path and file. (`links.json` is already the name of a file of the bundle.) `hooks.mjs` gives this table to Node with `module.registerHooks`, and refuses every path of a project file that is not in it. A `node:` path passes, because the harness needs it; the check of the compiled files refuses a project file that has one. The worker starts with `execArgv: ["--import", "/work/hooks.mjs"]`, and still loads the target with a static import. In a trial this loaded three files through a re-export, one path without an extension, and a function named `then` (`node/static-main.mjs`). In every other case replay is `unavailable`, as today, and a rejected proof is `NOT_PROVED`.

**What ran.** `harnessSha256` is today the hash of `harness.mjs` alone, and `moduleSha256` that of `module.mjs`. Both stay. `executionIdentity` gets `files`: for every other file of the work folder its `name` and `sha256`, sorted by name. These are `harness-worker.mjs`, `hooks.mjs`, `modules.json`, `package.json`, and `m1.mjs` and so on, which also have `path`, the name of the source file in `source/`. `writeWorkFolder` makes the list from the bytes that it writes, and the test compares it with the content of the folder, so a file without a hash fails the test. A receipt with profile `m4` needs `files`. One with `m3` has it only when at least one other file of the project was loaded, and then at least one entry has `path`. A target whose file imports only types is replayed too and has no `files`. A receipt with `m1` or `m2` must not have it. So a stored receipt stays valid. `hooks.mjs` and `modules.json` are written for every target, so that every replay runs in the same way.

## Assumptions

A target without a loop and without a call keeps all its texts. Otherwise `assumptionsOf` adds, after the preconditions and before `no-interference`:

| ID | Text | When | Origin |
|---|---|---|---|
| `loops-may-not-end` | `these loops are not proved to end, and the claim says nothing about a call that does not: src/a.ts:12 in add` | The closure has a loop. All loops are listed by file and line, in the order of the closure, at most 100 and then the number of the others. | `verifier` |
| `module-resolution` | `at run time each import leads to the JavaScript that the compiler writes for the file that it found, and nothing changes how modules are loaded` | A callee in the closure is in another file. With a constant in the closure the text goes on (M5 rest design, "Value at the time of the call") | `verifier` |

**What the assumptions of a callee become.** `domain[...]` of a callee's record parameter speaks about its caller. In a proved call, the argument is a parameter of the caller, for which the caller's own entries say the same about every field that the callee uses, because these fields are modeled in the caller too. Or it is a new object of the caller, for which they are true. `writable` follows from the `write` effect that the check of the call demands. A callee's `requires` is proved at each call. So the caller's receipt repeats none of them, and `conditionalOn` stays `external-callers`: it speaks about calls of the target from outside.

## Receipt

`schemaVersion` stays 2. New are:

*   `claim.profile`: `m4` for a target with a loop or a call, and `m3` for every other target. The schema accepts `m1` to `m4`. `check-env` prints `m4`.
*   `claim.features`: the four rule IDs, `control.loop` and `call.closed`.
*   `claim.invariants`, only when the target has a loop: `[{ "id": "invariants[0]", "loop": { "startByte": 99, "endByte": 152, "startLine": 4 }, "sourceSha256": "...", "clauses": [{ "id": "invariants[0].clauses[0]", "text": "i <= n" }] }]`, in the order of the contract.
*   `claim.callees`, only when the target has a call: `[{ "file": "src/a.ts", "symbol": "add", "target": 0, "contractSha256": "..." }]`, in the order of the first call. `target` is the index in `targets`. `contractSha256` is the hash of the canonical JSON of the callee's `inputDomain`, `preconditions`, `postconditions` and `effects`.
*   `obligations[].kind` and `obligations[].callee`: as above.
*   `trace`, only when a trace ran: `status` (`clause_false`, `nothing_found` or `not_finished`), and for the first also `input` and the fields of `FalseClause`. `state` is left out when its text is longer than 128 KiB. `not_finished` means that some input had no end within its work. There is no file for it (D25).
*   The reason codes `MISSING_INVARIANT`, `UNSUPPORTED_CALL`, `INVALID_CALLEE`, `CALLEE_FAILED`, `CALLEE_NOT_PROVED`, `CALLEE_INCONCLUSIVE`, `INVARIANT_FALSE` and `CALL_PRECONDITION_FALSE`, each with the one status named above and scope target.

A missing `claim.invariants`, `claim.callees` or `trace` has a reason in `absent` only for a target with profile `m4` and a loop or a call. An old receipt would otherwise become invalid.

`validateReceipt` checks in addition:

*   Each invariant clause has exactly one `invariant_entry` and one `invariant_kept`. `claim.invariants` is there exactly when `features` has `while` or `for`, and no two entries have one loop. Each loop lies inside `target.byteSpan`, and two loops are apart or one is inside the other.
*   `claim.callees` is there exactly when `features` has `call`, `call-boolean` or `call-number`, and names no function twice. Each `target` is another target of this receipt with the same file and symbol, status `PROVED` and the same `contractSha256`. The callees have no cycle. With scope `run`, where the status of the run replaces the target's own, the status of the callee is not compared.
*   For each callee, the numbers of `call_effect` and `call_requires` are the number of its `call_transfer` times the number of its effects and of its preconditions. Each callee has at least one `call_transfer`.
*   `INVARIANT_FALSE` and `CALL_PRECONDITION_FALSE` come with `trace.status` `clause_false`, the fitting `kind`, and a clause whose obligation is `REJECTED` or `UNKNOWN`. The input passes `checkInput`. `trace.first.span` is the loop of that clause or, for a call, the span of a `call_requires` obligation of that callee and clause.
*   A target with a `CALLEE_*` reason, `INVALID_CALLEE` or `UNSUPPORTED_CALL` has no claim.
*   A target with a loop or a call has profile `m4`, and only a target with profile `m4` has a `trace`.

`checkTargets` in `bundle.ts` compares `claim.invariants` with `contracts.json`, and the hash and positions of the loops with the saved source.

**The size of `receipt.json`.** A trace adds at most two long values, its input and its `state`, of 128 KiB each. They are counted with the long values of the run limits: the estimate of a target with `bigint` values has six of them in place of four, 768 KiB in place of 512 KiB, or 75 MiB for 100 targets in place of 50. The targets keep their 80 MiB, and the 30 MiB for the rest of the run stay. So `MAX_RECEIPT_BYTES` in `bundle.ts` becomes 185 MiB in place of 160. Receipt version 3 adds obligations and raises it to 200 MiB, and raises the limit for all files of a bundle ([evidence design](viper-ts-evidence-design.md#limits)). The 512 MiB for all files stay: `fit.ts` leaves out replay records, logs and results until the total fits. The rows of the claim, the obligations and the diagnostics in "What a run writes and keeps" stay; the row of the witnesses also names `trace.input` and `trace.first.state`.

**The other limits of a bundle** do not change. M4 writes no new file for a target, so there are at most nine, `NAMED` in `receipt.ts`, `MAX_BUNDLE_FILES` and the steps of `fit.ts` stay as they are. The compiled files of imported modules are not saved; `executionIdentity.files` has their hashes, and `reproduce` makes them again from the saved source.

### `reproduce`

*   The recorded input of a trace is tried first, like a replay witness: `Recorded` in `src/verify.ts` gets `traceInput`. A recorded false clause must be found again as it is: the clause, the loop or call, the round, the input and the `state`. Otherwise the difference is `receipt`. When the recorded trace found nothing or did not finish, a repeat with another end is no difference.
*   The trace needs no container, so it is compared also when replay was `unavailable` or failed. Only a limit ends the comparison: when one run, or both, ended at a limit of time or memory, the traces are not compared.
*   A caller is judged by its callees. When its status, reason or call differs between the runs, `reproduce` puts the recorded result of each callee that differs only by `resource_limit` or `replay` in place of the repeated one, and applies "Status of a caller" again to the calls of the repeated run. When that gives the recorded result of the caller, or, for a recorded caller with a claim, no `CALLEE_*` reason, the caller's difference is `resource_limit`, or `replay` when no callee ran out. Otherwise it stays `status` or what the comparison of the two results gives, so a limit of one callee hides no difference of another. The programs and obligations of a caller that one run ended are not compared. Where both runs ended it, its `absent`, whose texts follow from its other fields, is not compared either.
*   `target` indices and `contractSha256` are part of the claim, which is compared as today.

`validateReceipt` must accept an old receipt byte for byte. The two stored `m2` bundles stay tested, and unit 1 adds two of profile `m3`, written at the start commit.

## Capability

`control.loop` and `call.closed` are closed until their rules are qualified, by the procedure of M2. `CapabilityId`, `rules.schema.json`, `qualification.schema.json` (six capabilities), `FOLDERS` and `references` in `tests/unit/helpers/qualification.ts`, and `ALL_CAPABILITIES` in `helpers/gates.ts` learn them. While a gate is closed, a target that needs it ends with `UNSUPPORTED_SYNTAX`, at the first loop or call. It shows no reason that only an open gate can give: no `MISSING_INVARIANT`, no `UNSUPPORTED_CALL` and no `INVALID_CONTRACT` of an invariant. Other refused syntax is still listed behind the message of the gate. An entry in `invariants` needs the gate of loops too. While `call.closed` is closed, no name of a callee is looked up. Both gates are independent: a loop needs only the first.

`FOLDERS`: `while` has `statements/while`; `for` has `statements/for`; `call` has `expressions/call` and `statements/function`; `argument` has `expressions/call`; `import-function` has `module-code`.

Every change to `src/` needs the recorded runs of all rules again.

## Measurements

Hand-written programs in the form of this document, through the pinned runner, one at a time, on a shared 32-core computer on 2026-12-24. The load average was about 18 before the first run. Times are wall times of single runs and include the start of Java. The limit was 60 s. None went from TypeScript to a receipt. All results were as expected.

**One loop, and one call, with `n` roots.** The first root is written, the last one is read afterwards (T07, `out-07-roots.txt`):

| Roots | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|
| Loop, true contract | 2.0 s | 2.1 s | 2.5 s | 2.7 s | 3.1 s | 3.5 s |
| Loop, false contract | 2.1 s | 2.4 s | 3.2 s | 4.1 s | 6.1 s | 9.1 s |
| Call, true contract | 2.0 s | 2.2 s | 2.2 s | 2.4 s | 2.6 s | 2.9 s |
| Call, false contract | 2.0 s | 2.3 s | 2.7 s | 2.8 s | 3.5 s | 4.1 s |

**More of them** (`out-07-many.txt`, `out-16.txt`), with two roots unless stated:

| Form | Proved | Timeout |
|---|---|---|
| Loops one after another | 16: 3.2 s; 32: 12.5 s; 64: 25.8 s | |
| Calls one after another | 16: 3.3 s | |
| Loops inside each other | 5: 5.8 s | |
| A call inside a loop, 6 roots | 6.8 s | |
| Every one of `n` roots written in one loop | 3: 2.2 s; 4: 5.6 s | 5 |
| `if` statements in a loop that each write one of two roots of three | 6: 7.2 s; 8: 46.8 s | |

The last two rows have the limits that M3 measured without loops. The false variants for 16 loops and 16 calls were rejected in 5.7 s and 3.9 s.

**What the trials show**, beyond the times:

| Point | Trial |
|---|---|
| After the loop only the invariant and the exit are known. A true claim that needs more is rejected. | T01, T02 `bad_forgets` |
| Code after a `goto` out of a loop is checked: false claims after one, two and nested loops were rejected. | T02, T04, T17 |
| Shapes that could stop `--moreJoins=2`: a loop in the first, second or both branches, a loop as the first statement of a loop, three loops deep, 12 `if` in a loop, a loop behind a `return`. Nothing crashed. | `gen/shape-*`, `out-10-13.txt` |
| An inner loop forgets what it changes for the outer one. | T04 `bad_inner_forgets_outer` |
| Numbers: `!(i < n)` is not `i >= n` for NaN, ten steps of 0.1 do not end at 1, `x + 1 > x` is false for large `x`. All three false claims were rejected. | T08 |
| A clause of the callee with NaN is rejected at the call. | T20 |
| The frame line of a variable stays right when the loop assigns another variable that was the same object, and says nothing when the loop writes through that one. | T21 |
| A new object and an old one differ after a loop only when an invariant says so. | T09 `bad_fresh_after_loop` |

**Not measured:** calls and loops with the time of a whole run, many callees, and times above 60 s.

**From TypeScript, through the lowering** (`tests/backend/aliases.test.ts`, 2026-12-25, the file alone on the same computer, load average about 19). Each time is one run of the runner and includes the start of Java.

| Roots | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|
| One writer, no loop, true claim | 4.2 s | 3.9 s | 4.1 s | 4.4 s | 4.8 s | 4.9 s |
| One writer, no loop, false claim | 3.8 s | 4.1 s | 5.2 s | 7.1 s | 8.8 s | 13.8 s |
| Every root written, no loop, true claim | 3.6 s | 4.1 s | 10.3 s | not run | not run | not run |
| Every root written, no loop, false claim | 3.6 s | 4.4 s | 14.8 s | not run | not run | not run |
| A loop and a call, true claim | 4.1 s | 4.8 s | 5.7 s | 6.2 s | 7.4 s | 7.2 s |
| A loop and a call, false claim | 4.3 s | 5.5 s | 6.6 s | 10.1 s | 14.5 s | 80.5 s |

A false claim with a loop, a call and 7 roots needs more than the default limit of 60 s, so a run with the default ends `INCONCLUSIVE` / `TIMEOUT` for it, not with a rejection.

### Alternatives that were measured

| Alternative | Result | Why not |
|---|---|---|
| `while (condition)` with the checks before the loop and at the end of the body | Same results for conditions without effects (T01) | Two copies of each operation of the condition; a call in the condition cannot be written in it at all |
| The callee's whole body in the caller's program | Not measured | Everything would be proved once more for each caller, and the time limit of one target would cover its whole closure |
| No effect check, only the callee's permissions | Proved a caller that breaks its own effects (T12) | A false `PROVED` |
| Only Silicon's own check of the precondition | Rejects correctly (T05) | Two broken clauses give two equal errors at one place, so nobody can say which clause it was |

## Limits of one target

The limits of M3 stay and apply to loops and calls. New or wider:

| Limit | Value | Checked |
|---|---|---|
| Clauses, now with those of the invariants | 1,000 for a target, 10,000 for a run | Before any clause is parsed. A loop needs at least one clause, so this also bounds the loops to 1,000. |
| Record variables in scope at one loop | 256 | Before the lines are made |
| Obligations of one target | 100,000 | While the program is written, before the text is. The receipt limit of 16 MiB is reached at about 20,000, so this only bounds the memory until then. |
| Steps from a name to its function | 100 | While the name is followed |
| Files of one replay | 100 | Before the compiled code is read |
| Work of a trace | 5,000,000 for an input, 50,000,000 for a target | While it runs |
| Time of one replayed input | Rounds of 0.25 s, 1 s, 4 s and the rest of the 30 s | In the container |
| Levels of a trace | 1,000 | While it runs |

Each limit of the first three rows ends its target with `UNSUPPORTED` / `UNSUPPORTED_SYNTAX`, that of the fourth with `UNSUPPORTED_CALL`, each with a message that names it.

The arithmetic:

*   Automatic lines multiply loops, fields and heads, and each line compares with all earlier heads. A function of 262,144 units can hold thousands of loops. The text of the program is counted before each part is added (64 MiB), so the limits of M3 hold.
*   A call adds lines for each effect and clause of the callee. 40,000 calls of a function with 1,000 clauses would be 40 million lines; the text limit and the limit on obligations end this.
*   The typed forms of all targets are kept until the run ends, because later targets need them. The size of the source files bounds them.
*   The graph is walked once, with work linear in the number of calls. A run has at most 100 targets, and every callee is a target, so a chain of callees has at most 100 functions.
*   The callee's header counts to the program of each caller. The limit of 256 MiB for all programs of a run holds.

## Known limits

These go into `doc/support.md`:

*   Up to 64 loops one after another, 5 inside each other and 16 calls worked in the default time. The limits for records that share a field hold inside loops too.
*   `break`, `continue` and `return` inside a loop are refused. Use a `let` variable in the condition: `while (i < n && !found)`.
*   A loop needs an invariant that is true before each test of the condition and that is strong enough for one round from any state that it allows. `INVARIANT_FALSE` means that a run breaks it. `OBLIGATION_REJECTED` can mean that it only says too little.
*   Editing the file moves the loops. The message of `MISSING_INVARIANT` gives the new positions.
*   A contract of a callee that says too little makes a true contract of the caller `NOT_PROVED`. The caller knows only what `ensures` says.
*   A function that calls another one is not proved while that one is not.
*   `PROVED` does not say that a loop ends. The receipt lists the loops.
*   A callee with a record parameter gets a variable. Write `const c = { value: 1n }; g(c);`.

## Files

Paths are relative to the repository. "Unit" is the unit under "Order of work" that changes the file.

| File | Action | Unit | What and why |
|---|---|---|---|
| `src/lower/ir.ts` | Modify | 1 | The nodes under "Typed form" |
| `src/evidence/receipt.ts` | Modify | 1, then 5 | Unit 1: the types and the reason codes. Unit 5: assumptions and checks. |
| `src/decision.ts` | Modify | 1, then 5 | Unit 1: `STATUSES`. Unit 5: the comparison with `neededOf`, the callees, the trace. |
| `semantics/rules.json`, `semantics/qualification.json`, `src/frontend/capabilities.ts` | Modify | 1 | Four rules, two closed gates |
| `schemas/rules.schema.json`, `schemas/qualification.schema.json`, `schemas/receipt.schema.json`, `schemas/obligations.schema.json`, `schemas/replay.schema.json` | Modify | 1 | The values under "Receipt", "Replay" and "Capability" |
| `schemas/command-output.schema.json` | Modify | 1, then 5 | Unit 1: `check-env` lists the two new capabilities. Unit 5: the profile. |
| `src/verify.ts` | Modify | 1 | `Recorded` gets `traceInput?: Input` |
| `src/frontend/calls.ts` | Create | 1, then 2 | Unit 1: the types and `runOrder`. Unit 2: `callsOf`. |
| `src/frontend/project.ts` | Modify | 1, then 2 | Unit 1: the two signatures, which throw. Unit 2: `callee` with the rules for the files on the way, `formatProblem` taken out of `target()` without a change of a result, `modulesOf`. |
| `src/frontend/subset.ts` | Modify | 1, then 2 | Unit 1: "Signatures"; `loops` is empty. Unit 2: loops, calls, arguments, scope of each loop, `MISSING_INVARIANT` |
| `src/frontend/contracts.ts` | Modify | 1, then 2 | Unit 1: `invariants` in `TargetContract`, with IDs and spans. Unit 2: the check of their clauses. |
| `src/frontend/records.ts` | Modify | 2 | Fields that callees bring in |
| `src/lower/lower.ts` | Modify | 1, then 3 | In unit 1 the new nodes throw `loops and calls are not built yet`. |
| `src/lower/temporaries.ts`, `src/silver/emit.ts`, `src/silver/obligations.ts` | Modify | 1, then 3 | Unit 1: the nine kinds in the table of `obligations.ts`, and branches that throw. Unit 3: order, loops, calls, headers of callees. |
| `src/silver/text.ts` | Create | 1, then 3 | Unit 1: the signature, which throws. Unit 3: `textProblem`. |
| `src/lower/loops.ts` | Create | 3 | Touched fields, heads and writers of a loop |
| `src/evidence/trace.ts` | Create | 1, then 4 | Unit 1: the signature. Unit 4: the content. |
| `src/evidence/replay.ts`, `src/evidence/container.ts`, `src/evidence/harness.mjs` | Modify | 1 (without the harness), then 4 | Unit 1: "Signatures". Unit 4: rounds, lines in any order, several files, the hashes of all files, the shared list of inputs |
| `src/evidence/harness-worker.mjs`, `src/evidence/hooks.mjs` | Create | 4 | See "Replay" |
| `src/evidence/witness.ts` | Modify | 1, then 4 | Unit 1: branches that throw. Unit 4: literals of the new nodes, the invariants and the callees' `requires`. |
| `src/evaluate.ts` | Modify | 1, then 4 | Unit 1: `Environment` and `clauseEnvironment`, with the results of today; `call` throws. Unit 4: `call`, `allocate`, `noValue`. |
| `src/analysis.ts` | Modify | 1, then 5 | Unit 1: split `verifyTarget` into check, lowering and proof, with no change of a result. Unit 5: `neededOf`, the order, the callees, the trace, the count of a trace in the estimate. |
| `src/evidence/fit.ts` | Unchanged | | No new file for a target (D25). `bundle.test.ts` checks that a bundle with traces fits. |
| `src/evidence/bundle.ts`, `src/reproduce.ts`, `src/toolchain.ts` | Modify | 5 | See "Receipt". `MAX_RECEIPT_BYTES`. `traceInput` from the recorded receipt. Profile `m4`. |
| `schemas/corpus.schema.json`, `corpus/manifest.json`, `corpus/cases/<id>/`, `corpus/test262.json` | Modify, create | 6 | The categories `control`, `call` and `real-world`, `file` for an expected target that is not in `src.ts`, and the cases |
| `tests/corpus/harness.ts`, `tests/corpus/corpus.test.ts` | Modify | 6 | The harness: the two capabilities among the features, `file`, the counts of the floors, and that a `true` case has no `allowed`. The test: each of these with a manifest that breaks it, and the comparison of Node with the trace. |
| `corpus/licenses/` (nine texts), `corpus/real-world.md` | Create | 6 | See "Functions from other projects" |
| `corpus/frozen.json`, `tests/corpus/frozen.test.ts` | Create | 7 | The hash of the manifest and of each case, and the test that compares them |
| `semantics/traceability.json`, `schemas/traceability.schema.json`, `tests/unit/traceability.test.ts` | Create | Before unit 1 or 7, see "Traceability" | Requirements of the spec, with their rules, cases and tests, and the test that finds a missing or dead link |
| `schemas/report.schema.json` | Create | 7 | The fields of `corpus/report.json`, all required |
| `tests/record.ts`, `tests/unit/helpers/content.ts` | Modify | 7 | `record.ts` stops when a test that `traceability.json` names did not pass. `content.ts` leaves `corpus/report.json` out of the tested hash, like `semantics/qualification.json`: it is written after the recorded runs, and its own commit would otherwise make them runs of other content. |
| `tests/report.ts`, `corpus/report.json`, `doc/m4-report.md`, `doc/m4-review.md` | Create | 7 | See "The conditions of a v1 release" |
| `tests/backend/statement-values.test.ts` | Modify | 1 | Its cases cover the statement rules of M1 to M3. Those of the four new rules are in `control-values.test.ts`. |
| `tests/unit/helpers/gates.ts`, `tests/unit/helpers/qualification.ts` | Modify | 1, then 7 | Unit 1: the two capabilities, `FOLDERS`. Unit 7: `references` of the four rules, see "Rule coverage". |
| `tests/unit/helpers/project.ts`, `tests/unit/helpers/loops.ts`, `tests/unit/helpers/callers.ts` | Create | 2, 2, 5 | Projects on disk that are opened as `verify` opens them; checks of a source with loops and calls; stand-ins for the lowering and the writing of a program, so that a whole run with calls can be tested without unit 3 |
| `package.json`, `package-lock.json` | Modify | 1, then 7 | Unit 1: the `build` script copies `src/evidence/*.mjs`, not only `harness.mjs`. Unit 7: version 0.4.0, and a test that `npm pack` lists all three `.mjs` files. |
| `doc/*.md` (those under "Changes to other documents"), `README.md` | Modify | 7 | "Changes to other documents" |

Where the wider types stop the build in a file of a later unit, unit 1 adds only a type or a branch that throws `loops and calls are not built yet`.

The runner in Scala, its JAR, `toolchain.lock.json`, `semantics/bigint.vpr` and `semantics/number.vpr` do not change. Neither do `NOTICE` and `runner/`: the JAR contains files of both, so a change would give it another hash.

### Signatures

Unit 1 writes these, and changes every caller and test to them. Units 2 to 6 use them as they are.

```ts
// src/frontend/contracts.ts
interface InvariantEntry { id: string; loop: { startByte: number; endByte: number }; clauses: Clause[] }
// TargetContract.invariants: InvariantEntry[]

// src/frontend/calls.ts
interface CalleeName { file: string; symbol: string }
interface CallSite { node: CallExpression; callee: CalleeName | { problem: string } }
callsOf(target: ProjectTarget, project: OpenProject): Promise<CallSite[]>;      // in source order, also unreachable ones
runOrder(callees: readonly (readonly number[])[]): { order: number[]; cycles: number[][] };   // order has every index once

// src/frontend/project.ts, in OpenProject
callee(from: ProjectTarget, name: Identifier): Promise<CalleeName | { problem: string }>;   // rules 3 to 7
modulesOf(target: ProjectTarget): Promise<ReplayModules | { reason: string }>;

// src/frontend/subset.ts
interface CalleeSignature { target: number; check: FunctionCheck; effects: TargetContract["effects"] }
type CalleeEntry = { signature: CalleeSignature } | { problem: string } | { refused: number };   // the index of the target
// checkFunction gets, after `found`: callees: ReadonlyMap<CallExpression, CalleeEntry>
interface LoopCheck {
  node: WhileStatement | ForStatement; span: SourcePosition; scope: LoopName[];
  condition: SourcePosition; update: SourcePosition | null;   // both without outer brackets
}
interface LoopName { name: string; type: ExpressionType; parameter: boolean; assigned: boolean; hidden?: Identifier }   // hidden: an outer record, by its declaration
// FunctionCheck gets: loops: LoopCheck[]
// checkClauses gets, after `parsed`: loops: readonly LoopCheck[]

// src/silver/text.ts
textProblem(text: string, fn: FunctionIr): string | undefined;   // fn before the temporaries

// src/lower/lower.ts
// lowerFunction gets, after `parsed`: loops: readonly LoopCheck[], callees: ReadonlyMap<CallExpression, Callee>
interface Callee { file: string; symbol: string; target: number; fn: FunctionIr }

// src/decision.ts
type Needed = Pick<Obligation, "kind" | "sourceSpan" | "clauseId" | "callee">;
neededOf(fn: FunctionIr): Needed[];                     // in src/analysis.ts, replaces accessesOf
// Facts gets: calls: SourcePosition[] (from callsOf), loops: LoopCheck[], text?: string (from textProblem), needed (replaces accesses), callees: { symbol: string; status: Status }[], trace?: TraceReport

// src/evidence/trace.ts: Trace, FalseClause and traceFunction as above, and
interface TraceReport { status: "clause_false" | "nothing_found" | "not_finished"; input?: FileInput; first?: FalseClause }
traceTarget(fn: FunctionIr, inputs: readonly Input[], ran: readonly (Outcome | null)[]): Promise<TraceReport | { inconsistent: string }>;

// src/evaluate.ts: Environment, evaluate and clauseEnvironment as under "What a rejected invariant means"

// src/verify.ts
// Recorded gets: traceInput?: Input

// src/evidence/container.ts
interface ReplayModules { files: { name: string; path: string; javascript: string }[]; links: [from: string, specifier: string, to: string][] }
// ReplayRequest gets: modules?: ReplayModules. Outcome does not change: a stopped input is null, as today.
// ReplayResult.identity gets: files: { name: string; sha256: string; path?: string }[]
// ReplayReport gets: inputs: Input[] and outcomes: (Outcome | null)[], also when no container ran.

// src/evidence/replay.ts
// ReplayOptions gets: modules?: () => Promise<ReplayModules | { reason: string }>, which analysis.ts fills with modulesOf
```

*   The new parameters of `checkFunction`, `checkClauses` and `lowerFunction` default to none, so a caller of a target without loops and calls does not change.
*   `callee` and `modulesOf` ask the compiler inside their own `analyze()`, like `target()`, so they are not called inside `analyze()`.
*   `ReplayResult.identity.files` is empty until unit 4 writes more files, and an empty list is left out of the receipt and of `replay.json`.
*   Unit 1 leaves `inputs` and `outcomes` empty when replay ends before it chooses the inputs, for example for a file that it does not run. Unit 4 chooses them there too, for the trace.

`runOrder` gives the order of step 2 under "Order of a run". `cycles` has the members of each cycle in rising order, and the cycles by their first member. It works without recursion.

## Tests

### Unit tests

| File | Action | Unit | What |
|---|---|---|---|
| `tests/unit/m1-programs.test.ts` | Unchanged | All | The hashes of the start commit |
| `tests/unit/calls.test.ts` | Create | 1, then 2 | `runOrder`: a chain of 100, a cycle of one, two and three, two cycles that share a caller, a caller before and after its cycle in the contract, no calls. `callsOf`: each row of "Still refused", each rule of "Which function a name means" with a project that breaks only it, a re-export with another name, 101 steps, a parameter with the name of a function, a call behind `return`. The rule "Output file", with `tsc -b` and Node. |
| `tests/unit/directive.test.ts` | Create | 2 | The rule "Errors": comments that hide an error, and comments that only mention the word |
| `tests/unit/callers.test.ts` | Create | 5 | Whole runs with calls: each row of "Status of a caller", cycles, the run limits, closed gates, and `reproduce` |
| `tests/unit/project.test.ts`, `tests/unit/records.test.ts` | Modify | 1, then 2 | Unit 1: calls with the new signatures. Unit 2: `callee` for each rule of "Which function a name means", with two files that each declare the name; each row of "Ways in which Node can bind something else" that names a rule, on a file in the middle and on the file of the callee, with the projects of the trials and of the review, also with links; every form of assignment in rule 6, also the one behind `declare let` in a namespace; `modulesOf`; fields that only a callee names. |
| `tests/unit/subset.test.ts`, `tests/unit/contracts.test.ts` | Modify | 1, then 2 | Unit 1: calls with the new signatures. Unit 2: each accepted and refused form. Each of the three entries of `callees`: a refused callee gives no message, also when its call is an operand, an argument or an initial value. A `for` with two variables, and one with brackets around `init`, the condition and `update`. Each row of the table under "Contracts" with its span, with a byte order mark and with characters of two to four bytes before the loop. Each rule under "Invariant clauses", also a hidden name and a name of the `for`. |
| `tests/unit/lower.test.ts`, `tests/unit/temporaries.test.ts` | Modify | 3 | Each new node. A loop with brackets around its condition and its update has the typed form of one without. A log of the order of reads and calls in Node equals that of the typed form, for `&&`, `\|\|`, `? :`, arguments, a write whose right side calls, a literal, and the condition of a loop. |
| `tests/unit/loops.test.ts` | Create | 3 | Touched fields, heads and writers for each case of the definitions, also in inner loops and through callees |
| `tests/unit/emit.test.ts` | Modify | 3 | The programs of "Example", byte for byte. The header of each callee equals the header in its own program except for names. A body never has `assume` or `inhale`. A `Ref` is never assigned from a call. |
| `tests/unit/text.test.ts` | Create | 3 | `textProblem` accepts every program of the fixtures, among them one with `while (true)` and one with `while (false)`. It refuses each of them after one change: the exit left out, without `!`, inside another `if`, twice; a `label` left out; `!true` or `!false` in place of a name, and one literal in place of the other; each assignment to a variable left out, also the update of a `for`. |
| `tests/unit/alias-cases.test.ts` | Modify | 3 | The permission lines of a loop, with 0 to 3 locals: in every case exactly one line holds for each object |
| `tests/unit/obligations.test.ts` | Modify | 3 | Each kind matches only its error, reason and position |
| `tests/unit/trace.test.ts` | Create | 4 | Each node, each end, the first false clause and its round, a clause without a value before a false one, the limits of work and of levels, a callee, `-0` and NaN. Each row of the comparison with Node. |
| `tests/unit/evaluate.test.ts` | Modify | 1, then 4 | Unit 1: every result of today through `clauseEnvironment`. Unit 4: `call`, `allocate` and `noValue`, the order of arguments and of the values of a literal, and that a clause with a call or a new object throws. |
| `tests/unit/witness.test.ts` | Modify | 4 | The place of the literals of a loop, an invariant and a callee's `requires`. The candidates of targets without loops and calls stay, compared with a stored list. |
| `tests/unit/value-types.test.ts` | Modify | 4 | It copies all files of the harness |
| `tests/unit/replay.test.ts` | Modify | 4 | The harness in plain Node: an input stopped in each round, a worker that ends by itself, lines in any order, a second line for one index. Each rule under "Replay across files" with a project that breaks only it. |
| `tests/unit/decision.test.ts` | Modify | 1, then 5 | Unit 1: calls with the new signatures. Unit 5: each entry of `neededOf` left out, added and moved gives `RESULT_INCONSISTENT`. A callee without `PROVED` never lets a caller through. A `call` or `loop` node, a condition and an update taken out of the lowered body give `RESULT_INCONSISTENT`, each alone. `while ((c))` and `for (; ((c)); ((i = i + 1n)))` give no difference. Each row of "Results" and "Status of a caller". |
| `tests/unit/receipt.test.ts`, `tests/unit/bundle.test.ts`, `tests/unit/reproduce.test.ts`, `tests/unit/analysis.test.ts`, `tests/unit/limits.test.ts`, `tests/unit/verify.test.ts` | Modify | 1, then 5 | Unit 1: calls with the new signatures. Unit 5: each new check with one receipt that breaks it. The stored `m2` and `m3` bundles stay valid. An input with a result in one run and `noResult` in the other gives `match`, in both directions; another value gives `mismatch`. A receipt with 100 traces of the longest values fits. A target over a limit is the same one whether a callee before it is proved or not, and a caller of a callee without a typed form counts no size ("Order of a run"). A callee that times out in only one run gives `undecided`; a changed reason in the caller alone gives `mismatch`. |
| `tests/unit/qualification.test.ts` | Modify | 1 | Six capabilities, 46 rules |
| `tests/unit/cli.test.ts` | Modify | 7 | A program that reads only standard output and the exit code tells the seven statuses apart |
| `tests/unit/fixtures/m3-bundles/` | Create | 1 | Two whole bundles that `verify` wrote at the start commit, one `PROVED` and one `VIOLATION` |

### Backend tests

All belong to unit 3 unless stated. They hold copies of the functions of the corpus in `tests/backend/fixtures/control.ts`, and unit 7 tests that each copy equals its case.

*   **`tests/backend/control-values.test.ts`** takes the true functions with loops and calls from TypeScript to Silicon, fixes an input in `requires`, and claims exactly what Node returns, with the final fields. It must be proved; one wrong value must be rejected. Every alias case of two records is used.
*   **`tests/backend/control-faults.test.ts`** changes the emitted text in one place. The right program must have the right result and the changed one the wrong result:

    | Fault | Trial |
    |---|---|
    | The exit without `!` | T12 `FALSE_exit_inverted` |
    | The update of a `for` left out | T12 `FALSE_update_left_out` |
    | An effect check at a call left out | T12 `FALSE_no_check_before_call` |
    | The frame in a callee's header without its condition | T12 `FALSE_callee_frame_without_condition` |
    | A field read moved behind a call | T12 `FALSE_read_behind_call` |
    | A writer left out of the condition of a frame line | T14 `bad_frame_conditional` |
    | The permission line of an assigned variable left out | T11 |
    | An `ensures` line of the callee changed to a stronger one | T23 `FALSE_stronger_header` |
    | A call bound to a function of the same name in another file | T23 `FALSE_other_callee` |

    For the faults that `textProblem` finds, the test calls the runner directly, so that Silicon's answer is seen.

    For the last row, `a.ts` and `b.ts` both export `step`, one adds 1 and the other 2, and the caller imports the one of `a.ts` and claims `result === x + 2n`. The test gives the lowering the `Callee` of `b.ts` in place of the one that `callee()` found: the false claim is then proved. With the right one it is rejected. In the trial both happened, and for the row before too.

*   **`tests/backend/proof.test.ts`**: every form of a clause inside an invariant, and every line and check of this document, by position, each rejected at the start and in the round.
*   **`tests/backend/runner.test.ts`**: a method without a body is not among the checked members, and the entry values stay in the counterexample of an obligation inside a loop.
*   **`tests/backend/typescript-api.test.ts`** (unit 2): the symbols of an import, of a re-export and of a function in the same file, also when another file of the project declares the same name.
*   **`tests/backend/aliases.test.ts`**: one loop and one call for 2 to 7 roots. Unit 7 writes the times into "Measurements".

### Replay tests

Unit 4: `tests/replay/container.test.ts` sends an endless input between two others, one that needs two seconds, one that uses up the memory, and a target with two imported files, through the real container with Podman and with Docker. It compares `executionIdentity.files` with a listing of the work folder.

Unit 7: `tests/replay/replay.test.ts` and `reproduce.test.ts` run a violation after a loop, one through a callee in another file, an `INVARIANT_FALSE`, and a caller with a callee, and repeat each.

### Corpus

M4 adds the cases below to the 227 of the start commit. The branch `fix/replaced-function` added three more (`reject-replaced-through-cast`, `reject-replaced-in-function`, `true-replaced-near-neighbour`), so there are 341. The form is that of M3: functions are named `f`, exported, in `src.ts`, with the result `bigint` unless stated. `Cell` is `interface Cell { value: bigint }`. "inv" stands for the clauses of the invariant of each loop, from the outside to the inside. `add`, `bump` and `count` are targets of their cases with these contracts:

*   `count(n)`: `let i = 0n; while (i < n) { i = i + 1n; } return i;`, requires `n >= 0n`, inv `i <= n`, `result === n`.
*   `add(a, n)`: as in "Example".
*   `bump(a)`: `a.value = a.value + 1n; return a.value;`, `w a.value`, `a.value === old(a.value) + 1n`, `result === a.value`.

**True, expected `PROVED`:**

| ID | Function | Contract |
|---|---|---|
| `true-loop-while` | `count` | As above |
| `true-loop-for` | `(n)` `let s = 0n; for (let i = 0n; i < n; i = i + 1n) { s = s + i; } return s;` | requires `n >= 0n`; inv `i <= n`, `s * 2n === i * (i - 1n)`; `result * 2n === n * (n - 1n)` |
| `true-loop-no-iteration` | `(n)` `let i = 5n; while (i < n) { i = i + 1n; } return i;` | requires `n <= 5n`; inv `i === 5n`; `result === 5n` |
| `true-loop-nested` | `(n, m)` counts `c` in two `for` loops | requires `n >= 0n`, `m >= 0n`; inv `i <= n`, `c === i * m`, and `j <= m`, `c === i * m + j`; `result === n * m` |
| `true-loop-parameter` | `(n)` `while (n > 0n) { n = n - 1n; } return n;` | requires `n >= 0n`; inv `n >= 0n`; `result === 0n` |
| `true-loop-field` | `add` | As in "Example" |
| `true-loop-frame` | `(a, b, n)` `let i = 0n; while (i < n) { a.value = i; i = i + 1n; } return b.value;` | `w a.value`, `r b.value`; inv `true`; `a === b \|\| result === old(b.value)` |
| `true-loop-fresh` | `(a, n)` `let c: Cell = { value: 0n }; let i = 0n; while (i < n) { c = { value: i * i }; i = i + 1n; } return c.value;` | No effects; inv `c !== a`, `c.value >= 0n`; `result >= 0n` |
| `true-loop-number` | `(n: number): number` `let i = 0; while (i < n) { i = i + 1; } return i;` | requires `n >= 0 && n <= 10`; inv `i >= 0 && i <= n + 1`, `!(n === 0) \|\| i === 0`; `result >= n`, `result <= n + 1`, `!(n === 0) \|\| result === 0` |
| `true-loop-endless` | `()` `while (true) { } return 0n;` | inv `true`; `result === 1n`. The test also asks for the text of `loops-may-not-end`. |
| `true-loop-call-condition` | `(a)` `while (bump(a) < 3n) { } return a.value;` | `w a.value`; requires `a.value < 3n`; inv `a.value < 3n`; `result === 3n` |
| `true-call-alias` | `both` of "Example" | As in "Example" |
| `true-call-order` | `(a)` `return a.value - bump(a);` | `w a.value`; `result === -1n` |
| `true-call-skipped` | `(a, p: boolean)` `if (p && bump(a) > 0n) { return 1n; } return 0n;` | `w a.value`; `p \|\| a.value === old(a.value)`, `!p \|\| a.value === old(a.value) + 1n`, `!(p && a.value > 0n) \|\| result === 1n`, `!(p && a.value <= 0n) \|\| result === 0n`, `p \|\| result === 0n` |
| `true-call-chain` | `h(x)` returns `x + 1n`, `g` returns `h(x) + 1n`, `f` returns `g(x) + 1n` | `result === x + 1n`, `x + 2n` and `x + 3n`; the closure is proved in the order from `h` |
| `true-call-fresh` | `()` `const c: Cell = { value: 1n }; bump(c); return c.value;` | No effects; `result === 2n` |
| `true-call-import` | `count` in another file, through a re-export with another name | `result === n` |
| `true-call-number` | A callee on `number` that returns `x` and requires `x === x` | The caller requires the same; `result === x` for both |
| `true-call-endless` | Calls `endless`, which has the body of `true-loop-endless` and `ensures` `false` | `result === 7n`; the test asks for the text |

**False.** Expected `VIOLATION` / `POSTCONDITION_VIOLATED`, unless stated:

| ID | Function and false claim | An input that breaks it |
|---|---|---|
| `false-loop-off-by-one` | `count` with `i <= n` as the condition, inv `i <= n + 1n` | `n = 0n` gives 1 |
| `false-loop-sum` | `true-loop-for` with `result * 2n === n * (n + 1n)` | `n = 3n` |
| `false-loop-alias` | `true-loop-frame` with `result === old(b.value)` | One object with `value` 7, `n = 1n` |
| `false-loop-nan` | `true-loop-number` without `requires`, inv `i >= 0`, claims `result >= n` | `n` is NaN |
| `false-loop-tenths` | `(): number` adds `0.1` while `i < 1`, claims `result === 1` | No parameters |
| `false-loop-some-endless` | `(n)` `while (i !== n)`, claims `result === n + 1n` | `n = 0n`; negative inputs do not end |
| `false-loop-division` | `(d)` `while (i < 10n / d)`. `RUNTIME_ERROR` | `d = 0n` |
| `false-loop-undeclared-write` | `true-loop-frame` with `r a.value`. `EFFECT_VIOLATED` | `n = 1n` |
| `false-call-alias` | `both` with `result === old(b.value) + 3n` | One object |
| `false-call-order` | `true-call-order` with `result === 0n` | Every input |
| `false-call-skipped` | `true-call-skipped` with `a.value === old(a.value) + 1n` | `p` is `false` |
| `false-call-effect` | `(a)` calls a function that writes `a.value` and restores it, with `r a.value`. `EFFECT_VIOLATED` | Every input |
| `false-call-division` | `(y)` calls `div(1n, y)`, which requires `y !== 0n`. `RUNTIME_ERROR` | `y = 0n` |
| `false-call-import` | `true-call-import` with a false claim | `n = 0n` |
| `false-call-same-name` | `a.ts` and `b.ts` both export `step`, which adds 1 and 2. Both are targets. The caller imports that of `a.ts` and claims `result === x + 2n` | Every input |

**Open**, expected `NOT_PROVED`:

| ID | What | Reason |
|---|---|---|
| `open-loop-invariant-entry` | `count` with inv `i > 0n` | `INVARIANT_FALSE`, round 0 |
| `open-loop-invariant-kept` | `count` with inv `i < 3n` | `INVARIANT_FALSE`, round 3 |
| `open-loop-weak` | `count` with inv `i >= 0n`, which holds in every run | `OBLIGATION_REJECTED` for `ensures`. State: `i = 1n`, `n = 0n` satisfies the invariant, leaves the loop, and the result is not `n`. |
| `open-loop-not-inductive` | `(n)` `let i = 0n; while (i < n) { i = i === 7n ? 101n : i + 2n; } return i;` with inv `i !== 101n`, which holds in every run: `i` is always even | `OBLIGATION_REJECTED` for the invariant. State: `i = 7n`, `n = 8n` satisfies it, and one round gives `i = 101n`. |
| `open-loop-clause-division` | `count` with inv `i >= 0n`, `i <= n`, `10n / i >= 0n` | `CONTRACT_NOT_WELL_DEFINED` |
| `open-call-precondition` | Calls `count(n)` without `n >= 0n` | `CALL_PRECONDITION_FALSE` |
| `open-call-weak-callee` | The callee's `ensures` does not say what the caller claims | `OBLIGATION_REJECTED` |
| `open-call-false-callee` | The callee is a `VIOLATION` and stands first in `contracts.json` | The caller `CALLEE_NOT_PROVED`; the run `VIOLATION` |

**Order of the targets in a case.** The callees stand before their callers in `contracts.json`, except in `reject-call-declare`: there `f` stands before `p`, so that the reason of the run is that of `f`. `VIOLATION` and `NOT_PROVED` have one exit code, and so have `UNSUPPORTED`, `INPUT_ERROR` and `INCONCLUSIVE`. Of targets with the same exit code the first one in the contract gives the status of the run (`runDecision`), so another order would give another expected result.

In a `false` case of the category `call`, the last target has the false claim, and the callees before it can be `PROVED`. The manifest check allows a `PROVED` target in no other `false` case.

**Refused.** The status is `UNSUPPORTED` for the reasons `UNSUPPORTED_*` and `INPUT_ERROR` for the others. `f` is `(n: bigint): bigint` unless stated, `g` and `h` are targets that return a `bigint`, and every `while` and `for` loop has the invariant `true` unless the case is about it. So each case has one fault. The reason in the table is that of `f`. The run has the reason of `g`, which stands first, in `reject-call-replaced`, `reject-call-eval`, `reject-call-unsupported-callee`, `reject-call-callee-invariant` and `reject-call-function-argument`.

| ID | Source, or the part that matters | Reason |
|---|---|---|
| `reject-loop-break`, `reject-loop-continue`, `reject-loop-return` | `while (i < n) { i = i + 1n; if (i === 3n) { break; } }`, and the same with `continue;` and `return i;` | `UNSUPPORTED_SYNTAX` |
| `reject-loop-label` | `outer: while (i < n) { i = i + 1n; }` | `UNSUPPORTED_SYNTAX` |
| `reject-loop-do` | `do { i = i + 1n; } while (i < n);` | `UNSUPPORTED_SYNTAX` |
| `reject-loop-for-in`, `reject-loop-for-of` | `for (const k in a) { }` with `a: Cell`; `for (const x of [n]) { }` | `UNSUPPORTED_SYNTAX` |
| `reject-loop-no-condition` | `for (let i = 0n; ; i = i + 1n) { }` | `UNSUPPORTED_SYNTAX` |
| `reject-loop-var` | `for (var i = 0n; i < n; i = i + 1n) { }` | `UNSUPPORTED_SYNTAX` |
| `reject-loop-increment`, `reject-loop-compound` | `j = i++` and `i \|\|= 2n` as the update. Until [viper-ts-updates-design.md](viper-ts-updates-design.md): `i++` and `i += 1n`; until `**` on `bigint` got its rules, `i **= 2n`. | `UNSUPPORTED_SYNTAX`, and `UNSUPPORTED_TYPE` for `reject-loop-compound` |
| `reject-loop-comma` | `for (; i < n; i = i + 1n, j = j + 1n) { }` | `UNSUPPORTED_SYNTAX` |
| `reject-call-recursive` | `return n > 0n ? f(n - 1n) : 0n;` | `UNSUPPORTED_CALL` |
| `reject-call-cycle` | `g` and `h` call each other, `f` calls `g` | `UNSUPPORTED_CALL` for all three |
| `reject-call` (exists) | `negate` is no target | `UNSUPPORTED_CALL` |
| `reject-call-behind-return` | `return n; k(n);` with `k` no target | `UNSUPPORTED_CALL` |
| `reject-call-package` | `import { p } from "pkg";`, with `declare module "pkg"` in `types.d.ts` | `UNSUPPORTED_CALL` |
| `reject-call-declare` | `declare function p(x: bigint): bigint;`. `p` is a target too, behind `f`: `UNSUPPORTED_SYNTAX` | `UNSUPPORTED_CALL` |
| `reject-call-overload` | A function with two signatures before its body. It cannot be a target | `UNSUPPORTED_CALL` |
| `reject-call-default-import`, `reject-call-export-star` | `import g from "./g.js";` where `g.ts` has `export default g;`; `import { g } from "./all.js";` where `all.ts` has `export * from "./g.js";` | `UNSUPPORTED_CALL` |
| `reject-call-paths`, `reject-call-root-dirs` | An import that only `paths` or `rootDirs` of `tsconfig.json` resolves | `UNSUPPORTED_CALL` |
| `reject-call-replaced` | `(g as any) = evil;` in the file of `g`, which `f` imports. `g`: `UNSUPPORTED_SYNTAX`, "g is assigned at ..." | `UNSUPPORTED_CALL` |
| `reject-call-commonjs-barrel` | `module` `nodenext`; `f` imports `count` from `./sub/barrel.js`; `sub/package.json` has `"type": "commonjs"`, and `sub/barrel.ts` has `export { count } from "../count.js";` and `module.exports = { count: ... }`. The project of the review, `cjs/`. | `UNSUPPORTED_CALL` |
| `reject-call-url-path` | `import { g } from "./a%62.js";` with `a%62.ts` and `ab.ts` | `UNSUPPORTED_CALL` |
| `reject-call-script` | `g` and `f` in a file without `import` and `export`, and a second file with `(globalThis as any).g = evil;`. Both are refused by the check for replaced functions, because the file runs as a script, and the own check of `f` comes before its calls | `UNSUPPORTED_SYNTAX` |
| `reject-call-other-js` | `g.ts`, and beside it a `g.js` that returns something else | `UNSUPPORTED_CALL` |
| `reject-call-attributes` | `import { g } from "./g.js" with { type: "json" };` | `UNSUPPORTED_CALL` |
| `reject-call-eval` | The file of `g`, which `f` imports, has another function that calls `eval("0")`. `g`: `UNSUPPORTED_SYNTAX`, "a direct eval at ..." | `UNSUPPORTED_CALL` |
| `reject-call-unsupported-callee` | `g` has a `break` in a loop. `g`: `UNSUPPORTED_SYNTAX` | `UNSUPPORTED_CALL` |
| `reject-call-callee-invariant` | `g` has a loop without an entry. `g`: `MISSING_INVARIANT` | `INVALID_CALLEE` |
| `reject-call-method` | `a.m()` with `a: { value: bigint; m(): bigint }` | `UNSUPPORTED_SYNTAX` |
| `reject-call-namespace` | `import * as m from "./g.js"; ... m.g(n)` | `UNSUPPORTED_SYNTAX` |
| `reject-call-conditional`, `reject-call-optional` | `(n > 0n ? g : h)(n)`; `g?.(n)` | `UNSUPPORTED_SYNTAX` |
| `reject-call-new`, `reject-call-template` | `new F();` with `class F { }`; `` tag`x` `` with `tag(s: TemplateStringsArray): bigint` | `UNSUPPORTED_SYNTAX` |
| `reject-call-variable` | `const k = g;` at the top level of the module, and `return k(n);` in `f` | `UNSUPPORTED_CALL` |
| `reject-call-function-argument` | `g(h)` where `g` takes a function. `g`: `UNSUPPORTED_TYPE` | `UNSUPPORTED_SYNTAX` |
| `reject-call-literal-argument`, `reject-call-conditional-argument` | `bump({ value: 1n })`; `bump(n > 0n ? a : b)` | `UNSUPPORTED_SYNTAX` |
| `reject-call-field-types` | `g` writes `value: bigint` of a `Cell`, `h` reads `value: number` of another type, `f` calls both | `UNSUPPORTED_TYPE` |
| `reject-call-reassigned` | `g = h;` in the file | `TYPE_ERROR`, for the run |
| `reject-clause-call` | `ensures` with `result === g(n)` | `INVALID_CONTRACT` |
| `reject-loop` (exists), `reject-loop-empty-clauses` | No entry; an entry with `"clauses": []` | `MISSING_INVARIANT` |
| `reject-invariant-no-loop`, `reject-invariant-twice` | An entry whose `endByte` is one too small; two entries for one loop | `INVALID_CONTRACT` |
| `reject-invariant-result`, `reject-invariant-old-local` | `result >= 0n`; `old(i) === 0n` with `i` a local | `INVALID_CONTRACT` |
| `reject-invariant-inner-name`, `reject-invariant-later-name` | A name declared in the body of the loop; one declared behind the loop | `INVALID_CONTRACT` |

The review records of the manifest say for each case which target has which reason.

**Cases that change.** `reject-call` becomes `UNSUPPORTED_CALL`: `negate` is not a target. `reject-loop` becomes `INPUT_ERROR` / `MISSING_INVARIANT`. The second target of `mixed-targets` too, and with it the run; a new case `mixed-unsupported`, whose loop has a `break`, keeps the old expectation. Their sources do not change.

**Functions from other projects.** The corpus had none before M4, and the spec asks for at least 5 small ones with licence and confirmed scope (line 343). A function that needs more than the subset stays as it is, as a refused case. No source is changed to make it fit, and none is rewritten and then called real code.

Nine cases have the files of eight projects, unchanged. `corpus/real-world.md` names each file with its commit or version, hash, licence and copyright. Seven of the cases are true claims about 8 functions of 6 projects: `real-material-math` (`signum`, `clampInt`), `real-es-toolkit-lerp`, `real-planck-clamp`, `real-fullcalendar-span`, `real-fullcalendar-geom`, `real-recharts-viewport` and `real-motion-repeat`. The search below found them.

The other two cases were chosen before the search and are refused. They have the exact files at these versions, at their own paths in the case folder. `tsconfig.json` is ours: `strict`, `target` `ES2022`, `module` `esnext`, `moduleResolution` `bundler`, and in `files` the file of the targets. The commands of the start commit read both on 2026-12-24 without an error of the compiler and gave these reasons (`m4-trials/real/`):

| Case and files | Target | Reason | What refuses it, also in M4 |
|---|---|---|---|
| `real-vscode-numbers`: `microsoft/vscode` 1.95.0, MIT, `src/vs/base/common/numbers.ts` (SHA-256 `57422baa...`), which imports nothing | `clamp` | `UNSUPPORTED_SYNTAX` | `Math.min(...)`, a method call |
| | `rot` | `UNSUPPORTED_TYPE` | `%` on `number` |
| | `isPointWithinTriangle` | `UNSUPPORTED_TYPE` | No written result type |
| `real-noble-modular`: `paulmillr/noble-curves` 1.6.0, MIT, `src/abstract/modular.ts` (`1e343044...`) and `src/abstract/utils.ts` (`8ee5b846...`), which it imports as `./utils.js` | `mod` | `UNSUPPORTED_SYNTAX` | `_0n`, a constant of the module |
| | `pow` | `UNSUPPORTED_SYNTAX` | `throw`, then `_0n` and `&` |
| | `pow2` | `UNSUPPORTED_SYNTAX` | `power--`, `*=`, `%=`. In M3 it was the `while`. |
| | `invert` | `UNSUPPORTED_SYNTAX` | `throw`, then the comma operator |

The rows of `real-vscode-numbers` hold until `Math`, inferred result types and `%` on `number` got their rules; from then on its three targets are accepted.

The run of each case is `UNSUPPORTED` / `UNSUPPORTED_SYNTAX`. The origin of a case in the manifest has project, version and path, and its category is `real-world`; the manifest check counts the targets of this category, at least 5. There are 15.

**The search.** These seven functions are all refused, so they say nothing about what is accepted. So a search looked for functions that the subset accepts without a change, and wrote contracts of its own for them. It ran on 2026-12-24 with the code of the start commit, so with M3, on files of projects under a licence that allows copies. It was planned to end after three accepted functions or 200 functions; it went on to 306:

| What | Number |
|---|---|
| Projects downloaded | 58 |
| Top-level functions that a scanner of the syntax listed | 19,621 |
| Of these, functions with only `number`, `bigint` and `boolean` parameters and no other written result type | 1,283 in 53 projects |
| Functions given to `verify` | 306 in 33 files of 19 projects |
| Judged; the others are in projects that do not compile | 156 |
| Accepted | 41 in 15 projects |
| `PROVED` | 36 |
| Taken into the corpus | 8, in the seven true cases |

`corpus/real-world.md` records the 306 functions that `verify` was given: project, version, licence, path, function, and `accepted` or the reason code and the construct. It does not list the 19,621. The files are not a random sample: each was chosen because it has a function that looked acceptable. So the share of accepted functions says nothing about TypeScript in general.

**No loop of these projects fits M4.** 110 of the 1,283 functions have a `for` or `while`. All but 11 use `i++` or an operator such as `+=`, and those 11 need other refused syntax. These figures come from the scanner and this document, not from `verify`. [viper-ts-updates-design.md](viper-ts-updates-design.md) has since added these forms.

`README.md` states the result in numbers, with the most frequent reasons for a refusal.

**Attribution.** The files keep their notices. `corpus/licenses/` has the full copyright and permission text of each project, `corpus/real-world.md` names the text for each file, and `README.md` gets a sentence beside that about Test262. `NOTICE` stays as it is, because the pinned JAR contains it; `package.json` does not publish `corpus/`.

**From Test262**, at the pinned commit: the folders of "Capability", with a case or a reason for each file. The files about `break`, closures in loops, `arguments`, `this` and generators get the reason that they need more than the subset. Eight cases came from these folders, all true: `t262-true-loop-false-condition`, `t262-true-for-per-iteration`, `t262-true-for-updates` and `t262-true-for-scope` for loops, and `t262-true-call-arguments`, `t262-true-call-record`, `t262-true-call-import` and `t262-true-call-results` for calls. `corpus/test262.json` lists the files.

**What was tried.** 13 true and 11 false functions of these tables ran in Node 24.24.0 (`node/corpus.ts`, `out-corpus-node.txt`). Each false one was broken as stated. The true ones, with their invariants evaluated at each test of the condition, and the two invariants that hold "in every run" then ran on the values that `witness.ts` makes from the literals of each case, with large ones up to 2^64 (`node/corpus-generator.ts`, `out-corpus-generator.txt`). No input broke one of them; the runs with 2^31 rounds and more were cut off after 200,000 rounds. An earlier form of `open-loop-not-inductive` with 100 in place of 101 was broken by `n = 99n` and is replaced. Hand-written Viper programs with the same loops, calls and invariants as `true-loop-while`, `-for`, `-nested`, `-field`, `-fresh`, `-number`, `-endless`, `-call-condition`, `true-call-alias` and `-skipped` were proved. Those of `false-loop-sum`, `-nan`, `-tenths`, `false-call-alias`, `-order` and `-same-name`, `open-loop-weak`, `-not-inductive` and `-clause-division` were rejected (T01, T04, T08, T09, T12, T18, T19, T22 to T24). For `-not-inductive` it was `invariant.not.preserved`, and for `-weak` `postcondition.violated` with the state in the table. The other cases have not run.

**Independent check.** As in M3: before unit 7 runs the cases, a person or agent who wrote neither them nor this table checks each one, runs each breaking input in Node, and checks each `INVARIANT_FALSE` by hand. The review records of the manifest name the result.

*   For `open-loop-weak` and `open-loop-not-inductive` the reviewer records a state as in the table and follows it by hand. For the second, the state satisfies the invariant and breaks it after one round. For the first it does not break the invariant, which every round keeps: it leaves the loop and breaks `ensures`.
*   For each claim that something holds in every run, the reviewer runs the values of `candidates` in `witness.ts`, not only small ones.
*   `reject-call`, `reject-loop`, `mixed-targets` and `mixed-unsupported` are checked too. The expected result of the first three changes, so their old review records no longer fit (`reviewHash`), and each gets a new one.

The subjects of the group "Control/contracts" (spec, line 336) are covered as follows:

| Subject | Cases |
|---|---|
| Start and preservation of an invariant fail | `open-loop-invariant-entry`, `open-loop-invariant-kept`, `open-loop-not-inductive` |
| Missing invariant | `reject-loop` |
| With and without loops | The cases of M1 to M3, and `true-loop-*` |
| No claim about termination | `true-loop-endless`, `true-call-endless` |
| Failure of a precondition at a call | `open-call-precondition`, `false-call-division` |
| A false contract of a callee | `open-call-false-callee` |
| `old` | `true-loop-field`, `true-call-alias` |
| Undefined clause, impossible precondition, empty `ensures`, conditional proof | The cases of M1, and `open-loop-clause-division` |

### Rule coverage

| Rule ID | True case | False case | Rejected neighbor | Reason |
|---|---|---|---|---|
| `while` | `true-loop-while` | `false-loop-off-by-one` | `do { i = i + 1n; } while (i < n); return i;` | `UNSUPPORTED_SYNTAX` |
| `for` | `true-loop-for` | `false-loop-sum` | `for (let i = 0n; ; i = i + 1n) { } return 0n;` | `UNSUPPORTED_SYNTAX` |
| `call` | `true-call-alias` | `false-call-alias` | A function that calls itself | `UNSUPPORTED_CALL` |
| `import-function` | `true-call-import` | `false-call-import`, `false-call-same-name` | `import * as m from "./m.js"; ... m.count(n)` | `UNSUPPORTED_SYNTAX` |

`qualification.json` links each rule to these tests too (spec, line 341, c and d). `references` gives them for the four rules in place of `statement-values.test.ts`:

| Rule ID | Differential, in `control-values.test.ts` | Adversarial, in `control-faults.test.ts` |
|---|---|---|
| `while` | Node's result is proved and a wrong one rejected, for `while` | The exit without `!` |
| `for` | The same for `for` | The update left out |
| `call` | The same for calls in one file | An effect check left out; a field read moved behind a call |
| `import-function` | The same for a callee in another file | A call bound to a function of the same name in another file |

## Order of work

All units go to one branch, which goes to `main` only after unit 7. Unit 1 comes first and alone. Units 2 to 6 then run in parallel, each in its own worktree from the result of unit 1. They change no file in common, and no signature under "Signatures". Unit 7 comes last. Test files that unit 1 changes only for new signatures are not repeated below.

| Unit | Content | Done when |
|---|---|---|
| 1. Types and formats | The files of unit 1, with `verify.ts`, the two test helpers and the `build` script, and the four rules in `traceability.json` when it exists. The open place at the start of this document is filled in. The two `m3` bundles are written at the start commit, before the first change. | `npm run build` and `npm run test:unit` pass, except the qualification of the new rules. With the gates closed, a loop and a call end with `UNSUPPORTED_SYNTAX`. `m1-programs.test.ts` passes. |
| 2. Reading loops and calls | `calls.ts`, `project.ts`, `subset.ts`, `contracts.ts`, `records.ts` and their tests | Build and unit tests pass, and `typescript-api.test.ts` |
| 3. Lowering and Viper output | `lower.ts`, `loops.ts`, `temporaries.ts`, `emit.ts`, `text.ts`, `obligations.ts` and their unit and backend tests. Until unit 2 is merged, the tests build `LoopCheck` and `CalleeSignature` by hand. | Build, unit tests and `npm run test:backend` pass |
| 4. Trace and replay | `trace.ts`, `evaluate.ts`, `replay.ts`, `container.ts`, `witness.ts`, the three `.mjs` files and their tests. The typed forms in the tests are built by hand. | Build and unit tests pass. `container.test.ts` passes with Podman and with Docker. |
| 5. Decision and receipt | `analysis.ts`, `decision.ts`, `receipt.ts`, `bundle.ts`, `reproduce.ts`, `toolchain.ts` and their tests | Build and unit tests pass |
| 6. Corpus | Manifest, cases, functions of other projects and the record of the search, licences, Test262 list, schema, harness and `corpus.test.ts`, and the new cases in `traceability.json` when it exists | The manifest check passes, `corpus/real-world.md` is complete, and the independent check is recorded, also for the four older cases. The cases run in unit 7. |
| 7. Together | Merges 2 to 6. The tests of unit 7, `references`, `traceability.json`, the version, the document changes and the freeze of the corpus, all of which the hash of the recorded runs covers except the documents. Then the recorded runs, the gates and the measurements. Then the report, its repetition and the reviews. A change that a review asks for outside `doc/` needs the recorded runs and the report again. | All tests pass, and every row of "The conditions of a v1 release" has its evidence. `git grep "not built yet" src` finds nothing. |

**M4 is finished when:**

*   All tests pass. The example is `PROVED`, and its false variant a `VIOLATION` whose witness has one object. No false or refused case returned `PROVED`, and no open one except as its `allowed` says.
*   The four rules are qualified, and the gates `control.loop` and `call.closed` are open.
*   Each `INVARIANT_FALSE` of the corpus comes from the trace, and the independent reviewer has confirmed it by hand.
*   The corpus has at least 5 functions of other projects with their licence, and the record of the search. The counts of all floors of the spec are printed by the manifest check.
*   **The corpus is frozen:** `corpus/frozen.json` has the hash of the manifest and of each case, and a test compares them. A later change of a case needs a new entry with a reason, which `node tests/unit/helpers/frozen.ts "<reason>"` adds; no entry is written over.
*   **The command line stands alone:** the package from `npm pack`, installed in an empty folder outside the repository, runs `check-env`, `verify` and `reproduce` on the example. Nothing is published.
*   **Soundness review:** a reviewer who wrote none of the code tries to get a false `PROVED`, and checks the lowering of loops and calls and the header of a callee against the ECMAScript text. The findings are in `doc/m4-review.md`.
*   **Traceability:** `traceability.test.ts` passes, and `node tests/report.ts --check` finds the report complete.
*   **Reproducibility:** `reproduce` gives `match` for the bundle of one true and one false case of each group, on a second checkout in another folder.
*   **Security review:** a reviewer who wrote none of the code checks the sandbox, the worker, the table of modules, the names of callees and the checks of the receipt against §9 of the spec. The findings and what was done are in `doc/m4-review.md`.
*   `m1-programs.test.ts` passes with the hashes of the start commit, and every sentence below is in the documents.
*   Every row of the next table has its evidence.

**State on 2026-12-25: met.** [m4-report.md](m4-report.md) has the evidence, and names the limits and the parts of six requirements that are not built. Pull request 17 is merged only when GitHub's run of its last commit passes.

### The conditions of a v1 release

They are the seven conditions of the spec (lines 356 to 364). M4 has to meet all of them. Only the tag and the publishing of the package and the runner wait for the author's word. `doc/m4-report.md` has one section for each row, with commands, commit, date and result.

| Condition | What shows it | Unit |
|---|---|---|
| 1. Environment: pins, real probes, no weaker or mocked verifier | `tests/unit/toolchain.test.ts` refuses each tool with another hash. `npm run test:backend` runs with the pinned tools, with `number-prelude.test.ts` and `rules.test.ts` as probes of the solver's own numbers. CI does both on a new computer. | 7 |
| 1. Compiler and runtime profile, offline instructions | `doc/support.md` names both. A person or agent who wrote neither follows `doc/toolchain.md` in an empty account folder and then runs `check-env`, `verify` and `reproduce` on the example on a computer without a network connection, with Podman and with Docker. | 7 |
| 2. Semantic fidelity | `qualification.test.ts`: each of the 46 rules has its section of ECMAScript, a true and a false case, a comparison with Node, a wrong translation that is caught and a refused neighbour, all recorded for the present content. The soundness review in `doc/m4-review.md` leaves no open finding that would allow a false proof. | 1 to 6 for their rules, 7 |
| 3. Proof validity | `npm run test:corpus`: every `true` case is `PROVED` with the real backend, and none has `allowed`, so a timeout fails. No `false`, `open` or `rejected` case is `PROVED`, except `open-number-commutative` and `open-short-time-limit`, whose `allowed` names it. Every `false` case is a `VIOLATION` with a witness that ran in the container. | 6 for the check of the manifest, 7 |
| 4. Domain, permissions and coverage | `validateReceipt` for every receipt of the corpus run: domain, assumptions, effects, callees and one obligation for each access, call and invariant. `features` names only qualified rules. Every refused or open case has its reason code in the manifest. The adversarial tests of `receipt.test.ts`, `decision.test.ts` and `snapshot.test.ts` cover lost obligations and changed inputs. | 5, 6, 7 |
| 5. Evidence | `corpus/frozen.json`. `semantics/traceability.json` with its test. `tests/report.ts` runs the corpus and writes `corpus/report.json`, with the fields under "Traceability". A second person or agent runs it in a clean checkout in another folder, without a network and without a model. All fields but the hashes of the receipts, which hold times, must be equal. The bundles of the first run stay on the author's computer, named by their hashes. | 7 |
| 6. Security | The tests of the parsers and of paths (`json`, `contracts`, `snapshot`, `bundle`), of the limits, of programs that the project brings along (`cli.test.ts`), of the sandbox and of forged replay output (`container.test.ts`, `reproduce.test.ts`). The security review below, with the limits that stay known. | 4 and 5 for the new parts, 7 |
| 7. Usability | Every command of `README.md` and `doc/support.md` is run as written against the package from `npm pack`, installed outside the repository. `doc/support.md` has one table of what is supported, and neither text claims all of TypeScript or termination. `cli.test.ts` tells the seven statuses apart from standard output and exit code. Plumb is not needed. | 7 |

### Traceability

Spec, line 378. Today `semantics/qualification.json` links the rules to cases, tests and files of Test262, and nothing links the requirements.

**`semantics/traceability.json`** has one entry for each requirement of the spec, `R-SRC-01` to `R-SEC-04`, 26 in all:

```json
{ "id": "R-SEM-06", "rules": ["if", "block", "while", "for"], "cases": ["reject-loop-break"],
  "tests": [{ "file": "tests/backend/control-values.test.ts", "test": "Node's result is proved and a wrong one rejected, for while" }] }
```

`rules` and `cases` can be empty, for example for a requirement about paths. `tests` has at least one. The cases that the manifest links to a rule belong to the requirements of the rule and are not repeated. `open` is a text, and is there only while a part of the requirement is not built.

**`tests/unit/traceability.test.ts`** reads the requirements from `doc/SPEC-DRAFT.md`, where each starts a line with its ID, and fails when:

*   a requirement has no entry, an entry has no requirement, or one ID stands twice;
*   a rule is not in `semantics/rules.json`, or a rule there is in no entry;
*   a case is not in `corpus/manifest.json`, or a case there is reached neither by its ID nor by one of its rules;
*   a test file does not exist, or no test in it has the text of the link as its whole name;
*   `open` is missing for a requirement in the table "These parts are not built as the spec says yet" of the M1 design.

Each of these has a test with a changed copy of the file. A name in the text of a file does not show that the test ran. So `tests/record.ts` also takes these links, as it takes those of the rules, and stops when one did not pass or was skipped.

**`corpus/report.json`** has at the top the commit, the SHA-256 of `toolchain.lock.json`, which pins every tool and the image, and the counts for each group, mark, status, reason and origin. For each case it has:

*   `id`, `origin`, `group`, `mark`, `rules`, and `requirements`, taken from `traceability.json`;
*   `expected` and `actual`: status and reason of the run and of each target;
*   `toolchainSha256`: the same hash as at the top. The report is not written when the receipt of a case names a tool with another hash;
*   `review`: the role and the hash of the review record in the manifest;
*   `artifacts`: the SHA-256 of each program and of `receipt.json`.

For each requirement it has its rules, its tests, how many of its cases ended as expected, and `open`. `node tests/report.ts --check` compares the stored report with its schema, the manifest, `traceability.json` and `toolchain.lock.json`, and fails when a case or a requirement is missing or has other links. Unit 7 runs it last.

**It can begin earlier.** The file, its schema and its test need nothing of M4: the 26 requirements, the 42 rules and the 227 cases exist at the start commit. That part can go to `main` on a branch of its own before unit 1. Unit 1 then adds the four rules, unit 6 its cases, and unit 7 the tests of M4. Without that branch, unit 7 writes all of it. Only the report waits for unit 7.

## Changes to other documents

The documents have these changes, except two that unit 7 makes: the sentence behind line 41 of the M1 design, because `doc/m4-report.md` does not exist before, and those of the M3 design. Line numbers are those of commit 52fd249; the quoted text decides.

### `doc/viper-ts-design.md`

*   Line 41 stays. Behind it comes: “M4 meets these conditions; `doc/m4-report.md` has the evidence. The tag and the publishing are a separate decision.”
*   Line 123: “`span` is `null` when `invariants` are not empty, when a referenced project” becomes “`span` is `null` when a referenced project”.
*   Line 125, the row about 5 real-world functions: “None.” becomes the numbers of `corpus/real-world.md`. The row about calls, loops and invariants (M4) is removed. Unit 7 changes the texts of `open` with “(M4)” in `semantics/traceability.json`.
*   Line 126, the row about machine-readable traceability, is removed: `semantics/traceability.json` has it. The change that adds that file removes the row.
*   Line 317, the exit of M4, stays.
*   Lines 210 and 211 get a sentence behind them: “The rules for loops and calls are in `doc/viper-ts-m4-design.md`.”
*   Line 279: the list of capabilities also names `control.loop` and `call.closed`.
*   Line 438: “calls, loops, default or rest parameters” becomes “default or rest parameters”, and a sentence is added: “The loops and calls that are accepted are in the M4 design.”
*   Line 443: “syntax (including `invariants` that are not empty), names” becomes “syntax, names and calls”, and “effects, contract clauses” becomes “effects, invariants, contract clauses”.
*   Line 461: “copies `harness.mjs` to `dist/evidence/`” becomes “copies the `.mjs` files of `src/evidence/` to `dist/evidence/`”.
*   Line 468: “M1 has no loops, so every jump goes forward.” becomes “Every jump goes forward, also out of a loop.”
*   Line 528: “Targets run one after another.” becomes “Targets run one after another, the functions that a target calls before it.”
*   Line 713: “and the compiled JavaScript contains no import” becomes “and the compiled JavaScript contains no import except those that the M4 design allows”.
*   Lines 787, 789 and 807, the harness: “The harness prints one JSON line for each input” gets “that ends, in the order in which they end”. Behind it comes “How long an input may run, and which other files the work folder holds, is in the M4 design.” `executionIdentity` names the SHA-256 of every file that the container gets, for the targets under "What ran".
*   Line 830: the list of errors gets “The errors of loops and calls are in the M4 design.”
*   Line 932: “Targets are independent: each has its own Viper program and Silicon run, and a rejected target does not stop the others.” becomes “Each target has its own Viper program and Silicon run. A rejected target stops only the targets that call it, directly or through others; see the M4 design.”
*   Line 939, the row `UNSUPPORTED_SYNTAX`: “the contract has `invariants`,” is removed.
*   The table of reason codes gets the eight codes of "Receipt", and `UNSUPPORTED_COMPILER_OPTIONS` the rule "Output file". `claim.profile` gets `m4` for a target with a loop or a call.
*   Lines 1228, 1229 and 1239: the new reasons, see "Cases that change".

### `doc/viper-ts-m3-design.md`

*   “**M4 must replace the last part** before a call can return or receive a record.” becomes “The M4 design shows why the last part stays right: a call returns no record, and a callee cannot keep one.”
*   “A program of `emit.ts` never contains a call.” becomes “A program of `emit.ts` contains only calls of proved functions, see the M4 design.”

The run limits, in the text that `fix/run-limits` brings:

*   In the table under "What a run writes and keeps", the row of the witnesses gets `trace.input` and `trace.first.state`, 768 KiB and 75 MiB. The row of `inputs.dependencyDigests` and the list of runs without a receipt get 185 MiB in place of 160 MiB.

### `README.md`

*   Line 8: “M0, M1, M2 and M3 are implemented” becomes “M0 to M4 are implemented”, and the sentence that loops and calls are not supported is replaced by “and on loops with written invariants and calls between verified functions”.
*   Line 126 stays open or is closed by the rule that the roadmap states for the other items. So does the item about the frozen corpus.
*   The numbers of `corpus/real-world.md`, and the sentence about the licences of these files beside the one about Test262.

### `doc/support.md`

*   The first lines name M4 and the six capabilities, and say that the texts about loops and calls hold when `control.loop` and `call.closed` are open.
*   “`invariants` must be empty.” becomes “`invariants` has one entry for each loop, see “Loops”.”
*   Line 232 and after: the files that replay accepts, and the time of an input: “An input that needs more than about 24 seconds has no result.”
*   Line 249: “No call of the function is checked” becomes “No call from outside the listed functions is checked”.
*   Line 268, the row “Loops, recursion, calls”, becomes the row “Recursion, `break`, `continue`, `return` in a loop, calls to functions that are not listed”, with “Use a variable in the condition; list the function with its contract”.
*   The table of statuses gets the new reasons. The table of limits gets the rows of "Limits of one target". “Known problems” gets the items of "Known limits".

After the section “Records” come the new sections “Loops” and “Calls”, with one example of both: the source, the contract with the position of the loop, what a name in an invariant means, what the caller knows, and what is refused. After the table of statuses comes “Reasons for loops and calls”. The text is in `doc/support.md` only.

## Risks

| Risk | What is done |
|---|---|
| The code after a loop, or the body, is not checked, and everything is proved | T02, T04 and T17 reject false claims there. `control-faults.test.ts` inverts the exit and leaves out the update. `neededOf` counts the accesses and calls in loops. `textProblem` reads the exit and the assignments in the finished text. |
| The wrong function is taken for a callee | Two ways to the name must agree (D15). `false-call-same-name` and a fault in `control-faults.test.ts` have two functions of one name. Every file on the way passes the rules of D27, and nothing in the callee's file may replace it. |
| A caller rests on a callee that is not proved | The order of the run, `decide`, and `validateReceipt` each check it. |
| The header in the caller differs from what was proved | One writer for both, `emit.test.ts`, and `contractSha256`. |
| A callee writes a field that the caller may not | One check for each effect and call (D12), counted by `neededOf`. |
| A proof of a function that never ends is read as more than it is | `loops-may-not-end` in every receipt of the closure, and in `doc/support.md`. |
| An invariant of the user hides a fault | It is proved at the start and for each round. It is never assumed before. |
| Replay across files runs code that was not checked | Every file must pass the check, and a path that is not in the table is refused. |
| The trace and the proof share a fault in the lowering | The trace is compared with Node on every input that both finish. |
| A new process beside the harness is not in the evidence | `executionIdentity.files` has the hash of every file that the container gets, made from the folder. |
| Old receipts become invalid | Texts change only for targets with a loop or a call. Four stored bundles are tested. |

**Not established:** the whole way from TypeScript to a receipt; the worker and the hooks inside the real container; the positions of every clause form in an invariant; whether a function with a loop of another project fits the subset without a change: none that the search looked at does.

## What would stop M4

Work stops and returns to the author when one of these is observed:

*   A true contract is rejected or a false one is proved by the pinned tools, and the cause is not a fault in the test.
*   Silicon counts a method without a body as checked, or reports an error of a loop or a call at a place that depends on more than the text of the line.
*   Node and the trace disagree for a function of the subset, and the cause is not a fault in the trace.
*   The compiler and Viper-TS find different functions for one name in a project that the M1 design accepts.
*   The program or the obligations of a function without loops and calls differ from those of the start commit.
*   A case of the corpus with at most three records is not proved within 600 s.

*Drafted with Light Factory*
