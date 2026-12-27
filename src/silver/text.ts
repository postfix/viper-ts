// The check of the text of a program (M4 design "Obligations"). `fn` is the typed form
// before the temporaries. It finds what gives no error and no missing obligation: an exit of a loop that is left
// out, not negated or in a branch, behind which everything would be proved, and an assignment that is left out.
// It takes nothing from emit.ts but the names of the variables, and does not see a line at the wrong place or
// with a wrong value.
import type { ElementType } from "../values.ts";
import { readFileSync } from 'node:fs';
import type { FunctionIr, Statement } from '../lower/ir.ts';
import { initialiser, viperName } from './emit.ts';

// The trusted bodyless functions may appear only as the pinned prelude text.
const INDEX_PRELUDE = readFileSync(new URL('../../semantics/index.vpr', import.meta.url), 'utf8');
const REMAINDER = readFileSync(new URL('../../semantics/remainder.vpr', import.meta.url), 'utf8');
const REMAINDER_AXIOM = REMAINDER.slice(REMAINDER.indexOf('\nfunction js_num_rem(') + 1).trimEnd();

// Silicon takes the postcondition of a function or method without a body as given, and `assume` and `inhale`
// state what nothing proves (M6 design "What the emitter may write"). A callee stands as a method without one.
function assumedProblem(text: string, fn: FunctionIr): string | undefined {
  const rest = text.replace(`${INDEX_PRELUDE}\n`, '\n');
  if (/^\s*(assume|inhale)\b/m.test(rest)) return 'a statement that states what nothing proves';
  // One part for each declaration at the top level.
  for (const declaration of rest.split(/^(?=(?:function|method|domain|field|define|predicate) )/m)) {
    const found = /^(function|method) (\w+)/.exec(declaration);
    if (!found) continue;
    if (declaration.trimEnd() === REMAINDER_AXIOM) continue;
    const init = found[1] === 'method' ? /^js_init_array_((?:bigint|boolean|number|string|record)(?:_tagged)?)_([0-9]|[12][0-9]|3[0-2])$/.exec(found[2]!) : null;
    // The initialiser of an array stands only as the emitter writes it, without a body.
    if (init) {
      if (declaration.trimEnd() !== initialiser(init[1]!.replace("_tagged", "?") as ElementType, Number(init[2])).trimEnd()) return `${found[2]} is not the initialiser`;
      continue;
    }
    if (/^\{/m.test(declaration)) continue;
    const callee = found[1] === 'method' ? /^m(\d+)_/.exec(found[2]!) : null;
    if (!callee || Number(callee[1]) >= fn.callees.length) return `${found[2]} has no body`;
  }
  // It gives permissions, so it may be called only for an array that the line before has made.
  const lines = rest.split('\n').map((line) => line.trim());
  for (const [i, line] of lines.entries()) {
    if (!/\bjs_init_array_/.test(line) || line.startsWith('method ')) continue;
    const called = /^js_init_array_\w+\((\w+)\)$/.exec(line)?.[1];
    if (called === undefined || lines[i - 1] !== `${called} := new()`) return 'a call of an initialiser that is not directly behind its new()';
  }
  return undefined;
}

export function textProblem(text: string, fn: FunctionIr): string | undefined {
  const assumed = assumedProblem(text, fn);
  if (assumed !== undefined) return assumed;
  // Of each loop, the text of a literal condition, or null for one that a temporary or a variable holds.
  const conditions = new Map<number, string | null>();
  // The assignments that each local and copy has, and the lines that the program has for them.
  const wanted = new Map(fn.locals.map((local) => [viperName(local), 0]));
  const written = new Map(wanted);
  function count(s: Statement): void {
    if (s.kind === 'assign') {
      const name = viperName(s.variable);
      wanted.set(name, (wanted.get(name) ?? 0) + 1);
    } else if (s.kind === 'if') {
      s.thenBody.forEach(count);
      s.elseBody.forEach(count);
    } else if (s.kind === 'loop') {
      conditions.set(s.index, s.condition.kind === 'literal' ? String(s.condition.value) : null);
      s.body.forEach(count);
      s.update.forEach(count);
    }
  }
  fn.body.forEach(count);
  let expectedStops = 0;
  const counted = new WeakSet<object>();
  const countStops = (node: unknown): void => {
    if (typeof node !== 'object' || node === null || counted.has(node)) return;
    counted.add(node);
    const call = node as { kind?: string; callee?: number };
    if (call.kind === 'call') {
      expectedStops += fn.callees[call.callee!]!.fn.elementFieldEffects?.filter(({ mode }) => mode === 'write').length ?? 0;
    }
    for (const child of Object.values(node)) countStops(child);
  };
  countStops(fn.body);

  // The target's method is the last one: those in front of it are the callees, which have no body.
  const all = text.split('\n');
  const lines = all.slice(all.findLastIndex((line) => line.startsWith('method '))).map((line) => line.trim());
  // The open blocks. Of the body of a loop, its number and how many exits it has.
  const blocks: ({ loop: number; exits: number } | null)[] = [];
  const begun = new Set<number>();
  const ended = new Set<number>();
  let opening: number | undefined;
  const stops = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const assigned = /^(\w+) := /.exec(line)?.[1];
    if (assigned !== undefined && written.has(assigned)) written.set(assigned, written.get(assigned)! + 1);

    if (/^js_(?:stop|j)\d+ := /.test(line)) return 'a nondeterministic record call variable is assigned';
    const stop = /^var js_stop(\d+): Bool$/.exec(line);
    if (stop) {
      const id = Number(stop[1]);
      const j = `js_j${id}`;
      const prefix = `if (js_stop${id} && 0 <= ${j} && ${j} < js_length(`;
      if (stops.has(id) || lines[i + 1] !== `var ${j}: Int` || !lines[i + 2]?.startsWith(prefix) ||
        !/^\w+\)\) \{$/.test(lines[i + 2]!.slice(prefix.length)) || !lines[i + 3]?.startsWith('assert (') ||
        lines[i + 4] !== 'while (true)' || lines[i + 5] !== 'invariant true' || lines[i + 6] !== '{}' || lines[i + 7] !== '}') {
        return 'a record call check has no independent stopping branch';
      }
      stops.add(id);
      i += 7;
      continue;
    }
    const label = /^label l_loop(\d+)$/.exec(line);
    if (label) {
      const loop = Number(label[1]);
      if (!conditions.has(loop) || begun.has(loop) || lines[++i] !== 'while (true)') return `loop ${loop} does not begin once`;
      begun.add(loop);
      opening = loop;
    } else if (opening !== undefined) {
      if (line === '{') {
        blocks.push({ loop: opening, exits: 0 });
        opening = undefined;
      } else if (!line.startsWith('invariant ')) return `loop ${opening} has no body`;
    } else if (/\bwhile\b/.test(line) && !/^(requires|ensures|method) /.test(line)) {
      return 'a while that belongs to no loop';
    } else if (line.startsWith('if (!')) {
      const block = blocks.at(-1);
      if (!block) return 'an exit that is not directly in the body of a loop';
      const condition = /^if \(!(\w+)\) \{$/.exec(line)?.[1];
      const expected = conditions.get(block.loop);
      const fits = expected === null ? condition !== 'true' && condition !== 'false' : condition === expected;
      if (condition === undefined || !fits) return `loop ${block.loop} does not leave on its negated condition`;
      if (lines[++i] !== `goto l_exit${block.loop}` || lines[++i] !== '}') return `loop ${block.loop} has a wrong exit`;
      block.exits++;
    } else if (/\bgoto l_exit/.test(line) || /^label l_exit/.test(line)) {
      return 'a jump or a label of an exit at a wrong place';
    } else if (line === '} else {') {
      if (blocks.at(-1) !== null) return 'an else that belongs to no if';
    } else if (line === '}') {
      const block = blocks.pop();
      if (block) {
        if (block.exits !== 1) return `loop ${block.loop} has ${block.exits} exits`;
        if (lines[++i] !== `label l_exit${block.loop}`) return `loop ${block.loop} has no label behind its body`;
        ended.add(block.loop);
      }
    } else if (line.endsWith('{')) blocks.push(null);
  }
  if (stops.size !== expectedStops) return 'a record call has a missing or extra stopping branch';
  if (ended.size !== conditions.size) return 'a loop is missing';
  for (const [name, assignments] of wanted) {
    if (written.get(name) !== assignments) return `${name} is assigned ${written.get(name) ?? 0} times and not ${assignments}`;
  }
  return undefined;
}
