interface Account { balance: bigint; open: boolean; owner: string }

export function f(a: Account, n: bigint): bigint {
  if (a.open && n > 0n) {
    a.balance = a.balance + n;
  }
  return a.balance;
}
