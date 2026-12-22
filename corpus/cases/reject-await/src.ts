export async function abs(x: bigint): Promise<bigint> {
  const y = await x;
  return y < 0n ? -y : y;
}
