console.log("loaded");

export function id(x) {
  process.stdout.write("not a result\n");
  process.stdout.write('{"index": 0, "returned": {"type": "bigint", "value": "1"}, "extra": true}\n');
  return x;
}
