// The subset has no iterable: an array literal, as here, a string and every other value that for-of
// takes is refused outside the loop too. What the loop itself adds is checked by the case "for of" of
// tests/unit/subset.test.ts.
export function f(n: bigint): bigint {
  for (const x of [n]) { }
  return 0n;
}
