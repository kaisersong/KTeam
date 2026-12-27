import {KTeamError} from '../errors.js';
import {entityKey,exactMentionSpan} from './mentions.js';
import {beijing,defaultEvidenceNotice} from './timeline.js';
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

// Only a single, explicit attribute in a complete message can establish
// sufficiency. A matching title, a question or an intent is not an answer.
function answeredAttribute(question:string,term:string,seeds:EvidenceEvent[],known:Map<string,string>) {
  if (!term || asksAboutTime(question) || /[?。!,;、].*\S|以及|分别|是否|变更|变化|更改|调整|执行|决定|依据|对照|还有/.test(question)) return;
  const query=entityKey(question).replace(/^请问\s*/,'');
  if (!query.startsWith(term)) return;
  const field=query.slice(term.length).trim().match(/^的?([\p{L}\d ]{2,24}?)(?:是(?:什么|谁|哪位|哪里)|在哪(?:里|儿)?)\??$/u)?.[1]?.trim();
  if (!field || /能否|如何|结果|状态|情况|结论|原因|进度|步骤|过程|哪些|分工|和|以及|或者/.test(field)) return;
  const words=[...segmenter.segment(field)].filter(w=>w.isWordLike && w.segment.length>=2).map(w=>w.segment);
  if (!words.length) return;
  for (const e of seeds) {
    if (e.source!=='message' || !['讨论','进展'].includes(e.stage) || !exactMentionSpan(e.excerpt,term)
        || !known.get(e.ref)?.includes(e.excerpt) || /[?？…]|暂|待|拟|未|没|可能|建议|计划|不|或|更正|变更|仅限|取消/.test(e.excerpt)) continue;
    for (const clause of entityKey(e.excerpt).split(/[。!?;\n]/)) {
      const subject=clause.trim();
      if (!subject.startsWith(term)) continue;
      const rest=subject.slice(term.length).trim().replace(/^的\s*/,'');
      if (!rest.startsWith(field)) continue;
      const value=rest.slice(field.length).trim();
      if (/^(?:是|为|:|在)\s*[\p{L}\d]/u.test(value)
          && !/谁|哪|什么|多少|保密|未知|另见|如下/.test(value)) return words;
    }
  }
}

export function selectEvidence(question:string,t:EvidenceTimeline,retrieved?:readonly Excerpt[]) {
  const known=validate(t.entries,retrieved??[]);
  const selected=(entries:EvidenceEvent[])=>({entries,known,omitted:t.entries.length-entries.length});
  // A census, chronology, or incomplete/conflicting record must retain every
  // available witness and the original limitations on drawing conclusions.
  const q=question.normalize('NFKC');
  const dates=q.match(period)??[];
  if (!known.size || t.partial || t.omitted || t.conflict || t.official?.length || t.trimmed?.length ||
      t.warnings.some(w=>w!==defaultEvidenceNotice) || exhaustive.test(q) ||
      dates.length>1 || dates.some(x=>/季度|^Q/i.test(x))) return selected(t.entries);
  const term=entityKey(t.term);
  const seeds=t.entries.filter(e=>known.has(e.ref));
  const answered=answeredAttribute(q,term,seeds,known);
  if (answered) {
    // Keep competing values, restrictions and corrections, even when the
    // qualifier has no subject of its own. Filter only unrelated background.
    return selected(t.entries.filter(e=>known.has(e.ref) || e.evidence?.relation==='defines'
      || ['取消','改期','待确认','否定','纪要共识','决策表述'].includes(e.stage)
      || /以此为准|更正|改为|改成|变更|调整|替换|作废|例外|仅|除外|不|未|无效|暂停|原定|取消|撤销|上述|前述|同上|限制|暂时|条件|改由|代替|接替|另行/.test(e.excerpt)
      || !exactMentionSpan(e.excerpt,term) || answered.some(word=>entityKey(e.excerpt).includes(word))));
  }
  const facets=[...new Set([...segmenter.segment(entityKey(q))]
    .filter(w=>w.isWordLike && w.segment.length>=2 && !term.includes(w.segment)).map(w=>w.segment))];
  // Short, broad questions do not identify a facet we can safely narrow to.
  const relevant=t.entries.filter(e=>{
    const text=entityKey(e.excerpt);
    return facets.some(word=>text.includes(word));
  });
  if (!relevant.length) return selected(t.entries);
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
