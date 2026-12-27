// Takes TypeScript with loops and calls into the typed form, with the real front end: callsOf, checkFunction
// and checkClauses give the callee of each call, the loops and the modeled fields. Only the positions of the
// loops in the contract are filled in here, from what checkFunction finds.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallExpression } from 'typescript/ast';
import { callsOf } from '../../../src/frontend/calls.ts';
import { checkClauses, parseClauses, type Clause, type TargetContract } from '../../../src/frontend/contracts.ts';
import { openProject, type ProjectTarget } from '../../../src/frontend/project.ts';
import { checkFunction, type CalleeEntry, type Extensions, type FunctionCheck } from '../../../src/frontend/subset.ts';
import type { FunctionIr } from '../../../src/lower/ir.ts';
import { lowerFunction, type Callee } from '../../../src/lower/lower.ts';
import { clauseSpan } from './lowered.ts';
import { assertRules } from '../helpers/ir-rules.ts';
import { DIRECT } from '../../../src/confine.ts';

export interface Controlled {
  symbol: string;
  /** `a.ts` when left out. */
  file?: string;
  requires?: string[];
  ensures?: string[];
  /** `w a.value` or `r b.value`. */
  effects?: string[];
  /** The clauses of each loop, in source order. */
  invariants?: string[][];
  /** For a name that is called: the target that stands for it, as `b.ts:step`, in place of the one that it names. */
  bound?: Record<string, string>;
  /** The lowering gets what the check found also when the check refuses, to test its own refusals. */
  refused?: boolean;
}

/** The typed form of each function, in the order of `contracts`. A callee stands before its callers. */
export async function lowerControl(source: string | Record<string, string>, contracts: Controlled[], extensions: Extensions = {}): Promise<FunctionIr[]> {
  const files = typeof source === 'string' ? { 'a.ts': source } : source;
  const targets = contracts.map((contract) => ({ ...contract, file: contract.file ?? 'a.ts' }));
  const full = targets.map((one, i): TargetContract => {
    const clauses = (list: string, texts: string[]): Clause[] => texts.map((text, n) =>
      ({ id: `${list}[${n}]`, text, span: clauseSpan(`${i}.${one.symbol}`, `${list}[${n}]`) }));
    const effects = (one.effects ?? []).map((text) => {
      const [mode, root, field, elementField] = text.split(/[ .]/) as [string, string, string, string?];
      const access = mode === 'w' ? 'write' as const : 'read' as const;
      // `r a.[]` is an effect on the elements of a.
      return field === '[]' ? { root, elements: true as const, ...(elementField && { field: elementField }), mode: access } : { root, field, mode: access };
    });
    return {
      file: one.file, symbol: one.symbol,
      requires: clauses('requires', one.requires ?? []), ensures: clauses('ensures', one.ensures ?? []), effects,
      effectSpans: effects.map((_, n) => ({
        root: clauseSpan(`${i}.${one.symbol}`, `effects[${n}].root`), field: clauseSpan(`${i}.${one.symbol}`, `effects[${n}].field`),
      })),
      // The position of each loop is put in when its file is read.
      invariants: (one.invariants ?? []).map((texts, n) =>
        ({ id: `invariants[${n}]`, loop: { startByte: 0, endByte: 0 }, clauses: clauses(`invariants[${n}].clauses`, texts) })),
    };
  });
  const parsed = await parseClauses(full.flatMap((c) => [...c.requires, ...c.ensures, ...c.invariants.flatMap((e) => e.clauses)]), DIRECT);

  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-control-'));
  try {
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, target: 'es2022', module: 'es2022', moduleResolution: 'bundler', allowUnreachableCode: true },
      files: Object.keys(files),
    }));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const project = await openProject({ projectFile: join(dir, 'tsconfig.json'), projectCompiler: 'skip', start: DIRECT });
    try {
      const found: ProjectTarget[] = [];
      for (const { file, symbol } of targets) found.push(await project.target(file, symbol));
      const lowered: FunctionIr[] = [];
      const checks: FunctionCheck[] = [];
      for (const [i, target] of found.entries()) {
        const one = targets[i]!;
        const contract = full[i]!;
        const entries = new Map<CallExpression, CalleeEntry>();
        const callees = new Map<CallExpression, Callee>();
        for (const { node, callee } of await callsOf(target, project)) {
          const name = (node.expression as { text: string } & typeof node.expression).text;
          const bound = one.bound?.[name];
          if (!bound && 'problem' in callee) throw new TypeError(`${one.symbol}: ${callee.problem}`);
          const wanted = bound ?? ('problem' in callee ? '' : `${callee.file}:${callee.symbol}`);
          const index = targets.findIndex((t) => `${t.file}:${t.symbol}` === wanted);
          const fn = lowered[index];
          if (!fn) throw new TypeError(`no callee before ${one.symbol} for ${name}`);
          entries.set(node, { signature: { target: index, check: checks[index]!, effects: full[index]!.effects } });
          callees.set(node, { file: targets[index]!.file, symbol: targets[index]!.symbol, target: index, fn });
        }
        lowered.push(await project.analyze(async () => {
          const { node, checker } = target;
          const read = async () => checkFunction(node.getSourceFile(), node, checker, contract, target, entries, { arrays: true, ...extensions });
          // A first reading finds the loops, whose positions the entries of the contract then get.
          const { loops } = await read();
          if (contract.invariants.length !== loops.length) throw new TypeError(`${one.symbol} has ${loops.length} loops`);
          for (const [n, entry] of contract.invariants.entries()) {
            entry.loop = { startByte: loops[n]!.span.startByte, endByte: loops[n]!.span.endByte };
          }
          const check = await read();
          checks[i] = check;
          const signature = {
      parameters: check.parameters, returnType: check.returnType!, fields: check.fields,
      ...(check.returnNullable && { returnNullable: check.returnNullable }),
      ...(check.undefinedHidden && { undefinedHidden: true }),
      ...(check.returnLiterals && { returnLiterals: check.returnLiterals }),
      ...(check.localDomains && { localDomains: check.localDomains }),
      ...(check.elementAccesses && { elementAccesses: check.elementAccesses }),
      ...(check.math && { math: true }),
    };
          if (one.refused) return lowerFunction(target, contract, signature, parsed, check.loops, callees);
          const clauses = check.reasonCode === null ? checkClauses(contract, signature, parsed, check.loops) : undefined;
          const rejections = clauses ? clauses.rejections : check.rejections;
          if (rejections.length > 0) throw new TypeError(`${one.symbol}: ${rejections[0]!.message}`);
          const fn = await lowerFunction(target, contract, signature, parsed, check.loops, callees);
          assertRules(fn, [...check.rules, ...clauses!.rules]);
          return fn;
        }));
      }
      return lowered;
    } finally {
      await project.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
