interface Cell { value: bigint }
interface Box { inner: Cell }

export function f(a: Box): bigint {
  const c = a.inner;
  return 0n;
}
