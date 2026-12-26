const STEP = 2n;
const BACK = -3n as const;
const ON = true;
const OFF = false;
const HALF = 0.5;
const ZERO = -0;
const NAME = "a";
const NONE = null;
const MISSING = undefined;

export function add(x: bigint): bigint {
  return x + STEP + BACK;
}

export function step(x: bigint): bigint {
  return x + STEP;
}

export function own(STEP: bigint): bigint {
  return STEP;
}

export function pass(x: bigint): bigint {
  return own(x);
}

export function on(): boolean {
  return ON;
}

export function off(): boolean {
  return OFF;
}

export function half(x: number): number {
  return x * HALF;
}

export function zero(): number {
  return ZERO;
}

export function name(): string {
  return NAME;
}

export function none(b: boolean, x: bigint): bigint | null {
  return b ? x : NONE;
}

export function missing(b: boolean, x: bigint): bigint | undefined {
  return b ? x : MISSING;
}
