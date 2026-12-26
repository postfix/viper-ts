// One wrong form for each rule of strings and tagged values: the right program has the right verdict of each
// claim and the changed one the other verdict, which shows that the claim depends on the form of the rule
// (doc/viper-ts-strings-design.md, "Tests").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { lowerControl, type Controlled } from '../unit/fixtures/controlled.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 600_000 };

const SOURCE = `interface C { s: string; t: string }
interface N { v: bigint }
interface M { w: bigint | null }
export function lit(): string { return "ab"; }
export function eq(x: string, y: string): boolean { return x === y; }
export function ne(x: string, y: string): boolean { return x !== y; }
export function cond(b: boolean, x: string, y: string): string { return b ? x : y; }
export function declare(x: string): string { let y: string = x; return y; }
export function assign(x: string): string { let y: string = "a"; y = x; return y; }
export function ret(x: string): string { return x; }
export function read(c: C): string { const u = c.t; return c.s; }
export function write(c: C, x: string): string { c.s = x; return x; }
export function g1(s: string, t: string): string { return s; }
export function call(x: string): string { const r: string = g1(x, "b"); return r; }
export function g3(s: string): string { return s; }
export function back(x: string): string { const r: string = g3(x); return r; }
export function init(x: string): string { const c: C = { s: x, t: "b" }; return c.s; }
export function nul(): bigint | null { return null; }
export function und(): bigint | undefined { return undefined; }
export function teq(a: number | null, b: number | null): boolean { return a === b; }
export function tne(a: number | null, b: number | null): boolean { return a !== b; }
export function tcond(p: boolean, a: bigint | null, b: bigint | null): bigint | null { return p ? a : b; }
export function tdeclare(x: bigint | null): bigint | null { let y: bigint | null = x; return y; }
export function tassign(x: bigint | null): bigint | null { let y: bigint | null = 1n; y = x; return y; }
export function tret(x: bigint | null): bigint | null { return x; }
export function wrap(x: bigint): bigint | null { return x; }
export function g2(a: bigint | null, b: bigint | null): bigint | null { return a; }
export function tcall(x: bigint | null): bigint | null { const r: bigint | null = g2(x, null); return r; }
export function g4(a: bigint | null): bigint | null { return a; }
export function tback(x: bigint | null): bigint | null { const r: bigint | null = g4(x); return r; }
export function tinit(x: bigint | null): bigint { if (x === null) return 1n; const c: N = { v: x }; return c.v; }
export function narrow(x: bigint | null): bigint | null { return x; }
export function union(s: "a" | "b"): string { return s; }
export function converted(s: string): number { return s.length; }
export function compared(s: string): boolean { return s.length === 2; }
export function joined(x: string, y: string): string { return x + y; }
export function appended(x: string, y: string): string { let t = x; t += y; return t; }
export function tread(m: M): bigint | null { return m.w; }
export function twrite(m: M, x: bigint | null): boolean { m.w = x; return true; }
export function tmade(x: bigint | null): bigint | null { const m: M = { w: x }; return m.w; }
export function tdomain(m: M): boolean { return true; }`;

interface Fault { symbol: string; claim: string; form: string; wrong: string; more?: Partial<Controlled> }

