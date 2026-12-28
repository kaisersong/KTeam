import {entityKey} from './mentions.js';
import {asksCalendarCensus,focusWords,hasRequestedDates,refersToCalendar,requestedDates,unresolvedDates} from './retrieval.js';
import {beijing} from './timeline.js';
import type {EvidenceEvent,EvidenceTimeline} from './types.js';

// A date in a second question about chat is not a second calendar window.
// Keep short follow-ups such as "2月呢" with their original subject.
function calendarScope(question:string) {
  const parts=question.normalize('NFKC').split(/[?。!;\n]+/);
  return parts.flatMap(part=>{
    if(!/群|聊天|消息|发言|纪要/.test(part))return [part];
    return part.split(',').filter(clause=>refersToCalendar(clause) ||
      ((hasRequestedDates(clause)||unresolvedDates(clause)) && !/群|聊天|消息|发言|纪要/.test(clause)));
  }).join(' ');
}

type Row={day:string;ref:string;title:string};

// Lexical subsets are independent and may overlap. No semantic classification,
// identity or decision is inferred from the topic, the question or the title.
function subsets(question:string,term:string,rows:Row[]) {
  const query=term?entityKey(question).replaceAll(entityKey(term),' '):entityKey(question);
  const words=new Set(focusWords(question,term).map(w=>w.word));
  const labels=new Set<string>();
  for (const [text] of query.matchAll(/\p{Script=Han}+|[a-z]+/gu)) {
    // Match a complete shared phrase before counting its parts. Asking for
    // 周例会 does not also request all other titles containing 例会.
    for (let i=0;i<text.length-1;i++) {
      const start=text.slice(i,i+2);
      if (!words.has(start) && !words.has(text)) continue;
      let end=i+2;
      if (!rows.some(r=>r.title.includes(start))) continue;
      while (end<text.length && rows.some(r=>r.title.includes(text.slice(i,end+1)))) end++;
      const label=text.slice(i,end);
      if (!/[a-z]/.test(label) || label===text) labels.add(label);
      i=end-1;
    }
  }
  const groups=[];
  let remaining=rows.length*2;
  for (const label of labels) {
    const members=rows.filter(row=>row.title.includes(label));
    if (members.length===rows.length) continue;
    remaining-=members.length;
    // This is only a counting aid. Keep the original evidence, even when
    // many overlapping keywords would repeat every line several times.
    if (remaining<0) return [];
    groups.push(JSON.stringify(label)+' '+members.length+'条'+members.map(row=>row.ref).join(''));
  }
  return groups;
}

function tally(rows:Row[]) {
  const months=new Map<string,Map<string,string[]>>();
  for (const row of rows) {
    const month=row.day.slice(0,7),day=row.day.slice(8);
    const days=months.get(month)??new Map<string,string[]>();
    const refs=days.get(day)??[];
    refs.push(row.ref);
    days.set(day,refs);
    months.set(month,days);
  }
  let dayCount=0;
  const breakdown=Array.from(months,([month,group])=>{
    dayCount+=group.size;
    const subtotal=months.size>1?'('+[...group.values()].flat().length+'条)':'';
    return month+subtotal+' '+Array.from(group,([day,refs])=>day+'日'+refs.join('')).join(' ');
  });
  return rows.length+'条，'+dayCount+'天。'+breakdown.join('，');
}

// Only after selectEvidence has checked the complete source set. Group by the
// source timestamp, not dates in the excerpt. Equal titles are separate records.
export function calendarSummary(question:string,t:EvidenceTimeline,entries:EvidenceEvent[],key:(ref:string)=>string) {
  if (!asksCalendarCensus(question)) return '';
  const scope=calendarScope(question);
  if (!scope||unresolvedDates(scope))return '';
  const within=requestedDates(scope);
  const rows=entries.filter(e=>e.source==='meeting' && e.calendarOrigin!=='detail' && within(e.occurredAt))
    .sort((a,b)=>a.occurredAt-b.occurredAt || a.ref.localeCompare(b.ref))
    .map(e=>({day:beijing(e.occurredAt).slice(0,10),ref:'['+key(e.ref)+']',title:entityKey(e.excerpt.split('\n',1)[0]!)}));
  if (!rows.length) return '本轮未见相应日程，不能推断没有开会。';
  const partial=t.partial || t.omitted || t.trimmed?.length ||
    t.entries.some(e=>e.source==='meeting' && within(e.occurredAt) && !entries.includes(e));
  const header=partial?'仅核验到部分日程，不能推断总数。可见各类日程合计':'本轮命中的各类日程记录共';
  const groups=entries.some(e=>e.calendarOrigin==='mixed'&&within(e.occurredAt))?[]:subsets(scope,t.term,rows);
  return [header+tally(rows),'问某类只计对应条目。'+(groups.length?'按日程摘录含词统计，可重叠。'+groups.join('，'):'')].join('\n');
}
