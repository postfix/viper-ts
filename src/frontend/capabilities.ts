// The capability gates (spec section 2). A function is read only when every capability that it needs
// is open in semantics/qualification.json: that of each type of its signature and that of each rule
// that it or a clause uses. No option, environment variable or project file takes part.
import { readFileSync } from 'node:fs';
import { RULES as rules } from '../lower/rules.ts';
import { loadSchema, parseJson } from '../json.ts';
import type { Type } from '../lower/ir.ts';
import type { Parameter } from './subset.ts';
import { arrayOf, baseOf, elementLiteralsOf, elementNullablesOf, elementOf, isArray, isTagged, type ScalarType, type ValueType } from '../values.ts';

export type CapabilityId = 'scalar.bool' | 'scalar.bigint' | 'scalar.number' | 'scalar.string' | 'scalar.tagged' | 'heap.record' | 'control.loop' | 'call.closed' | 'function.inferred-result' | 'scalar.math' | 'module.constant' | 'function.value' | 'scalar.number-bits' | 'scalar.number-shift' | 'scalar.bigint-bits' | 'scalar.number-remainder' | 'scalar.bigint-power' | 'scalar.builtins' | 'heap.array' | 'heap.array.tagged' | 'heap.array.record' | 'contract.quantifier';

type PlainType = ScalarType | "record" | `${ValueType | "record"}[]`;
const OF_TYPE: Record<PlainType, CapabilityId> = {
  boolean: 'scalar.bool', bigint: 'scalar.bigint', number: 'scalar.number', string: 'scalar.string',
  record: 'heap.record',
  nullish: 'scalar.tagged', 'bigint?': 'scalar.tagged', 'boolean?': 'scalar.tagged', 'number?': 'scalar.tagged',
  'string?': 'scalar.tagged',
  'bigint[]': 'heap.array', 'boolean[]': 'heap.array', 'number[]': 'heap.array', 'string[]': 'heap.array', 'record[]': 'heap.array.record',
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

const arrayCapability = (type: Parameters<typeof elementOf>[0]): CapabilityId =>
  type === 'record[]' ? 'heap.array.record' : elementLiteralsOf(type) || elementNullablesOf(type) ? 'heap.array.tagged' : 'heap.array';

export const isType = (of: string): of is Type => Object.hasOwn(OF_TYPE, of) ||
  (isArray(of) && Object.hasOwn(OF_TYPE, arrayOf(elementOf(of))));

/** The capability that a type, or a rule by its ID, needs. */
export const capabilityOf = (of: string): CapabilityId | undefined =>
  (isArray(of) && isType(of) ? arrayCapability(of) : OF_TYPE[of as PlainType]) ?? rules.find((rule) => rule.id === of)?.capability;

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
  // An array needs that of its elements, and that of number, which its length and indexes are.
  const byType = new Set(types.flatMap((type) => (isArray(type)
    ? [arrayCapability(type), 'heap.array' as const, OF_TYPE[elementOf(type)], OF_TYPE.number,
      ...(arrayCapability(type) === 'heap.array.tagged' ? ['scalar.tagged' as const] : [])]
    : type !== 'record' && type !== 'nullish' && isTagged(type) ? [OF_TYPE[type], OF_TYPE[baseOf(type)]] : [OF_TYPE[type]])));
  const byRule = rules.filter((rule) => used.has(rule.id)).map((rule) => rule.capability);
  // Every array rule needs numeric indexes and length, even when a literal index did not use a number rule.
  if (byRule.includes('heap.array.tagged')) byRule.push('heap.array', 'scalar.tagged');
  if (byRule.includes('heap.array.record')) byRule.push('heap.array', 'heap.record');
  if (byRule.includes('heap.array')) byRule.push('scalar.number');
  return { capabilities: [...new Set([...byType, ...byRule])].sort(), byType };
}

/** The names in the features of a claim that are capabilities. Every other name is the ID of a rule. */
export const CAPABILITY_IDS: ReadonlySet<string> =
  new Set<string>(['heap.array.tagged', ...Object.values(OF_TYPE), ...rules.map((rule) => rule.capability)]);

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
const M6_CAPABILITIES: ReadonlySet<string> = new Set(['heap.array', 'heap.array.tagged', 'heap.array.record', 'contract.quantifier']);

/** The profile of a claim. A target of m3 has neither what m5 brings nor a loop or a call. */
export const profileOf = (features: readonly string[], loopOrCall: boolean): 'm3' | 'm4' | 'm5' | 'm6' =>
  (features.some((feature) => M6_CAPABILITIES.has(feature)) ? 'm6'
    : features.some((feature) => M5_CAPABILITIES.has(feature)) ? 'm5' : loopOrCall ? 'm4' : 'm3');

// The type that a parameter, a field or a result of a claim has.
const typeOf = ({ type, nullable }: { type: string; nullable?: readonly string[] | undefined }) =>
  (nullable ? `${type}?` : type) as Type;

// The types of the inputs of a claim, those of the fields of its records too.
export function inputTypes(domain: readonly Parameter[]): Type[] {
  return domain.flatMap((parameter) => parameter.type === 'record'
    ? ['record' as const, ...parameter.fields.map(typeOf)]
    : parameter.type === 'array' ? [arrayOf(parameter.element, parameter.literals, parameter.nullable),
      ...(parameter.element === 'record' ? parameter.fields.map(typeOf) : [])] : [typeOf(parameter)]);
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
  const used: string[] = [];
  const claimed = new Set<string>();
  for (const feature of features) {
    if (CAPABILITY_IDS.has(feature)) claimed.add(feature);
    else used.push(feature);
  }
  const names = new Set(used);
  const worksOn = rules.flatMap(({ id, representation }) => (names.has(id) && representation !== null ? [representation] : []));
  // `tagged` is no type of a value: the rule says that there is a tagged one, of a base type that it does not name.
  const tagged: CapabilityId[] = (worksOn as readonly string[]).includes('tagged') ? ['scalar.tagged'] : [];
  const derived = new Set<string>([
    ...capabilitiesOf(used, [...inputTypes(domain), ...results.map(typeOf), ...worksOn.filter(isType)]).capabilities, ...tagged,
  ]);
  return [...derived].every((id) => claimed.has(id)) &&
    [...claimed].every((id) => derived.has(id) || (hidden && BASE_CAPABILITIES.has(id)));
}