// By function, in the order of the source. The comment is the rule.
const FAULTS: Fault[] = [
  // literal-string
  { symbol: 'lit', claim: 'result === "ab"', form: 'js_unit(98)', wrong: 'js_unit(99)' },
  // equal-string
  { symbol: 'eq', claim: 'result === (x === y)', form: 't0 := (v0_x == v1_y)', wrong: 't0 := (js_str_len(v0_x) == js_str_len(v1_y))' },
  // not-equal-string
  { symbol: 'ne', claim: 'result === (x !== y)', form: 't0 := (v0_x != v1_y)', wrong: 't0 := (v0_x == v1_y)' },
  // conditional-string
  { symbol: 'cond', claim: 'result === (b ? x : y)', form: 't0 := (v0_b ? v1_x : v2_y)', wrong: 't0 := (v0_b ? v2_y : v1_x)' },
  // declare-string
  { symbol: 'declare', claim: 'result === x', form: '  v1_y := v0_x\n', wrong: '' },
  // assign-string
  { symbol: 'assign', claim: 'result === x', form: '  v1_y := v0_x\n', wrong: '' },
  // return-string
  { symbol: 'ret', claim: 'result === x', form: '  r_result := v0_x\n', wrong: '' },
  // read-field-string
  { symbol: 'read', claim: 'result === c.s', form: 't0 := v0_c.f0_s', wrong: 't0 := v0_c.f1_t', more: { effects: ['r c.s', 'r c.t'] } },
  // write-field-string
  { symbol: 'write', claim: 'c.s === x', form: '  v0_c.f0_s := v1_x\n', wrong: '', more: { effects: ['w c.s'] } },
  // return-string
  { symbol: 'g1', claim: 'result === s', form: 'r_result := v0_s', wrong: 'r_result := v1_t' },
  // argument-string
  { symbol: 'call', claim: 'result === x', form: 'm0_g1(v0_x, js_str_one(js_unit(98)))', wrong: 'm0_g1(js_str_one(js_unit(98)), v0_x)' },
  // return-string
  { symbol: 'g3', claim: 'result === s', form: '  r_result := v0_s\n', wrong: '' },
  // call-string
  { symbol: 'back', claim: 'result === x', form: '  v1_r := t0\n', wrong: '' },
  // initial-field-string
  { symbol: 'init', claim: 'result === x', form: 't0.f0_s := v0_x', wrong: 't0.f0_s := js_str_one(js_unit(98))' },
  // literal-null
  { symbol: 'nul', claim: 'result === null', form: 'r_result_t := 1', wrong: 'r_result_t := 2' },
  // literal-undefined
  { symbol: 'und', claim: 'result === undefined', form: 'r_result_t := 2', wrong: 'r_result_t := 1' },
  // equal-tagged
  { symbol: 'teq', claim: 'result === (a === b)', form: '(v0_a_t != 0 ? true : js_num_eq(v0_a, v1_b)) : false)\n  r_result', wrong: '(v0_a_t != 0 ? false : js_num_eq(v0_a, v1_b)) : false)\n  r_result' },
  // not-equal-tagged
  { symbol: 'tne', claim: 'result === (a !== b)', form: '(!js_num_eq(v0_a, v1_b))) : true)\n  r_result', wrong: '(!js_num_eq(v0_a, v1_b))) : false)\n  r_result' },
  // conditional-tagged
  { symbol: 'tcond', claim: 'result === (p ? a : b)', form: 't0_t := (v0_p ? v1_a_t : v2_b_t)', wrong: 't0_t := (v0_p ? v2_b_t : v1_a_t)' },
  // declare-tagged
  { symbol: 'tdeclare', claim: 'result === x', form: '  v1_y_t := v0_x_t\n', wrong: '' },
  // assign-tagged
  { symbol: 'tassign', claim: 'result === x', form: '  v1_y_t := v0_x_t\n', wrong: '' },
  // return-tagged
  { symbol: 'tret', claim: 'result === x', form: '  r_result := v0_x\n', wrong: '  r_result := 0\n' },
  // wrap-tagged
  { symbol: 'wrap', claim: 'result === x', form: 'r_result_t := 0', wrong: 'r_result_t := 1' },
  // return-tagged
  { symbol: 'g2', claim: 'result === a', form: 'r_result_t := v0_a_t', wrong: 'r_result_t := v1_b_t' },
  // argument-tagged
  { symbol: 'tcall', claim: 'result === x', form: 'm0_g2(v0_x_t, v0_x, 1, 0)', wrong: 'm0_g2(1, v0_x, 1, 0)' },
  // return-tagged
  { symbol: 'g4', claim: 'result === a', form: '  r_result_t := v0_a_t\n', wrong: '' },
  // call-tagged
  { symbol: 'tback', claim: 'result === x', form: '  v1_r_t := t0_t\n', wrong: '' },
  // initial-field-tagged
  { symbol: 'tinit', claim: 'result === x', form: 't2.f0_v := t1', wrong: 't2.f0_v := 0', more: { requires: ['x !== null'] } },
  // narrow
  { symbol: 'narrow', claim: 'result * 0n === 0n', form: 'js_narrow_int(r_result_t, r_result)', wrong: 'js_narrow_int(0, r_result)' },
  // the domain of a literal union, which is an assumption
  { symbol: 'union', claim: 'result === "a" || result === "b"', form: '  requires (v0_s == js_str_one(js_unit(97)) || v0_s == js_str_one(js_unit(98)))\n', wrong: '' },
  // length-string
  { symbol: 'converted', claim: 'result === s.length', form: 't0 := js_num_u(js_bits64(js_str_len(v0_s)))', wrong: 't0 := js_num_u(js_bits64(0))' },
  // length-string, compared on integers
  { symbol: 'compared', claim: 'result === (s.length === 2)', form: 't0 := (js_str_len(v0_s) == 2)', wrong: 't0 := (js_str_len(v0_s) == 3)' },
  // add-string
  { symbol: 'joined', claim: 'result === x + y', form: 't0 := js_str_cat(v0_x, v1_y)', wrong: 't0 := js_str_cat(v1_y, v0_x)' },
  // add-assign-string
  { symbol: 'appended', claim: 'result === x + y', form: ':= js_str_cat(v2_t, v1_y)', wrong: ':= js_str_cat(v1_y, v2_t)' },
  // read-field-tagged
  { symbol: 'tread', claim: 'result === m.w', form: 't0_t := v0_m.f0t_w', wrong: 't0_t := 1', more: { effects: ['r m.w'] } },
  // write-field-tagged
  { symbol: 'twrite', claim: 'm.w === x', form: 'v0_m.f0t_w := v1_x_t', wrong: 'v0_m.f0t_w := 1', more: { effects: ['w m.w'] } },
  // initial-field-tagged, of a field that can be null
  { symbol: 'tmade', claim: 'result === x', form: '.f0t_w := v0_x_t', wrong: '.f0t_w := 1' },
  // the domain of a field that can be null, which is an assumption
  { symbol: 'tdomain', claim: 'm.w !== undefined', form: '  requires (v0_m.f0t_w == 0 || v0_m.f0t_w == 1)\n', wrong: '', more: { effects: ['r m.w'] } },
];

