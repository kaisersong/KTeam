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
export function contextPack(matches: PackItem[], budget: unknown = 8000, tokens: unknown = budget) {
  if (typeof budget !== 'number' || !Number.isInteger(budget) || budget < 512 || budget > 32000)
    throw new KTeamError('ontology_budget_invalid');
  if (typeof tokens!=='number' || !Number.isInteger(tokens) || tokens<512 || tokens>32000)
    throw new KTeamError('ontology_budget_invalid');
  // A conservative upper bound for byte-level tokenizers. Never silently use
  // an unrelated model's tokenizer as an exact measure of provider usage.
  const limit=Math.min(budget,tokens);
  const warnings: string[] = [];
  const conflict=matches.some(item=>item.conflict);
  if (conflict) warnings.push('存在口径冲突，请使用已发布版本，并向负责人反馈差异。');
  if (matches.some(item => item.stale)) warnings.push('部分来源已变化，使用前请复核。');
  if (matches.some(item => item.kind==='Decision' && item.status==='superseded'))
    warnings.push('包含已被替代的决策，仅用于溯源，请以现行决策为准。');
  const trimmed={noSource:0,budget:0};
  const pack = {items: [] as PackItem[], warnings, conflict, omitted: matches.length, budgetBytes:budget,
    tokenBudget:tokens, accounting:'utf8-byte-upper-bound', trimmed};
  for (const item of matches) {
    if (!item.source?.approval || !item.source.steward || !item.version ||
      !(['certified','published'].includes(item.status) ||
        (item.kind==='Decision' && ['decided','superseded'].includes(item.status))))
      {trimmed.noSource++;continue;}
    pack.items.push(item);
    pack.omitted--;
    // Reserve space for counters that can still grow during selection.
    if (Buffer.byteLength(JSON.stringify(pack))+2*String(matches.length).length > limit) {
      trimmed.budget++;
      pack.items.pop();
      pack.omitted++;
    }
  }
  return pack;
}
