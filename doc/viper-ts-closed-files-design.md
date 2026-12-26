# Literal constants of files with other statements

A constant is read only from closed files ([M5 rest design](viper-ts-m5-rest-design.md), "Module constants"). This design names the other statements that a closed file can have inside §2.1 of the spec, without a change of the spec. No code yet.

§2.1: "module initialization and other code that can affect the target are inside its semantic boundary. A module with unqualified effects or nonliteral initialization on which the target depends is not a closed target."

## The list

A closed file has only the statements of the M5 list and of the table "Added". Every other statement is refused.

## Ground

§2.1 refuses "unqualified effects or nonliteral initialization". An array literal and an object literal are literals, also by their names in ECMAScript, and the target reads none of them: the constant that it reads keeps rule 3, so R-SRC-04 is untouched. The statements of the table were chosen by three points, which are the reason for the table and no rule of their own: no effect (nothing is called, no binding read, no object that exists already reached), no nonliteral initialization, and the file cannot fail to load.

This reverses a recorded sentence of the M5 rest design, so it needs a recorded decision. **Decision:** asked of the coordinator; no build before it.

## Added

| Statement | Why it passes |
|---|---|
| `let` and `var`, not `using` or `await using`, whose every declarator has an identifier and no initializer or literal data | Nothing runs. Such a variable cannot be read as a constant, and nothing that the file runs at load can change the constant |
| `const`, `let` or `var`, not `using` or `await using` (their compiled code runs a helper), with **literal data**: a literal of rule 3 of the M5 rest design; a template without `${…}`; an array literal of literal data, without `...` and without holes; an object literal whose properties are `name: literal data`, with a name that is an identifier, string or number literal and is not `__proto__`, compared after the escapes are decoded; at most 32 levels deep, parentheses, `as`, `satisfies` and `!` counted too; each literal passes the checks of rule 3 (length, escapes) | The value is written out. No binding is read, no accessor or prototype is made, nothing is called |
| The same inside parentheses, `as T`, `satisfies T` or `!` | The compiler erases them: the JavaScript is the literal. A constant that a body reads still needs rule 3 as it stands |
| `export default` of literal data | Binds the value and nothing else |
| An empty statement, and `"use strict"` in the prologue of the file and no other directive | No evaluation with an effect |

The constant that is read stays as before: a `const` whose initializer is a literal of rule 3. A name that holds an object or an array is refused as now (`<name> holds an object, whose fields can change`).

## Still not closed

Examples, not a list:

| Statement | Why |
|---|---|
| A call, `new`, `Object.freeze`, `Symbol()` | an effect |
| `1 + 2`, `-x`, another constant, `Math.PI`, `NaN`, `Infinity`, a template with `${…}`, shorthand `{ a }`, `...`, a computed name | nonliteral initialization, and a read of a binding |
| A regular expression literal | it is not shown that the file loads: a pattern that the compiler accepts and Node refuses would stop it |
| `__proto__`, `get`, `set`, a method in an object literal | a prototype or an accessor (§2.1); a method is a function in an object, which no rule of this design names |
| A class, an `enum`, a namespace with code | §2.1 names them |
| An expression statement, an assignment, `if`, a loop, a block, `throw`, `try` | an effect, or a file that cannot load |
| An import of a package, of a file that is not a source file of the project, or with attributes (also JSON) | What loads is not the project's source |

## Change of recorded text

The M5 rest design lists as not closed "`let`, `var`" and "a `const` with any other expression (also … an object)". Both are stricter than §2.1: a declaration with literal data is neither an unqualified effect nor nonliteral initialization. The M5 sentence changes with the build, to the two tables above.

## Gate

These statements are accepted while `module.constant` is open and a new capability `module.data` is open, so that the qualification of `module.constant` does not change its meaning later. It is closed until qualified. It has the rule `closed-data`, which a claim lists when a file counts as closed only because of one of these statements, as for function values ([functions design](viper-ts-functions-design.md), "Gate and rules"). While it is closed, the closed files and replay eligibility do not change.

A file can need this and `function.value`. It is judged with every open gate, and the claim then lists each of the two without which it would not be closed. The same list of statements serves constants, callees that are function values, the check of import cycles and replay.

## Replay

A statement of the first table loads in the source and in the compiled JavaScript without running code of the project, so replay may load such a file while the gate is open.

## What it gains

Not measured. The count of 25 December 2026 (M5 rest design, "What real code needs") found for 53 functions that a closed-module condition refused first: a `const` with an expression (30), an import of a package or of an unresolved file (16), a call or `new` (3), a function held by a `const` (2), a class and an object (1 each). Only the object, and the part of the 30 that are object or array literals, are reached by this design. Count the 30 by their initializers before the build; with few of them literal data, build it after work that reaches more functions.

## Tests

*   Each row of "Added" in the declaring file, in a file between, and in a loaded file: the constant is read.
*   Each row of "Still not closed" refuses, among them `{ __proto__: null }`, `{ "\u005f_proto__": null }`, `{ \u005f_proto__: null }`, `"use server"`, `using`, 20,000 nested brackets, `[...x]`, `{ a }`, a getter, a regular expression.
*   Node loads each accepted form (a value test), also in an import cycle.
*   A claim lists `closed-data` exactly when a file needed it; the gate closed gives the present messages.
