// The rule table of semantics/. It loads nothing of TypeScript, so that the receipt check can read it: a run that
// refuses the TypeScript package still writes its receipt.
import { readFileSync } from 'node:fs';
import type { CapabilityId } from '../frontend/capabilities.ts';
import { loadSchema, parseJson } from '../json.ts';
import type { Type } from './ir.ts';

export interface Signature { operands: Type[]; result: Type }

export interface Rule {
  id: string;
  syntax: string | null;
  ecmascript: string;
  capability: CapabilityId;
  /** The type of the value that the rule works on; null for a rule that reads no value. */
  representation: Type | null;
  /** Of the rule's definition, see semantics/qualification.json. */
  digest: string;
  signatures: Signature[];
  viper: string | null;
  helper: string | null;
  cases: { true: string[]; false: string[] };
}

const rulesOf = <Entry>(name: string) => parseJson<{ rules: Entry[] }>(
  readFileSync(new URL(`../../semantics/${name}.json`, import.meta.url)),
  { maxBytes: 1 << 20, validate: loadSchema(name) },
).rules;

// The rules of a type whose gate is closed stand apart, without a digest and without cases: the corpus cannot
// run them. They move to rules.json before the gate opens (doc/viper-ts-strings-design.md, "Order of work").
export const RULES: readonly Rule[] = [
  ...rulesOf<Rule>('rules'),
  ...rulesOf<Omit<Rule, 'digest' | 'cases'>>('rules-closed')
    .map((rule): Rule => ({ ...rule, digest: '', cases: { true: [], false: [] } })),
];

