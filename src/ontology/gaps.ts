import {KTeamError} from '../errors.js';
import {entityKey,exactMentionSpan,mentionSpan} from './mentions.js';
import {asksCalendarCensus} from './retrieval.js';
import {beijing,defaultEvidenceNotice} from './timeline.js';
import type {EvidenceEvent,EvidenceTimeline} from './types.js';

export type Excerpt=Pick<EvidenceEvent,'ref'|'source'|'occurredAt'|'excerpt'>;

const count=/多少|几(?:个|次|条|场|天|份|项|回)|总数|统计|共计|次数|场次|各有/;
const chronology=/逐(?:个|一|条)|全部|所有|每次|历次|时间线|全过程|从头|分别|最早|首次|起止|前后|对比|演变|变化|矛盾|冲突/;
const exhaustive=(q:string)=>count.test(q) || chronology.test(q) || asksCalendarCensus(q);
const period=/(?:\d{4}年\s*)?(?:1[0-2]|0?[1-9])\s*月|(?:\d{4}[-/.])\d{1,2}|第?[一二三四1-4]季度|\bQ[1-4]\b/gi;
const checkpoint=new Set(['决策表述','纪要共识','计划','改期','取消','否定','待确认','进展','开放','会议纪要']);
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});

export function asksAboutTime(question:string) {
  return exhaustive(question) || /日期|哪(?:天|年|月|日)|何时|时候|时间|进展|当时|此前|后来|之前|之后|早期|最初|后续|上周|本周|最近|现在|今天|昨天|明天|日程|几时|几[点号]|\d+年|\d+日/.test(question)
    || !!question.match(period);
}

