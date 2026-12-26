// What Silicon reports for a clause that is not well-defined by itself, which the rule of well_formed reads.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runRunner } from '../../src/backend/runner.ts';
import { hostTools, temporaryFolder } from './helpers/tools.ts';

const folder = temporaryFolder();

test('an ill-formed clause is reported as not.wellformed at a position inside it', { timeout: 900_000 }, async () => {
  const path = join(folder, 'program.vpr');
  writeFileSync(path, 'field f: Int\nmethod m(x: Ref, b: Int)\n  requires acc(x.f)\n  ensures 1 / b == 1 / b\n{\n}\n' +
    'method n(x: Ref)\n  requires x.f > 0\n{\n}\n');
  const { outcome, result } = await runRunner({ ...hostTools(), programPath: path, workDir: folder, timeoutMs: 120_000 });
  assert.equal(outcome, 'verification_failure');
  assert.deepEqual(result!.errors.map(({ kind, reason, start }) => `${start!.line} ${kind} ${reason}`).sort(),
    ['4 not.wellformed division.by.zero', '8 not.wellformed insufficient.permission']);
});
