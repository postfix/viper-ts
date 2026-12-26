export function abs(x) {
  return x < 0n ? -x : x;
}

export function not(b) {
  return !b;
}

export function quotient(a, b) {
  return a / b;
}

// One way to fail for each special input, and 6 takes longer than the limits of
// the design. A wait uses no processor time.
export function mixed(x) {
  if (x === 6n) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45000);
  if (x === 7n) return Symbol("text");
  if (x === 8n) return 10n ** 10n ** 10n;
  if (x === 9n) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  return x;
}

// Each call gives a line of more than 1 MiB.
export function long(x) {
  throw new Error(`${x} ${"x".repeat(1 << 20)}`);
}

export { abs as "then" };
