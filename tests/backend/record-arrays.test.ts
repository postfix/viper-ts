import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from "node:module";
import { test } from 'node:test';
import { judgeProof } from '../../src/silver/obligations.ts';
import { lowerControl } from '../unit/fixtures/controlled.ts';
import { lower } from '../unit/fixtures/lowered.ts';
import { run, together } from './fixtures/together.ts';
import { temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();
const LIMIT = { timeout: 900_000 };

test('a record array read needs a field effect in addition to the element reference', LIMIT, async () => {
  const programs = await lower(`
type Cell = { value: bigint };
export function allowed(a: [Cell]): bigint { const c = a[0]; return c.value; }
export function refused(a: [Cell]): bigint { const c = a[0]; return c.value; }
`, [
    { symbol: 'allowed', effects: ['r a.[].value'] },
    { symbol: 'refused', effects: ['r a.[]'] },
  ], { recordArrays: true });
  const { text, obligations } = together(programs);
  const checked = await run(folder, 'record-array-field-effect', text);
  assert.equal(checked.outcome, 'verification_failure', JSON.stringify(checked.result));
  const judged = judgeProof(obligations, checked);
  assert.deepEqual(judged.unmatched, []);
  assert.deepEqual(judged.obligations.flatMap(({ kind, state }, i) => state === 'REJECTED' ? [[obligations[i]!.member, kind]] : []),
    [['m_refused', 'read_effect']]);
});

test('an array parameter may store an entry record but cannot expose a new record', LIMIT, async () => {
  const names = ['existing', 'created'];
  const programs = await lower(
    names.map((name) => `export function ${name}(a: [bigint], p: { value: bigint }): bigint {
      const o = { value: 5n };
      a[0] = 0n;
      return o.value;
    }`).join('\n'),
    names.map((symbol) => ({ symbol, effects: ['w a.[]'] })),
  );
  for (const fn of programs) {
    const write = fn.body.find((statement) => statement.kind === 'write-element');
    assert.ok(write?.kind === 'write-element');
    const parameter = fn.parameters[0]!;
    Object.assign(parameter, { type: 'record[]', fields: ['value'] });
    write.array.type = parameter.type;
    const variable = fn.name === 'existing' ? fn.parameters[1]! : fn.locals.find(({ name }) => name === 'o')!;
    write.value = { kind: 'variable', variable, type: variable.type, span: write.value.span };
  }
  const { text, obligations } = together(programs);
  const checked = await run(folder, 'record-array-escape', text);
  assert.equal(checked.outcome, 'verification_failure', JSON.stringify(checked.result));
  const judged = judgeProof(obligations, checked);
  assert.deepEqual(judged.unmatched, []);
  assert.deepEqual(judged.obligations.flatMap(({ kind, state }, i) => state === 'REJECTED' ? [[obligations[i]!.member, kind]] : []),
    [['m_created', 'record_escape']]);
});

test('a modular call borrows the record-set form for an ordinary record callee', LIMIT, async () => {
  const programs = await lowerControl(`
type Cell = { value: bigint };
export function step(p: Cell): bigint { return p.value; }
export function allowed(a: [Cell]): bigint { const c = a[0]; return step(c); }
export function refused(a: [Cell]): bigint { const c = a[0]; return step(c); }
`, [
    { symbol: 'step', effects: ['r p.value'], ensures: ['result === p.value'] },
    { symbol: 'allowed', effects: ['r a.[].value'] },
    { symbol: 'refused', effects: ['r a.[]'] },
  ], { recordArrays: true });
  const { text, obligations } = together(programs);
  const result = await run(folder, 'record-array-call', text);
  assert.equal(result.outcome, 'verification_failure', JSON.stringify(result.result));
  const judged = judgeProof(obligations, result);
  assert.deepEqual(judged.unmatched, []);
  assert.deepEqual(judged.obligations.flatMap(({ kind, state }, i) => state === 'REJECTED'
    ? [[obligations[i]!.member, kind]] : []), [['m_refused', 'call_effect']], JSON.stringify(result.result?.errors));
});

test('a loop carries permission for a record reached through an array', LIMIT, async () => {
  const names = ['allowed', 'refused'];
  const programs = await lowerControl(`
type Cell = { value: bigint };
${names.map((name) => `export function ${name}(a: [Cell], once: boolean): bigint {
  const c = a[0];
  let go = once;
  while (go) { c.value = 1n; go = false; }
  return c.value;
}`).join('\n')}
`, [
    { symbol: 'allowed', effects: ['w a.[].value'], invariants: [['true']] },
    { symbol: 'refused', effects: ['r a.[].value'], invariants: [['true']] },
  ], { recordArrays: true });
  const { text, obligations } = together(programs);
  const result = await run(folder, 'record-array-loop', text);
  assert.equal(result.outcome, 'verification_failure', JSON.stringify(result.result));
  const judged = judgeProof(obligations, result);
  assert.deepEqual(judged.unmatched, []);
  assert.deepEqual(judged.obligations.flatMap(({ kind, state }, i) => state === 'REJECTED'
    ? [[obligations[i]!.member, kind]] : []), [['m_refused', 'write_effect']]);
});

test('each modular array field write checks its own argument and index', LIMIT, async () => {
  const programs = await lowerControl(`
type Cell = { value: bigint };
export function step(a: [Cell]): bigint { const c = a[0]; c.value = 1n; return 0n; }
export function allowed(a: [Cell], b: [Cell]): bigint { step(a); return step(b); }
export function refused(a: [Cell], b: [Cell]): bigint { step(a); return step(b); }
`, [
    { symbol: 'step', effects: ['w a.[].value'] },
    { symbol: 'allowed', effects: ['w a.[].value', 'w b.[].value'] },
    { symbol: 'refused', effects: ['w a.[].value', 'r b.[].value'] },
  ], { recordArrays: true });
  const { text, obligations } = together(programs);
  const result = await run(folder, 'record-array-separate-call-checks', text);
  assert.equal(result.outcome, 'verification_failure', JSON.stringify(result.result));
  const judged = judgeProof(obligations, result);
  assert.deepEqual(judged.unmatched, [], JSON.stringify(result.result?.errors));
  assert.deepEqual(judged.obligations.flatMap(({ kind, state }, i) => state === 'REJECTED'
    ? [[obligations[i]!.member, kind]] : []), [['m_refused', 'call_effect'], ['m_refused', 'record_frame']]);
});

test('a direct record-array field update reads its receiver once and preserves the old field for contracts', LIMIT, async () => {
  const programs = await lowerControl(`
type Cell = { value: bigint };
export function allowed(a: [Cell]): bigint { a[0]!.value += 1n; return a[0].value; }
export function refused(a: [Cell]): bigint { a[0]!.value += 2n; return a[0].value; }
`, ['allowed', 'refused'].map((symbol) => ({
    symbol, effects: ['w a.[].value'], ensures: ['result === old(a[0].value) + 1n'],
  })), { recordArrays: true });
  const { text, obligations } = together(programs);
  const result = await run(folder, 'record-array-direct-field-update', text);
  assert.equal(result.outcome, 'verification_failure', JSON.stringify(result.result));
  const judged = judgeProof(obligations, result);
  assert.deepEqual(judged.unmatched, [], JSON.stringify(result.result?.errors));
  assert.deepEqual(judged.obligations.flatMap(({ kind, state }, i) => state === 'REJECTED'
    ? [[obligations[i]!.member, kind]] : []), [['m_refused', 'postcondition']]);
});

test('a local record array can store a newly allocated record and read its field', LIMIT, async () => {
  const programs = await lower(`
type Cell = { value: bigint };
export function f(p: Cell, choose: boolean): bigint {
  const a: [Cell] = [p];
  const b: [Cell] = [p];
  const c = choose ? a : b;
  const fresh = { value: 5n };
  c[0] = fresh;
  return c[0].value;
}
`, [{ symbol: 'f', ensures: ['result === 5n'] }], { recordArrays: true });
  const { text } = together(programs);
  const result = await run(folder, 'record-array-local-allocation', text);
  assert.equal(result.outcome, 'success', JSON.stringify(result.result?.errors));
});

test('record-array reads, writes and literals agree with Node and reject changed references', LIMIT, async () => {
  const source = `
type Cell = { value: bigint };
export function read(a: [Cell], p: Cell): bigint { return a[0].value; }
export function write(a: [Cell], p: Cell, q: Cell): bigint { a[0] = p; return a[0].value; }
export function initial(p: Cell, q: Cell): bigint { const a: [Cell] = [p]; return a[0].value; }
`;
  const javascript = stripTypeScriptTypes(source).replace(/\bexport /g, '');
  const functions = new Function(`${javascript}\nreturn {read, write, initial};`)() as Record<string, (...args: unknown[]) => unknown>;
  const p = { value: 5n };
  const q = { value: 7n };
  const a = [{ value: 8n }];
  assert.equal(functions.read!(a, p), 8n);
  assert.equal(functions.write!(a, p, q), 5n);
  assert.equal(a[0], p);
  assert.equal(functions.initial!(p, q), 5n);
  const programs = await lower(source, [
    { symbol: 'read', requires: ['a[0].value === 8n', 'p.value === 5n'], ensures: ['result === 8n'],
      effects: ['r a.[].value', 'r p.value'] },
    { symbol: 'write', requires: ['p.value === 5n', 'q.value === 7n'], ensures: ['result === 5n'],
      effects: ['w a.[]', 'r p.value', 'r q.value'] },
    { symbol: 'initial', requires: ['p.value === 5n', 'q.value === 7n'], ensures: ['result === 5n'],
      effects: ['r p.value', 'r q.value'] },
  ], { recordArrays: true });
  const clean = await run(folder, 'record-array-node', together(programs).text);
  assert.equal(clean.outcome, 'success', JSON.stringify(clean.result?.errors));
  const wrong = together(programs, (method, fn) => {
    const changed = fn.name === 'read'
      ? method.replace(/^(  t\d+ := )js_slot\([^\n]+\.js_el_record$/m, '$1v1_p')
      : method.replace(/^(  js_slot\([^\n]+\.js_el_record := )v(\d+)_p$/m, (_, prefix: string, index: string) =>
        `${prefix}v${Number(index) + 1}_q`);
    assert.notEqual(changed, method, fn.name);
    return changed;
  });
  const broken = await run(folder, 'record-array-node-changed', wrong.text);
  assert.equal(broken.outcome, 'verification_failure');
  const judged = judgeProof(wrong.obligations, broken);
  assert.deepEqual(judged.unmatched, [], JSON.stringify(broken.result?.errors));
  assert.deepEqual(judged.obligations.flatMap(({ kind, state }, i) => state === 'REJECTED'
    ? [[wrong.obligations[i]!.member, kind]] : []).sort(),
  [['m_initial', 'postcondition'], ['m_read', 'postcondition'], ['m_write', 'postcondition']]);
});

test('a record-set loop preserves fresh fields and checks local array field reads in invariants', LIMIT, async () => {
  const programs = await lowerControl(`
type Cell = { value: bigint };
export function allowed(a: [Cell], once: boolean): bigint {
  const alias = a;
  const fresh = { value: 7n };
  let go = once;
  while (go) { go = false; }
  return fresh.value;
}
export function refused(a: [Cell], p: Cell, once: boolean): bigint {
  const alias = a;
  let go = once;
  while (go) { go = false; }
  return p.value;
}
`, [
    { symbol: 'allowed', effects: ['r a.[].value'], invariants: [['alias[0].value === alias[0].value']], ensures: ['result === 7n'] },
    { symbol: 'refused', effects: ['r a.[]', 'r p.value'], invariants: [['alias[0].value === alias[0].value']] },
  ], { recordArrays: true });
  const { text, obligations } = together(programs);
  const result = await run(folder, 'record-array-local-loop-read', text);
  assert.equal(result.outcome, 'verification_failure');
  const judged = judgeProof(obligations, result);
  assert.deepEqual(judged.unmatched, [], JSON.stringify(result.result?.errors));
  const refuted = judged.obligations.flatMap(({ kind, state }, i) => state === 'REJECTED' ? [[obligations[i]!.member, kind]] : []);
  assert.ok(refuted.some(([member, kind]) => member === 'm_refused' && kind === 'contract_read_effect'), JSON.stringify(refuted));
  assert.ok(refuted.every(([member]) => member === 'm_refused'), JSON.stringify(refuted));
});
