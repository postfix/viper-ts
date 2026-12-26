# Functions from other projects

The corpus has functions of other projects as whole, unchanged files. Only `tsconfig.json` and `contracts.json` of each case are ours. The files keep their notices, and `licenses/` has the licence text of each project.

## Files in the corpus

| Case | Project | Commit or version | File | Targets | SHA-256 | Licence and text | Copyright |
|---|---|---|---|---|---|---|---|
| `real-material-math` | material-foundation/material-color-utilities | `e7dd2e6b54aa20d9a820aa11598a020e04ff9aa1` | `typescript/utils/math_utils.ts` | `signum`, `clampInt` | `7b4166ad3555848ce759ef8fb9888f0f663886093016e4d932d393d9c7779573` | Apache-2.0: `licenses/material-color-utilities-LICENSE` | Copyright 2021 Google LLC (header of the file) |
| `real-es-toolkit-lerp` | toss/es-toolkit | `e37c4e76296699ac43204c732acedf4cd23ad1ba` | `src/math/lerp.ts` | `lerp` | `cff5090bbd24fa1d5cbcc93e79db8577edd89d6e345f1b56c369d7ee4a007650` | MIT: `licenses/es-toolkit-LICENSE` | Copyright (c) 2024 Viva Republica, Inc. |
| `real-planck-clamp` | piqnt/planck.js | `35cc371a711cf8d312efa0d9fe0050a4fa789e69` | `src/common/Math.ts` | `clamp` | `5d1ae484b97a20c38e8b0ca9308d26aa2ac01b37e64cd89ee8561a5ce1cdc147` | MIT: `licenses/planck.js-LICENSE.txt` | Copyright (c) Erin Catto, Ali Shakiba |
| `real-fullcalendar-span` | fullcalendar/fullcalendar | `d61a2e1ce2cf227856ce9b1a37a4b1b60213d922` | `packages/preact/src/seg-placement/span-math.ts` | `doSpansIntersect` | `f7e8afefdd6519b72a0453934d9e6af635190859f2fa5904e341356bb419b06a` | MIT: `licenses/fullcalendar-LICENSE.md` | Copyright (c) 2026 Adam Shaw |
| `real-fullcalendar-geom` | fullcalendar/fullcalendar | `d61a2e1ce2cf227856ce9b1a37a4b1b60213d922` | `packages/preact/src/util/geom.ts` | `pointInsideRect` | `122b239e49fca086661d26b78a3537f72905b06843d8174d7e8c9803514b3645` | MIT: `licenses/fullcalendar-LICENSE.md` | Copyright (c) 2026 Adam Shaw |
| `real-recharts-viewport` | recharts/recharts | `a8a554a484853d406c412de61cce577bec905a1c` | `src/util/zoom/viewport.ts` | `getViewportWidth` | `a2f913766e92282cdb6918c76936b4dd3e6e7781a290fe2d732db646fa0cbf54` | MIT: `licenses/recharts-LICENSE` | Copyright (c) 2015-present recharts |
| `real-motion-repeat` | motiondivision/motion | `95c12c662dafdc03a923567d930a132b33e585f4` | `packages/framer-motion/src/animation/sequence/utils/calc-repeat-duration.ts` | `calculateRepeatDuration` | `2d6720560c2abe306ae0d40aab76f4e56d2c070ee6dd40f9aac788b162bf6e88` | MIT: `licenses/motion-LICENSE.md`, `motion-framer-motion-LICENSE.md` | Copyright (c) 2024 Motion B.V.; Copyright (c) 2018 Framer B.V. (package framer-motion) |
| `real-vscode-numbers` | microsoft/vscode | `1.95.0` | `src/vs/base/common/numbers.ts` | `clamp`, `rot`, `isPointWithinTriangle` | `57422baaa3931c24b6e7a1a5858942df8ac0cf59f769d935895cebfa3787faa1` | MIT: `licenses/vscode-LICENSE.txt` | Copyright (c) 2015 - present Microsoft Corporation |
| `real-noble-modular` | paulmillr/noble-curves | `1.6.0` | `src/abstract/modular.ts` | `mod`, `pow`, `pow2`, `invert` | `1e343044b8f370e144924f0798a0b1032ac52d0965c940f52017031bcf234afb` | MIT: `licenses/noble-curves-LICENSE` | Copyright (c) 2022 Paul Miller |
| `real-noble-modular` | paulmillr/noble-curves | `1.6.0` | `src/abstract/utils.ts` | (imported) | `8ee5b846157805fd0381dccd88850cc86db88ceee22592393fe7dbc369ff5b1f` | MIT: `licenses/noble-curves-LICENSE` | Copyright (c) 2022 Paul Miller |
| `real-mathgl-zeros` | visgl/math.gl | `fef167e1eb753ef577e0b349d4fd450964053a99` | `modules/dggs/src/s2-geometry/s2-token.ts` | `countTrailingZeros` | `edd78b431e6f71552f38b1e77fd59be8d88241e19caebfbfc0b4d6ca886faa98` | MIT AND Apache-2.0 (header of the file): `licenses/math.gl-dggs-LICENSE`, the licence of the package `modules/dggs` | Copyright 2011-2018 CesiumJS Contributors; Copyright (c) 2017 Uber Technologies, Inc.; Copyright (c) vis.gl contributors |
| `real-mathgl-capacity` | visgl/math.gl | `fef167e1eb753ef577e0b349d4fd450964053a99` | `modules/geospatial/src/line-network/build-line-network.ts` | `getHashCapacity` | `9c8765853e28118c1ffce6a928877a894d7ecd88192eb4d186cfae62a1029ecf` | MIT: `licenses/math.gl-geospatial-LICENSE`, the licence of the package `modules/geospatial` | Copyright (c) 2017 Uber Technologies, Inc.; Copyright (c) vis.gl contributors |
| `real-formatjs-weight` | formatjs/formatjs | `518311caca19c1e7af0e8811fcab9da2fa8fe601` | `packages/intl-collator/scripts/parse-uca.ts` | `isUCAVariableWeight` | `d853a5be85487e003cb86908a58294144652b42528fc770432ab208fbbabed12` | MIT: `licenses/formatjs-intl-collator-LICENSE.md`, the licence of the package `packages/intl-collator` | Copyright 2026 FormatJS |

