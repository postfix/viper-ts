const LIMITS = { max: 10n };

export function f(x: bigint): bigint {
  return x + LIMITS.max;
}
