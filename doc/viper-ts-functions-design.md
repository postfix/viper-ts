# Functions that a `const` holds, and default exports

R-SRC-04 (spec): "Each accepted target is a uniquely identified existing function declaration or qualified function expression." Until now only declarations are accepted. This design says which function expressions qualify, and how a default export of a function declaration is a target and a callee. It changes the [M4 design](viper-ts-m4-design.md) "Which function a name means", the closed files of the [M5 rest design](viper-ts-m5-rest-design.md) "Module constants", and "Replay eligibility" of the [design](viper-ts-design.md). No Viper program changes: the body is read and lowered as that of a declaration.

Below, a **function value** is a function that a `const` holds, as defined in "Accepted".

## Accepted

A function value is one declarator of a `const` statement at the top level of a file, with or without `export`, or named by an export list, where:

*   the name is an identifier and the declarator has no written type and no `!`;
*   the initializer, in any parentheses, is an arrow function or a function expression;
*   the function is not `async` and not a generator, and has no type parameters;
*   the statement is not `declare`, `using` or `await using`.

A **default export** here is a function declaration with a body, a name and `export default`.

A function value that is not of this form is found by its name and then refused: `async`, a generator or type parameters end with `UNSUPPORTED_SYNTAX`, as for a declaration. A declarator of a `using` statement, and one whose name is a pattern, is no function value: `TARGET_NOT_FOUND`.

Everything else about the function is judged as for a declaration: parameters, result type (also the inferred one, under its gate), body, `this`, `arguments`, names. An arrow function with an expression as its body is the function with `return` of that expression; it cannot miss a return.

| Refused | Why | Reason code and message |
|---|---|---|
| `let`, `var` with a function | The binding can change | `TARGET_NOT_FOUND`; as a callee `UNSUPPORTED_CALL`, `it is not a function declaration` |
| A written type on the `const` | The type of a caller's view can differ from the parameters that are proved. Write the types on the parameters and the result | `UNSUPPORTED_SYNTAX`, `write the types on the parameters and the result, not on the constant` |
| `export default` of an arrow function, a function expression, a name or another expression; a default export without a name | No declaration with a name | `TARGET_NOT_FOUND` |
| `this`, `arguments`, the own name of a function expression | As in a declaration: no parameter or local | the existing messages |
| A function in an object, a class, or inside a function | Not at the top level | `TARGET_NOT_FOUND` |

## Identity

A target is `file` and `symbol` as now. `symbol` is the name of the constant, or of the default-exported declaration, never `default`, and never the own name of a function expression. The file has exactly one top-level declaration of that name that is a function declaration or a function value, and no class or namespace of that name; otherwise `TARGET_NOT_FOUND`. The span of a function value in the receipt and in messages is the declarator, from the name to the end of the initializer. Invariants name loops by their bytes, as now.

Each check of a function value uses the name of the constant and, for its `export`, the statement: the replacement check ([M4 design](viper-ts-m4-design.md) rule 6), the callee rules and the receipt. The check of the body skips findings inside the function itself. A clause cannot use the own name of a function expression: a parameter of the same name wins, as in JavaScript; a constant or a function of the file with that name does not.

A default export is exported as `default` and as nothing else, so another export under the function's own name is seen by the replacement check in either order.

## Calls

Rule 3 of "Which function a name means" accepts, besides a function declaration with a body, the declarator of a function value. Rule 4 also follows a default import: `import n from "./f.js"`, `import n, { m } from …`, `import { default as n } from …` and `export { default as a } from …` lead to the one default export of that file, which is a default export as above or `export { a as default }`. Refused: `import type n`, `import defer`, and `export default x;`, which hands on a value and not a declaration. A default import of a constant stays refused (M5 rest design). Rules 5 to 8 are unchanged. Rule 6 is run for a function value too: an assignment to a `const` throws and replaces nothing, so the rule refuses more than it must.

A call of a function value inside its own body is recursion, and is refused as now.

## When the value exists

A function declaration exists before any code runs. A function value exists only after the statement that declares it has run; a call before that throws `ReferenceError`. A target that is a function value needs no rule for this: its claim is about the body of the function, which does not read its own binding, so it does not depend on that initialization.

A **callee** that is a function value is read by its caller, as a module constant is. So its caller, and each caller of that caller, needs checks 2 and 4 of "Accepted and refused" of the M5 rest design, also when no constant is read anywhere: closed files, and no file in an import cycle that runs code. Both rest on the assumption `module-resolution`. The claim of each of these callers has it, with the sentence that packages and files outside the project are not searched for a call before the file of the constant or of the called function has run. A callee that is a default export brings the same text, which is only more careful. A file that is not closed refuses the call: `UNSUPPORTED_CALL`, `<name> cannot be called: it comes through <file>, which runs other code`. A cycle refuses the target as for a constant: `UNSUPPORTED_SYNTAX` with the cycle message.

### Closed files

A closed file may also have `const` statements whose every declarator is a function value or a constant with a literal. The function value has the accepted form and no written type, and it is the initializer itself, in any parentheses: nothing wraps or computes it.

Decision (coordinator, 2026-12-26, from the rule that the spec is followed): yes. Ground: R-SRC-04 admits a qualified function expression as a target and in its call closure, and lets it read qualified constants. A `const` is how such a function gets a name. If its own statement kept the file from being closed, function values could not call each other or read a constant of their file. So a function value is no "nonliteral initialization" of §2.1. This holds for constants and for callees alike.

## Replay

*   A statement of function values loads nothing, like a function declaration; so it may stand in a file that is replayed, in the source and in the compiled JavaScript.
*   The export name of a function value follows the rules of a declaration: its own name when the statement has `export`, the name of an export list, or else the added export `export { name };`. The line stands behind the module, so the constant has its value.
*   The export name of a default export is `default`.
*   A file that is replayed may import a default, alone or with named imports, never with `* as ns`: the harness loads the same files.
*   While the gate is closed, replay eligibility is unchanged: no function value and no default import.

## Gate and rules

The capability `function.value` is closed until it is qualified. It has two rules:

*   `function-value`, used by a target that is a function value or a default export, by each of its callers, and by a target whose files count as closed, or whose import cycle runs no code, only because of a function value;
*   `default-import`, used by a call through a default import.

A receipt that lists one has profile `m5`. While the gate is closed, a target that needs a rule is refused with the gate's message, as for other gates, and the closed files of constants and replay eligibility do not change.

## Tests

`tests/unit/function-values.test.ts`: each accepted form as a target and as a callee; each refused form of the table; a reassigned name through `as any`; a callee across files; a file that runs code, and a cycle, for a callee; `this` and `arguments`; the gate closed. `replay.test.ts`: a false claim about a function value that is exported, one that is not, and a default export. Backend: corpus cases `true-function-value`, `false-function-value`, `true-function-value-call`, `true-default-export`, `false-default-export`, `true-default-import`, and the refused `reject-call-default-expression`, run with the real prover before the gate opens.