- The two cases of `microsoft/vscode` 1.95.0 and `paulmillr/noble-curves` 1.6.0 are refused as whole cases. `rot` of vscode (`%` on `number`) and the four functions of noble-curves need more than the subset. `clamp` and `isPointWithinTriangle` of vscode are accepted, with a contract that says only `true`. No source is changed to make one fit.
- The other cases are true claims about functions that `verify` accepts unchanged.
- `material-color-utilities` is under the Apache License 2.0 and has no NOTICE file at the recorded commit.
- `es-toolkit` has a NOTICE file, which is about its test suite and `es-toolkit/compat`; `src/math/lerp.ts` is in neither.
- `planck.js` is a rewrite of Box2D by its authors, under the MIT license, as the header of the file says.
- `noble-curves` says that 100 lines of `utils.ts` are copied from `noble-hashes`, a project of the same author under the same licence.

## Run of the cases

The cases of this table without `real-mathgl-zeros`, `real-mathgl-capacity` and `real-formatjs-weight` ran with `verify` and the real tools on 2026-12-25, on the code of `a6d4b39`: each of the 8 targets of the true cases was `PROVED`, and each of the 7 targets of the two refused cases had the reason that `manifest.json` gave at that commit.

After the review of the contracts, the five cases `real-fullcalendar-geom`, `real-recharts-viewport`, `real-motion-repeat`, `real-es-toolkit-lerp` and `real-material-math` got stronger clauses and ran again on 2026-12-25 on the same source of Viper-TS: each of their 6 targets was `PROVED`. The contract of `real-motion-repeat` names the result of one repetition only without a delay: the two stronger clauses that were tried, with a delay, did not finish within 150 seconds. The proofs of `real-motion-repeat` and `real-es-toolkit-lerp` take about 120 s and 90 s on a busy 32-core computer. That is over the default limit of 60 s of `verify`; the corpus runs with 600 s.

`real-mathgl-zeros`, `real-mathgl-capacity` and `real-formatjs-weight` came later, with `++`, `--` and compound assignments. They ran with `verify` and the real tools on 2026-12-25, on the code of `9332335`, with the clauses that the review asked for: each of their 3 targets was `PROVED`, each in under 10 s.

## The search, in numbers

The search ran on 2026-12-24 with the code of `52fd249`. 58 projects with TypeScript source were downloaded.

| What | Number |
|---|---|
| Top-level functions that a scanner of the syntax listed (at least one parameter; every parameter `number`, `bigint`, `boolean` or a named or object type) | 19,621 |
| Of these, scalar functions: only `number`, `bigint` and `boolean` parameters, and a scalar result or no written one | 1,283 in 53 projects |
| Scalar functions in which the scanner finds nothing that M3 refuses | 98 (92 different texts) in 23 projects |
| Functions given to `verify` | 306 in 33 files of 19 projects |
| Of these judged; the others are in projects that do not compile | 156 |
| Accepted by `verify` | 41 in 15 projects |
| Of these `PROVED` | 36 in 15 projects |

