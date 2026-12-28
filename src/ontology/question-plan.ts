import {episode,intentKeys} from './episode.js';
import {combine} from './excerpts.js';
import {mentionSpan} from './mentions.js';
import {asksCalendarCensus,calendarScope,rankingHints,requestedDates,unresolvedDates} from './retrieval.js';
import {rankMatcher,titleMatch} from './relation-rank.js';
import {dateKey,questionParts,type QuestionPart} from './question-parts.js';
import type {Edge} from './timeline.js';
import type {EvidenceEvent,Observation} from './types.js';

type Link=Edge & {mask?:Uint8Array;strength?:number};
export type QuestionCatalog={term:string;edges:Link[];partial:boolean};
type Hit={edge:Link;day:string;keys:Set<number>;score:number;inside:boolean;preferred:boolean};
const byTime=(a:Hit,b:Hit)=>a.edge.occurredAt-b.edge.occurredAt;
const topicLimit=64;

function scorePart(edges:Link[],part:QuestionPart){
  const counts=new Map<number,number>();
  const hits=edges.map(edge=>{
    const {mask,version,occurredAt}=edge;
    const matches=mask?.length?rankMatcher(mask,version):undefined;
    const keys=new Set<number>();
    if(matches)for(const key of part.keys.keys())if(matches(key)){
      counts.set(key,(counts.get(key)??0)+1);
      keys.add(key);
    }
    return {edge,keys,score:0,day:dateKey(occurredAt),inside:part.within(occurredAt),preferred:part.prefer(occurredAt)};
  });
  // Estimate specificity inside this subject. Do not let common vocabulary,
  // a long transcript or a busy recent day occupy every slot.
  const weights=new Map([...counts].map(([key,n])=>[key,part.keys.get(key)!*Math.log2(1+edges.length/n)]));
  for(const hit of hits){
    const {edge,keys}=hit;
    const message=edge.source==='message';
    const kind=part.chat?message:part.calendar?!message:part.detail?message||edge.strength!==titleMatch:false;
    let score=0;
    for(const key of keys)score+=weights.get(key)!;
    hit.score=score+Number(kind)*4+Number(edge.evidence?.relation==='defines')*2+
      Number(hit.preferred)*4+Number(hit.inside)*4;
  }
  hits.sort((a,b)=>b.score-a.score||(part.oldest?byTime(a,b):byTime(b,a))||a.edge.ref.localeCompare(b.edge.ref));
  const inRange=hits.filter(hit=>hit.inside);
  const pool=inRange.length?inRange:hits;
  const matching=pool.filter(hit=>hit.keys.size);
  return {part,hits,weights,ranked:matching.length?matching:pool};
}

function calendarRows(question:string,edges:Link[]){
  if(!asksCalendarCensus(question))return [];
  const scope=calendarScope(question);
  const within=requestedDates(scope);
  const rows=edges.filter(e=>e.source==='meeting'&&(e.strength==null||e.strength===titleMatch)&&within(e.occurredAt));
  const months=new Set<string>(),days=new Set<string>();
  const chosen=new Set<Link>();
  // When the series itself exceeds the budget, preserve distinct months,
  // then days, before taking simultaneous sessions. Never collapse a count.
  for(const edge of rows){
    const month=dateKey(edge.occurredAt).slice(0,7);
    if(!months.has(month))chosen.add(edge);
    months.add(month);
  }
  for(const edge of rows){
    const day=dateKey(edge.occurredAt);
    if(!days.has(day))chosen.add(edge);
    days.add(day);
  }
  return [...new Set([...chosen,...rows])];
}

function verifiedKeys(entry:EvidenceEvent){
  const keys=rankingHints(entry.excerpt);
  for(const key of intentKeys(entry.excerpt))keys.add(key);
  return keys;
}

