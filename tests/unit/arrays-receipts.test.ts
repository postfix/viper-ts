// The receipt of every array case is accepted by the receipt check: a check that refuses a true receipt turns a
// proof into a fault of the tool (code-review-35-1). The stand-in runner finds every program correct.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readBundle } from '../../src/evidence/bundle.ts';
import { validateReceipt } from '../../src/evidence/receipt.ts';
import { verify } from '../../src/verify.ts';
import { CASES as literals } from '../backend/fixtures/arrays-literals-cases.ts';
import { CASES as loops } from '../backend/fixtures/arrays-loops-cases.ts';
import { CASES as writes } from '../backend/fixtures/arrays-writes-cases.ts';
import { one, type Case } from '../backend/fixtures/cases.ts';
import { createWorkspace } from '../corpus/harness.ts';
import { standIn, standInTools } from './helpers/front.ts';
import { ALL_CAPABILITIES } from './helpers/gates.ts';

const workspace = createWorkspace(fileURLToPath(new URL('../../', import.meta.url)));
after(() => workspace.remove());
const tools = standInTools(mkdtempSync(join(workspace.dir, 'tools-')));

// From the keyword of each loop to behind the brace of its body, in the text of one function.
function loopsOf(text: string): { startByte: number; endByte: number }[] {
  return [...text.matchAll(/\b(?:for|while) \(/g)].map(({ index }) => {
    let at = text.indexOf('{', index);
    for (let open = 0; ; at++) {
      if (text[at] === '{') open++;
      else if (text[at] === '}' && --open === 0) return { startByte: index, endByte: at + 1 };
    }
  });
}

// A literal alone: no array parameter, so no effect names its element type.
const alone: Record<string, Case> = {
  literalAlone: { source: one('const c = [x]; return c[0]!;', 'x: bigint'), ensures: ['result === x'] },
  taker: { source: '(x: bigint[]): bigint { return x[0]!; }', requires: ['x.length >= 1'], effects: ['r x.[]'] },
  literalPassed: { source: one('const c = [x]; return taker(c);', 'x: bigint') },
  emptyAlone: { source: one('const c: bigint[] = []; return x;', 'x: bigint') },
  twoTypes: { source: one('const c = [x]; const d = [true]; return d[0]! ? c[0]! : x;', 'x: bigint') },
  // Forms in which one statement both reads and writes an element, or reads it only on one way.
  compound: { source: one('a[0]! += 1n; return a[0]!;', 'a: bigint[]'), requires: ['a.length >= 1'], effects: ['w a.[]'] },
  step: { source: one('a[0]!++; --a[0]!; return a[0]!;', 'a: bigint[]'), requires: ['a.length >= 1'], effects: ['w a.[]'] },
  literalStep: { source: one('const c = [x]; c[0]! *= c[0]!; return c[0]!;', 'x: bigint') },
  onOneWay: { source: one('const c = [x]; return x > 0n && c[0]! > 0n ? c[0]! : x;', 'x: bigint') },
};

const tagged: Record<string, Case> = {
  taggedRead: { source: '(a: [bigint | null]): bigint { return a[0]!; }',
    requires: ['a[0] !== null'], effects: ['r a.[]'] },
  taggedWrite: { source: '(a: [number | undefined]): number | undefined { a[0] = undefined; return a[0]; }',
    ensures: ['result === undefined'], effects: ['w a.[]'] },
  literalRead: { source: '(a: ["x" | "y"]): string { return a[0]; }',
    ensures: ['result === "x" || result === "y"'], effects: ['r a.[]'] },
  taggedLocal: { source: '(): boolean { const a: (number | undefined)[] = [undefined]; return a[0] === undefined; }' },
  mixedLayout: { source: '(a: ["x"], b: ["y" | null]): boolean { return a[0] === "x" && b[0] === null; }',
    effects: ['r a.[]', 'r b.[]'] },
};

for (const [name, cases] of Object.entries({ alone, writes, loops, literals, tagged })) {
  test(`the receipt of the cases ${name} is accepted`, { timeout: 900_000 }, async () => {
    const dir = mkdtempSync(join(workspace.dir, `${name}-`));
    const project = join(dir, 'project');
    mkdirSync(project);
    let text = '';
    const targets = Object.entries(cases).map(([symbol, { source, requires = [], ensures = [], effects = [], invariants = [] }]) => {
      const start = text.length;
      const fn = `export function ${symbol}${source}\n`;
      text += fn;
      const spans = loopsOf(fn);
      assert.equal(spans.length, invariants.length, symbol);
      return {
        file: 'src.ts', symbol, requires, ensures,
        effects: effects.map((effect) => ({ root: effect.slice(2, -3), elements: true, mode: effect.startsWith('w') ? 'write' : 'read' })),
        invariants: invariants.map((clauses, i) => ({
          loop: { startByte: start + spans[i]!.startByte, endByte: start + spans[i]!.endByte }, clauses,
        })),
      };
    });
    writeFileSync(join(project, 'src.ts'), text);
    writeFileSync(join(project, 'contracts.json'), JSON.stringify({ schemaVersion: 2, targets }));
    writeFileSync(join(project, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', module: 'esnext' }, files: ['src.ts'] }));
    const out = join(dir, 'bundle');
    const { output } = await verify({
      ...tools, projectFile: join(project, 'tsconfig.json'), contracts: join(project, 'contracts.json'), out, host: {},
      timeoutMs: 600_000, openCapabilities: ALL_CAPABILITIES, runner: standIn,
    });
    const told = JSON.stringify({ ...output, receipt: undefined }, null, 1);
    assert.notEqual(output.status, 'TOOL_ERROR', told);
    assert.deepEqual(output.targets.filter(({ status }) => status !== 'PROVED' && status !== 'NOT_PROVED' && status !== 'INCONCLUSIVE'), [], told);
    const { receipt } = await readBundle(out);
    assert.equal(validateReceipt(receipt), null);
    if (name === 'tagged') {
      const invalid = structuredClone(receipt);
      const claim = invalid.targets.find(({ target }) => target.symbol === 'literalRead')!.claim!;
      const array = claim.inputDomain[0]!;
      assert.equal(array.type, 'array');
      assert.equal(array.element, 'string');
      claim.inputDomain[0] = { ...array, literals: ['0079', '0078'] };
      assert.match(validateReceipt(invalid)!, /array element domain is not sorted/);
      claim.inputDomain[0] = { ...array, literals: ['0078'.repeat(1001)] };
      assert.match(validateReceipt(invalid)!, /4000/);
      claim.inputDomain = Array.from({ length: 17 }, (_, i) => ({ ...array, name: `a${i}` }));
      assert.match(validateReceipt(invalid)!, /more than 16 array parameters/);
      claim.inputDomain = [array, { ...array, name: 'b', literals: ['0078'] }];
      assert.match(validateReceipt(invalid)!, /overlapping array element domains/);
    }
  });
}