- **The files are not a random sample.** A file was chosen because it holds a function that looked acceptable, and then every listed function of it was run. The share of accepted functions says nothing about TypeScript in general. The share of scalar functions without an obstacle, 98 of 1,283, is the better figure, and it is from the scanner, which does not see types.
- **With `++`, `--` and compound assignments** ([doc/viper-ts-updates-design.md](../doc/viper-ts-updates-design.md)), which came after this search, `countTrailingZeros` and `getHashCapacity` of math.gl and `isUCAVariableWeight` of FormatJS are accepted and in the corpus. Their sources are the whole files at the recorded commits. The first two functions are not exported.
- **M4 as designed accepts none of the loops of these projects.** 110 of the 1,283 scalar functions have a `for` or `while`. All but 11 use `i++` or an operator such as `+=`, which M4 refuses, and those 11 need other refused syntax. The nearest are `getHashCapacity` of math.gl (`while (capacity < count) capacity *= 2;`) and `countTrailingZeros` of math.gl, a `bigint` loop with `n /= 2n; count++`.
- **What refuses the most**, counted by the scanner in the 1,283 scalar functions: a result type that is not written (473 functions), module constants (467), `Math.*` (423), bitwise operators (105), `++` and `+=` (166), `%` (113). Each one is the only obstacle of, on M3 and on M4: `Math.*` 104 and 110, module constants 21 and 23, result types 30 and 32, bitwise operators 33 and 35, `++` and `+=` 6 and 10, `%` 26 and 32. M4 alone takes the scalar functions without an obstacle from 98 to 106; M4 with `Math.*`, module constants and missing result types would take them to 389 (30 %). These are expectations from the scanner and the design, not results of `verify`.
- The contracts of the search had no independent check. Those of the cases in the corpus have the review records of `manifest.json`.

## Strings, `Math`, result types and module constants together

This run is of 2026-12-26 with the code of `57e0f7d`, on all 1,283 scalar functions of the search. It is the front end of `verify` only: no prover ran, so **accepted** means that a proof would be tried, not that anything is proved. In that version the gates of `scalar.string`, `scalar.tagged`, `scalar.math`, `function.inferred-result` and `module.constant` were closed.

| Gates open beside the shipped ones | Accepted | Newly accepted | Projects |
|---|---|---|---|
| none | 58 | | 16 |
| strings and nullable values (`scalar.string`, `scalar.tagged`) | 58 | 0 | 16 |
| `scalar.math` | 102 | 44 | 22 |
| `function.inferred-result` | 68 | 10 | 20 |
| `module.constant` | 58 | 0 | 16 |
| all of these | 116 | 58 | 26 |

- **Together:** 4 of the 58 newly accepted functions need more than one of these. Of the 116, 46 use `Math`, 14 a result type that is not written, 2 a string and 2 a module constant. No function that is accepted as shipped is refused with every gate open.
- **What remains, with every gate open:** 794 functions are in files that do not compile (for 611 a module cannot be found), 8 are not found as targets, 7 have a loop, which needs an invariant, and 358 are refused as unsupported. 116 and these 358 are 474 functions that compile and were judged without a missing invariant.
- **The most frequent first messages of the 358:** only a call `name(...)` of a function is supported (53), an operator that is not supported (51), a constant that comes through a file which runs other code (30), and a `Math` method that has no exact meaning in ECMAScript (29, among them `sin` 8, `pow` 6 and `atan2` 6). A constant that is not a literal is the first message of 7, a result type that must be written of 3. A message is only the first obstacle: the function can have others.

Limits of these counts:

- **Empty contracts.** No function has a `requires` or `ensures` clause, and no loop has an invariant. What a proof would give is not known.
- **The files are those of the search.** Each file was compiled with the files that it imports by a relative path, under one `strict` configuration and without packages, not under the project's own.
- **The early-call rule is a lower bound.** The rules on early calls and on imports that are not read refused no function here, and they are asked only for a function that uses a constant. A file that imports one of these files was not looked at, so a cycle through such a file is not seen. Whole projects were not counted.
- **The files are not a random sample**, as above.

## Refusals of `verify`, by first message

| Reason and message | Functions |
|---|---|
| UNSUPPORTED_SYNTAX: CallExpression is not supported | 49 |
| UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field | 11 |
| UNSUPPORTED_SYNTAX: this operator is not supported | 9 |
| UNSUPPORTED_SYNTAX: destructuring is not supported | 8 |
| UNSUPPORTED_SYNTAX: an object literal may only be the whole value of a variable or of an assignment to a variable | 7 |
| UNSUPPORTED_SYNTAX: ElementAccessExpression is not supported | 6 |
| UNSUPPORTED_SYNTAX: ArrayLiteralExpression is not supported | 6 |
| UNSUPPORTED_SYNTAX: TypeParameter is not supported here | 4 |
| UNSUPPORTED_TYPE: remainder does not accept number and number | 3 |
| UNSUPPORTED_TYPE: the result type must be written | 3 |
| UNSUPPORTED_SYNTAX: TypeOfExpression is not supported | 2 |
| UNSUPPORTED_SYNTAX: ThrowStatement is not supported here | 2 |
| UNSUPPORTED_SYNTAX: EPSILON is not a parameter or local variable | 1 |
| UNSUPPORTED_SYNTAX: WhileStatement is not supported here | 1 |
| UNSUPPORTED_SYNTAX: ObjectLiteralExpression is not supported here | 1 |
| UNSUPPORTED_SYNTAX: StringLiteral is not supported | 1 |
| UNSUPPORTED_SYNTAX: NewExpression is not supported | 1 |

`INPUT_ERROR / TYPE_ERROR` (150 functions) is about the project and not the function: the file does not compile under `strict`, or needs a package that was not downloaded. These functions were not judged.

## Every function that `verify` looked at

`accepted` means that a proof was tried, with its last result.

