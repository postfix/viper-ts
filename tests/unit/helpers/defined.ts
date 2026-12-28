// Whether a Viper program defines what it uses. Silicon refuses one that does not, and the target then ends as a
// tool error, which no test without a prover sees otherwise.

// The words of Viper that stand in front of a parenthesis and name nothing.
const WORDS = new Set(['acc', 'assert', 'assume', 'decreases', 'else', 'elseif', 'ensures', 'exhale', 'exists', 'fold',
  'forall', 'if', 'in', 'inhale', 'interpretation', 'invariant', 'let', 'new', 'old', 'perm', 'requires', 'returns', 'unfold',
  'unfolding', 'while', 'Map', 'Multiset', 'Seq', 'Set',
  // An operator on sets before a bracket.
  'union']);

/** The functions, predicates, macros, methods, domain functions and fields that `program` uses and does not define. */
export function undefinedNames(program: string): string[] {
  // A string is an SMT name or a type of the solver.
  const text = program.replace(/\/\/.*$/gm, '').replace(/"[^"]*"/g, '""');
  const names = (pattern: RegExp) => new Set([...text.matchAll(pattern)].map((found) => found[1]!));
  const defined = names(/^ *(?:function|predicate|method|define) (\w+)/gm);
  const fields = names(/^field (\w+):/gm);
  return [
    ...[...names(/\b([A-Za-z_]\w*) ?\(/g)].filter((name) => !defined.has(name) && !WORDS.has(name)),
    ...[...names(/\b[A-Za-z_]\w*\.([A-Za-z_]\w*)/g)].filter((name) => !fields.has(name)).map((name) => `.${name}`),
  ].sort();
}
