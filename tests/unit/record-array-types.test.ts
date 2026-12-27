import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSource } from "./helpers/check.ts";
import { folder, MODULE, opened } from './helpers/project.ts';
import { followType, readArrayType, readRecordArrayType } from '../../src/frontend/records.ts';
import type { TypeNode } from 'typescript/ast';

const declaration = `interface Cell { value: bigint; label?: string }
type CellAlias = Cell;
interface Other { value: boolean }
export function f(a: CellAlias[], pair: [Cell, CellAlias], list: Array<CellAlias>, different: [Cell, Other],
  values: bigint[], nested: Cell[][]): number { return 0; }`;

test('reads record arrays and homogeneous record tuples through aliases', async (t) => {
  const root = folder(t, { ...MODULE, 'src/main.ts': declaration });
  const project = await opened(t, root);
  const target = await project.target('src/main.ts', 'f');
  const found = await project.analyze(async () => {
    const read = async (node: TypeNode) => {
      const end = await followType(node, target.checker, new Map(), target.readable);
      assert.equal(end?.kind, 'array');
      if (end?.kind !== 'array') throw new Error('expected an array type');
      return readRecordArrayType(end, target.checker, new Map(), target.readable, target.isLibrary);
    };
    const array = await read(target.node.parameters[0]!.type!);
    const tuple = await read(target.node.parameters[1]!.type!);
    const list = await read(target.node.parameters[2]!.type!);
    const different = await read(target.node.parameters[3]!.type!);
    const values = await read(target.node.parameters[4]!.type!);
    const nested = await read(target.node.parameters[5]!.type!);
    const ordinary = await followType(target.node.parameters[0]!.type!, target.checker, new Map(), target.readable);
    assert.equal(ordinary?.kind, 'array');
    if (ordinary?.kind !== 'array') throw new Error('expected an array type');
    const refusedByValueReader = await readArrayType(ordinary, target.checker, new Map(), target.readable, target.isLibrary);
    return { array, tuple, list, different, values, nested, refusedByValueReader };
  });

  assert.ok('element' in found.array);
  assert.equal(found.array.length, undefined);
  assert.deepEqual([...found.array.element.members.keys()], ['value', 'label']);
  assert.ok('element' in found.tuple);
  assert.equal(found.tuple.length, 2);
  assert.deepEqual([...found.tuple.element.members.keys()], ['value', 'label']);
  assert.ok('element' in found.list);
  assert.deepEqual([...found.list.element.members.keys()], ['value', 'label']);
  assert.ok('cause' in found.different, 'tuple members with different record representations are refused');
  assert.ok('cause' in found.values, 'non-record array elements are refused');
  assert.ok('cause' in found.nested, 'nested arrays are refused');
  assert.ok('cause' in found.refusedByValueReader, 'the existing value-array reader still refuses records');
});

test('the subset carries a record array field through a local alias of an element', async () => {
  const found = await checkSource(`
type Cell = { value: bigint };
export function f(a: readonly Cell[]): bigint {
  const c = a[0]!;
  return c.value;
}
`, [{ root: 'a', elements: true, field: 'value' }], {}, { arrays: true, recordArrays: true });
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.parameters, [{ name: 'a', type: 'array', element: 'record', fields: [{ name: 'value', type: 'bigint' }] }]);
  assert.deepEqual(found.fields, [{ name: 'value', type: 'bigint' }]);
});