| Project | Commit or version | Licence | Path and line | Function | Result |
|---|---|---|---|---|---|
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/math_utils.ts:29` | `signum` | accepted: PROVED |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/math_utils.ts:44` | `lerp` | accepted: PROVED |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/math_utils.ts:54` | `clampInt` | accepted: PROVED |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/math_utils.ts:70` | `clampDouble` | accepted: PROVED |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/math_utils.ts:86` | `sanitizeDegreesInt` | UNSUPPORTED_TYPE: remainder does not accept number and number |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/math_utils.ts:100` | `sanitizeDegreesDouble` | UNSUPPORTED_TYPE: remainder does not accept number and number |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/math_utils.ts:122` | `rotationDirection` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/math_utils.ts:130` | `differenceDegrees` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:58` | `argbFromRgb` | UNSUPPORTED_SYNTAX: this operator is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:76` | `alphaFromArgb` | UNSUPPORTED_SYNTAX: this operator is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:83` | `redFromArgb` | UNSUPPORTED_SYNTAX: this operator is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:90` | `greenFromArgb` | UNSUPPORTED_SYNTAX: this operator is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:97` | `blueFromArgb` | UNSUPPORTED_SYNTAX: this operator is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:104` | `isOpaque` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:111` | `argbFromXyz` | UNSUPPORTED_SYNTAX: ElementAccessExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:125` | `xyzFromArgb` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:136` | `argbFromLab` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:157` | `labFromArgb` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:188` | `argbFromLstar` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:200` | `lstarFromArgb` | UNSUPPORTED_SYNTAX: ElementAccessExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:216` | `yFromLstar` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:231` | `lstarFromY` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:243` | `linearized` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:260` | `delinearized` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:280` | `labF` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/utils/color_utils.ts:290` | `labInvf` | accepted: PROVED |
| toss/es-toolkit | `e37c4e762966` | MIT | `src/math/inverseLerp.ts:25` | `inverseLerp` | accepted: INCONCLUSIVE |
| toss/es-toolkit | `e37c4e762966` | MIT | `src/math/lerp.ts:23` | `lerp` | accepted: PROVED |
| toss/es-toolkit | `e37c4e762966` | MIT | `src/string/deburr.ts:106` | `isLatinLetter` | accepted: PROVED |
| toss/es-toolkit | `e37c4e762966` | MIT | `src/string/deburr.ts:110` | `isCombiningMark` | accepted: PROVED |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Math.ts:25` | `nextPowerOfTwo` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Math.ts:35` | `isPowerOfTwo` | UNSUPPORTED_SYNTAX: this operator is not supported |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Math.ts:40` | `mod` | UNSUPPORTED_SYNTAX: TypeOfExpression is not supported |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Math.ts:61` | `clamp` | accepted: PROVED |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Math.ts:77` | `random` | UNSUPPORTED_SYNTAX: TypeOfExpression is not supported |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:19` | `vec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:23` | `vec3` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:27` | `rotation` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:31` | `setVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:37` | `copyVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:43` | `zeroVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:49` | `negVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:55` | `plusVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:61` | `addVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:67` | `minusVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:73` | `subVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:79` | `mulVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:85` | `scaleVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:91` | `plusScaleVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:97` | `minusScaleVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:103` | `combine2Vec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:109` | `combine3Vec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:123` | `normalizeVec2Length` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:133` | `normalizeVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:143` | `crossVec2Num` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:151` | `crossNumVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:159` | `crossVec2Vec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:163` | `dotVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:167` | `lengthVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:171` | `lengthSqrVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:175` | `distVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:181` | `distSqrVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:187` | `dotVec3` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:191` | `setRotAngle` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:197` | `rotVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:203` | `derotVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:211` | `rerotVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:221` | `transform` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:225` | `copyTransform` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:233` | `transformVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:241` | `detransformVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:251` | `retransformVec2` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| piqnt/planck.js | `35cc371a711c` | MIT | `src/common/Matrix.ts:263` | `detransformTransform` | TYPE_ERROR: TS2552: Cannot find name 'ASSERT'. Did you mean '_ASSERT'? |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:9` | `round` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:34` | `fade` | UNSUPPORTED_TYPE: the result type must be written |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:47` | `lerp` | UNSUPPORTED_TYPE: the result type must be written |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:62` | `lagrange` | UNSUPPORTED_TYPE: the result type must be written |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:75` | `binomial` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:104` | `repeat` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:127` | `wrap` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:136` | `remap` | accepted: INCONCLUSIVE |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:145` | `remapClamp` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:157` | `smoothstep` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/core/scalar.ts:169` | `smootherstep` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:15` | `fromValues` | UNSUPPORTED_SYNTAX: ArrayLiteralExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:20` | `clone` | UNSUPPORTED_SYNTAX: ArrayLiteralExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:25` | `copy` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:33` | `set` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:41` | `fromColor` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:69` | `toColor` | UNSUPPORTED_SYNTAX: ElementAccessExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:95` | `lerp` | UNSUPPORTED_SYNTAX: ElementAccessExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:113` | `offset` | UNSUPPORTED_SYNTAX: ElementAccessExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:122` | `clamp01` | accepted: PROVED |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/color/hsl.ts:126` | `hue` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/geometry/polygon2-decompose.ts:25` | `triArea` | accepted: INCONCLUSIVE |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/geometry/polygon2-decompose.ts:34` | `sqDist` | accepted: INCONCLUSIVE |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/geometry/polygon2-decompose.ts:77` | `segmentsIntersect` | accepted: INCONCLUSIVE |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/preact/src/seg-placement/span-math.ts:14` | `doSpansIntersect` | accepted: PROVED |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/preact/src/seg-placement/span-math.ts:19` | `intersectSpans` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/preact/src/seg-placement/span-math.ts:26` | `getSpanLength` | accepted: PROVED |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/preact/src/util/geom.ts:13` | `pointInsideRect` | accepted: PROVED |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/preact/src/util/geom.ts:21` | `intersectRects` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/preact/src/util/geom.ts:36` | `translateRect` | UNSUPPORTED_SYNTAX: an object literal may only be the whole value of a variable or of an assignment to a variable |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/preact/src/util/geom.ts:46` | `constrainPoint` | UNSUPPORTED_SYNTAX: an object literal may only be the whole value of a variable or of an assignment to a variable |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/preact/src/util/geom.ts:54` | `getRectCenter` | UNSUPPORTED_SYNTAX: an object literal may only be the whole value of a variable or of an assignment to a variable |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/preact/src/util/geom.ts:62` | `diffPoints` | UNSUPPORTED_SYNTAX: an object literal may only be the whole value of a variable or of an assignment to a variable |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:72` | `parseObject` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:95` | `durationsEqual` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:102` | `asCleanDays` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:111` | `addDurations` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:120` | `subtractDurations` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:129` | `multiplyDuration` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:141` | `asRoughYears` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:145` | `asRoughMonths` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:149` | `asRoughDays` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:153` | `asRoughHours` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:157` | `asRoughMinutes` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:161` | `asRoughSeconds` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:165` | `asRoughMs` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:174` | `wholeDivideDurations` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| fullcalendar/fullcalendar | `d61a2e1ce2cf` | MIT | `packages/headless-calendar/src/duration.ts:197` | `greatestDurationDenominator` | TYPE_ERROR: TS2322: Type 'null' is not assignable to type 'Duration'. |
| recharts/recharts | `a8a554a48485` | MIT | `src/util/zoom/viewport.ts:48` | `getViewportWidth` | accepted: PROVED |
| recharts/recharts | `a8a554a48485` | MIT | `src/util/zoom/viewport.ts:56` | `isFullViewport` | UNSUPPORTED_SYNTAX: EPSILON is not a parameter or local variable |
| recharts/recharts | `a8a554a48485` | MIT | `src/util/zoom/viewport.ts:64` | `viewportsEqual` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| recharts/recharts | `a8a554a48485` | MIT | `src/util/zoom/viewport.ts:73` | `changedZoomViewport` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/earth/src/ocean/pchip.ts:10` | `sign` | accepted: PROVED |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/earth/src/ocean/pchip.ts:22` | `getEndSlope` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/earth/src/ocean/pchip.ts:41` | `createPchip` | UNSUPPORTED_SYNTAX: ThrowStatement is not supported here |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:19` | `compareUTF8` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:66` | `parseUTF8Number` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:85` | `parseDecimal` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:174` | `parseUTF8BigInt` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:235` | `parseUTF8Boolean` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:277` | `checkByteRange` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:299` | `trimASCIIWhitespace` | UNSUPPORTED_SYNTAX: WhileStatement is not supported here |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:323` | `isDigit` | accepted: PROVED |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:334` | `applyDecimalScale` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:354` | `isASCIIWhitespace` | accepted: PROVED |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/arrow-integration/utf8/utf8-utils.ts:365` | `equalsLowercaseASCII` | accepted: PROVED |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/twkb.ts:57` | `writeTWKB` | UNSUPPORTED_SYNTAX: ObjectLiteralExpression is not supported here |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/twkb.ts:146` | `readGeometry` | UNSUPPORTED_SYNTAX: ThrowStatement is not supported here |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/twkb.ts:327` | `getDimension` | UNSUPPORTED_SYNTAX: StringLiteral is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/twkb.ts:332` | `coordinateFactors` | UNSUPPORTED_SYNTAX: ArrayLiteralExpression is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/twkb.ts:368` | `validatePrecision` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/twkb.ts:375` | `encodeSigned` | accepted: PROVED |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/core/src/twkb.ts:380` | `decodeSigned` | UNSUPPORTED_SYNTAX: this operator is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/geospatial/src/ellipsoid-helpers/nearest-surface.ts:14` | `nearestSurface` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/geospatial/src/ellipsoid-helpers/nearest-surface.ts:129` | `offset` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/geospatial/src/ellipsoid-helpers/nearest-surface.ts:144` | `sumError` | accepted: PROVED |
| visgl/math.gl | `fef167e1eb75` | MIT | `modules/geospatial/src/ellipsoid-helpers/nearest-surface.ts:148` | `productError` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| motiondivision/motion | `95c12c662daf` | MIT | `packages/framer-motion/src/animation/sequence/utils/calc-repeat-duration.ts:1` | `calculateRepeatDuration` | accepted: PROVED |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:3` | `add` | UNSUPPORTED_SYNTAX: destructuring is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:7` | `sub` | UNSUPPORTED_SYNTAX: destructuring is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:11` | `smul` | UNSUPPORTED_SYNTAX: destructuring is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:15` | `norm` | UNSUPPORTED_SYNTAX: destructuring is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:19` | `rot` | UNSUPPORTED_SYNTAX: destructuring is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:27` | `plerp` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:31` | `lerp` | accepted: PROVED |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:35` | `angle` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:42` | `normAngle` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:46` | `mag` | UNSUPPORTED_SYNTAX: destructuring is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:50` | `dist` | UNSUPPORTED_SYNTAX: destructuring is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:54` | `getCircleAndPerpendicularLineIntersectionsAtPoint` | UNSUPPORTED_SYNTAX: ArrayLiteralExpression is not supported |
| excalidraw/excalidraw | `c2afe49b0c37` | MIT | `packages/laser-pointer/src/math.ts:84` | `distancePointToSegment` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| facebook/lexical | `3919cadbcf5d` | MIT | `packages/lexical-playground/src/plugins/AutocompleteExtension/detectLanguage.ts:13` | `isHangul` | accepted: PROVED |
| facebook/lexical | `3919cadbcf5d` | MIT | `packages/lexical-playground/src/plugins/AutocompleteExtension/detectLanguage.ts:22` | `isJapaneseKana` | accepted: PROVED |
| facebook/lexical | `3919cadbcf5d` | MIT | `packages/lexical-playground/src/plugins/AutocompleteExtension/detectLanguage.ts:30` | `isCJKIdeograph` | accepted: PROVED |
| facebook/lexical | `3919cadbcf5d` | MIT | `packages/lexical-playground/src/plugins/AutocompleteExtension/detectLanguage.ts:39` | `isZeroWidthOrControl` | accepted: PROVED |
| home-assistant/frontend | `bfc80fe1cfdd` | MIT (Microsoft, file header; repository Apache-2.0) | `src/common/string/filter/filter.ts:471` | `initArr` | UNSUPPORTED_SYNTAX: ArrayLiteralExpression is not supported |
| home-assistant/frontend | `bfc80fe1cfdd` | MIT (Microsoft, file header; repository Apache-2.0) | `src/common/string/filter/filter.ts:530` | `isEmojiImprecise` | accepted: PROVED |
| xtermjs/xterm.js | `196f7bca6f8c` | MIT | `src/browser/renderer/shared/RendererUtils.ts:15` | `isPowerlineGlyph` | TYPE_ERROR: TS2307: Cannot find module '@xterm/xterm' or its corresponding type declarations. |
| xtermjs/xterm.js | `196f7bca6f8c` | MIT | `src/browser/renderer/shared/RendererUtils.ts:22` | `isRestrictedPowerlineGlyph` | TYPE_ERROR: TS2307: Cannot find module '@xterm/xterm' or its corresponding type declarations. |
| xtermjs/xterm.js | `196f7bca6f8c` | MIT | `src/browser/renderer/shared/RendererUtils.ts:26` | `isNerdFontGlyph` | TYPE_ERROR: TS2307: Cannot find module '@xterm/xterm' or its corresponding type declarations. |
| xtermjs/xterm.js | `196f7bca6f8c` | MIT | `src/browser/renderer/shared/RendererUtils.ts:30` | `isBoxOrBlockGlyph` | TYPE_ERROR: TS2307: Cannot find module '@xterm/xterm' or its corresponding type declarations. |
| xtermjs/xterm.js | `196f7bca6f8c` | MIT | `src/browser/renderer/shared/RendererUtils.ts:34` | `isEmoji` | TYPE_ERROR: TS2307: Cannot find module '@xterm/xterm' or its corresponding type declarations. |
| xtermjs/xterm.js | `196f7bca6f8c` | MIT | `src/browser/renderer/shared/RendererUtils.ts:64` | `treatGlyphAsBackgroundColor` | TYPE_ERROR: TS2307: Cannot find module '@xterm/xterm' or its corresponding type declarations. |
| xtermjs/xterm.js | `196f7bca6f8c` | MIT | `src/browser/renderer/shared/RendererUtils.ts:94` | `computeNextVariantOffset` | TYPE_ERROR: TS2307: Cannot find module '@xterm/xterm' or its corresponding type declarations. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:25` | `isAroundZero` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:28` | `isNotAroundZero` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:34` | `cubicAt` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:43` | `cubicDerivativeAt` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:202` | `cubicProjectPoint` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:275` | `cubicLength` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:306` | `quadraticAt` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:314` | `quadraticDerivativeAt` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:362` | `quadraticExtremum` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:406` | `quadraticProjectPoint` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/core/curve.ts:474` | `quadraticLength` | TYPE_ERROR: TS18048: 't' is possibly 'undefined'. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/tool/color.ts:82` | `clampCssByte` | TYPE_ERROR: TS2564: Property 'key' has no initializer and is not definitely assigned in the constructor. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/tool/color.ts:87` | `clampCssAngle` | TYPE_ERROR: TS2564: Property 'key' has no initializer and is not definitely assigned in the constructor. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/tool/color.ts:92` | `clampCssFloat` | TYPE_ERROR: TS2564: Property 'key' has no initializer and is not definitely assigned in the constructor. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/tool/color.ts:112` | `cssHueToRgb` | TYPE_ERROR: TS2564: Property 'key' has no initializer and is not definitely assigned in the constructor. |
| ecomfe/zrender | `d1f66ef0f720` | BSD-3-Clause | `src/tool/color.ts:132` | `lerpNumber` | TYPE_ERROR: TS2564: Property 'key' has no initializer and is not definitely assigned in the constructor. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:29` | `align` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:36` | `roundDown` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:43` | `clamp` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:49` | `flushSubnormalNumberF64` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:54` | `isSubnormalNumberF64` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:59` | `flushSubnormalNumberF32` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:64` | `isSubnormalNumberF32` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:69` | `isFiniteF32` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:74` | `flushSubnormalNumberF16` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:79` | `isSubnormalNumberF16` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:84` | `isFiniteF16` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:118` | `nextAfterF64` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:191` | `nextAfterF32` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:272` | `nextAfterF16` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:340` | `oneULPF64` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:381` | `oneULPF32` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:446` | `oneULPF16` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:493` | `correctlyRoundedF64` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:533` | `correctlyRoundedF32` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:601` | `correctlyRoundedF16` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:784` | `lerp` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:807` | `lerpBigInt` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:847` | `linearRange` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:867` | `linearRangeBigInt` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:888` | `biasedRange` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:916` | `biasedRangeBigInt` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:953` | `scalarF32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1018` | `filteredScalarF32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1038` | `scalarF16Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1089` | `scalarF64Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1140` | `limitedScalarF64Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1239` | `vectorI32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1268` | `sparseVectorI32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1284` | `fullI32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1349` | `vectorU32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1378` | `sparseVectorU32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1393` | `fullU32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1453` | `vectorI64Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1485` | `sparseVectorI64Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1501` | `fullI64Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1582` | `vectorF32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1611` | `sparseVectorF32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1730` | `sparseMatrixF32Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1809` | `vectorF16Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1838` | `sparseVectorF16Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:1957` | `sparseMatrixF16Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2036` | `vectorF64Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2065` | `sparseVectorF64Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2184` | `sparseMatrixF64Range` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2203` | `multiplyMatrices` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2225` | `signExtend` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2235` | `quantizeToF32` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2240` | `quantizeToF16` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2248` | `quantizeToI32` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2262` | `quantizeToU32` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2275` | `quantizeToI64` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2286` | `isPowerOfTwo` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2295` | `gcd` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2309` | `lcm` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2347` | `cartesianProduct` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2404` | `flatten2DArray` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| gpuweb/cts | `4bb3570b7ec5` | BSD-3-Clause | `src/webgpu/util/math.ts:2496` | `absBigInt` | TYPE_ERROR: TS2307: Cannot find module '../../external/petamoriken/float16/float16.js' or its corresponding type declarations. |
| microsoft/TypeScript | `89f33179f436` | Apache-2.0 | `packages/typescript/src/api/node/msgpack.ts:19` | `binHeaderSize` | accepted: PROVED |
| microsoft/TypeScript | `89f33179f436` | Apache-2.0 | `packages/typescript/src/api/node/msgpack.ts:26` | `writeBinHeader` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| date-fns/date-fns | `a9739fb3e538` | MIT | `pkgs/core/src/parseISO/index.ts:260` | `dayOfISOWeekYear` | UNSUPPORTED_SYNTAX: NewExpression is not supported |
| date-fns/date-fns | `a9739fb3e538` | MIT | `pkgs/core/src/parseISO/index.ts:278` | `isLeapYearIndex` | UNSUPPORTED_TYPE: remainder does not accept number and number |
| date-fns/date-fns | `a9739fb3e538` | MIT | `pkgs/core/src/parseISO/index.ts:282` | `validateDate` | UNSUPPORTED_SYNTAX: ElementAccessExpression is not supported |
| date-fns/date-fns | `a9739fb3e538` | MIT | `pkgs/core/src/parseISO/index.ts:291` | `validateDayOfYearDate` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| date-fns/date-fns | `a9739fb3e538` | MIT | `pkgs/core/src/parseISO/index.ts:295` | `validateWeekDate` | accepted: PROVED |
| date-fns/date-fns | `a9739fb3e538` | MIT | `pkgs/core/src/parseISO/index.ts:299` | `validateTime` | accepted: PROVED |
| date-fns/date-fns | `a9739fb3e538` | MIT | `pkgs/core/src/parseISO/index.ts:318` | `validateTimezone` | accepted: PROVED |
| gcanti/fp-ts | `c0a6472121c6` | MIT | `src/function.ts:143` | `identity` | UNSUPPORTED_SYNTAX: TypeParameter is not supported here |
| gcanti/fp-ts | `c0a6472121c6` | MIT | `src/function.ts:155` | `constant` | UNSUPPORTED_SYNTAX: TypeParameter is not supported here |
| gcanti/fp-ts | `c0a6472121c6` | MIT | `src/function.ts:347` | `tuple` | UNSUPPORTED_SYNTAX: TypeParameter is not supported here |
| gcanti/fp-ts | `c0a6472121c6` | MIT | `src/function.ts:354` | `increment` | accepted: PROVED |
| gcanti/fp-ts | `c0a6472121c6` | MIT | `src/function.ts:361` | `decrement` | accepted: PROVED |
| gcanti/fp-ts | `c0a6472121c6` | MIT | `src/function.ts:736` | `not` | UNSUPPORTED_SYNTAX: TypeParameter is not supported here |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:30` | `rgbToHsl` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:67` | `hue2rgb` | UNSUPPORTED_SYNTAX: the only supported expression statements assign with = to a variable or a field |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:132` | `rgbToHsv` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:196` | `hexCharCode` | accepted: PROVED |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:201` | `channelToHex` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:221` | `rgbToHex` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:246` | `rgbaToHex` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:273` | `rgbaToArgbHex` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:286` | `cmykToRgb` | UNSUPPORTED_SYNTAX: an object literal may only be the whole value of a variable or of an assignment to a variable |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:299` | `rgbToCmyk` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:331` | `rgbToOklch` | UNSUPPORTED_SYNTAX: destructuring is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:356` | `oklchToRgb` | UNSUPPORTED_SYNTAX: an object literal may only be the whole value of a variable or of an assignment to a variable |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:386` | `gamutMapToSrgb` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:445` | `srgbToLinear` | UNSUPPORTED_SYNTAX: this operator is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:450` | `linearToSrgb` | UNSUPPORTED_SYNTAX: this operator is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:458` | `linearSrgbToOklab` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:477` | `oklabToLinearSrgb` | UNSUPPORTED_SYNTAX: ArrayLiteralExpression is not supported |
| scttcper/tinycolor | `4e07401e9c64` | MIT | `src/conversion.ts:508` | `numberInputToObject` | UNSUPPORTED_SYNTAX: an object literal may only be the whole value of a variable or of an assignment to a variable |
| material-foundation/material-color-utilities | `e7dd2e6b54aa` | Apache-2.0 | `typescript/score/score.ts:42` | `compare` | accepted: PROVED |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/geometry/polygon2-triangulate.ts:23` | `area2` | accepted: PROVED |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/geometry/polygon2-triangulate.ts:27` | `collinear` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/geometry/polygon2-triangulate.ts:32` | `intersectProp` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/geometry/polygon2-triangulate.ts:49` | `between` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| pmndrs/maath | `f8fbddcf2d07` | MIT | `src/geometry/polygon2-triangulate.ts:56` | `intersectSeg` | UNSUPPORTED_SYNTAX: CallExpression is not supported |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:19` | `isSameDay` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:28` | `isSameMonth` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:40` | `isSameYear` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:48` | `isEqualDay` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:53` | `isEqualMonth` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:58` | `isEqualYear` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:63` | `isEqualCalendar` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:113` | `compareDate` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:117` | `compareTime` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:121` | `timeToMs` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:202` | `getMinimumMonthInYear` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| adobe/react-spectrum | `5b5b089cd856` | Apache-2.0 | `packages/@internationalized/date/src/queries.ts:210` | `getMinimumDayInMonth` | TYPE_ERROR: TS7053: Element implicitly has an 'any' type because expression of type 'string' can't be used to index type 'DateTimeDuration'. |
| microsoft/vscode | 1.95.0 | MIT | `src/vs/base/common/numbers.ts` | `clamp` | UNSUPPORTED_SYNTAX: `Math.min(...)`, a method call |
| microsoft/vscode | 1.95.0 | MIT | `src/vs/base/common/numbers.ts` | `rot` | UNSUPPORTED_TYPE: `%` on `number` |
| microsoft/vscode | 1.95.0 | MIT | `src/vs/base/common/numbers.ts` | `isPointWithinTriangle` | UNSUPPORTED_TYPE: no written result type |
| paulmillr/noble-curves | 1.6.0 | MIT | `src/abstract/modular.ts` | `mod` | UNSUPPORTED_SYNTAX: `_0n`, a constant of the module |
| paulmillr/noble-curves | 1.6.0 | MIT | `src/abstract/modular.ts` | `pow` | UNSUPPORTED_SYNTAX: `throw`, then `_0n` and `&` |
| paulmillr/noble-curves | 1.6.0 | MIT | `src/abstract/modular.ts` | `pow2` | UNSUPPORTED_SYNTAX: `power--`, `*=`, `%=` |
| paulmillr/noble-curves | 1.6.0 | MIT | `src/abstract/modular.ts` | `invert` | UNSUPPORTED_SYNTAX: `throw`, then the comma operator |
