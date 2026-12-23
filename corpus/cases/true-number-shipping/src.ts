export function f(weight: number, distance: number): number {
  if (weight === 0) {
    return 0;
  }
  let cost = weight * 2;
  if (distance > 100) {
    if (weight > 10) {
      cost = cost + distance * 0.5;
    } else {
      cost = cost + 20;
    }
  }
  return cost;
}
