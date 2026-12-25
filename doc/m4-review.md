# Viper-TS M4: reviews

The reviews that `doc/viper-ts-m4-design.md` asks for under "The conditions of a v1 release". Each reviewer wrote none of the code.

## Soundness review

**Result: PASS, no findings.** The code reviewed is commit bf60a39. The reviewer looked for a way to a false `PROVED`.

| What was tried | Scope | Result |
|---|---|---|
| The emitted program against Node, on random functions | 7,680 functions with 12,583 loops and 19,872 calls, 34.4 million clause checks | 0 differences |
| False claims given to the real prover | 1,284 claims about 140 functions | 1,215 rejected, 69 without an answer, 0 proved |
| Whole runs of `verify` | 98 targets, 32 with a false claim | 20 `VIOLATION`, each confirmed in Node |
| Clause shapes that might fail the tool | 172 | 0 tool errors |
| Forged answers of the prover | 60 | never `PROVED` |
| Planted faults, to test the test programs themselves | 2 | both found |

**Not covered:**

*   Functions with `number` got less prover time than those with `bigint`.
*   Large functions were compared with Node but not proved.
*   Calls through imports were attacked separately: more than 3,000 accepted random projects. One finding, two projects with one output file, is fixed in ee58416.

**Changed after this review.** A loop now also gets the permission line of a record variable whose name an inner block hides. Before, a true contract of such a function ended `TOOL_ERROR`; no false contract was proved by it. A change outside `doc/` that a review asks for, or that follows one, is part of the content of the recorded runs.

**A later review**, of the commit that added those lines (c7ad951), found that the frame line of a local or copy was not inductive when an earlier record that the loop assigns can be the same object: a true contract ended `NOT_PROVED`, also for a record that no inner block hides. The line now compares such a variable with the record parameters and the writers only. No false claim was proved by the old line or the new one.

## Security review

The review checked the sandbox, the worker, the table of modules, the names of callees and the checks of the receipt against section 9 of the spec. It had three findings of medium and three of low severity. All six are fixed, in 98f9730, 6b5f96e and 8276b53.

## Known limits

*   `while (true)` proves `ensures` `false`, because the claim holds only for a run that ends. The receipt lists the loop under the assumption `loops-may-not-end`.
*   A function with three records of three or four fields can be slow to prove, and then ends `INCONCLUSIVE`.
