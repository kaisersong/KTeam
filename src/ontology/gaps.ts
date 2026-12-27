import {KTeamError} from '../errors.js';
import {entityKey,exactMentionSpan} from './mentions.js';
import {beijing} from './timeline.js';
import type {EvidenceEvent,EvidenceTimeline} from './types.js';

export type Excerpt=Pick<EvidenceEvent,'ref'|'source'|'occurredAt'|'excerpt'>;

const exhaustive=/多少|几(?:个|次|条|场|天|份)|总数|统计|共计|逐(?:个|一|条)|全部|所有|每次|历次|时间线|全过程|从头|分别|最早|首次|起止|前后|对比|演变|变化|矛盾|冲突/;
const period=/(?:\d{4}年)?(?:1[0-2]|0?[1-9])月|(?:\d{4}[-/.])\d{1,2}|第?[一二三四1-4]季度|\bQ[1-4]\b/gi;
const checkpoint=new Set(['决策表述','纪要共识','计划','改期','取消','否定','待确认','进展','开放','会议纪要']);
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});

export function asksAboutTime(question:string) {
  return exhaustive.test(question) || /日期|哪(?:天|年|月|日)|何时|时候|时间|进展|当时|此前|后来|之前|之后|早期|最初|后续|上周|本周|最近|现在|今天|昨天|明天|日程|几时|几[点号]|\d+年|\d+日/.test(question)
    || !!question.match(period);
}

function validate(entries:readonly EvidenceEvent[],rows:readonly Excerpt[]) {
  const originals=new Map(entries.map(e=>[e.ref,e]));
  if (originals.size!==entries.length) throw new KTeamError('ontology_source_changed',409);
  for (const row of entries) {
    if (!['meeting','message'].includes(row.source) || !(row.source==='meeting'?/^H(?:0|[1-9]\d*)$/:/^G(?:0|[1-9]\d*)$/).test(row.ref))
      throw new KTeamError('ontology_source_changed',409);
  }
  const known=new Map<string,string>();
  for (const row of rows) {
    const verified=originals.get(row.ref);
    if (!verified || verified.source!==row.source || verified.occurredAt!==row.occurredAt ||
        (known.has(row.ref)&&known.get(row.ref)!==row.excerpt)) throw new KTeamError('ontology_source_changed',409);
    known.set(row.ref,row.excerpt);
  }
  return known;
}

// Search only the freshly authorized excerpts. No extra connector reads,
// inferred identity, or text from a previous question is part of the seed.
export function recentMatches(t:EvidenceTimeline):Excerpt[] {
  return t.entries.filter(e=>exactMentionSpan(e.excerpt,t.term)).slice(-3);
}

export function selectEvidence(question:string,t:EvidenceTimeline,retrieved?:readonly Excerpt[]) {
  const known=validate(t.entries,retrieved??[]);
  const selected=(entries:EvidenceEvent[])=>({entries,known,omitted:t.entries.length-entries.length});
  // A census, chronology, or incomplete/conflicting record must retain every
  // available witness and the original limitations on drawing conclusions.
  const q=question.normalize('NFKC');
  const dates=q.match(period)??[];
  if (!known.size || t.partial || t.omitted || t.conflict || t.official?.length || exhaustive.test(q) ||
      dates.length>1 || dates.some(x=>/季度|^Q/i.test(x))) return selected(t.entries);
  const term=entityKey(t.term);
  const facets=[...new Set([...segmenter.segment(entityKey(q))]
    .filter(w=>w.isWordLike && w.segment.length>=2 && !term.includes(w.segment)).map(w=>w.segment))];
  // Short, broad questions do not identify a facet we can safely narrow to.
  const relevant=t.entries.filter(e=>{
    const text=entityKey(e.excerpt);
    return facets.some(word=>text.includes(word));
  });
  if (!relevant.length) return selected(t.entries);
  const seeds=t.entries.filter(e=>known.has(e.ref));
  const keep=new Set([...known.keys(),...relevant.map(e=>e.ref)]);
  const kinds=new Set(t.entries.filter(e=>keep.has(e.ref)).map(e=>e.source));
  const timed=asksAboutTime(q);
  const months=new Set(seeds.map(x=>beijing(x.occurredAt).slice(0,7)));
  const requested=dates[0]?.match(/^(?:(\d{4})[年/.-])?(\d{1,2})月?$/);
  for (const e of [...t.entries].reverse()) {
    if (keep.has(e.ref)) continue;
    const date=beijing(e.occurredAt).slice(0,7);
    const inPeriod=requested && (!requested[1] || date.startsWith(requested[1]))
      && Number(date.slice(5))===Number(requested[2]);
    // A result for another period or another subject does not cover a
    // decision or a change in state, even if its wording is very similar.
    if (!kinds.has(e.source) || checkpoint.has(e.stage) || e.evidence?.relation==='defines'
        || (timed && (inPeriod || !months.has(date)))) {
      keep.add(e.ref);
      kinds.add(e.source);
    }
  }
  return selected(t.entries.filter(e=>keep.has(e.ref)));
}
