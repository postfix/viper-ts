// p cannot be a target (TARGET_NOT_FOUND), so f has the same code whether the call rule or the missing
// target refuses it. The message of the rule is checked by the test "no callee: two signatures before the body" in
// tests/unit/calls.test.ts.
function p(x: bigint): bigint;
function p(x: boolean): boolean;
function p(x: bigint | boolean): bigint | boolean {
  return x;
}

export function f(n: bigint): bigint {
  return p(n);
}
