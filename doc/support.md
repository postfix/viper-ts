# What Viper-TS supports

Viper-TS verifies TypeScript functions against contracts you write. A proof covers every input in the declared domain that meets the preconditions and runtime assumptions. The supported subset includes scalar values, records, dense arrays of scalars or records, loops with invariants, and calls between verified functions.

To install it, see [README.md](../README.md) and [toolchain.md](toolchain.md). It runs on Linux x64 only.

There are twenty-two capabilities: `scalar.bool`, `scalar.bigint`, `scalar.number`, `scalar.string`, `scalar.tagged`, `heap.record`, `control.loop`, `call.closed`, `function.inferred-result`, `scalar.math`, `module.constant`, `function.value`, `scalar.number-bits`, `scalar.number-shift`, `scalar.bigint-bits`, `scalar.number-remainder`, `scalar.bigint-power`, `scalar.builtins`, `heap.array`, `heap.array.tagged`, `heap.array.record` and `contract.quantifier`. A capability opens when each of its rules is qualified. [The qualification record](../semantics/qualification.json) gives the evidence for each gate.

## Example

`src/abs.ts`:

```ts
export function abs(x: bigint): bigint {
  return x < 0n ? -x : x;
}
```

`contracts.json`, next to `tsconfig.json`:

```json
{
  "schemaVersion": 1,
  "targets": [
    {
      "file": "src/abs.ts",
      "symbol": "abs",
      "requires": [],
      "ensures": ["result >= 0n", "result === x || result === -x"],
      "effects": [],
      "invariants": []
    }
  ]
}
```

`tsconfig.json`:

```json
{"compilerOptions":{"strict":true,"target":"es2022","module":"es2022"},"include":["src"]}
```

The project needs its own `tsconfig.json`, as above, and TypeScript 7.1.2. In the project folder, install it:

```sh
npm install --prefix . --save-dev --save-exact typescript@7.1.2
```

Keep `--prefix .`: without it, npm installs into a parent folder that has a `package.json` when this folder has none.

`viper-ts` below is the installed package, or `node "$VIPER_TS/dist/cli.js"` from a checkout: see [README.md](../README.md). Then run this in the project folder:

```sh
viper-ts verify --project ./tsconfig.json --contracts ./contracts.json --out ./verification/run
```

It prints one JSON object with `"status":"PROVED"`, exits with code 0 and writes a folder of evidence, called the bundle. If the function is `return x;`, the result is `VIOLATION`, and the receipt (`receipt.json` in the bundle) holds an input that breaks the contract: `x = -1`.

### Commands

| Command | What it does |
|---|---|
| `check-env` | Says whether the tools are installed and match the pinned versions, and whether Viper-TS can stop the programs that it starts. |
| `verify --project <tsconfig.json> --contracts <file> --out <folder>` | Checks the targets. Optional: `--witnesses <file>`, `--timeout-ms <n>`. `--out` must not exist yet. |
| `analyze --project <tsconfig.json> --contracts <file>` | Says for each target whether `verify` would start its proof, and starts none. It writes no folder. See "Analyze without a proof". |
| `reproduce --bundle <folder>` | Proves a saved bundle again and compares. Optional: `--timeout-ms <n>`. It prints `match` (exit 0), or `mismatch` or `undecided` (neither confirmed nor refuted) with exit code 3. When the bundle cannot be read or its own files contradict each other, it also prints `status` `TOOL_ERROR` with `reasonCode` `CORRUPT_EVIDENCE`. A bundle of a run that ended before any proof, such as one of a refused project, has nothing to repeat: `reproduce` prints `mismatch` and a `message` with the reason code of that run. A bundle that another build of Viper-TS or other tools made is not repeated: `reproduce` prints `undecided`, the difference `toolchain` and a `message` that says which of the two it is. When a tool fails, it prints `status` and `reasonCode` without `result` and exits with 3. An unsupported platform or an old receipt version gives `UNSUPPORTED` and exit code 2. |
| `report --bundle <folder> --out <file>` | Writes a redacted report of a bundle: the statuses, the obligations and the toolchain, without the source, the contract, the inputs, the programs and the logs. It is not independently reproducible and says so, and `reproduce` answers `UNSUPPORTED` / `REDACTED_REPORT` for it. It keeps the request ID and the file and symbol names of the targets. `<file>` must not exist yet and must not be inside the bundle, and only you can read it. It is written whole or not at all, so its file system must allow hard links. It prints `status` `WRITTEN`. It needs the host configuration, and uses only the TypeScript package of the pinned tools. It refuses a `<file>` that exists with `OUTPUT_EXISTS` and one inside the bundle with `PATH_NOT_ALLOWED` (exit 2), a bundle that it cannot read with `CORRUPT_EVIDENCE` (exit 3), and a bundle of version 1 with `UNSUPPORTED_RECEIPT_VERSION` (exit 2). |

`verify` prints one JSON object. A target that has diagnostics, such as a rejected one, has `diagnostics`: each entry has a `message` and, when it has a place, a `span` with the file and the position. A target without any has no `diagnostics` key. Diagnostics of the whole run, such as type errors, are in `diagnostics` beside `targets`.

