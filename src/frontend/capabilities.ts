// The capability gates (spec section 2). A function is read only when every capability that it needs
// is open in semantics/qualification.json: that of each type of its signature and that of each rule
// that it or a clause uses. No option, environment variable or project file takes part.
import { readFileSync } from 'node:fs';
import { RULES as rules } from '../lower/rules.ts';
import { loadSchema, parseJson } from '../json.ts';
import type { Type } from '../lower/ir.ts';
import type { Parameter } from './subset.ts';
import { baseOf, isTagged } from '../values.ts';

export type CapabilityId = 'scalar.bool' | 'scalar.bigint' | 'scalar.number' | 'scalar.string' | 'scalar.tagged' | 'heap.record' | 'control.loop' | 'call.closed' | 'function.inferred-result' | 'scalar.math' | 'module.constant' | 'function.value' | 'scalar.number-bits' | 'scalar.number-shift' | 'scalar.bigint-bits' | 'scalar.number-remainder' | 'scalar.bigint-power' | 'scalar.builtins';

const OF_TYPE: Record<Type, CapabilityId> = {
  boolean: 'scalar.bool', bigint: 'scalar.bigint', number: 'scalar.number', string: 'scalar.string',
  record: 'heap.record',
  nullish: 'scalar.tagged', 'bigint?': 'scalar.tagged', 'boolean?': 'scalar.tagged', 'number?': 'scalar.tagged',
  'string?': 'scalar.tagged',
};

/** The gates as the installed program states them. */
export function openCapabilities(): ReadonlySet<CapabilityId> {
  const { capabilities } = parseJson<{ capabilities: { id: CapabilityId; gate: 'open' | 'closed' }[] }>(
    readFileSync(new URL('../../semantics/qualification.json', import.meta.url)),
    { maxBytes: 1 << 20, validate: loadSchema('qualification') },
  );
  return new Set(capabilities.filter(({ gate }) => gate === 'open').map(({ id }) => id));
}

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

export function capabilitiesOf(rulesUsed: readonly string[], types: readonly Type[]): Needs {
  // A set: a receipt can name any number of rules.
  const used = new Set(rulesUsed);
  // A tagged type needs the capability of its base type too.
  const byType = new Set(types.flatMap((type) => (type !== 'record' && type !== 'nullish' && isTagged(type)
    ? [OF_TYPE[type], OF_TYPE[baseOf(type)]] : [OF_TYPE[type]])));
  const byRule = rules.filter((rule) => used.has(rule.id)).map((rule) => rule.capability);
  return { capabilities: [...new Set([...byType, ...byRule])].sort(), byType };
}

/** The names in the features of a claim that are capabilities. Every other name is the ID of a rule. */
export const CAPABILITY_IDS: ReadonlySet<string> =
  new Set<string>([...Object.values(OF_TYPE), ...rules.map((rule) => rule.capability)]);

export const RULE_IDS: ReadonlySet<string> = new Set(rules.map((rule) => rule.id));

// The capabilities that bring the profile m5, one on a line.
const M5_CAPABILITIES: ReadonlySet<string> = new Set([
  'scalar.string',
  'scalar.tagged',
  'function.inferred-result',
  'scalar.math',
  'module.constant',
  'function.value',
  'scalar.number-bits',
  'scalar.number-shift',
  'scalar.bigint-bits',
  'scalar.number-remainder',
  'scalar.bigint-power',
  'scalar.builtins',
]);

/** The profile of a claim. A target of m3 has neither what m5 brings nor a loop or a call. */
export const profileOf = (features: readonly string[], loopOrCall: boolean): 'm3' | 'm4' | 'm5' =>
  (features.some((feature) => M5_CAPABILITIES.has(feature)) ? 'm5' : loopOrCall ? 'm4' : 'm3');

// The type that a parameter, a field or a result of a claim has.
const typeOf = ({ type, nullable }: { type: string; nullable?: readonly string[] | undefined }) =>
  (nullable ? `${type}?` : type) as Type;

// The types of the inputs of a claim, those of the fields of its records too.
export function inputTypes(domain: readonly Parameter[]): Type[] {
  return domain.flatMap((parameter) =>
    (parameter.type === 'record' ? ['record' as const, ...parameter.fields.map(typeOf)] : [typeOf(parameter)]));
}

const BASE_CAPABILITIES: ReadonlySet<string> = new Set(['scalar.bool', 'scalar.bigint', 'scalar.number', 'scalar.string']);

/**
 * Whether the capabilities of a claim are those of its rules and of the types that it names: of its inputs, of
 * its results, and the type that each rule works on (`call-string` works on a string). `hidden`: the claim has a
 * tagged value whose base type none of these may name, so it may have more base capabilities than they give, and
 * one that lacks or has too many of those is not noticed.
 */
export function capabilitiesFit(
  features: readonly string[], domain: readonly Parameter[], results: readonly { type: string; nullable?: readonly string[] | undefined }[],
  hidden: boolean,
): boolean {
  const used = features.filter((feature) => !CAPABILITY_IDS.has(feature));
  const names = new Set(used);
  const worksOn = rules.flatMap(({ id, representation }) => (names.has(id) && representation !== null ? [representation] : []));
  // `tagged` is no type of a value: the rule says that there is a tagged one, of a base type that it does not name.
  const tagged: CapabilityId[] = (worksOn as readonly string[]).includes('tagged') ? ['scalar.tagged'] : [];
  const derived = new Set<string>([
    ...capabilitiesOf(used, [...inputTypes(domain), ...results.map(typeOf), ...worksOn.filter(isType)]).capabilities, ...tagged,
  ]);
  const claimed = new Set(features.filter((feature) => CAPABILITY_IDS.has(feature)));
  return [...derived].every((id) => claimed.has(id)) &&
    [...claimed].every((id) => derived.has(id) || (hidden && BASE_CAPABILITIES.has(id)));
}
