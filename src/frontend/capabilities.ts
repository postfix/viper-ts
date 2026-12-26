// The capability gates (spec section 2). A function is read only when every capability that it needs
// is open in semantics/qualification.json: that of each type of its signature and that of each rule
// that it or a clause uses. No option, environment variable or project file takes part.
import { readFileSync } from 'node:fs';
import { rules } from '../lower/lower.ts';
import { loadSchema, parseJson } from '../json.ts';
import type { Type } from '../lower/ir.ts';
import { baseOf, elementOf, isArray, isTagged } from '../values.ts';

export type CapabilityId = 'scalar.bool' | 'scalar.bigint' | 'scalar.number' | 'scalar.string' | 'scalar.tagged' | 'heap.record' | 'control.loop' | 'call.closed' | 'function.inferred-result' | 'scalar.math' | 'module.constant' | 'heap.array' | 'contract.quantifier';

const OF_TYPE: Record<Type, CapabilityId> = {
  boolean: 'scalar.bool', bigint: 'scalar.bigint', number: 'scalar.number', string: 'scalar.string',
  record: 'heap.record',
  nullish: 'scalar.tagged', 'bigint?': 'scalar.tagged', 'boolean?': 'scalar.tagged', 'number?': 'scalar.tagged',
  'string?': 'scalar.tagged',
  'bigint[]': 'heap.array', 'boolean[]': 'heap.array', 'number[]': 'heap.array', 'string[]': 'heap.array',
};

/** The gates as the installed program states them. */
export function openCapabilities(): ReadonlySet<CapabilityId> {
  const { capabilities } = parseJson<{ capabilities: { id: CapabilityId; gate: 'open' | 'closed' }[] }>(
    readFileSync(new URL('../../semantics/qualification.json', import.meta.url)),
    { maxBytes: 1 << 20, validate: loadSchema('qualification') },
  );
  return new Set(capabilities.filter(({ gate }) => gate === 'open').map(({ id }) => id));
}

export const closedMessage = (id: CapabilityId) =>
  `the capability ${id} is closed: its rules are not qualified, see semantics/qualification.json`;

export const isType = (of: string): of is Type => Object.hasOwn(OF_TYPE, of);

/** The capability that a type, or a rule by its ID, needs. */
export const capabilityOf = (of: string): CapabilityId | undefined =>
  OF_TYPE[of as Type] ?? rules.find((rule) => rule.id === of)?.capability;

export interface Needs {
  /** Sorted. */
  capabilities: CapabilityId[];
  /** Those that a type of the signature needs. */
  byType: ReadonlySet<CapabilityId>;
}

export function capabilitiesOf(used: readonly string[], types: readonly Type[]): Needs {
  // A tagged type needs the capability of its base type too.
  // An array needs that of its elements, and that of number, which its length and indexes are.
  const byType = new Set(types.flatMap((type) => (isArray(type) ? [OF_TYPE[type], OF_TYPE[elementOf(type)], OF_TYPE.number]
    : type !== 'record' && type !== 'nullish' && isTagged(type) ? [OF_TYPE[type], OF_TYPE[baseOf(type)]] : [OF_TYPE[type]])));
  const byRule = rules.filter((rule) => used.includes(rule.id)).map((rule) => rule.capability);
  return { capabilities: [...new Set([...byType, ...byRule])].sort(), byType };
}
