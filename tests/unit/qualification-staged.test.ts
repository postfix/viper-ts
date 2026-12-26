import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Rule } from '../../src/lower/lower.ts';
import { entriesOf, inputs, read, references } from './helpers/qualification.ts';

const staged = JSON.parse(read('semantics/rules-closed.json').toString()).rules as Rule[];

test('staged rules map to Test262 areas, except the custom contract quantifiers', () => {
  const found = inputs();
  const rules = staged.map((rule) => ({ ...rule, cases: { true: [], false: [] } }));
  const entries = entriesOf(found, rules);
  for (const entry of entries) {
    const folders = entry.test262.folders;
    const rule = staged.find(({ id }) => id === entry.id)!;
    if (rule.capability === 'contract.quantifier') assert.deepEqual(folders, [], rule.id);
    else assert.ok(folders.length > 0, `${rule.id} has no Test262 folder`);
  }
  const maxSafeInteger = 'test/built-ins/Number/MAX_SAFE_INTEGER.js';
  assert.deepEqual(entries.find(({ id }) => id === 'number-max-safe-integer')!.test262.files,
    [maxSafeInteger]);
  const withNeighbor = {
    ...found,
    test262: {
      ...found.test262,
      files: [...found.test262.files, { file: 'test/built-ins/Number/other.js', cases: ['t262-true-number-max-safe-integer'] }],
    },
  };
  const maxRule = rules.find(({ id }) => id === 'number-max-safe-integer')!;
  assert.deepEqual(entriesOf(withNeighbor, [maxRule])[0]!.test262.files,
    ['test/built-ins/Number/MAX_SAFE_INTEGER.js']);
  const withoutMaxSafe = {
    ...found,
    test262: { ...found.test262, files: found.test262.files.filter(({ file }) => file !== maxSafeInteger) },
  };
  assert.ok(entriesOf(withoutMaxSafe, [maxRule])[0]!.missing.includes(`Test262 file not assessed: ${maxSafeInteger}`));
});

test('staged direct references name existing tests and each rule has its neighbor link', () => {
  const integrationReferences = new Set([
    'backend/operators-power.test.ts',
    'backend/builtins.test.ts',
    'backend/arrays.test.ts',
    'backend/control-faults.test.ts',
  ]);
  const changedBuiltins = { file: 'tests/backend/builtins.test.ts', test: 'Node built-in values reject changed identity and constant translations' };
  const changedArrays = { file: 'tests/backend/arrays.test.ts', test: 'array rules match Node and Silicon rejects each wrong emitted translation' };
  for (const rule of staged) {
    const { differential, adversarial, unsupportedNeighbor } = references(rule);
    if (rule.id === 'power' || rule.id === 'power-assign') {
      const reference = { file: 'tests/backend/operators-power.test.ts', test: 'Node bigint power and power assignment reject a changed square translation' };
      assert.deepEqual(differential, [reference], rule.id);
      assert.deepEqual(adversarial, [reference], rule.id);
    }
    if (['global-nan', 'global-infinity', 'number-max-safe-integer', 'object-is-bigint', 'object-is-boolean', 'object-is-record', 'object-is-string', 'object-is-tagged'].includes(rule.id)) {
      assert.deepEqual(differential, [changedBuiltins], rule.id);
      assert.deepEqual(adversarial, [changedBuiltins], rule.id);
    }
    if (rule.capability === 'heap.array') {
      assert.deepEqual(differential, [changedArrays], rule.id);
      assert.deepEqual(adversarial, [changedArrays], rule.id);
    }
    if (rule.id === 'function-value' || rule.id === 'default-import') {
      const functionTest = {
        file: 'tests/backend/control-faults.test.ts',
        test: rule.id === 'default-import'
          ? 'a default import is the function proved at its call site'
          : 'an exported function value is the function proved at its call site',
      };
      assert.deepEqual(differential, [functionTest], rule.id);
      assert.deepEqual(adversarial, [functionTest], rule.id);
    }
    for (const reference of [...differential, ...adversarial]) {
      if (integrationReferences.has(reference.file.slice('tests/'.length))) continue;
      assert.ok(read(reference.file).toString().includes(reference.test), `${rule.id}: ${reference.file} has no test ${reference.test}`);
    }
    assert.deepEqual(unsupportedNeighbor, rule.capability === 'contract.quantifier'
      ? [{ file: 'tests/unit/quantifiers.test.ts', test: 'a quantifier stands only where a clause reads as it is proved' }]
      : [{ file: 'tests/unit/subset.test.ts', test: `${rule.id}-neighbor` }], rule.id);
  }
  const found = inputs();
  const entries = entriesOf(found, staged.map((rule) => ({ ...rule, cases: { true: [], false: [] } })));
  const conditional = entries.find(({ id }) => id === 'conditional-array')!;
  assert.deepEqual(conditional.differential, [changedArrays]);
  assert.deepEqual(conditional.adversarial, [changedArrays]);
  assert.deepEqual(entries.find(({ id }) => id === 'forall')!.unsupportedNeighbor,
    [{ file: 'tests/unit/quantifiers.test.ts', test: 'a quantifier stands only where a clause reads as it is proved' }]);
  assert.ok(entries.find(({ id }) => id === 'global-nan')!.test262.folders.includes('test/built-ins/NaN'));
  assert.ok(entries.find(({ id }) => id === 'global-infinity')!.test262.folders.includes('test/built-ins/Infinity'));
  assert.ok(entries.find(({ id }) => id === 'array-length')!.test262.folders.includes('test/built-ins/Array/length'));
});
