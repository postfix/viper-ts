import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followType, readArrayType, type Known } from '../../src/frontend/records.ts';
import { folder, MODULE, opened } from './helpers/project.ts';

test('written array types retain their element domains and compare the whole domain in a tuple', async (t) => {
  const source = `
type Maybe = bigint | null;
type Choice = "y" | "x";
export function f(a: Maybe[], b: readonly [Choice, "x" | "y"], c: [Maybe, bigint]): number {
  return a.length + b.length + c.length;
}`;
  const project = await opened(t, folder(t, { ...MODULE, 'src/main.ts': source }));
  const { node, checker, readable, isLibrary } = await project.target('src/main.ts', 'f');
  const known: Known = new Map();
  const domains = await project.analyze(async () => {
    return await Promise.all(node.parameters.map(async (parameter) => {
      const type = await followType(parameter.type!, checker, known, readable);
      assert.equal(type?.kind, 'array');
      return await readArrayType(type, checker, known, readable, isLibrary!);
    }));
  });
  assert.deepEqual(domains, [
    { element: 'bigint', nullable: ['null'] },
    { element: 'string', literals: ['0078', '0079'], length: 2 },
    { cause: 'a tuple needs one or more members of one type, none optional, a rest member or named' },
  ]);
});
