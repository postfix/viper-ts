// The calls of the targets and the order of a run (M4 design "Order of a run").
import { SyntaxKind, type CallExpression, type Identifier, type Node } from 'typescript/ast';
import type { OpenProject, ProjectTarget } from './project.ts';
import { MAX_FUNCTION_LENGTH } from './subset.ts';

/** The one declaration that a call runs: its file, as contracts.json writes it, and its name. */
/** `rules`: those of the claim of the caller that the way to the callee needs. */
export interface CalleeName { file: string; symbol: string; rules?: string[] }
export interface CallSite { node: CallExpression; callee: CalleeName | { problem: string } }

/**
 * Every call of the target whose callee is a name, in source order, also the calls that no path reaches. Of a
 * function over the length limit none: checkFunction refuses it, and its calls must not take the run's time.
 * It uses `project.callee`, so it is not called inside `project.analyze`.
 */
export async function callsOf(target: ProjectTarget, project: OpenProject): Promise<CallSite[]> {
  if (target.span.endUtf16 - target.span.startUtf16 > MAX_FUNCTION_LENGTH) return [];
  const calls: CallExpression[] = [];
  // Without recursion, as expressions nest freely. A node stands before its children, and they keep their order.
  const todo: Node[] = [target.node];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (node.kind === SyntaxKind.CallExpression && (node as CallExpression).expression.kind === SyntaxKind.Identifier) {
      calls.push(node as CallExpression);
    }
    const children: Node[] = [];
    node.forEachChild((child) => { children.push(child); });
    for (let i = children.length - 1; i >= 0; i--) todo.push(children[i]!);
  }
  const sites: CallSite[] = [];
  for (const node of calls) sites.push({ node, callee: await project.callee(target, node.expression as Identifier) });
  return sites;
}

/**
 * The order in which the targets are judged. `callees[i]` has the targets that target `i` calls, by their
 * places in the contract. A callee comes before its callers, and otherwise the lower place first. The calls
 * from a member of a cycle to a member of the same cycle do not count, and a caller of a member comes after
 * all members. `cycles` has the members of each cycle in rising order, and the cycles by their first member.
 */
export function runOrder(callees: readonly (readonly number[])[]): { order: number[]; cycles: number[][] } {
  // A run has at most 100 targets, so the reach of each one can be found by itself. The lists of calls can
  // be long, and each is read once.
  const direct = callees.map((list) => new Set(list));
  const reach = direct.map((own) => {
    const seen = new Set(own);
    // A set that grows while it is read is read to its end.
    for (const next of seen) for (const further of direct[next]!) seen.add(further);
    return seen;
  });
  // The cycle of a target, by its first member; a target on no cycle stands for itself.
  const group = reach.map((seen, i) => {
    for (const other of [...seen].sort((a, b) => a - b)) if (other < i && reach[other]!.has(i)) return other;
    return i;
  });
  const members = new Map<number, number[]>();
  for (const [i, of] of group.entries()) members.set(of, [...members.get(of) ?? [], i]);
  const cycles = [...members.values()].filter((list) => list.length > 1 || reach[list[0]!]!.has(list[0]!));

  // A target is ready when every cycle, or single target, that it calls outside its own has been placed.
  const waits = direct.map((own, i) => new Set([...own].map((callee) => group[callee]!).filter((of) => of !== group[i])));
  const left = new Map([...members].map(([of, list]) => [of, list.length]));
  const placed = new Set<number>();
  while (placed.size < callees.length) {
    // The condensed graph has no cycle, so some target is ready.
    const next = waits.findIndex((open, i) => !placed.has(i) && [...open].every((of) => left.get(of) === 0));
    placed.add(next);
    left.set(group[next]!, left.get(group[next]!)! - 1);
  }
  return { order: [...placed], cycles };
}
