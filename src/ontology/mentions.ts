import {safeSourceText} from './extract.js';
import {normalize} from './context.js';
import type {EvidenceInput} from './evidence.js';
import type {Observation} from './types.js';

const segmenter = new Intl.Segmenter('zh',{granularity:'word'});
const generic = /^(?:工作|项目|产品|业务|会议|需求|讨论|管理|进展|沟通|汇报|培训|安排|计划|时间|相关|同步|方案|评审|分享|周会|例会|线上|视频|参加|大家|通知|邀请|今天|明天|下午|上午)+$/u;

// Only contiguous words count. Do not join across a redaction, whitespace or punctuation.
function phrases(text:string, wanted?:Set<string>) {
  const found = new Set<string>();
  const words: string[] = [];
  for (const part of segmenter.segment(normalize(text))) {
    if (!part.isWordLike || !/^[\p{L}\p{N}]+$/u.test(part.segment)) {
      words.length = 0;
      continue;
    }
    words.push(part.segment);
    if (words.length>5) words.shift();
    let term = '';
    for (let i=words.length-1; i>=0; i--) {
      term = words[i]+term;
      if (term.length>24) break;
      if (term.length>=4 && (wanted ? wanted.has(term) : /^\p{L}/u.test(term) && !generic.test(term))) found.add(term);
    }
  }
  return found;
}

// Derive candidate links within a single authorized scan. Require an exact
// phrase in both sources, with recurrence for short terms. Never infer causality.
export function linkMentions(rows: EvidenceInput[], records: Observation[]) {
  const index = new Map<string,{meetings:Set<number>; messages:Set<number>}>();
  for (const [i,row] of rows.entries()) {
    if (row.source!=='meeting') continue;
    const title = row.signals.find(s=>s.relation==='discusses')?.term;
    if (!title) continue;
    for (const term of phrases(title)) {
      if (!index.has(term)) index.set(term,{meetings:new Set(),messages:new Set()});
      index.get(term)!.meetings.add(i);
    }
  }
  if (!index.size) return;
  const terms = new Set(index.keys());
  const texts = records.map(record=>normalize(safeSourceText(record.text,record.kind==='meeting')));
  for (const [i,row] of rows.entries()) {
    if (row.source!=='message') continue;
    for (const term of phrases(texts[i]!,terms)) index.get(term)!.messages.add(i);
  }
  const matches = [...index].filter(([term,hits])=>hits.messages.size &&
    (term.length>=6 || (hits.meetings.size>=2 && hits.messages.size>=2)));
  matches.sort(([a],[b])=>b.length-a.length || a.localeCompare(b));
  const linked = new Map<number,string[]>();
  for (const [term,hits] of matches) {
    for (const i of [...hits.meetings,...hits.messages]) {
      const row = rows[i]!;
      const prior = linked.get(i) ?? [];
      if (row.signals.length>=3 || row.signals.some(s=>normalize(s.term)===term) || prior.some(s=>s.includes(term))) continue;
      const line = texts[i]!;
      const at = line.indexOf(term);
      if (at<0) continue;
      const excerpt = line.slice(Math.max(0,at-32),at+term.length+32).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'');
      linked.set(i,[...prior,term]);
      row.signals.push({term,excerpt,kind:'Concept',relation:'mentions',confidence:0.5});
    }
  }
}
