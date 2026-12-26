// The programs and obligation lists of M1 functions must not change unnoticed (M2 design "Unit tests"). The
// precondition hashes in fixtures/m1-programs.json were made from the M1 code. The program and obligation hashes
// were renewed for the typed temporaries of R-SEM-04. This test only reads that file: entries are added by
// hand, and an example, case or target without an entry is not looked at.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkClauses, parseClauses, readContracts } from '../../src/frontend/contracts.ts';
import { openProject } from '../../src/frontend/project.ts';
import { checkFunction } from '../../src/frontend/subset.ts';
import { sha256 } from '../../src/hash.ts';
import { stableStringify } from '../../src/json.ts';
import type { FunctionIr } from '../../src/lower/ir.ts';
import { lowerFunction } from '../../src/lower/lower.ts';
import { emitPrecondition, emitProgram } from '../../src/silver/emit.ts';
import { EXAMPLES, SOURCE } from './fixtures/examples.ts';
import { lower } from './fixtures/lowered.ts';
import { DIRECT } from '../../src/confine.ts';

interface Hashes { program: string; precondition: string; obligations: string }
const recorded = JSON.parse(readFileSync(new URL('fixtures/m1-programs.json', import.meta.url), 'utf8')) as
  { examples: Record<string, Hashes>; corpus: Record<string, Record<string, Hashes>> };
const LIMIT = { timeout: 600_000 };

function hashes(fn: FunctionIr): Hashes {
  const { text, obligations } = emitProgram(fn);
  return {
    program: sha256(text),
    precondition: sha256(emitPrecondition(fn).text),
    // M1 called silverSpan viperSpan; the recorded hashes are of that name, and nothing else may differ.
    obligations: sha256(stableStringify(obligations.map(({ silverSpan, ...rest }) => ({ ...rest, viperSpan: silverSpan })))),
  };
}

test('the examples give the recorded programs and obligations', LIMIT, async () => {
  const symbols = Object.keys(recorded.examples);
  const examples = symbols.map((symbol) => {
    const found = EXAMPLES.find((example) => example.symbol === symbol);
    assert.ok(found, `example ${symbol} is missing`);
    return found;
  });
  const lowered = await lower(SOURCE, examples);
  assert.deepEqual(Object.fromEntries(lowered.map((fn, i) => [symbols[i], hashes(fn)])), recorded.examples);
});

// The real steps from the files of a case to the typed form of its targets, as analysis.ts takes them.
async function targetsOf(id: string, symbols: string[]): Promise<Record<string, Hashes>> {
  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-m1-'));
  try {
    cpSync(fileURLToPath(new URL(`../../corpus/cases/${id}`, import.meta.url)), dir, { recursive: true });
    const contracts = await readContracts(readFileSync(join(dir, 'contracts.json')));
    const parsed = await parseClauses(contracts.flatMap((c) => [...c.requires, ...c.ensures]), DIRECT);
    const project = await openProject({ projectFile: join(dir, 'tsconfig.json'), projectCompiler: 'skip', start: DIRECT });
    try {
      const out: Record<string, Hashes> = {};
      for (const symbol of symbols) {
        const contract = contracts.find((c) => c.symbol === symbol);
        assert.ok(contract, `${id}: target ${symbol} is missing`);
        const target = await project.target(contract.file, symbol);
        const fn = await project.analyze(async () => {
          const check = await checkFunction(target.node.getSourceFile(), target.node, target.checker, contract, target);
          assert.deepEqual(check.rejections, [], `${id} ${symbol}`);
          const signature = { parameters: check.parameters, returnType: check.returnType! };
          assert.deepEqual(checkClauses(contract, signature, parsed).rejections, [], `${id} ${symbol}`);
          return lowerFunction(target, contract, signature, parsed);
        });
        out[symbol] = hashes(fn);
      }
      return out;
    } finally {
      await project.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the corpus targets of M1 give the recorded programs and obligations', LIMIT, async () => {
  const found: Record<string, Record<string, Hashes>> = {};
  for (const [id, targets] of Object.entries(recorded.corpus)) found[id] = await targetsOf(id, Object.keys(targets));
  assert.deepEqual(found, recorded.corpus);
});
