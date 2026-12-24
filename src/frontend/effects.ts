// The effects of a contract (M3 design "Effects"), checked against the record types of the parameters.
import type { TargetContract } from './contracts.ts';
import type { RecordType } from './records.ts';
import type { SourcePosition } from './snapshot.ts';
import { listed, type Parameter } from './subset.ts';

/** `span` is that of a string in contracts.json; null in the entry that counts the rejections not listed. */
export interface EffectRejection { span: SourcePosition | null; message: string }

/** Whether an effect gives `root` the field. Both modes include reading. */
export const covers = (effects: TargetContract['effects'], root: string, field: string): boolean =>
  effects.some((effect) => effect.root === root && effect.field === field);

/** Every rejection is INVALID_CONTRACT for the target. `records` is that of checkFunction. */
export function checkEffects(
  contract: Pick<TargetContract, 'effects' | 'effectSpans'>,
  parameters: readonly Parameter[],
  records: ReadonlyMap<string, RecordType>,
): EffectRejection[] {
  const names = new Set(parameters.map(({ name }) => name));
  const rejections: EffectRejection[] = [];
  contract.effects.forEach(({ root, field }, i) => {
    const reject = (at: 'root' | 'field', message: string) => {
      rejections.push({ span: contract.effectSpans?.[i]![at] ?? null, message: `effects[${i}]: ${message}` });
    };
    if (!names.has(root)) return reject('root', `${root} is not a parameter`);
    const record = records.get(root);
    if (!record) return reject('root', `${root} is not a record`);
    const member = record.members.get(field);
    if (!member) return reject('field', `the type of ${root} has no field ${field}`);
    if (member.kind === 'optional') return reject('field', `the field ${field} is optional`);
    if (member.kind === 'method') return reject('field', `${field} is a method`);
    if (member.kind === 'other') return reject('field', `the field ${field} is not a bigint, boolean or number`);
    const first = contract.effects.findIndex((other) => other.root === root && other.field === field);
    if (first < i) reject('field', `the field ${field} of ${root} is already in effects[${first}]`);
  });
  return listed(rejections, (more) => ({ span: null, message: `${more} more rejections are not listed` }));
}