`check-env` answers `ready: true` and exits with 0 when proofs can run. `confinement.compiler` says what a run would do with the TypeScript compiler: `confined`, `unconfined` (by your consent) or `unavailable`, which gives `ready: false`. With `unavailable`, `verify` and `reproduce` end with `TOOL_ERROR` / `CONFINEMENT_FAILED` before the compiler starts: see [toolchain.md](toolchain.md#compiler-confinement) for `confinePath` and `allowUnconfinedCompiler`. Without `confinePath` the `viper-confine` of the package is used; the `source` of the tool `confine` says which one it was. The other fields of `confinement`, such as `mode`, are about the replay container. When the tools are in order, `check-env` also starts the compiler as a run does: if that fails, it answers `ready: false` and says why in `compilerFailure`. It also starts Java with the runner JAR, and Z3, once each, without a proof and with 10 minutes for each; when one does not start or ends with an error, `ready` is `false` and `toolFailure` gives the cause. **`ready` does not cover replay**, without which no `VIOLATION` can be shown: look at `replay`, and when it is `unavailable`, at `replayReason`:

| `replayReason` | Meaning | What to do |
|---|---|---|
| `not_configured` | The host configuration names no container program. | Add `containerPath` and `containerEngine`: see [toolchain.md](toolchain.md#host-configuration). |
| `program_missing` | The program at `containerPath` cannot be started. | Correct the path, or install Podman or Docker. |
| `wrong_engine` | The program did not answer as the engine that `containerEngine` names. | Set `containerEngine` to the engine that the program is, or name the right program. |
| `engine_timeout` | The program did not answer in time, as on a very busy computer: it was asked for its version or for the image, or ran the test run in a container. | Run the command again when the computer is less busy. If it stays, run the program by hand, with `--version` and `run --rm` with the image. `reproduce` then repeats as without an engine, also when only the replay itself does not start in time, and its `message` says so; a target that was recorded as failed by the container program counts as failed again. |
| `engine_not_supported` | Reserved. This version does not print it. | |
| `image_missing` | The engine has no copy of the replay image. | Pull it: see [toolchain.md](toolchain.md#replay-image). |
| `test_run_failed` | The test run in a container failed. | Run the container program by hand, for example `podman run --rm` with the image, and repair what it reports. A comma in the path of `TMPDIR` also gives this. |
| `not_confined` | The test run saw from inside that the container does not confine it. `replayDetail` names what it did not expect, when that was the cause. | Remove that setting, for example `env` or `volumes` in `containers.conf`. See "When a failing input can be shown". |

Put `verify` or `reproduce` before its options. Give each option once. Write a value that starts with `-` as `--option=value`. Only `check-env` accepts `--json`. A wrong command line gives `INVALID_ARGUMENTS` and exit code 2.

### Analyze without a proof

```sh
viper-ts analyze --project ./tsconfig.json --contracts ./contracts.json
```

It does what `verify` does before the first proof of a target: the check of the tools and the project, of the function and its contract, and the translation. It prints `status`, `reasonCode`, `diagnostics` and `targets`, each with `file`, `symbol`, `support`, `reasonCode` and, when there are any, `diagnostics` with positions. `status` is the worst `support` of the targets:

| `support` | Meaning | Exit code of the run |
|---|---|---|
| `SUPPORTED` | `verify` would start the proof. | 0 |
| `MISSING_INVARIANT` | Nothing else is refused, but a loop of the function, or of a function that it calls, has no invariant. What needs the invariant is not checked yet, so more can be refused after you add it. | 2 |
| `UNSUPPORTED` | The function, or one that it calls, is outside the supported subset. | 2 |
| `INPUT_ERROR` | The contract, the project or the name of the target is wrong. | 2 |
| `TOOL_ERROR` | A tool failed. | 3 |

A caller that a function it calls keeps from a proof has that `reasonCode` (`INVALID_CALLEE`, `UNSUPPORTED_CALL` or `CALLEE_FAILED`), the worst `support` of those callees, and their names in `blockedBy`. `SUPPORTED` says nothing about whether the proof succeeds.

### Checking someone else's result

Only the account that ran `verify` can read the bundle: its folders have mode 0700 and its files 0600. To let another account check it, give that account a copy that it can read. A bundle that cannot be read gives `CORRUPT_EVIDENCE`, as a damaged one does.

`verify` writes receipt schema version 4. Each `targets/<n>/obligations.json` file carries the receipt's schema version. `reproduce` and `report` read versions 2, 3 and 4. When `reproduce` repeats a proof, it writes and compares a temporary bundle in the recorded receipt version. `report` writes a redacted report with its own schema version 1 and omits `claim.result`. When concrete replay saves a `replay.json` file, the file uses its own schema version 2.

For a version 1 receipt, `reproduce` and `report` answer `UNSUPPORTED` / `UNSUPPORTED_RECEIPT_VERSION` with exit code 2. Repeat it with the version that made it.

`reproduce` proves the source that is inside the bundle, not yours. To know that the result is about your file, compare `sourceSha256` in the receipt (under the target) with the output of `sha256sum` for your file.

`confinement` in a receipt from someone else is the sender's statement. A repeat confines the compiler by the rules of your computer and cannot show how the sender's ran: an edit of `unconfined` to `confined` is not found. A bundle recorded as `confined` and repeated `unconfined`, or with another `mechanism`, gives a `confinement` difference and the result `undecided`.

`match` does not confirm message texts, logs, the solver's counterexamples, or inputs in `replay.json` that only one of the two runs has. It holds for the saved files only. It does not show that the sender's project, or yours, has no other file that the compiler would take first, or that a path which the bundle shows as an ordinary file or folder is not a link there.

A start in `invocations.json` must have its counterpart in the bundle: the program that a proof was given and its log, and a replay for each start of the compiler and the container. Some things cannot be compared, and the answer then names them in `message`, which begins `Not compared:`: the container starts when your computer has another container engine than the sender's, or the repeat has none or one that did not answer in time (their arguments are still checked against those of Podman and Docker), the input of a container whose `replay.json` is absent or cut, the compiler start of a replay that did not finish in either run and that only one of the two runs has, and the start of a precondition program when the repeat started no proof. Never compared are the time limits of the starts, the temporary names, the values of the container's environment, and, in a `resource_limit` or `replay` difference, the compiler and container starts of that target. A variable that the sender added to the container's environment is not found.

The bundle sets the proof time, up to an hour for each solver run. To stop sooner, press Ctrl+C or give `--timeout-ms`.

Only standard output and the exit code give the result.

Every bundle records the folder where the project was on the computer that ran `verify` (`absoluteBase` in `links.json`), so that a project that depends on its place, for example through absolute paths in `tsconfig.json`, repeats elsewhere. That path can hold your user name: keep this in mind before you pass a bundle on. The receipt has no `absoluteBase`, but it can hold the same folder names, in `projectPath`, `externalRoots` and the paths of the saved files, when the compiler found something above the project or read an approved folder elsewhere. So a receipt that you pass on alone can also disclose the path and your user name.

`undecided` does not confirm the result. Treat it as unproven. It can come from this computer, for example when a proof runs out of time or a tool differs. Viper-TS is such a tool: the receipt records a digest of its code, so a bundle of another build is a `toolchain` difference, also when the version number is the same, and also from a source checkout to a built package. Repeat it with the build that made it. The sender can also cause `undecided`, for example with a very short time limit or a changed tool hash in the receipt. When the output names `resource_limit`, try again with a longer `--timeout-ms`.

A bundle with a `TOOL_ERROR` proves nothing about that target. It gives `match` only when the tool fails in the same way again. Any other result does not mean that the bundle is false.

## What is supported

A **target** is a function declaration at the top level of a `.ts` or `.mts` file, with or without `export`. It can contain:

- `number`, `boolean` and `bigint` parameters and results. The result type must be written (see also "Result types that are not written").
- `const` and `let` with a start value. A `let` can be assigned again, as a statement of its own.
- Blocks, `if` and `else`, and `return` with a value, also early. Every path must return.
- `!`, `&&`, `||`, the conditional operator, parentheses, unary `-`.
- `+ - * /` and `< <= > >= === !==` on two `number` or two `bigint` values, `%` on two `bigint` values, and `=== !==` on two `boolean` values.
- `number`, `bigint` and `boolean` literals.
- Records: record parameters and variables, field reads and writes, object literals, and `===`, `!==` and `?:` on records. See "Records".
- `while` and `for` loops with an invariant. See "Loops".
- Calls of other targets of the same contract file. See "Calls".

Apart from the functions that it calls, it can use only its own parameters and local variables, each after its declaration.

A caller must get the body that is proved under the name of the target. So a target is `UNSUPPORTED_SYNTAX` when its file assigns the function's name (also inside another function, or through a cast such as `(g as any) = h`, unless a variable, parameter or other declaration around the assignment that stays in the JavaScript has the name), calls `eval` directly, has an export (also `export * from`) that gives another value the function's name, or exports `then` (also the target itself, which an awaiting importer calls) or `"module.exports"`, and when the compiled file has no `import` and no `export`, unless its `package.json` says `"type": "module"` or it is a `.mts` file. Every `export *` is followed from the file of the target to the files behind it, and the target is also refused when one leads to a module that the compiler has no file for, to a module that only a `declare module` of the project describes, to a declaration file of the project (also through a package path, such as with `paths` or a package's own name; only another package's own type files count), or to CommonJS, which includes a package whose `package.json` has no `"type": "module"`, unless its types are `.d.mts`. For an `export *` from a package, Viper-TS trusts the package's type files: an export that they leave out is not seen. Known limit: where `paths` leads to a `.ts` file of the project while Node loads another package, the target is accepted, because Viper-TS proves the file that the compiler finds.

A type alias of `number`, `bigint` or `boolean` works, also an imported one and an alias of an alias.

### Project settings

- `strict: true`, and no option that `strict` includes turned off. No `noCheck`.
- `target` ES2020 or later.
- `module` `es2020`, `es2022`, `esnext` or `preserve`. `node16`, `node18`, `node20` and `nodenext` work only for `.mts` files, or `.ts` files under a `package.json` with `"type": "module"`.
- No type errors in the project.
- The compiler must need nothing that Viper-TS does not read. If it asks for a file, a folder listing or a package outside the project folder, also through `paths`, `extends` or a link, the whole run ends with `INPUT_ERROR` and names the paths (`Not read: ...`, at most 100 and then how many more there are), even if the project compiles. The reason code is `INVALID_PROJECT`, or `TYPE_ERROR` when the project does not compile without the path. The reason: the compiler is told that the path is missing, and it could silently take another file with other types. `node_modules` folders and `package.json` files in parent folders are read. To let Viper-TS read a folder outside the project, name it in `externalRoots` of your host configuration, `viper-ts/config.json`, for example `"externalRoots": ["/home/me/repo/shared"]`. An entry that is not a folder, or is `/`, gives `INVALID_HOST_CONFIG`, also in `check-env`. Only that file can approve a folder, Viper-TS only reads it, and the receipt and the bundle record the folders that were asked about. A target must still be inside the project. An ordinary npm or pnpm project has no such path. A link in a folder that the compiler lists also refuses the run when it leads to a folder outside the project, or to a source or configuration file outside it. A link such as `README.md -> ../README.md` does no harm. An `include` with the source folders, for example `["src"]`, avoids listing the others.
- No `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` in a file that holds a target, also not as words in a comment. The comments are what is left of the file when its string, template, regular expression and JSX texts, as the compiler parsed them, are taken out.
- No two source files, also of referenced projects, that are compiled to the JavaScript file of a target. Node could run either, so the target ends with `UNSUPPORTED_COMPILER_OPTIONS`.
- If you set `outDir`, set `rootDir` too. Without it TypeScript 7.1.2 can report `TS5011`, and the result is `INVALID_PROJECT`.

### Contracts

All six fields of a target are required. `effects` lists the fields that the function may use, see "Records". `invariants` has one entry for each loop, see "Loops", and is empty for a function without a loop. `file` is relative to the folder of `tsconfig.json`, with `/` and no `.` or `..` parts.

Each clause is one boolean TypeScript expression, without `;`, and with no comment before or after the expression. It can use the same operators as a target, the parameters, and in `ensures` also `result` and `old(expression)`. No parameter can be named `result` or `old`.

With an empty `ensures`, only safety is checked, for example that no `bigint` is divided by zero.

A clause must have a value for every input. Guard a `bigint` division: write `result !== 0n && 10n / result > 0n`, not `10n / result > 0n`.

The path of the contract file and of the witness file must not lead through a link. Give the real path.

### Witness file

Optional. Its inputs are tried first to show that `requires` can be met. In replay they run after Silicon's counterexamples and the input that this search found, so the reported failing input can be another one than yours:

```json
{"schemaVersion":1,"targets":[{"file":"src/abs.ts","symbol":"abs","inputs":[[{"type":"bigint","value":"-7"}]]}]}
```

A number is written as the 16 lowercase hexadecimal digits of its 64 bits, for example `{"type":"number","value":"3ff0000000000000"}` for 1. See "Numbers".

### Numbers

A `number` is the exact 64-bit value that JavaScript uses. A contract holds for every value of the type, also NaN, Infinity and `-0`, unless `requires` excludes it.

For named constants and predicates, see “Built-ins of `Number` and `Object`”. These expressions also work.

| Meaning | Write |
|---|---|
| `x` is NaN | `x !== x` |
| `x` is not NaN | `x === x` |
| `x` is finite | `x - x === 0` |
| Infinity, `-Infinity` | `1 / 0`, `-1 / 0` |
| `x` is `-0` | `x === 0 && 1 / x < 0` |
| NaN as a value | `0 / 0` |

- **A comparison with NaN is false, also `===`.** `result !== 0 / 0` is always true and checks nothing. Write `result === result`. `!(x > y)` is not the same as `x <= y`.
- **Results are rounded.** `0.1 + 0.2 === 0.3` is false. `x + 1 > x` is false for `9007199254740992`.
- **Two types in one operator are refused**, such as `x + 1n`. A number is not a condition: write `x !== 0 && x === x`, which, as JavaScript does, is false for `0`, `-0` and NaN.
- **TypeScript refuses some comparisons.** After `const a = 5`, `a === 6` is the type error TS2367. Write `const a: number = 5`.
- **Literals.** A decimal literal with more than 20 significant digits is refused when JavaScript engines may read it differently. Under `target` ES2020 or without a `target`, a literal with `_` that is too large for a number, such as `1_0e400`, is refused.
- **A number literal at the start of a file** can crash the compiler, for example `const MAX = 1e18;` in the first line. Such a target is refused. A type alias that is imported from such a file is refused too. Put a comment in front of the number.

#### Slow contracts

Proofs about numbers take longer than about `bigint`. Contracts that relate results of several operations on variables often run out of time. These worked in the default time: maximum, limits (clamp), absolute value, the average of two numbers with fixed bounds, and branches with fixed bounds. These did not: `x + y === y + x`, `x <= y` implies `x + z <= y + z`, percentages with a maximum discount, interpolation, and long chains of additions or multiplications, such as 200 in one expression.

- Give each number fixed bounds in `requires`, for example `x >= 0 && x <= 1000000`.
- One slow clause hides the results of the others. Check it alone, with a contract file of its own. One contract file cannot name a function twice.
- Raise `--timeout-ms`.

A false contract can still give `VIOLATION` when its proof runs out of time, if one of the inputs that are tried breaks it. Put inputs that you suspect into the witness file. This prints the digits of a number:

```sh
node -e 'const b = Buffer.alloc(8); b.writeDoubleBE(0.1); console.log(b.toString("hex"))'
```

A receipt shows an input and a returned value in the same form. This prints the number for the digits, here `7`:

```sh
node -e 'console.log(Buffer.from("401c000000000000", "hex").readDoubleBE())'
```

NaN is always `7ff8000000000000`.

### Records

A record is an object with fixed fields that hold `number`, `bigint` or `boolean`:

```ts
interface Cell { value: bigint }
export function update(a: Cell, b: Cell): bigint {
  a.value = a.value + 1n;
  return b.value;
}
```

List every field of a parameter that the function reads or writes. `write` includes reading:

```json
"effects": [
  { "root": "a", "field": "value", "mode": "write" },
  { "root": "b", "field": "value", "mode": "read" }
],
"ensures": ["a === b ? result === old(b.value) + 1n : result === old(b.value)"]
```

- **Two parameters can be the same object.** `result === old(b.value)` alone is false, because a caller may pass one object twice. If callers never do that, write `a !== b` in `requires`.
- **Types do not make two parameters different.** Fields that the function does not use are not looked at. With `interface Metres { unit: "m"; value: bigint }` and `interface Feet { unit: "ft"; value: bigint }`, TypeScript refuses `f(o, o)`, but the result can still be a `VIOLATION` with one object. Write `a !== b` in `requires` here too.
- **`a.value` in `ensures` is the value at the end**, and `old(a.value)` the value at the start. A clause can read only fields that `effects` lists.
- **Writing a field that is listed as `read` is a violation**, also when the value stays the same or is restored.
- **New objects** need no effect: `const c = { value: 1n };`. They can be used only inside the function.
- **`readonly` does not mean that a field stays the same.** Another parameter can refer to the same object.
- **Field types.** Other fields, such as a string, may be in the type if the function does not use them. Optional fields, classes, `extends` and `Readonly<T>` are refused.
- **Fields that can be null or undefined.** A field of type `T | null`, `T | undefined` or `T | null | undefined`, where `T` is `bigint`, `boolean`, `number`, `string` or a union of string literals, is read, written, compared with `===` and `!==`, and used as `T` where the program can prove that it holds a value. Such a field needs `scalar.tagged`, and for a string also `scalar.string`. One field name has one such type in all record types of a function. Such a field costs more proof time: a loop that writes 8 of them on two records took 39 s, against 6 s with `bigint` fields.

**What is assumed about each record.** It is an ordinary object, each used field is its own plain property with the declared type, written fields are writable, and nothing else changes it during the call. Nothing is assumed about the other fields of its type. TypeScript does not check this. It accepts, for example, `Object.freeze({ value: 1n })`, an object or class with a getter, a `Proxy`, `Object.create(other)`, and data from `JSON.parse`. A proof says nothing about calls with these, and a check of the object's fields does not make them safe.

For a function with records, one entry of `inputs` in the witness file is not a list. It has `arguments` and `objects`, and names each object once. This whole witness file gives `update` of `src/update.ts` one input, in which both parameters are one object:

```json
{
  "schemaVersion": 1,
  "targets": [
    {
      "file": "src/update.ts",
      "symbol": "update",
      "inputs": [
        {
          "arguments": [{ "type": "record", "ref": "o0" }, { "type": "record", "ref": "o0" }],
          "objects": [{ "id": "o0", "fields": { "value": { "type": "bigint", "value": "1" } } }]
        }
      ]
    }
  ]
}
```

### Arrays

Viper-TS models ordinary dense arrays of `bigint`, `boolean`, `number` or `string`, including supported nullable and literal-union element types. An element type can combine one supported base type with `null` or `undefined`, or restrict strings to a literal union. Two array parameters with distinct overlapping element domains are refused because they may alias. Each index has its own data element and the length stays fixed. Use `T[]`, `readonly T[]`, the compiler library's `Array<T>` or `ReadonlyArray<T>`, or a tuple with one or more required, unnamed members of the same supported type. The verifier supports dense literals, `a.length`, indexed reads and writes, and passing arrays to verified functions. Array equality compares object identity. Two parameters can refer to the same array, so a write through one can change what a read through the other sees.

Declare element access through a parameter in `effects`. Use `{"root":"a","elements":true,"mode":"read"}` for reads, including reads in contracts, or `"mode":"write"` if the function can also write elements. A length read alone needs no element effect. For an access `a[i]`, the verifier must be able to establish that the index is a whole number from 0 up to, but excluding, `a.length`. For example, use `a.length > 0` before reading `a[0]`.

### Arrays of records

A dense array can hold ordinary records. Two elements may hold the same record, and a record parameter can alias an element. Record-array views that may share storage must agree on the modeled element fields and their types.

Use `{"root":"a","elements":true,"field":"value","mode":"read"}` to read the `value` field of the records that `a` holds at entry. Use `"mode":"write"` to update those fields. Replacing a slot requires a separate write effect on the array elements. A caller's array can store only records that were available at entry. An array created by the target can hold a newly allocated record.

### Bounded quantifiers in contracts

Write `forall(i, start, end, condition)` to require the condition at every index in the range, or `exists(i, start, end, condition)` to require it at some index. The range includes `start` and excludes `end`. An empty range makes `forall` true and `exists` false. Bounds must denote whole index values. Write bounds with a whole-number literal or module constant, an array length, or a `number` variable, optionally adjusted by a whole-number literal or module constant. An inner bound can also use the outer index, as in `i + 1`.

The binder must be a fresh name and must index an array directly, as in `a[i]`. You can also compare it with another index. A quantified access such as `a[i + 1]` is outside the supported form. A clause can access at most four arrays through bound names. Put a quantifier at the top level of a clause, on either side of `&&` or `||`, or in a branch of a conditional expression. You can nest two quantifiers of the same kind when the inner one is the whole outer condition. For example, `forall(i, 0, a.length, forall(j, i + 1, a.length, a[i] <= a[j]))` checks that every earlier element is at most every later element.

The [fill fixture](../corpus/cases/true-fill) proves that the loop assigns `v` to every element. Its invariant covers the prefix already written. Copy the source and contract as shown so the invariant's byte span matches.

```ts
export function f(a: bigint[], v: bigint): bigint {
  let i = 0;
  while (i < a.length) {
    a[i] = v;
    i++;
  }
  return 0n;
}
```

```json
{
  "schemaVersion": 2,
  "targets": [
    {
      "file": "src.ts",
      "symbol": "f",
      "requires": [],
      "ensures": [
        "forall(k, 0, a.length, a[k] === v)"
      ],
      "effects": [
        {
          "root": "a",
          "elements": true,
          "mode": "write"
        }
      ],
      "invariants": [
        {
          "loop": {
            "startByte": 67,
            "endByte": 116
          },
          "clauses": [
            "i >= 0",
            "i <= a.length",
            "forall(k, 0, i, a[k] === v)"
          ]
        }
      ]
    }
  ]
}
```

### Loops

A `while` or `for` loop needs an invariant: clauses that are true each time before the condition is tested. `src/count.ts`:

```ts
export function count(n: bigint): bigint {
  let i = 0n;
  while (i < n) { i = i + 1n; }
  return i;
}

export function twice(n: bigint): bigint {
  return count(n) + count(n);
}
```

`contracts.json`:

```json
{
  "schemaVersion": 1,
  "targets": [
    {
      "file": "src/count.ts",
      "symbol": "count",
      "requires": ["n >= 0n"],
      "ensures": ["result === n"],
      "effects": [],
      "invariants": [
        { "loop": { "startByte": 59, "endByte": 88 }, "clauses": ["i <= n"] }
      ]
    },
    {
      "file": "src/count.ts",
      "symbol": "twice",
      "requires": ["n >= 0n"],
      "ensures": ["result === n + n"],
      "effects": [],
      "invariants": []
    }
  ]
}
```

`loop` is the place of the loop in the file, in bytes: from its keyword to behind its last character. You need not count. Leave `invariants` empty first: `verify` then answers `MISSING_INVARIANT`, and the `message` in the `diagnostics` of that target has the `loop` to copy. After the loop, Viper-TS knows only the invariant and that the condition is false: `i <= n` and not `i < n`, so `i === n`.

- **A `for` loop** needs a condition. Its first part is a `let` or `const` declaration, one assignment with `=`, or nothing. Its last part is one assignment with `=`, one update such as `i++` or `i += 2n`, or nothing.
- **Which names an invariant can use:** the parameters, the variables declared before the loop, and the variables of the `for` itself. Not `result`, and no variable that is declared inside or after the loop. For a field of a parameter that the function never assigns, `effects` must list the field.
- **A name in an invariant is its present value**, also for a parameter that the function changes. In `ensures`, a parameter is the value that the caller passed. For `function f(n: bigint)` with `n = n - 1n;` in its loop, `n >= 0n` in the invariant is about the changed `n`, and in `ensures` about the first one.
- **`old(a.value)`** is the value when the function starts, and can name only parameters. For the value when the loop starts, write `const start = a.value;` before the loop.
- **`INVARIANT_FALSE`** shows an input and a round in which the clause is false. The rounds count from 0 each time the loop starts.
- **`OBLIGATION_REJECTED`** for an invariant means that no tried input makes it false. It may say too little: each round is proved from any state that the invariant allows, not only from those that really occur.
- **A counter that steps by more than 1 over an array**: a loop such as `for (let i = 0; i < a.length; i += 2)` needs a bound on the length, as an array of 4294967295 elements is legal and the counter would pass that number. Add the `requires` clause `a.length <= 4294967294`; for a step of `k`, `a.length <= 4294967296 - k`, written as one number.
- **A counter used as an index in a loop with another bound**: Viper-TS keeps track of a counter that reaches an index only while its loop is bounded by `a.length` or by a whole literal. A loop bounded by another `number`, such as `i < n`, can be `NOT_PROVED`.
- **A counter that steps both ways, or starts at a length minus a number,** and counts upward in a loop needs the invariant `i >= 0`: without it, a value below 0 is possible.
- **`PROVED` does not say that the loop ends.** The receipt lists the loops under `loops-may-not-end`. A function that never ends meets every contract.
- **Refused:** `break`, `continue` and `return` inside a loop, labels, `do`, `for...of`, `for...in`, a `for` without a condition, `var` and the comma operator. In place of `break`, use a variable in the condition: `while (i < n && !found)`.

### `++`, `--` and compound assignments

`x++`, `++x`, `x--`, `--x`, `x += e`, `x -= e`, `x *= e`, `x /= e`, `x %= e`, `x &&= e`, `x ||= e` and, where their operators are supported, `x &= e`, `x |= e`, `x ^= e`, `x <<= e`, `x >>= e` and `x >>>= e` mean the same as the long form with `=`, such as `x = x + e`. The target is a `let` variable, a parameter or a field `a.f`.

- **Where:** as a statement of its own, or as the last part of a `for`. As a value, such as `return x++` or `y = (x += 1n)`, it is refused.
- **Types:** those of the operator. `%=` on `number` needs `scalar.number-remainder`, `&&=` and `||=` for `boolean`, and the bitwise and shift forms are those of the two sections on bit operators below.
- **Order:** the old value of the target is read before `e` is evaluated. In `a.f += g(a)`, the field is read before the call.
- **Effects:** an update of `a.f` needs the `write` effect on it, also `a.f ||= e` when JavaScript would not write.
- **Division:** `/=` and `%=` on `bigint` need a right side that is not zero, as `/` and `%` do.
- **Refused:** `**=` on `number`, `??=`, an update in the first part of a `for`, and an update in brackets.

[viper-ts-updates-design.md](viper-ts-updates-design.md) has the rules in full.

### Calls

A function can call another one of the project when both are in the same `contracts.json`. The other one is proved first, wherever it stands in the file. In the example above, `twice` is proved with the contract of `count`.

- **Only the contract counts.** If `ensures` of the called function does not say it, the caller does not know it. Without `result === n` for `count`, `twice` would be `NOT_PROVED`.
- **Its `requires` must hold at each call.** `CALL_PRECONDITION_FALSE` shows an input where it does not.
- **Its effects are effects of the caller.** List in the caller each field that a called function reads or writes through a parameter of the caller.
- **If the called function is not proved, the caller is not either.** The reason of the caller says why: see "Reasons for loops and calls".
- **Arguments** have exactly the types and the number of the parameters. A record argument is a variable: write `const c = { value: 1n }; g(c);`, not `g({ value: 1n })`. A result is never a record.
- **The called function** is a function declaration in the same file, or in another `.ts` or `.mts` file that a named import brings in: `import { count } from "./count.js"`. The path starts with `./` or `../` and names the file, not a folder. Named re-exports (`export { count as tally } from "./count.js"`) are followed.
- **The files between** the caller and the function must be read by Node as by the compiler. The call is refused with `UNSUPPORTED_CALL` when, for example, such a file is reached through a link, hides a type error with `@ts-ignore`, is CommonJS, or shares its JavaScript file with another source, or when another file with the name of the JavaScript file has other content. The message names the file.
- **A module that is written or escapes:** a target that takes something from another file (a called function, a constant, also through re-exports), or calls a function value of its own file, is refused with `UNSUPPORTED_CALL` when a file of the search writes what that module is, or lets it go where it can be written. A module is what `require()`, `import()`, `import x =`, a namespace import, a default import (also `default` by name, and a default that another file re-exports) of a module that has no `export default` of its own or is not surely an ES module: every importer of a CommonJS file that asks for its default can get the whole of `module.exports`, and a member under which a file exports a whole module (`export * as x from`) give. Reading a member by a literal name is no escape. A conversion of a module object is a use of it: a template, `+`, `-`, `~`, `++`, `--`, a computed name of a property, every binary operator that converts (also `<`, `==` with another value than `null` or `undefined`, and `in` on the left), `+=` and its kind, and `await`, which calls `then`. Only `typeof`, `void`, `!`, `delete`, a statement of its own, a condition, `switch`, `case`, `===`, `!==`, `== null` (not `== undefined`, a name that a function can declare), `in` and `instanceof` on the right run no code with it; on the left of `instanceof` it is given to the right side, so that is a use. A write, `delete` or `++` of a member or of a member of a member is a write. Passing the module to a function, storing it in a member or an array, returning it, spreading it, exporting it, reading it by a key that is not a literal and handing on what was read, `require` or `createRequire` used in another way, and `require.cache` count. The compiler's own helpers, with their exact text, do not, where a call surely reaches them: they stand at the start of the file and their names stand nowhere else in it but as what is called. The accesses that are known to be harmless are listed, and others refuse: a member of a module is harmless only when its name is one that the modules in question export themselves (Node gives a CommonJS module to an ES module also under other names, as `module.exports`); a named import or re-export of another name refuses; of `module`, only `id`, `filename`, `path`, `paths`, `loaded`, `require`, `hot` and, in a file that is not a module in question, `exports` may be read, and it cannot be handed on; `arguments` outside a function and `process.mainModule` refuse; `this` at the top of a module in question refuses; a module object can be what a call or a tagged template is made on only where the name is, in the modules in question, a function declaration or a constant arrow or function expression with no `this`, `super`, `arguments` or `eval` in it. This refuses true programs too, for example a member of a module that the module takes from `export *` or a re-export. Every file of the search is held to lists (`src/frontend/allowed.ts`): a global name of Node is used freely unless it is `process`, the global object, `eval`, `Function` or `WebAssembly`; `process` only by the listed members; the global object only by a name that leads nowhere; a name that nothing declares refuses; a module of Node only when it is listed, and only by a specifier that is a string; `.constructor` only where it is compared, named or a static member of the own class; a `__proto__` that is read; a read by a name that only the run knows is not refused but listed (below); the error constructors, which are only made, called, extended, compared and used by `captureStackTrace`; `process.on` and `once` only as a statement of their own; in a script that is not strict, the `this` of a plain function; of `Object` and `Function`, whose prototypes every object or every function shares, a write onto the prototype refuses, and so does everything that hands the prototype on: it is only read by member names, compared, given to `Object.create` and as the second argument of `setPrototypeOf`, and `Object` and `Function` themselves are not stored or passed, and no member of them is written. The design types that the compiler writes with `emitDecoratorMetadata` (`__metadata("design:type", Function)`) hand them to code that the text does not name (the helper, a function in its place, or what `Reflect.metadata` calls), so each such place is listed: `outside-handed-builtins`, "X is handed to other code here, which could run any code, and is assumed not to: path:line", in `claim.handedBuiltins`, with the mark `BUILTIN_HANDED_ASSUMED`. The same holds for the prototype of every other name that no file of the project gives a value to, such as `Array.prototype`: it is not written. The namespace object of an ES module cannot be written: where the compiler writes ES modules for every module in question and each is an ES module by Node's own rule (the nearest `package.json` says `module`, or the file is `.mts` or `.mjs`), a namespace from `import *`, `import()` or `import =` that only gets away, or whose own member is written, refuses nothing. A module that the text does not name by a string literal, or by a `#` or `paths` specifier, counts as any module. A specifier that leads to the compiled file of the module counts as the module. The message names the file and line. Such targets list `claim.searchedFiles`.
- **Refused with `UNSUPPORTED_CALL`:** recursion, also through other functions; functions that are not in `contracts.json`; functions of packages and of files outside the project folder; `export *`; a path that only `paths` or `rootDirs` resolves; `declare function`; overloads; a module constant that holds a function.
- **Refused with `UNSUPPORTED_SYNTAX`:** methods (`a.m()`), `import * as m` with `m.g()`, a function in a local variable or a parameter, or as an argument, `g?.()`, `new`, and tagged templates.
- **A clause cannot call a function.** Only `old(...)` is allowed: `INVALID_CONTRACT`.

A call behind a `return` counts too. When a file imports functions of another file, the receipt has the assumption `module-resolution`: at run time each import leads to the JavaScript that the compiler writes for the file that it found. A receipt has the same assumption for every target that uses a module constant, also one of the same file, and for its callers: a replaced file or a loader that called the function before the constant's file had run would get a `ReferenceError`, never a wrong value. For those targets the assumption also says that packages and files outside the project are not searched for such a call.

## What each status means

Each target gets its own status and reason code.

| Status | Meaning | What it does not mean |
|---|---|---|
| `PROVED` | Every input that meets `requires` and gives a normal return meets `ensures`, no `bigint` is divided by zero, and the function uses only the fields in `effects`. | Not that the function ends. See "What is assumed". |
| `VIOLATION` | The function was run with an input that meets `requires`, and it broke a clause, divided a `bigint` by zero or used a field that `effects` does not allow. | Not that this is the only such input. |
| `NOT_PROVED` | The proof failed, and no run showed a failing input. `CONTRACT_NOT_WELL_DEFINED`: a clause has no value for some input. | Not that the function is wrong. The solver can fail to prove a true contract. |
| `INCONCLUSIVE` | Time or memory ran out, the solver gave up, or no input that meets `requires` is known. | Nothing about the function. |
| `UNSUPPORTED` | The code, types, options, compiler version or computer (not Linux x64) are outside what Viper-TS handles. | Not that the code is wrong. |
| `INPUT_ERROR` | Something that you gave is wrong: project, contract, witness file, a type error. `VACUOUS_CONTRACT`: no input can meet `requires`. | |
| `TOOL_ERROR` | A tool is missing, has another hash, or failed. | Nothing about the function. |

Only `PROVED` is a proof. The messages that explain a result are in `diagnostics`, in the printed object or in the receipt under the target.

`SOLVER_UNKNOWN` means that the solver stopped looking: it has no method for the arithmetic, for example a claim about cubes of `bigint` variables, or it used up its resources. It does this for true claims and for false ones, and a longer `--timeout-ms` does not help. On such arithmetic it also often does not give up, and runs into `TIMEOUT`. A solver that gives up does not always say so: one that gives up with the reason `(incomplete quantifiers)` cannot be told from one that found the claim false, because plainly false claims get that reason too. Such a case is `NOT_PROVED`, like a false claim.

A plainly false claim can also be `SOLVER_UNKNOWN`: for `return x;` on `(x, y, z)`, with a `requires` about the cubes, the claim `result !== 987654321n` gets the reason of the arithmetic. With a container, replay runs the function on the inputs that the solver suggests and the answer is `VIOLATION`; without one it is `INCONCLUSIVE`.

**Reads by a run-time name.** Such a read can hand out `Function` or a module object, whatever the types say, so in the searched files each place is listed: `outside-computed-reads`, "a property read by a run-time name does not hand out code that changes the proved function", as `claim.computedReads` and as one assumption for each place, every one, and the target has the mark `COMPUTED_READS_ASSUMED`. A place is: `x[key]`, a pattern with a computed name, any use of `Reflect`, `getOwnPropertyDescriptor`, `getOwnPropertyDescriptors`, `getPrototypeOf`, `__lookupGetter__`, `__lookupSetter__`, unless the result is only compared or computed with. Only a key that is a number by how it is made is no name: a literal, arithmetic, `+` of two such, a counter. No type, guard or way of making the object counts. Where `Reflect`, a method of it or one of those lookups is taken as a value (stored, passed, bound, taken apart), no line says where it is then used. That is an assumption of its own, `outside-taken-builtins`, "X is taken as a value here: every use of it, also in other files, is assumed not to hand out code that changes the proved function: path:line", in `claim.takenBuiltins`, and the target has the mark `BUILTIN_TAKEN_ASSUMED`, whose `entries` say the same (16 of them, then the receipt). A proof is wrong if the code at a listed place does change the proved function.

**Loaders.** A loader that is taken as a value is listed too, as a built-in taken as a value (`claim.takenBuiltins`, assumption `outside-taken-builtins`, mark `BUILTIN_TAKEN_ASSUMED`): `require`, the module object (`module`, `require.main`, `process.mainModule`, their `parent` and `children`), `createRequire` and the `arguments` of a file outside every function. The timers `setTimeout`, `setInterval` and `setImmediate` too, because a browser runs a text that they are given: a call is judged where it stands (a text is refused), a timer that is taken as a value is listed. A call of a timer is free of an entry only when its first argument is written as a function or an arrow function, or names a function declaration of the same file that is never written; a declared type is not asked. A load of `node:timers` is listed too. Calls of them are read; a test, a comparison, `require.resolve`, and reading `module.exports`, `id`, `filename`, `path`, `paths` or `loaded` use them where they stand, as does naming the result of `createRequire(…)`. Every other use (held, passed, returned, put in an object, `bind`, `call`, taken apart) lists the place.

**Packages.** Packages in node_modules are not searched; what they do, and what they hand to the program, such as a function that loads or runs code, is assumed to leave the built-ins and this module alone (`search.not-searched`). It is a general assumption, as those of the runtime are, and no caveat. Where it is assumed, `verify` prints one line beside the proof (`targets[].assumed`) unless every load of every file of the program is read and leads to a searched file or to a module of Node. Read are: the specifier of an `import` and of an `export … from`, `import x = require("…")`, `import("…")` and `require("…")`, each with a text written there, and the `require` called by its bare name. Every part of a file is looked at, also a decorator on a member with `declare`; only types are left out. A relative specifier is read only where it consists of letters, digits, `_`, `-`, `.`, `/` and `@` and has no empty segment: to Node the specifier of an `import` is a URL, so `%xx` is decoded and `?` and `#` cut it. It leads to a searched file only where each file that Node could take for it (the exact name, `.js`, `.json`, `.node`, and the `index` of a folder, beside the source and beside the compiled file) is absent, or searched or written by a build of the program and neither a link nor behind one in the project (a source that no build holds, such as an excluded one, has no output), and a folder has no `package.json`. A module of Node is one by its exact name, with or without `node:`, and nothing after it (`events/` and `events/sub.js` are packages); a path into node_modules is a package. A specifier of a package with any other character is not read, and neither is one that goes through a mapping: `#imports`, the `"exports"` of the project's own package, `paths` of a tsconfig, and every package name in a project with `customConditions`. A loader that the program registers itself is loaded by `node:module`, which is not read either. One that is given to Node outside the program is not seen. The claim names the packages (`claim.packages`) and the line says their number. Anything else (a `require` that is wrapped, held or passed, a member `require`, `createRequire`, `process.getBuiltinModule`, `node:module`, `node:process`, a computed specifier, JSX that the compiler turns into an import) sets `claim.packagesUnread`, and the line says "at least" and "at least one that is loaded in a way that is not read".

**Known loss.** A text `'constructor'` that is stored as data is refused.

### When PROVED says less

A `PROVED` target can have `caveats` in the receipt, in the output of `verify` and in the redacted report. The status and the exit code stay. **A reader that wants a plain proof takes `PROVED` without `caveats`.**

| `code` | Meaning |
|---|---|
| `MAY_NOT_END` | A loop of the function, or of a function that it calls (`callee`), is not shown to end. A call may never return, and the contract says nothing of such a call. |
| `PROVES_FALSE` | `ensures: ["false"]` is proved too, here or in a called function: the proof says nothing. It is tried only when there is a loop. |
| `PROVES_FALSE_UNCHECKED` | That proof gave no answer. |
| `CLAUSE_ALWAYS_TRUE` | The clause (`clauseId`) holds for every result and every change that `effects` allows, so it says nothing of the function, as `result === result` on a `bigint`. `a.value === old(a.value)` of a function that may write `a.value` is not such a clause. |
| `CLAUSE_UNCHECKED` | Neither shown: no values make the clause false, and Silicon did not prove that it holds for all. |
| `BUILTIN_HANDED_ASSUMED` | Code in the searched files hands to other code what could run any code, `Function` or `Object` as a design type, at `places` places (assumption `outside-handed-builtins`). |
| `BUILTIN_TAKEN_ASSUMED` | Code of the searched files takes a built-in that reads by a name, or a loader, as a value, at `places` places (assumption `outside-taken-builtins`). |
| `COMPUTED_READS_ASSUMED` | Code of the searched files reads a property by a name that only the run knows, at `places` places (assumption `outside-computed-reads`). |

A `PROVED` target with `ensures` also has `clauseAnswers`, one for each clause in their order, so that a reader sees that the question was asked:

| `answer` | Meaning |
|---|---|
| `meaningful` | `witness` has an input that meets `requires` (`input`), a result (`result`) and, where a write is needed, the objects after the call (`final`) for which the clause is false. Viper-TS computes this itself; a proof that Silicon refused never counts. |
| `empty` | The clause holds for every result (`CLAUSE_ALWAYS_TRUE`). |
| `unknown` | Neither (`CLAUSE_UNCHECKED`). |

The witness is searched among small values, so a clause that only a rare value makes false is `unknown`.

A loop is shown to end, and gets no `MAY_NOT_END`, only in this form:

- The condition is `i < B` or `i <= B`, or an `&&` chain with that at its left end.
- The only write to `i` in the loop is one step of 1 up: the update of a `for`, or a statement directly in the body of a `while`. Down likewise, with `>`, `>=` and a step of 1 down.
- A `bigint`: `B` is a literal, or a variable that nothing assigns while the loop runs (a parameter that nothing assigns, or a variable with one assignment outside the loop).
- A `number`: `B`, and the value of `i` when the loop is entered, are integer literals within 2^53 - 1, or the `.length` of such an array or string, also with a literal of at most 1000 added or subtracted. A `number` variable never counts, since it can be `Infinity`. The value on entry is that of the last assignment before the loop, and counts only when no other loop stands between them.

Every other loop is marked, also one that does end.

Each has a `span`: of the loop, of the call, of the function or of the clause. `callee` is the index in `claim.callees`; a caller has `MAY_NOT_END` and both `PROVES_FALSE` codes from there, not the clause codes. A probe without an answer is always a mark. No mark does not mean that the contract says all that you mean.

After a proof, Viper-TS starts Silicon once more, with `targets/<n>/probe.vpr`, when a clause has no witness or the function has loops: one method for each such clause, which calls a function that is known by its effects alone, and one with `false`. A method that Silicon proves is a mark. A probe program over 4 MiB, or one that brings those of a run over 32 MiB, is not made, and each of its marks is then `_UNCHECKED`. `invocations.json` names the start `probe`. `reproduce` runs the probes again; a bundle of an earlier build without them does not match a repeat that finds a mark.

### Reasons for loops and calls

| Status | Reason code | Meaning |
|---|---|---|
| `INPUT_ERROR` | `MISSING_INVARIANT` | A loop has no entry in `invariants`, or one without a clause. The message in the target's `diagnostics` has the position to copy. |
| `NOT_PROVED` | `INVARIANT_FALSE` | For an input that was tried, a clause of an invariant is false. `trace` in the receipt has the input, the round and the variables. The code can still be right. |
| `NOT_PROVED` | `CALL_PRECONDITION_FALSE` | For an input that was tried, the function calls another one with arguments that break its `requires`. |
| `UNSUPPORTED` | `UNSUPPORTED_CALL` | The call is refused, or the called function is `UNSUPPORTED`. |
| `INPUT_ERROR` | `INVALID_CALLEE` | The called function is an `INPUT_ERROR`, for example because it has no invariant. |
| `NOT_PROVED` | `CALLEE_NOT_PROVED` | The called function is a `VIOLATION` or `NOT_PROVED`. |
| `INCONCLUSIVE` | `CALLEE_INCONCLUSIVE` | The called function is `INCONCLUSIVE`. |
| `TOOL_ERROR` | `CALLEE_FAILED` | The called function is a `TOOL_ERROR`. |

In the last five rows, except for a call that is refused itself, repair the called function first. No proof of the caller was started.

Exit codes: 0 all proved; 1 a `VIOLATION` or `NOT_PROVED`; 2 an `UNSUPPORTED`, `INCONCLUSIVE` or `INPUT_ERROR`; 3 a `TOOL_ERROR`. With mixed targets, 3 wins over 2, and 2 over 1. After Ctrl+C the exit code is 130, and the command prints and writes nothing. A Ctrl+C in the very last moment of `verify` can still leave a complete bundle in `--out`. On a very large function, Ctrl+C can take some seconds to act. Closing the terminal stops a run too, also under `nohup`.

### When a failing input can be shown

To report `VIOLATION`, Viper-TS compiles the function and runs it in a container (Podman or Docker). This is called replay. It runs only if:

- a container program and the pinned image are set up;
- the path of the temporary folder (`TMPDIR`) has no comma; with one, `check-env` reports `test_run_failed`;
- a target that its file does not export is run too: the module then gets the line `export { name };` behind the compiled JavaScript, and the receipt names it in `replay.executionIdentity.addedExport`. For such a target, the file exports no other value under that name (a type is fine), and no loaded file imports or re-exports the name from the target's file, which Node would refuse to load;
- its file holds only functions, type declarations, `import type`, named imports and `export { ... }`, also with `from`, and `const` statements with literal initializers, in the source and in the compiled JavaScript, and no `import(...)` or `import.meta`;
- each import that is left in the compiled file has a relative path that names a file of the project, under the path that the source has, and that file meets the same rules, at most 100 files in all. A path that `rewriteRelativeImportExtensions` changes, a file of a package and a file behind a link do not fit;
- each file is at most 1,048,576 UTF-16 units long.

The inputs run one after another, first 0.25 seconds for each, then again with 1 second, 4 seconds and the rest of the 30 seconds for those that did not end. An input that needs more than about 24 seconds has no result. With about 100 inputs that never end, those behind them have no turn.

A run of the function is never reported as a violation when it throws an error other than a division by zero, or returns a value of more than 128 KiB, also when it used a field that `effects` does not allow. When no other input shows the access, the result is `NOT_PROVED` or `INCONCLUSIVE`.

Without a container program or image, or for a file that does not fit this list, a false contract gives `NOT_PROVED` without an example. A container program that is set up and cannot start or confine a container gives `TOOL_ERROR` / `CONFINEMENT_FAILED` (exit 3) for each target that needs a replay. `check-env` reports what confinement it observed. A container counts as confined only when the test run sees from inside no capability, no way to new privileges, a system call filter, no environment variable beyond those of the image and the engine and with their values, no mount beyond those that the engine needs, and nothing in the folders that the engine hides. `/proc/acpi`, `/proc/scsi` and `/sys/firmware` must show nothing also when nothing is mounted on them, so a setting that unhides them, such as `unmask`, gives `CONFINEMENT_FAILED`; the other hidden folders are checked only when something is mounted on them. So a setting such as `env` or `volumes` in your `containers.conf`, which adds a variable or mounts a folder of yours into every container, gives `CONFINEMENT_FAILED`; take it out, or point the configured `containerPath` at a program that does not use it. The message names the variable, mount point or folder, never a value, and `check-env` names it in `replayDetail`. An engine that mounts `/run/secrets` into containers by itself, as on Fedora and RHEL, is refused on purpose.

These checks have limits. A file of yours that is mounted over `/etc/hostname`, `/etc/hosts`, `/etc/resolv.conf` or a similar file of the engine is not noticed. A folder that is mounted over a point that the engine uses under `/proc`, `/sys` or `/dev`, other than the hidden folders and `/dev/mqueue`, is noticed only when its file system is not one of the kernel's kinds: a `tmpfs` folder, for example, is not. At a hidden folder, an empty `tmpfs` that is mounted whole and read-only is not noticed, nor is an empty read-only folder named `.empty-directory`. The values of `HOME` and `HOSTNAME` are only compared with what the container says about itself, so a text that a setting puts into both is not noticed. At commit aa4155f GitHub's run 51601299258 on ubuntu-24.04 ran the replay tests with Podman (89 passed, 1 skipped) and with Docker (88 passed, 2 skipped). The checks of variable values, hidden folders and `/dev/mqueue` changed after that run. GitHub's run 51614553951 at commit f948a93 (on `main` as 21a8b20) ran them again and passed, with Podman (90 passed, 1 skipped) and with Docker (89 passed, 2 skipped). They were also tried with Podman 5.4.2 (with crun and runc). This also holds for a file that only an import reaches, for example in a linked package.

### Candidate inputs

Without a run on a container engine, every rejected (`NOT_PROVED`) or undecided (`INCONCLUSIVE`) target with a claim that reached its own proof has `candidateInputs` in the receipt:

```jsonc
"candidateInputs": { "execution": "not_run", "inputs": [[{ "type": "bigint", "value": "-7" }]] }
"candidateInputs": { "execution": "not_run", "inputs": [], "unavailable": "NO_COUNTEREXAMPLE" }
```

Each input is one that Silicon suggested and that meets `requires`, in the form of a witness file: a `bigint` in decimal digits, a `number` as the 16 hexadecimal digits of its 64 bits, a string as 4 hexadecimal digits for each UTF-16 code unit (`"0061"` is `"a"`), `null` and `undefined` by their type, a record or an array as `{ "arguments": [...], "objects": [...] }`. A discriminated value has the literal of its tag among its fields. At most 4 inputs, whose values together are no longer than 16 KiB. Elements of an array and fields that Silicon does not give have a default value (`0n`, `0`, `true`, `""` or the first literal). A candidate shows nothing: it can be an input for which the function is right, and the status is the one without it. Run it yourself.

When there is no input, `unavailable` says why:

| `unavailable` | Meaning |
| --- | --- |
| `NOT_SEARCHED` | The target ended without a failing input to look for, for example on a timeout or a fault of the prover, or a false invariant. |
| `NO_COUNTEREXAMPLE` | Silicon gave no counterexample. |
| `VALUE_NOT_READ` | A value of the counterexample is missing, or in a form that is not read, such as a string of more than 131,072 code units. |
| `PRECONDITION_NOT_MET` | No suggested input meets `requires`. |
| `NOT_CHECKED` | Checking `requires` needs more than the limit of evaluation work. |
| `TOO_LARGE` | Each input is longer than the limit. |

A target that is rejected only because a function that it calls is, has no claim of its own inputs to fail and no `candidateInputs`: see the callee.

## What is assumed and not checked

No call from outside the listed functions is checked, so a proof holds only for callers that keep the assumptions. The receipt says so (`conditionalOn: "external-callers"`). It lists each assumption with its text, the file that states it and where it comes from: each parameter type, each `requires` clause, and these:

- **`Math` is that of ECMAScript.** A target that uses `Math` has the assumption `intrinsic.math`, see "`Math`".
- **Callers respect the types.** JavaScript code that passes a string or `undefined` is not covered. For records and arrays, callers must also respect the runtime object assumptions in “Records” and “Arrays”.
- **Termination is not proved.** For a function that has a loop, or calls one that has, the receipt also names each such loop (`loops-may-not-end`).
- **Resource limits are not modelled.** A real run can end because memory is full or a `bigint` is too large for Node.
- **The tools are correct.** This includes the translation in Viper-TS, its rules, the conversion of number literals, the floating-point arithmetic of Z3 and Node, the runner, TypeScript, Node, Java, Silicon, Silver, Z3 and the container program.

To stop the processes that it starts, Viper-TS needs a `/proc` of its own PID namespace, or a cgroup v2 group that it can make. `unshare --pid --fork` without `--mount-proc`, and a container that is given the host's `/proc`, give it the `/proc` of another namespace. Where it then has no cgroup, it starts no program: `check-env` reports `ready: false` with `PROC_NOT_OWN_PID_NAMESPACE` (exit 3), and `verify` ends with a `TOOL_ERROR` that names this cause. Where it has one, it stops the group only: a process that has left the group is not searched for.

The TypeScript compiler also needs a bound on its memory: a cgroup with a memory limit that Viper-TS can make, or a `/proc` that shows the memory of a process. Without both, `verify` and `reproduce` end with `TOOL_ERROR` / `COMPILER_FAILED` and a message that starts with `TypeScript failed: the compiler process was not started`, and names the cause. A running compiler whose memory `/proc` stops showing is ended, with `TypeScript failed: the memory limit of the compiler process cannot be kept`. `check-env` starts the compiler in the same way, on a file of its own, and where a run could not, it answers `ready: false` (exit 3) with that message in `compilerFailure`.

The replay container confines the code that is run. `viper-confine` confines the TypeScript compiler (see [toolchain.md](toolchain.md#compiler-confinement)). Java, the runner, Silicon and Z3 run without confinement.

A confined compiler gets the project's files only through Viper-TS. It cannot open a file, use the network, start a process or signal one, and its standard error is dropped, so a compiler that crashes says only that its process ended. It can still ask for the names, sizes, times and link targets of files on your computer (`stat`, `readlink`) and report them in a message. On a kernel without Landlock it can also run another program, which stays under the same limits.

The receipt says in `confinement` how the compiler ran: `mode` is `confined` or `unconfined`, and `mechanism` names `viper-confine` with its hash, or your consent. Versions 3 and 4 record confinement once it has been decided. Version 2 omits the report. Each version 4 claim has `claim.result` with the declared or inferred return type in `type` and any `null` or `undefined` alternatives in `nullable`. Versions 2 and 3 omit `claim.result`. The `absent` field explains missing evidence, such as a missing confinement report or a proof that never ran. Older builds can omit `toolchain.codeDigest` without an `absent` entry. After a failure of the whole run, the reason for a field of a target only says that the run's result replaced the target's own.

A proof is about the files and settings that were read in that run. It does not replace tests.

## What is not supported

| Not supported | Write instead |
|---|---|
| Arrays of arrays | Use a dense array of supported scalar values or ordinary records. |
| Sparse arrays, holes and spread in array literals, length changes, array methods, typed arrays, and array results | Use fixed-length dense literals, indexed reads and writes, and scalar results. |
| Computed types: `typeof x`, `NonNullable<bigint>`, `true \| false` | `number`, `bigint` or `boolean`, or an alias of one. |
| Recursion, `break`, `continue`, `return` in a loop, calls to functions that are not listed | Use a variable in the condition; list the function with its contract. See "Loops" and "Calls". |
| Module constants that are not literals, and globals | A literal, or a parameter with a `requires` clause. |
| `x++` or `x += 1n` as a value, assignment inside an expression | A statement of its own in front: `x++;` |
| `**=` on `number`, `??=` | The long form, where its operator is supported. |
| `==`, `!=` | `===`, `!==` |
| `var` | `let` or `const` |
| `!x` or `x && y` on a `bigint` or `number` | For `bigint`: `x === 0n`, `x !== 0n && y !== 0n`. For `number`, where NaN counts as false: `x === 0 \|\| x !== x` for `!x`, and `x !== 0 && x === x` for a truthy `x`. |
| `**`, bitwise operators, unary `+`, `%` on numbers, `Math`, `Number.isNaN`, `Object.is` | Write it with `*`, or see "Numbers". |
| Optional, default and rest parameters | Required parameters. |
| `async`, generators, type parameters, `declare`, `this`, `arguments`, `await` as a name | A plain named function. |
| `.js`, `.jsx`, `.tsx`, `.cts`, `.d.ts` files | A `.ts` or `.mts` source file. |
| Files outside the project folder, also reached through `paths`, `extends` or a link | Keep them inside the folder of `tsconfig.json`, or approve their folder in `externalRoots`. Otherwise the run ends with `INPUT_ERROR`, see "Project settings". |

Strings and tagged values (unions with `null` or `undefined`) need the capabilities `scalar.string` and `scalar.tagged`. Both are open in this version.

Viper-TS also does not protect against untyped callers, supports only one TypeScript version, and has no server, plugin or result cache.

## Limits

Only the proof time is a setting.

| What | Limit | When it is exceeded |
|---|---|---|
| Proof time, for each solver run | `--timeout-ms`: default 60,000; 1,000 to 3,600,000 | `INCONCLUSIVE` / `TIMEOUT` |
| `if` statements in a row that are proved in the default time | about 300 on `bigint`, about 15 that each calculate with a `number`, depending on the contract and the computer | `INCONCLUSIVE` / `TIMEOUT` |
| Memory for a proof | up to about 12 GiB: 4 GiB Java and 4 GiB for each of two Z3 processes | `INCONCLUSIVE` / `OUT_OF_MEMORY` |
| TypeScript analysis of a run | 10 minutes | `TOOL_ERROR` / `COMPILER_FAILED` |
| Memory for the TypeScript compiler | 4 GiB. In a cgroup of its own the kernel holds it, which needs a group that Viper-TS has to itself; elsewhere Viper-TS looks every 100 ms. There the bound rests on `/proc`, also for root, and the compiler does not start, or is ended, where `/proc` does not show its memory (such as under gVisor). `viper-confine` allows no more than 6 GiB of address space | `TOOL_ERROR` / `COMPILER_FAILED` |
| Threads of the TypeScript compiler | 4096. For root, only Viper-TS keeps this limit, by `/proc` | `TOOL_ERROR` / `COMPILER_FAILED` |
| Output of the TypeScript compiler | 1 GiB | `TOOL_ERROR` / `COMPILER_FAILED` |
| TypeScript packages of the project | 512 MiB and 20,000 entries | `UNSUPPORTED` / `UNSUPPORTED_COMPILER_VERSION` |
| A `package.json` read in the search for the compiler | 1 MiB | `UNSUPPORTED` / `UNSUPPORTED_COMPILER_VERSION` |
| Source files that are read | 64 MiB together | `INPUT_ERROR` / `INPUT_TOO_LARGE` |
| Targets in one run | 100 | `INPUT_ERROR` / `INPUT_TOO_LARGE` |
| Contract file, witness file | 1 MiB each | `INPUT_ERROR` / `INPUT_TOO_LARGE` |
| Referenced projects | 1,000 | `INVALID_PROJECT` |
| Rejections listed for a target, compiler errors and paths that were not read, listed for a run | 100 each | A last line says how many more there are |
| Diagnostics of one target; of the run | 101 and 40 KiB; 303 and 1 MiB | A last line says how many more there are |
| One message | 500 UTF-16 units | Its middle is left out, and the message says how much |
| Target function | 262,144 UTF-16 units | `UNSUPPORTED` |
| `bigint` or `number` literal in a target | 10,000 UTF-16 units | `UNSUPPORTED` |
| Clause | 10,000 UTF-16 units | `INVALID_CONTRACT` |
| Clauses (`requires`, `ensures` and `invariants`) of one target | 1,000 | `UNSUPPORTED_SYNTAX` |
| Clauses of all targets of one run | 10,000. The targets with the fewest clauses are taken first. | `UNSUPPORTED_SYNTAX` for each target that does not fit |
| Nesting in a function or clause | 200 levels | `UNSUPPORTED`, or `INVALID_CONTRACT` |
| `bigint` in the witness file | 10,000 characters | `INVALID_WITNESS_FILE` |
| Text of one input, of a returned value, or of all fields after the call | 128 KiB | A generated input, or one from Silicon, is skipped. An input in the witness file ends its target with `INVALID_WITNESS_FILE`. A returned value is not judged |
| Name of a used field | 1,000 UTF-16 units | `UNSUPPORTED_SYNTAX` |
| Effects of one target | 4,096 | `UNSUPPORTED_SYNTAX` |
| Record parameters of one function | 256 | `UNSUPPORTED_SYNTAX` |
| Fields that one function reads, writes, creates or names | 4,096 | `UNSUPPORTED_SYNTAX` |
| Fields of all record parameters of one function together | 4,096, with 262,144 UTF-16 units of parameter and field names | `UNSUPPORTED_SYNTAX` |
| Viper program of one target | 64 MiB | `UNSUPPORTED_SYNTAX` |
| Viper programs of one run, with the precondition programs | 256 MiB together, of which 8 MiB are kept for targets of at most 1 MiB | `UNSUPPORTED_SYNTAX` for each target that does not fit |
| One target in `receipt.json` | 16 MiB, judged before its proof with an upper estimate | `UNSUPPORTED_SYNTAX` |
| All targets in `receipt.json`, without the long values of their results | 80 MiB together, of which 8 MiB are kept for targets of at most 1 MiB | `UNSUPPORTED_SYNTAX` for each target that does not fit |
| Record variables in scope at one loop | 256 | `UNSUPPORTED_SYNTAX` |
| Obligations of one target | 100,000 | `UNSUPPORTED_SYNTAX` |
| Imports and re-exports from a call to its function | 100 | `UNSUPPORTED_CALL` |
| Loops proved in the default time | up to 64 one after another, 5 inside each other. Larger ones are still tried. | `INCONCLUSIVE` / `TIMEOUT` |
| Calls one after another, proved in the default time | 16. More are still tried. | `INCONCLUSIVE` / `TIMEOUT` |
| Records that share a field, proved in the default time | up to 8 with one written, up to 4 that are all written. Larger ones are still tried. | `INCONCLUSIVE` / `TIMEOUT` |
| All replay inputs of one target | 8 MiB | The rest are not run |
| Inputs that are generated | first 1,000 combinations | The search ends |
| Work of evaluating clauses on inputs, for each source of inputs of one target | 50,000,000 units: about one for each operation of a clause, more for long `bigint` values | The source ends, see below |
| Work of evaluating the postconditions on one result of replay | 500,000 units | The result is marked in `replay.json`, see below |
| `bigint` value while a clause is evaluated on an input | 1,048,576 bits | The clause has no value for that input |
| Search for a false invariant or `requires` of a called function | 5,000,000 units of work for an input, 50,000,000 for a target, 1,000 levels of calls and nesting | The input is not followed to its end, and the message says so |
| Files of one replay | 100 | No replay |
| Time of one replayed input | 0.25 s, then 1 s, 4 s and the rest of the 30 seconds; 256 MB of heap | The input has no result |
| Replay container | 30 seconds, 512 MiB, 64 processes | Replay fails; `NOT_PROVED` or `INCONCLUSIVE` stays |
| Replay container, with its creation, start and removal | The 30 seconds above count only the function. The rest has 120 seconds, and a removal 120; at most 270 seconds for one run | Replay fails; `NOT_PROVED` or `INCONCLUSIVE` stays |
| One file of a bundle | 64 MiB; a `.vpr` file and `map.json` 192 MiB; `invocations.json` 4 MiB; `receipt.json` 200 MiB | `EVIDENCE_WRITE_FAILED` |
| Values and key names of the JSON files of a bundle | 8,500,000 values in `receipt.json`, 20,000,000 in a `map.json`, 16,000,000 in another file, 120,000,000 together, 3,000,000 key names | `verify` leaves parts out; `reproduce`: a `bundle` difference |
| All files of a bundle | 512 MiB without the node comments of the programs, the maps, `resolved-contract.json` and `invocations.json`; 1,792 MiB with them. Reading such a bundle can need more memory than its size. | `verify` leaves parts out, see below. `EVIDENCE_WRITE_FAILED` when that is not enough |
| Paths in a bundle | 100,000 files; 4,096 bytes for a path | `EVIDENCE_WRITE_FAILED` |

The limit of work counts operations, not seconds, so it ends at the same place on every computer. Only very large contracts, or clauses that compute with numbers of many thousand digits, reach it. When the search for an input stops there, the target is `INCONCLUSIVE` / `PRECONDITION_INHABITATION_UNKNOWN`; make the preconditions smaller, or give an input in the witness file. A witness that needs more work than the limit is not used, and a message names it. A replay that cannot check all its inputs or results, and finds no violation, is `failed`. A result that is too much work for its postconditions is no violation of them; an access that the effects do not allow still is one. A bundle made before these limits existed can give `mismatch` in `reproduce` when its witness needs more work.

When the system refuses Java a thread, a process or memory, as at a limit of tasks, or refuses to start the compiler, the failure says `the system refused a new thread, process or memory`. What a compiler that has started writes to standard error is discarded, so when the system refuses it a thread the failure says only that the compiler process ended, with its exit code or the signal that ended it, such as `TypeScript failed: the compiler process ended (exit code 2)`. With no free tasks at all, Node can wait for ever while it starts, before any code of Viper-TS runs, and no limit of Viper-TS can end it then. A caller that runs Viper-TS automatically should set a time limit of its own.

### Strings: concatenation

`a + b` and `a += b` on two strings are proved as the concatenation of their code units. A side that can be `null` or `undefined` by its type is proved only where the proof shows that it is a string there, by a guard or a precondition. Otherwise the target is `NOT_PROVED`: JavaScript would convert the value to the text `"null"` or `"undefined"`, which Viper-TS does not model. JavaScript throws `RangeError` for a string longer than the engine allows; a proof does not cover that, and the receipt says so.

### The length of a string

`.length` is a `number`. The solver keeps the length as an integer, and Viper-TS converts it to a `number` where the number is needed. `===`, `!==`, `<`, `<=`, `>` and `>=` between two lengths, or between a length and a whole number written as a constant (`s.length > 0`, `a.length === b.length`), need no conversion and are proved fast.

Everything else converts: arithmetic on a length, a length that you store, pass or return, and a comparison with a number variable or a fraction. Such a claim can end with `TIMEOUT` although it is true, because Z3 has to decide it bit by bit, through the conversion of a 64-bit integer to binary64. Measured with 40 seconds:

| Claim about `return s.length` or `return s.length + 1` | Result |
|---|---|
| `result >= 0`, `result > 0` for `s.length + 1`, `result === s.length` for a stored length | proved in about 4 s |
| `s === "" \|\| result > 0` | proved in about 14 s |
| `result > s.length` for `s.length + 1` | not proved |
| `result <= 9007199254740991` | not proved |

So write a bound or an order of lengths with `.length` itself in the clause (`s.length <= 9007199254740991`), not with the converted result.

### `Math`

`Math.abs`, `max`, `min`, `floor`, `ceil`, `trunc`, `sign`, `round` and `sqrt` take `number` values, and `Math.PI`, `E`, `LN2`, `LN10`, `LOG2E`, `LOG10E`, `SQRT2` and `SQRT1_2` are numbers, in bodies, clauses and invariants. A claim about the value of `Math.sqrt` of an unknown number may not end, and then the whole target has no proof result.

The receipt of a target that uses `Math`, itself or through a call, has the assumption `intrinsic.math`: "`Math` and the functions that the target takes from it are those of ECMAScript whenever the target runs. If other code replaces one of them, the proof does not hold. The TypeScript and JavaScript source files that the compiler loads for the project, and every other such file of the project folder, without those in `node_modules`, were searched for uses of `Math` and of the global object by name or by type. Not searched: packages, values of type `any` or `unknown`, the global object where its type does not say so, such as `this` in a function or the target of an event, and the program that loads the project."

The same searches, and the same list, hold for `Number` and `Object`.

**The files that are searched.**

- Every `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` source file that the compiler loads for the project and its referenced projects, without declaration files and packages.
- Every other file with one of these endings in the folder of `tsconfig.json`, without declaration files: also one that `include`, `exclude` or `files` leaves out, JavaScript with `allowJs` or without it, and the files in `outDir` and other build folders. The compiler reads these files in a program of its own, with `allowJs` and without following their imports.
- In what the compiler writes as CommonJS, the line `var NAME = (this && this.NAME) || ...` with the name of one of its helpers, such as `__importDefault`, only reads that name and refuses nothing. Every other use of `this` at the top of a script refuses as before.
- Left out: folders named `node_modules` and `.git`, and links, which are not followed. A link that leads to a folder or a source file which the search does not meet by its own path (outside the project folder, or in one of the left-out folders) refuses each target that rests on the search with `BUILTIN_MAY_CHANGE`, or `UNSUPPORTED_CALL` for imports, and the message names the link. `links.json` of the bundle keeps its name, as `unsearchedLink`. A link that the compiler itself would have to follow out of the project folder ends the run with `INVALID_PROJECT`, as before.

A function value that no search concerns lists its own file in `claim.searchedFiles`: nothing else of its claim rests on a file of the project.

The receipt lists the files that were read in `claim.searchedFiles`, with a SHA-256 hash of each, and has the assumption `search.not-searched`, which names what was not read: besides the above, files outside the project folder, declaration files, files of other kinds (such as `.html`), and code that the program loading the project brings in. It also says that no command line flag and no `NODE_OPTIONS` loads or changes code before the program runs. These receipts have the assumption `declared-types`: at run time every value has its declared type, where nothing one step from it in the searched files shows otherwise. A search for an early call reads the files that the compiler loads: a file that it does not load runs after the files that it imports.

The folder of a project can hold at most 5,000 such files and 500,000 entries outside `node_modules` and `.git`, and the files fit under the limit on source files (64 MiB) together with those already read. Above one of these limits, or when a folder cannot be listed, each target that rests on the search is refused with `BUILTIN_MAY_CHANGE`; other targets are not concerned.

The search refuses the target with the reason code `BUILTIN_MAY_CHANGE` and `Math may be changed at <file>:<line>` at any use that it does not understand, also when nothing is changed there:

- **A declaration of your own** under `Math` or a name of the global object counts only when the file that uses the name declares it itself, without `declare`, with `const`, `let` or `var`, as a parameter, as a function with a body or as a class. An import, a namespace, an enum and every other declaration under such a name is taken for the global one, so a use that is no plain read of a member of `Math` refuses the target, also where nothing is changed. The way around is another name.
- **Names that the compiler writes:** a `.tsx` file with JSX is refused when `jsxFactory`, `jsxFragmentFactory`, `reactNamespace` or an `@jsx` or `@jsxFrag` in a comment before the first statement has one of these names as any of its parts (`Math.max` too), or is anything but names of ASCII letters, digits, `_` and `$` joined by dots, and with `emitDecoratorMetadata` a file with a decorator is refused when one of its types names one of them.
- **A computed key** that is not known to be harmless can read the built-in itself, whatever the type of the result says. A key is harmless when its text shows it (a literal other than `constructor` and `__proto__`, arithmetic, a variable that only holds such values), or when its declared type has only numbers, symbols and other string literals and nothing one step away shows otherwise: the key itself, its initializer, a value assigned to it, or the argument that any call in the searched files gives its parameter is a cast, `any`, `unknown` or a value of another type. A lie further away is not found: the assumption `declared-types`. What an array, a `Map` or a `Set` that the file makes holds under any key is no such built-in. An object literal gives `Object` under `constructor`, so it is not one. In a TypeScript file, what is read is no built-in when its declared type, and that of the place that takes it, can hold no function and no object of any kind (`any`, `unknown`, `object`, `Function`, `{}`, or an index signature of these); a cast of it, and a JavaScript file, give no such type. A value that is read by an unknown key refuses the target when a member of the built-in is written on it, also through variables that take it, and, for `Number` and `Object`, when it is handed on: into a member of an object or an array, to a function, out of a function or the file. A value that is only computed with, compared or tested refuses nothing. `Reflect.get` and `Reflect.getOwnPropertyDescriptor` with such a key count as reading by it; `Object.getOwnPropertyDescriptor` with such a key, and `Reflect` under another name, refuse. The compiler's own helpers, with their exact text, do not refuse.
- **Members by name:** `const { floor, ceil } = Math` reads members, and `Math[which](a, b)` or `Number[which](x)` with a key whose declared type names only members reads and calls: neither refuses. `Object[which](...)` refuses.
- **Code that no searched file holds** refuses every target that rests on a built-in or on a module: `eval` in any form (also `globalThis.eval`), the global object used as a value (stored, passed, returned, taken apart or an operand of `??` and `||`; reading a member, `typeof`, a test or a comparison is no such use; a parameter or local that is only named like it is not the global object), `Function` as a value (not in a type, a comparison or `Function.prototype`; also not as a design type of compiler output), `constructor` of a function called or handed on, `setTimeout`, `setInterval` or `setImmediate` with a first argument that can be a text, `node:vm`, `node:inspector` and `node:module` (except `createRequire`, `builtinModules` and `isBuiltin`), `process.getBuiltinModule`, `require.extensions`, `require.cache`, a `data:` or `file:` URL, a load of a path in the project that is no searched file, and a load whose path the text does not begin.
- **`Math`** may only be read or called as `Math.<name>`. `const m = Math`, `const { abs } = Math` and `Math[name]` are refused.
- **A property `Math`** that the project declares may be named, as `o.Math` or `o["Math"]`, only where the project itself builds `o` (an object literal, a class or namespace, `new` of its own class, or a `const` that holds one of these) or `o` is an imported namespace or package object. On `this`, a parameter, a `let` or the result of a call it refuses, because these can be the global object under another type.
- **The global object** (`globalThis`, `window`, `self`, `global`, `frames`, `top`, `parent`, `defaultView`, `opener`, and every value of type `Window` or `typeof globalThis`) may be tested with `typeof` or compared with `undefined` or `null`, and a fixed name other than `Math` and those above may be read, called, written, deleted or tested with `in` through it. It is refused as a value of its own (`isWorker(self)`, `const w = window`), with a computed name and in a destructuring.
- **The names** above, as properties of another object or keys of a destructuring that the project does not declare, are judged by the declared type: `rect.top` (a `number`) and `el.parent` (an element) are accepted. They refuse the target where the object or the property is `any`, `unknown` or a type that is not known, or the property can be the global object or `Math`. In an assignment pattern (`({ top } = rect)`) only the outermost level with `=` is judged so; a deeper one refuses.

### Module constants

A body, a clause and an invariant may name a module constant, of the file of the function or imported:

- **The constant** is one `const` declaration at the top level of a file of the project, with a literal: a `bigint`, a `number`, a string, `true`, `false`, `null` or `undefined`, with `-` on a `bigint` or a `number`, in parentheses or with `as const`. Computed constants, objects, arrays, `let` and `var` are refused. So is a name written with a `\u{…}` escape of more than six digits.
- **The files** have to run nothing: the file that declares the constant, for an imported one each file between it and the file of the function, and each file that one of these loads. Such a file has only imports and re-exports of files that run nothing, export lists, types, interfaces, `declare` statements, function declarations and `const` statements with literals. An import of a package, a declaration file beside JavaScript and an import that the compiler rewrites are refused.
- **No early call:** a target whose calls read a constant is refused, with the reason code `CALL_MAY_BE_EARLY`, when a file of an import cycle that loads it (or a callee) runs code when it is loaded, as that code can call the function before the file of the constant has run. Cycles of files that only import, export and declare are accepted. A file that loads the function, or that such a file loads, also refuses the target, beside a cycle or not, when it has an import that leads to code of the project which Viper-TS cannot follow: a relative path, or a path through `imports`, `exports`, `paths` or `declare module`, that the module resolution of the compiler takes to no source file of the project. A `declare module` does not say where an import leads. Imports of Node's own modules, of packages and of assets are not such imports. An import is one of an asset when the compiler takes no script or declaration file for it and it ends like one (with a query or a fragment too); a name of `imports`, which begins with `#`, and a name of the project's own package are none. Where the JavaScript loads the import with `require()`, as in a CommonJS file, only a name that ends in `.json` is an asset: Node runs every other file as JavaScript. A name with a scheme other than `node:`, such as `data:`, is never one. So a declaration file for an asset such as `x.css.d.ts`, which can also be the types of `x.css.js`, refuses the target; `x.d.css.ts` beside a relative `./x.css` is the types of that file only and does not. Viper-TS does not check that the style sheet exists. A package that is linked into `node_modules` from a folder inside the project, as in a workspace, must be part of the project's sources: where the compiler takes it for declaration files, the target is refused. **Packages and files outside the project are not searched**: one of them could call the function before the constant's file has run.
- **Imports** are named imports and re-exports, as for calls. A default import, `import * as` and `export *` do not give a constant.
- **Names:** a parameter or a local variable of the same name wins. In a clause `result` and `old` never name a constant.

The claim of a target lists its constants with their values, so another value is another claim. A reader of a bundle holds each name to its place in the saved source; the value is what `reproduce` checks, which reads the source again. And the receipt has the assumption `module-resolution`, see "Calls". Replay runs such files: a `const` statement with literals runs nothing.

### Built-ins of `Number` and `Object`

A body and a clause can use `NaN`, `Infinity`, `Number.MAX_SAFE_INTEGER`, `Number.isNaN(x)`, `Number.isFinite(x)`, `Number.isInteger(x)`, `Number.isSafeInteger(x)` and `Object.is(a, b)`. These `Number` predicates accept a `number` or a type that combines `number` with `null`, `undefined`, or both. They return `false` for a nullish value within such a union. Arguments of type `string`, `boolean`, `bigint`, a record type, or a standalone nullish type are unsupported. `Object.is` compares two numbers as SameValue does: NaN is NaN, and `0` is not `-0`. On two bigints, booleans, strings or records it is `===`.

The names have to be those of the library of the compiler: a parameter, a local, an import, a constant, a `declare global` or an added member of the same name is another thing. Another number of arguments, `...`, `?.`, `Number["isNaN"]` and a predicate as a value are refused.

`Number` and `Object` can be changed by any code of the project, so a target that uses one of them, itself or through a callee, has the project searched, as for `Math`. A use of the name as a value anywhere (also `x instanceof Object`), and any read of a member `constructor`, refuse the target with `BUILTIN_MAY_CHANGE` and `Number may be changed at <file>:<line>`, or the same for `Object`; `Number(x)` and `new Number(x)` change nothing. The receipt then has the assumption `intrinsic.number` or `intrinsic.object`. `NaN` and `Infinity` cannot be replaced, so they need no search and no assumption.

### Function values and default exports

A target or a callee can also be a function that a `const` at the top level holds, an arrow function or a function expression with its types written on the parameters and the result, and a function declaration with `export default`. A caller can call a default export through a default import. A callee that a `const` holds is read by its caller, as a module constant is: the files have to be closed, and the assumption `module-resolution` applies.

### Result types that are not written

A function without a written result type is accepted when it has at least one `return` with a value, every `return` expression has the same type, and that type is `bigint`, `boolean`, `number` or `string` (a `string` also needs `scalar.string`). Every path must still return, and a caller has the inferred type. Where TypeScript infers a type predicate (`x is bigint`), Viper-TS does not take it: the result is a `boolean`, and a caller has to prove what it narrows.

Refused with `UNSUPPORTED_TYPE`, `the result type must be written`: returns of two types, a `null`, `undefined` or nullable return, and a record. Async functions and generators stay refused. A literal union gives no domain to an inferred result: it is a `string`.

## Bitwise operators and shifts

The operators and their compound assignments are supported on two `number` values, as ECMAScript defines them: each operand is converted to 32 bits, and the count of a shift is its low 5 bits. The forms on `bigint` are the next section.

## `**`

`x ** e` and `x **= e` on `bigint` are BigInt::exponentiate. A negative exponent throws `RangeError`, so each `**` has an obligation that its exponent is not negative, and a run that raises to one is a violation. With a literal exponent from 0 to 64 the proof writes the product; with any other exponent, also one whose value is known, it unfolds a recursive function one step, so a property of such an exponent mostly needs a loop invariant: with `requires e === 2n`, `x ** e === x * x` is not proved. A contract that mixes an exponent up to 64 with one above it, such as `x ** 65n === x ** 64n * x`, is not expected to be proved, as nothing relates the product to the recursion; this has not been measured.

`**` on `number` is not supported: ECMAScript lets the engine approximate it, as `Math.pow`. Write a product such as `x * x`.

## `%` on `number`

`a % b` and `a %= b` are Number::remainder. The proof does not compute it: it takes postconditions about its range, its sign and, for integral operands up to 2^53, its value as given, and the receipt says so. A value that no postcondition gives, such as `7.5 % 2 === 1.5`, is not proved.

## Bit operators on `bigint`

`~x` is `-x - 1`. `x & m` and `m & x` are supported only with a mask that is a literal of the form `2^k - 1`, with `k` from 0 to 1024. `x << n` and `x >> n` are supported; a literal count from -1024 to 1024 is written out as a power of two, and another count unfolds the power only once per use, so a claim about it needs a precondition or a loop invariant that names the same count. `|`, `^` and `>>>` are not supported on `bigint`. The compound forms `&=`, `<<=` and `>>=` are supported in the same way.

## Before you share a bundle

**A bundle contains your source code.** Look through it before you send it to anyone. To pass on results without the source, send the file that `report` writes instead. A bundle reveals:

- The full content of every project and dependency file that the compiler read, under `source/`.
- The contents of `.json` files that the project names or links to. Keep secrets out of them.
- `package.json` files in folders above the project. A private one, for example in your home folder, can be in the bundle.
- The names, not the contents, of other files in folders that the compiler listed, such as `.env`.
- The names of folders above the project, when the compiler found something there.
- Your contracts, witness inputs and the inputs that were run.
- Full paths of your computer, including your user name. `targets/<n>/runner-result.json`, `precondition-result.json` and the logs are the unchanged output of the tools and can hold them.

The receipt (`receipt.json`) names the files of the project by their path from the project root, and a tool or the host configuration by the setting, such as `javaPath`, not by its folder. In the compiler's messages, a path below a folder above the project is written relative to the project root, and so is the path in `import("...")` in a printed type. Any other absolute path or file URL is rewritten in this way only in a message about files or modules, such as "Cannot find module", in the list of paths that were not read, and in the text of a failed request to the compiler. In any other compiler message, an absolute path that your code spells out, for example as a property name, can appear as the code writes it. A text from another program ends before its first absolute folder. Your home folder is written as `~` in the messages of the receipt, of `verify`, of `analyze` and of `report`, in usage errors, in the stack of an unexpected error, and in the logs and results that the runner wrote and the bundle keeps. Two things keep it: `absoluteBase` in `links.json`, and your own files, such as a source that spells the path out.

Removing files from a bundle makes `reproduce` refuse it.

`map.json` says which place of the source each line of a program comes from. A reader checks it against the other files of the bundle; only `reproduce`, which writes it again, finds a place that was moved inside the same file.

## Known problems

- **Known loss: an `eval` or `new Function` in any file refuses every target that takes something from another file**, with `UNSUPPORTED_CALL` and `can replace what is imported`, also where the text is a literal that names only a local of that file, such as `eval("f = null")`. It was accepted before 82a1bfc. The refusal is on the safe side: the search does not read the text that is run.
- **More than about 300 `if` statements in a row**, or about 15 that each calculate with a `number`, can run out of time. A longer `--timeout-ms` or splitting the function can help.
- **A long chain of `&&`, `||` or `?:` with a `bigint` division on a side that may not be read** can run out of time, because each is an `if` in the proof. In a trial with the precondition `x >= 0n`, statements `r = r && (x + 1n) / (x + 1n) === 1n;`, `r = r && (x + 2n) / (x + 2n) === 1n;` and so on, each with the next number, stood in a row: 400 of them were proved in the default time and 900 were not. A longer `--timeout-ms` proved the 900, in 104 seconds in one run on a shared computer.
- **Multiplication or division of two `bigint` variables** can run out of time even for a true contract. One contract with `x / result` did.
- **Monorepo packages** that link to a sibling package cannot be checked from their own folder: the run ends with `TYPE_ERROR` or `INVALID_PROJECT`. Give `--project` a `tsconfig.json` in the root folder of the monorepo, whose own `include` contains the target, for example `"include": ["packages/*/src"]`; the paths in the contract file are then relative to the root. A root file with `"files": []` and only `references` does not work: the result is `TARGET_NOT_FOUND`.
- **Many large targets** do not fit one receipt: about 8 targets that each read a record of 4,096 fields do, and each further one ends with `UNSUPPORTED_SYNTAX` before its proof. Small targets are still proved, wherever they stand in the contract file. Use several contract files.
- **A function with more than about 15,000 field reads, field writes and divisions** ends with `UNSUPPORTED_SYNTAX`, because it would have more than 16 MiB in the receipt.
- **`--timeout-ms` limits only the solver runs.** The analysis by the compiler has its own limit of 10 minutes, and each replayed input one of 30 seconds. A function of 8 KB with 1,000 `?:` nested in each other took 54 seconds in the compiler in one trial, only to end with `UNSUPPORTED_SYNTAX` for more than 200 nested levels.
- **A source file of many megabytes** needs much memory and analysis time, because the compiler hands over the whole file. In trials with functions of 256 KiB each, a 5 MB file needed 3.2 GiB; a 10 MB file was stopped under a limit of 4 GiB and needed about 7 GiB without it, with no receipt under the limit; a 25 MB file needed 15 GiB and ended with `COMPILER_FAILED` for every target at the analysis time limit of 10 minutes. Split such a file.
- **A run with very large results keeps less of them.** When all files of the bundle together would be over 512 MiB, `verify` leaves out, in this order and only as much as needed: the runs of `replay.json` files, the largest first; the middle of logs over 64 KiB; all but the first error and the counterexample of the results of failed proofs. It does the same when the JSON files would have too many values or key names. No status or reason changes. A replay that found a violation keeps the run that shows it; one that did not is then `failed`. A line of the target says what was left out, and `reproduce` answers `match` or `undecided` for such a target, as for a replay that did not finish. A `match` does not confirm the marks (`"cut": true`) or the lines about files that were cut: `reproduce` does not compare them.
- **Judging the results of replay has no time limit of its own for a target.** Each result has 500,000 units of work. A witness file of 1 MiB with large postconditions can make this take tens of minutes; Ctrl-C ends the run.
- **A very large project** can end with `EVIDENCE_WRITE_FAILED` and no receipt, when its list of source files or of links is longer than the limit of `receipt.json` or `links.json` allows.
- **The runner JAR is not published.** You build it yourself, as [doc/toolchain.md](toolchain.md) describes. The build must give the SHA-256 in `toolchain.lock.json`. A mismatch is an error, not a reason to edit the lock file.
- **An invariant must be strong enough.** It must be true before each test of the condition, and one round from any state that it allows must keep it. `INVARIANT_FALSE` means that a run breaks it. `OBLIGATION_REJECTED` can mean that it only says too little.
- **Editing the file moves the loops.** The positions in `invariants` then no longer fit, and the target ends with `INVALID_CONTRACT`. The message has the new positions.
- **A contract of a called function that says too little** makes a true contract of the caller `NOT_PROVED`.
- **Many loops or calls take time.** 64 loops one after another, 5 inside each other and 16 calls worked in the default time in trials with programs written by hand. The limits for records that share a field hold inside loops too.
- **A second project that writes over the JavaScript of a target** is not found when its `outDir` is reached through a link that leads out of the project folder.
- **Records that may be one object make proofs slow.** Up to 8 records of which one is written, 4 records that are all written, and 80 writes through one record worked in the default time.
- **Expect timeouts** from 5 records that all write the same field, about 10 writes in turn through three records, and 32 fields with 4 records.
- **Many `if` statements that write through one of two records that may be one object** can run out of time, from about ten. Two shapes of ten were proved in 15 and 20 seconds in one trial, and twelve took 106 seconds, more than the default time. In an earlier trial, on a more loaded computer and with other programs, ten did not finish in 60 seconds. With `a !== b` in `requires`, ten took 2 to 3 seconds.
- **Record variables that a loop can make one object** are tried case by case. Variables that a loop only passes on and gives new objects, so that no two ever hold one object, are fast: 32 were proved in 13 seconds in one trial. With `if (p) { c = d; }` steps that pass objects in a circle, 4 variables were proved in 8 seconds and 5 did not finish in 200 seconds. In a function with more than 256 record variables, Viper-TS compares them with the record parameters only, and about 8 of them in one loop can run out of time.
- What helps: `a !== b` in `requires` when that is meant, a function split in two, a longer `--timeout-ms`.
- **TypeScript does not see that two names can be one object.** After `a.flag = true; b.flag = false;`, it reports TS2367 for `a.flag === false`, and the run ends with `TYPE_ERROR`. Write `!a.flag`. It also reports TS2367 for `a === b` when the two types have different required fields. Such a comparison works in a clause but not in the function.
- **Records have limits.** Records are not results, fields hold only `bigint`, `boolean` and `number`, and a target with records says nothing about frozen objects, getters, proxies and inherited fields.
- **Two parameters count as possibly one object** even when fields that the function does not use exclude it, such as `unit: "m"` and `unit: "ft"`. A `VIOLATION` can then rest on an object that no typed caller can pass. Write `a !== b` in `requires`.