function validate(entries:readonly EvidenceEvent[],rows:readonly Excerpt[]) {
  const originals=new Map(entries.map(e=>[e.ref,e]));
  if (originals.size!==entries.length) throw new KTeamError('ontology_source_changed',409);
  for (const row of entries) {
    if (!Number.isSafeInteger(row.occurredAt) || !Number.isFinite(new Date(row.occurredAt+8*3600000).getTime()) ||
        !['meeting','message'].includes(row.source) || !(row.source==='meeting'?/^H(?:0|[1-9]\d*)$/:/^G(?:0|[1-9]\d*)$/).test(row.ref))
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

const parallel=/[?。!,;、\n]\s*\S|以及|和|与/;
const qualification=/[?？]|质疑|反问|以此为准|更正|改为|改成|变更|调整|替换|作废|例外|仅|除外|不|未|无效|暂停|原定|取消|撤销|上述|前述|同上|限制|暂时|条件|改由|代替|接替|另行|只限|须|除非|但|…|\.{3}|\*{2}/;

// A title, a question or an intent cannot fill a field. Each requested
// field needs its own explicit subject, predicate and value in the same clause.
function answeredAttributes(q:string,term:string,seeds:EvidenceEvent[],known:Map<string,string>) {
  if (!term || asksAboutTime(q) || /是否|变更|更改|调整|执行|决定|依据|对照|还有/.test(q)) return;
  const query=entityKey(q).replace(/^请问\s*/,'');
  const fields=new Set<string>();
  for (const part of query.split(/[?。!,;、\n]+|以及|和|与/).map(x=>x.trim()).filter(Boolean)) {
    const rest=part.startsWith(term)?part.slice(term.length).trim().replace(/^的\s*/,''):part;
    const field=rest.replace(/(?:是(?:什么|谁|哪位|哪里)|在哪(?:里|儿)?|呢)$/,'').trim();
    if (!/^[\p{L}\d ]{2,24}$/u.test(field) || /能否|如何|结果|状态|情况|结论|原因|进度|步骤|过程|哪些|分工|或者/.test(field)) return;
    fields.add(field);
  }
  if (!fields.size) return;
  const clauses=seeds.flatMap(e=>{
    if (e.source!=='message' || !['讨论','进展'].includes(e.stage) || !exactMentionSpan(e.excerpt,term)
        || !known.get(e.ref)?.includes(e.excerpt) || /[?？…]|\.{3}|\*{2}|暂|待|拟|未|没|可能|建议|计划|不|或|更正|变更|仅限|取消/.test(e.excerpt)) return [];
    return entityKey(e.excerpt).split(/[。!?;\n]/).map(x=>x.trim()).filter(x=>x.startsWith(term))
      .map(x=>x.slice(term.length).trim().replace(/^的\s*/,''));
  });
  const anchors=new Set<string>();
  for (const field of fields) {
    const answer=clauses.find(rest=>{
      if (!rest.startsWith(field)) return false;
      const value=rest.slice(field.length).trim();
      return /^(?:是|为|:|在)\s*[\p{L}\d]/u.test(value) && !/谁|哪|什么|多少|保密|未知|另见|如下/.test(value);
    });
    if (!answer) return;
    anchors.add(field);
    for (const word of segmenter.segment(answer)) {
      if (word.isWordLike && word.segment.length>=2) anchors.add(word.segment);
    }
  }
  return [...anchors];
}

// A spelling variant alone is not corroboration. Once all exact passages
// from both sources are in hand, require an additional connection to the
// request. Never narrow a census or suppress a change of state this way.
function supportedVariants(q:string,t:EvidenceTimeline,known:Map<string,string>) {
  if (exhaustive(q) || !exactMentionSpan(q,t.term)) return t.entries;
  const exact=t.entries.filter(e=>exactMentionSpan(e.excerpt,t.term));
  if (exact.length===t.entries.length || new Set(exact.map(e=>e.source)).size<2 ||
      !exact.every(e=>known.get(e.ref)?.includes(e.excerpt))) return t.entries;
  const content=exact.map(e=>entityKey(e.excerpt)).join('\n');
  const parts=entityKey(q).split(/[?。!,;、\n]+|以及|和|与/).filter(x=>x.trim());
  const words=parts.map(x=>[...segmenter.segment(x)].filter(w=>w.isWordLike && w.segment.length>=2 &&
    !entityKey(t.term).includes(w.segment)).map(w=>w.segment));
  if (words.length<2 || !words.every(part=>part.some(word=>content.includes(word)))) return t.entries;
  const anchors=words.flat();
  return t.entries.filter(e=>{
    if (known.has(e.ref) || e.source!=='message' || e.stage!=='讨论' ||
        e.evidence?.relation!=='mentions' || qualification.test(e.excerpt) || !mentionSpan(e.excerpt,t.term)) return true;
    const text=entityKey(e.excerpt);
    return anchors.some(word=>text.includes(word)) || /[=:]|由|负责|取消|延后|改期|更换/.test(text);
  });
}

// Once every period has a specific witness, a spelling variant still
// needs a matching facet of its own. An unrelated question or change of
// state for a different object is not evidence about the exact subject.
const generalWord=/^(?:什么|如何|怎么|消息|讨论|哪些|是否|情况|进展|相关|安排|时间|要求|建议|计划|支持|会议|哪个|问题|内部|已经|提到|记录|负责|可以|确认|需要|工作|后来|具体|上线)$/;
function specificTerms(facets:string[],term:string) {
  return facets.filter(w=>!generalWord.test(w) && /\p{L}/u.test(w) && !mentionSpan(w,term));
}

// Separate dated questions can have independent coverage. An interval,
// missing month, mixed census or ambiguous year needs the full history.
function datedEvidence(q:string,t:EvidenceTimeline,known:Map<string,string>) {
  if (!exactMentionSpan(q,t.term) || chronology.test(q) || /至|期间|以来|截至|之前|之后|去年|明年|今年|上月|下月/.test(q)) return t.entries;
  const parts=q.split(/[?。!;\n]+/).map(x=>x.trim()).filter(Boolean);
  const exact=t.entries.filter(e=>exactMentionSpan(e.excerpt,t.term));
  const months=new Set<string>(),uncertain=new Set<string>();
  const terms=new Set<string>();
  const anchors=new Set<string>();
  let covered=exact.length>0 && exact.every(e=>known.get(e.ref)?.includes(e.excerpt));
  for (const part of parts) {
    const spans=part.match(period);
    const month=spans?.length===1 && spans[0]!.match(/^(?:(\d{4})年\s*)?(\d{1,2})\s*月$/);
    if (!month) return t.entries;
    const group=/群|消息|发言|聊天/.test(part),calendar=/日程|例会|会议|开会/.test(part);
    if (count.test(part) && (!calendar || group)) return t.entries;
    const rows=t.entries.filter(e=>{
      const when=beijing(e.occurredAt);
      return Number(when.slice(5,7))===Number(month[2]) && (!month[1] || when.startsWith(month[1]));
    });
    const dates=new Set(rows.map(e=>beijing(e.occurredAt).slice(0,7)));
    if (dates.size!==1) return t.entries;
    const date=beijing(rows[0]!.occurredAt).slice(0,7);
    months.add(date);
    const facets=[...segmenter.segment(entityKey(part.replace(period,'')))]
      .filter(w=>w.isWordLike && w.segment.length>=2 && !entityKey(t.term).includes(w.segment)).map(w=>w.segment);
    for (const word of facets) terms.add(word);
    const specific=specificTerms(facets,t.term);
    for (const word of specific) anchors.add(word);
    const matches=rows.filter(e=>exact.includes(e));
    if (calendar && !matches.some(e=>e.source==='meeting')) return t.entries;
    const witness=rows.some(e=>e.source==='message' && known.get(e.ref)?.includes(e.excerpt) &&
      specific.some(w=>entityKey(e.excerpt).includes(w)) && !!mentionSpan(e.excerpt,t.term));
    if (!witness && (!calendar || group || !count.test(part))) covered=false;
    if (!matches.length || group && !matches.some(e=>e.source==='message')) {
      // A variant plus a separate query term can locate a period, but
      // cannot certify its contents. Keep every witness in that period.
      if (!rows.some(e=>e.source==='message' && mentionSpan(e.excerpt,t.term) && specific.some(word=>entityKey(e.excerpt).includes(word))))
        return t.entries;
      uncertain.add(date);
    }
  }
  if (months.size<2 || uncertain.size===months.size) return t.entries;
  return t.entries.filter(e=>{
    if (known.has(e.ref) || exact.includes(e) || e.source!=='message' || e.evidence?.relation!=='mentions' ||
        !mentionSpan(e.excerpt,t.term) || !['讨论','建议'].includes(e.stage) || e.excerpt.match(period) ||
        /改期|排期|例会|日程|会议|交付|延期|更换|撤回/.test(e.excerpt)) return true;
    if (covered && anchors.size &&
        !/更正|变更|取消|撤销|改为|否认|质疑|反问|尚未|并非|撤回|不可|不得|禁止|相反|限制|例外|以此为准|除非|仅限|未定|作废|上文|上述|前述|同上|这项|该项|另行|暂缓|决定|已完成|已上线|已交付|停用/.test(e.excerpt)) {
      const text=entityKey(e.excerpt);
      return [...anchors].some(word=>text.includes(word));
    }
    if (qualification.test(e.excerpt) || /负责/.test(e.excerpt)) return true;
    const text=entityKey(e.excerpt);
    const date=beijing(e.occurredAt).slice(0,7);
    if (uncertain.has(date) || months.has(date) && /由|是|为|[=:]|[0-9]/.test(text)) return true;
    return [...terms].some(word=>text.includes(word));
  });
}

// A calendar census still needs every calendar hit. Only remove isolated
// inflected message fragments, after each other question has a direct witness.
function calendarEvidence(q:string,t:EvidenceTimeline,known:Map<string,string>) {
  const parts=entityKey(q).split(/[?。!,;\n]+/).map(x=>x.trim()).filter(Boolean);
  const census=parts.filter(exhaustive);
  if (!census.length || census.some(x=>chronology.test(x) || parallel.test(x)
      || !/日程|会议|开会/.test(x) || /消息|讨论|聊天|记录/.test(x))) return t.entries;
  const exact=t.entries.filter(e=>exactMentionSpan(e.excerpt,t.term));
  if (!exact.some(e=>e.source==='meeting') || !exact.some(e=>e.source==='message' && known.get(e.ref)?.includes(e.excerpt))) return t.entries;
  const others=parts.filter(p=>!exhaustive(p)).join('?');
  if (others && !answeredAttributes(others,entityKey(t.term),exact,known)) return t.entries;
  const context=[entityKey(q),...exact.map(e=>entityKey(e.excerpt))];
  return t.entries.filter(e=>{
    if (known.has(e.ref) || exact.includes(e) || e.source!=='message' || e.stage!=='讨论'
        || (e.evidence && e.evidence.relation!=='mentions') || qualification.test(e.excerpt)) return true;
    const hit=mentionSpan(e.excerpt,t.term);
    if (!hit) return true;
    const fragment=entityKey(e.excerpt.slice(0,hit.start)+' '+e.excerpt.slice(hit.end)).replace(/。$/,'');
    if (!/^[\p{L} ]+$/u.test(fragment) || /是|为|在|由|会|日程|安排|排期|[零一二三四五六七八九十百千万两]/.test(fragment)) return true;
    // Include shared word fragments even if segmentation differs in context.
    const pairs=[...fragment.matchAll(/(?=(\p{L}{2}))/gu)];
    return !pairs.length || pairs.some(m=>context.some(line=>line.includes(m[1]!)));
  });
}

export function selectEvidence(question:string,t:EvidenceTimeline,retrieved?:readonly Excerpt[]) {
  const known=validate(t.entries,retrieved??[]);
  const selected=(entries:EvidenceEvent[])=>({entries,known,omitted:t.entries.length-entries.length});
  // Incomplete or conflicting records retain every available witness and
  // the original limitations on drawing conclusions.
  const q=question.normalize('NFKC');
  const dates=q.match(period)??[];
  if (!known.size || t.partial || t.omitted || t.conflict || t.official?.length || t.trimmed?.length ||
      t.warnings.some(w=>w!==defaultEvidenceNotice) || dates.some(x=>/季度|^Q/i.test(x)))
    return selected(t.entries);
  if (dates.length>1) return selected(datedEvidence(q,t,known));
  if (exhaustive(q)) return selected(calendarEvidence(q,t,known));
  const term=entityKey(t.term);
  const seeds=t.entries.filter(e=>known.has(e.ref));
  const answered=answeredAttributes(q,term,seeds,known);
  if (answered) {
    // Keep competing values, restrictions and corrections, even when the
    // qualifier has no subject of its own. Filter only unrelated background.
    return selected(t.entries.filter(e=>{
      if (known.has(e.ref) || (e.evidence && e.evidence.relation!=='mentions')
          || ['取消','改期','待确认','否定','纪要共识','决策表述','开放','会议纪要','疑问'].includes(e.stage)
          || qualification.test(e.excerpt)) return true;
      const text=entityKey(e.excerpt);
      if (answered.some(word=>text.includes(word))) return true;
      if (exactMentionSpan(e.excerpt,t.term)) return false;
      // A spelling variant is only a lookup hint. Never discard an
      // unrecognised link, another source, or a possible competing value.
      return !mentionSpan(e.excerpt,t.term) || e.source!=='message' || e.stage!=='讨论'
        || /[\d:：=]|是|为|在|由/.test(e.excerpt);
    }));
  }
  // One matching fragment cannot establish coverage of another question.
  if (parallel.test(q)) return selected(supportedVariants(q,t,known));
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
  const requested=dates[0]?.replace(/\s/g,'').match(/^(?:(\d{4})[年/.-])?(\d{1,2})月?$/);
  for (const e of [...t.entries].reverse()) {
    if (keep.has(e.ref)) continue;
    const date=beijing(e.occurredAt).slice(0,7);
    const inPeriod=requested && (!requested[1] || date.startsWith(requested[1]))
      && Number(date.slice(5))===Number(requested[2]);
    // A result for another period or another subject does not cover a
    // decision or a change in state, even if its wording is very similar.
    if (!kinds.has(e.source) || checkpoint.has(e.stage) || e.stage==='疑问' || qualification.test(e.excerpt)
        || (e.evidence && e.evidence.relation!=='mentions')
        || (timed && (inPeriod || !months.has(date)))) {
      keep.add(e.ref);
      kinds.add(e.source);
    }
  }
  return selected(t.entries.filter(e=>keep.has(e.ref)));
}
