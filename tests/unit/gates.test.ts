// The helper that opens the gates of a copy of the program opens all of them, also those for which
// semantics/qualification.json has no entry yet: else no corpus case of such a capability can run.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ALL_CAPABILITIES, openGatesOfCopy } from './helpers/gates.ts';

const REPOSITORY = join(import.meta.dirname, '../..');

test('every gate of a copy is open, as the copy itself reads it', async (t) => {
  const program = mkdtempSync(join(tmpdir(), 'viper-ts-gates-'));
  t.after(() => rmSync(program, { recursive: true, force: true }));
  for (const name of ['src', 'schemas', 'semantics', 'package.json']) cpSync(join(REPOSITORY, name), join(program, name), { recursive: true });
  symlinkSync(join(REPOSITORY, 'node_modules'), join(program, 'node_modules'));
  const own = readFileSync(join(REPOSITORY, 'semantics/qualification.json'), 'utf8');
  openGatesOfCopy(program);
  const { openCapabilities } = await import(pathToFileURL(join(program, 'src/frontend/capabilities.ts')).href) as
    typeof import('../../src/frontend/capabilities.ts');
  assert.deepEqual([...openCapabilities()].sort(), [...ALL_CAPABILITIES].sort());
  // The repository keeps its gates.
  assert.equal(readFileSync(join(REPOSITORY, 'semantics/qualification.json'), 'utf8'), own);
});