export function planQuestion(catalog:QuestionCatalog,question:string){
  const {edges,term}=catalog;
  const parts=questionParts(question,term).map(p=>scorePart(edges,p));
  const calendar=calendarRows(question,edges);
  const complex=parts.length>1||parts.some(p=>p.part.history);
  const selected=new Set<Link>();
  const add=(edge?:Link,limit=topicLimit)=>{
    if(edge&&selected.size<limit)selected.add(edge);
  };
  // A primary witness per question first, before either a large calendar or
  // additional hits on an easy clause can consume the verification budget.
  for(const {part,ranked} of parts){
    const first=ranked[0];
    add(first?.edge);
    if(part.chat||part.detail)add(ranked.find(h=>h.edge.source==='message')?.edge);
    if(part.calendar)add(ranked.find(h=>h.edge.source==='meeting')?.edge);
  }
  const reserve=parts.some(p=>!p.part.calendar)?Math.min(12,parts.length*3):0;
  for(const edge of calendar)add(edge,topicLimit-reserve);
  const initialLimit=Math.min(topicLimit,Math.max(5,parts.length*3,selected.size+2));
  for(const {ranked,part} of parts){
    if(part.calendar&&calendar.length)continue;
    const best=ranked[0]!;
    const timed=part.history||part.dated||part.oldest||part.latest;
    if(timed){
      const sorted=[...ranked].sort(byTime);
      if(!part.latest)add(sorted[0]?.edge,initialLimit);
      if(!part.oldest)add(sorted.at(-1)?.edge,initialLimit);
    }
    if(complex||timed||!best.keys.size){
      const next=ranked.find(h=>h.day!==best.day&&h.edge.source===best.edge.source)??ranked[1];
      add(next?.edge,initialLimit);
    }
    if(!part.chat&&!part.calendar)add(ranked.find(h=>h.edge.source!==best.edge.source)?.edge,initialLimit);
    if(part.dated&&part.history){
      const months=new Set<string>();
      for(const hit of ranked){
        const month=hit.day.slice(0,7);
        if(!months.has(month))add(hit.edge,initialLimit);
        months.add(month);
      }
    }
  }
  const initial=[...selected];

  // Recompute coverage from the bounded, verified passages. The local mask
  // may collide or a matched word may belong to an unrelated list item.
  function supplement(entries:EvidenceEvent[]){
    const verified=entries.map(entry=>({entry,keys:verifiedKeys(entry)}));
    const limit=Math.min(topicLimit,initial.length+Math.min(18,parts.length*3+3));
    for(const {part,ranked,hits,weights} of parts){
      const evidence=verified.filter(({entry})=>part.within(entry.occurredAt)&&
        (part.chat?entry.source==='message':!part.calendar||entry.source==='meeting'&&entry.calendarOrigin!=='detail'));
      const covered=new Set(evidence.flatMap(v=>[...v.keys]));
      const missing=new Set([...weights.keys()].filter(key=>!covered.has(key)));
      const pool=hits.filter(h=>!selected.has(h.edge)&&(!part.chat||h.edge.source==='message')&&
        (!part.calendar||h.inside&&h.edge.source==='meeting'));
      const perPart=Math.min(limit,selected.size+4);
      while(selected.size<perPart&&missing.size){
        let best:Hit|undefined,gain=0;
        for(const h of pool){
          if(selected.has(h.edge))continue;
          let score=0;
          for(const key of h.keys)if(missing.has(key))score+=weights.get(key)!;
          if(!h.inside)score*=0.25;
          if(score>gain){gain=score;best=h;}
        }
        if(!best)break;
        add(best.edge,perPart);
        for(const key of best.keys)missing.delete(key);
      }
      if(part.calendar&&calendar.length)continue;
      const relevant=evidence.filter(v=>[...v.keys].some(key=>weights.has(key)));
      const usable=relevant.filter(v=>v.entry.stage!=='疑问'&&(!part.detail||v.entry.stage!=='会议日程'));
      // A question, a bare invitation, or an unrelated clause cannot stand
      // in for a substantive response. Preserve independent witnesses.
      if(!usable.length||complex&&usable.length===1){
        const other=ranked.find(h=>!selected.has(h.edge)&&(!part.chat||h.edge.source==='message'));
        add(other?.edge,perPart);
      }
      if(part.history||(!weights.size&&!part.latest&&!part.oldest)){
        const months=new Set(evidence.map(v=>dateKey(v.entry.occurredAt).slice(0,7)));
        for(const hit of ranked){
          const month=hit.day.slice(0,7);
          if(!months.has(month))add(hit.edge,perPart);
          months.add(month);
        }
      }
    }
    return [...selected].slice(initial.length);
  }
  // A verified minute can contain independent answers in separate items.
  // Resolve each item through the same subject and heading boundaries. Keep
  // one source and one citation, with explicit breaks between passages.
  function passage(row:Observation,strict?:boolean){
    const first=episode(row,term,question,strict);
    if(!first||parts.length<2||!row.text.includes('\n')&&!/[、).】]/.test(row.text))return first;
    let {excerpt,stage}=first;
    for(const {part} of parts){
      if(!part.within(row.occurredAt))continue;
      const known=rankingHints(excerpt);
      const missing=[...part.keys.keys()].filter(key=>!known.has(key));
      if(!missing.length)continue;
      const extra=episode(row,term,part.text,strict);
      if(!extra||!mentionSpan(extra.excerpt,term,strict))continue;
      const keys=rankingHints(extra.excerpt);
      if(!missing.some(key=>keys.has(key)))continue;
      const joined=combine(excerpt,extra.excerpt).join(' … ');
      if(joined.length>240)continue;
      if(joined!==excerpt&&stage!==extra.stage)stage='分段摘录';
      excerpt=joined;
    }
    return {stage,excerpt};
  }
  function calendarVerified(entries:EvidenceEvent[]){
    if(catalog.partial||!calendar.length||!calendarScope(question)||unresolvedDates(calendarScope(question)))return false;
    const verified=new Set(entries.filter(e=>e.source==='meeting'&&e.calendarOrigin!=='detail').map(e=>e.ref));
    return calendar.every(edge=>verified.has(edge.ref));
  }
  return {initial,supplement,passage,calendarVerified};
}
