import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeProof } from '../../src/silver/obligations.ts';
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
