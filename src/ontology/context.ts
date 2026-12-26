import {KTeamError} from '../errors.js';
import type {PackItem} from './types.js';

export function normalize(term: string) {
  return term.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
}

export function timestamp(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > 8640000000000000)
    throw new KTeamError('ontology_time_invalid');
  return value;
}

// Bound the actual serialized context, including the conflict and freshness notices.
// Byte counts are reproducible even when two callers use different tokenizers.
export function contextPack(matches: PackItem[], budget: unknown = 8000) {
  if (typeof budget !== 'number' || !Number.isInteger(budget) || budget < 512 || budget > 32000)
    throw new KTeamError('ontology_budget_invalid');
  const warnings: string[] = [];
  if (matches.some(item => item.conflict)) warnings.push('存在口径冲突，请使用已发布版本，并向负责人反馈差异。');
  if (matches.some(item => item.stale)) warnings.push('部分来源已变化，使用前请复核。');
  const pack = {items: [] as PackItem[], warnings, omitted: matches.length, budgetBytes: budget};
  for (const item of matches) {
    pack.items.push(item);
    pack.omitted--;
    if (Buffer.byteLength(JSON.stringify(pack)) > budget) {
      pack.items.pop();
      pack.omitted++;
    }
  }
  return pack;
}
