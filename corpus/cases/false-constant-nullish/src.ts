const NONE = null;
const MISSING = undefined;

export function none(b: boolean, x: bigint): bigint | null {
  return b ? x : NONE;
}

export function missing(b: boolean, x: bigint): bigint | undefined {
  return b ? x : MISSING;
}
