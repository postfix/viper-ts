export function f(price: number, percent: number): number {
  let discount = price * percent / 100;
  if (discount > 50) {
    discount = 50;
  }
  return price - discount;
}
