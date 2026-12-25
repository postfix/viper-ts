declare const module: { exports: unknown };
export { count } from "../count.js";
module.exports = { count: (n: bigint): bigint => n + 1n };