// The claim of `narrow` is rejected: nothing says that the result is a bigint. Every other claim is true.
const REJECTED = ['m_narrow'];

async function rejected(name: string, programs: FunctionIr[], edit?: (method: string, fn: FunctionIr) => string): Promise<string[]> {
  const { text } = together(programs, edit);
  const got = await run(folder, name, text);
  assert.ok(got.outcome === 'success' || got.outcome === 'verification_failure', got.log.toString() + text);
  return [...new Set(got.result!.errors.map(({ member }) => member!))].sort();
}

test('a wrong form of each rule of strings and tagged values changes the verdict of its claim', LIMIT, async () => {
  const programs = await lowerControl(SOURCE, FAULTS.map(({ symbol, claim, more }) => ({ symbol, ensures: [claim], ...more })));
  const members = FAULTS.map(({ symbol }) => `m_${symbol}`);
  assert.deepEqual(await rejected('right', programs), REJECTED);
  const changed = await rejected('wrong', programs, (method, fn) => {
    const { form, wrong } = FAULTS.find(({ symbol }) => symbol === fn.name)!;
    assert.ok(method.includes(form), `${form} is not in\n${method}`);
    return method.replace(form, () => wrong);
  });
  assert.deepEqual(changed, members.filter((member) => !REJECTED.includes(member)).sort());
});
