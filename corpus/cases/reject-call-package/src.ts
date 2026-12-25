// p cannot be a target (TARGET_NOT_FOUND), so f has the same code whether the call rule or the missing
// target refuses it. The message of the rule is checked by the test "no callee: a package" in
// tests/unit/calls.test.ts.
import { p } from "pkg";

export function f(n: bigint): bigint {
  return p(n);
}
