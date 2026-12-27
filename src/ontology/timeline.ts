import {KTeamError} from '../errors.js';
import type {Candidate, EvidenceEvent, EvidenceTimeline, Observation} from './types.js';
import type {Snippet} from './evidence.js';
import type {contextPack} from './context.js';
import {episode} from './episode.js';
import {entityKey, exactMentionSpan, mentionSpan} from './mentions.js';

type Edge = Pick<Snippet,'sourceId'|'version'|'occurredAt'> & Pick<EvidenceEvent,'ref'|'source'|'evidence'>;
type Topic = {term:string; edges:Edge[]; conflict:boolean};
export type TopicIndex = Map<string,Topic>;
type ReadBatch = (sources:Edge[],signal:AbortSignal)=>Promise<Map<string,string>>;

// Preserve scan-local links without retaining chat messages, calendar titles as
// excerpts, or anything from an earlier account's scan of the same domain.
export function indexTopics(records:Observation[], snippets:Snippet[], candidates:Candidate[]):TopicIndex {
  const sequence = new Map(records.map((v,i)=>[v.sourceId,i]));
  const index:TopicIndex = new Map();
  for (const {term,conflict} of candidates) index.set(entityKey(term),{term,conflict,edges:[]});
  for (const {sourceId,version,occurredAt,source,term,confidence,relation} of snippets) {
    if (source!=='message' && source!=='meeting') continue;
    const number = sequence.get(sourceId);
    if (number===undefined) continue;
    const ref = (source==='message'?'G':'H')+number;
    index.get(entityKey(term))?.edges.push({ref,sourceId,source,version,occurredAt,
      evidence:{confidence,relation,version:version.slice(0,16),status:'candidate'}});
  }
  for (const topic of index.values())
    topic.edges.sort((a,b)=>a.occurredAt-b.occurredAt || a.ref.localeCompare(b.ref));
  return index;
}

type Hit = {topic:Topic; start:number; end:number; exact:boolean};

function questionTopics(index:TopicIndex,question:string) {
  const hits:Hit[] = [];
  for (const topic of index.values()) {
    if (!topic.edges.length) continue;
    const exact = exactMentionSpan(question,topic.term);
    const match = exact ?? mentionSpan(question,topic.term);
    if (match) hits.push({...match,topic,exact:!!exact});
  }
  // Collapse only overlapping names. A shorter term mentioned independently
  // elsewhere in the question is still a possible second subject.
  hits.sort((a,b)=>a.start-b.start || b.end-a.end || Number(b.exact)-Number(a.exact));
  const visible:Hit[] = [];
  for (const hit of hits) {
    const enclosing = visible.find(v=>v.start<=hit.start && v.end>=hit.end);
    if (!enclosing) {visible.push(hit);continue;}
    if (hit.end===enclosing.end && hit.start===enclosing.start) {
      if (hit.exact===enclosing.exact) return [];
      continue;
    }
    const repeat = exactMentionSpan(question.slice(enclosing.end),hit.topic.term);
    if (repeat) visible.push({topic:hit.topic,exact:true,start:enclosing.end+repeat.start,end:enclosing.end+repeat.end});
  }
  return visible.sort((a,b)=>a.start-b.start);
}

const crossSource = (t:Topic)=>t.edges.some(e=>e.source==='meeting') && t.edges.some(e=>e.source==='message');
const leadIn = /^(?:请问|请帮我看看|我想了解|请介绍|关于|针对|有关|说说|看看|问一下|\s|[:：,，"“「《【])*$/u;
const parallel = /^(?:和|与|及|或|跟|同|以及|还有|对比|相比|比较|并且|and|or|versus|vs\.?|[、,，/&+]|[。？！?!;；])$/i;

function resolve(index:TopicIndex,term:string|undefined,question:string) {
  if (term!==undefined) return index.get(entityKey(term));
  const [first,...others]=questionTopics(index,question);
  if (!first || !others.length) return first?.topic;

  // A cross-source subject at the head of the question can be qualified by
  // incidental single-source terms. Never union their records into its answer.
  if (!first.exact || !crossSource(first.topic) || !leadIn.test(question.slice(0,first.start))) return;
  for (const hit of others) {
    if (hit.start<first.end || crossSource(hit.topic)) return;
    const gap = question.slice(first.end,hit.start).trim().replace(/^[”」》】"]|[“「《【"]$/gu,'').trim();
    if (!gap || parallel.test(gap) || /[。？！?!;；]$/.test(gap)) return;
  }
  return first.topic;
}

// Keep both ends of the history and the latest of each source when the
// available context cannot contain a long sequence of recurring events.
function priorities<T extends {source:string}>(items:T[]) {
  const latest = [...items].reverse();
  const first = items.slice(0,1);
  return [...new Set([...latest.slice(0,1),...first,...new Map(items.map(x=>[x.source,x])).values(),...latest])];
}

export const defaultEvidenceNotice='自动关联的证据仅供核对。日程不证明参会或决议，提议和计划不证明获批或交付。';

export async function buildTimeline(index:TopicIndex,term:string|undefined,question:string,
    partial:boolean,readBatch:ReadBatch,signal:AbortSignal):Promise<EvidenceTimeline> {
  const topic = resolve(index,term,question);
  if (!topic?.edges.length) throw new KTeamError('ontology_topic_missing',404);
  const chosen = priorities(topic.edges).slice(0,64);
  const fresh = await readBatch(chosen,signal);
  signal.throwIfAborted();
  const entries:EvidenceEvent[] = [];
  let bytes = 0;
  for (const {sourceId,occurredAt,source,ref,evidence} of chosen) {
    const text = fresh.get(sourceId);
    if (!text) throw new KTeamError('ontology_source_changed',409);
    const event = episode({sourceId,scope:'',kind:source,occurredAt,text},topic.term);
    if (!event) continue;
    const entry = {ref,source,occurredAt,...event,...(evidence?{evidence}:{})};
    const size = Buffer.byteLength(JSON.stringify(entry))+1;
    if (bytes+size>16000) continue;
    bytes+=size;
    entries.push(entry);
  }
  if (!entries.length) throw new KTeamError('ontology_source_changed',409);
  entries.sort((a,b)=>a.occurredAt-b.occurredAt || a.ref.localeCompare(b.ref));
  const warnings = [defaultEvidenceNotice];
  const omitted = topic.edges.length-entries.length;
  if (topic.conflict) warnings.push('检测到不同定义，须核对适用范围和时间。');
  if (partial || omitted) warnings.push('材料不完整，不能据此统计总数或断定没有其他进展。');
  const trimmed:NonNullable<EvidenceTimeline['trimmed']>=[];
  if (chosen.length<topic.edges.length) trimmed.push({reason:'source_limit',count:topic.edges.length-chosen.length});
  if (chosen.length>entries.length) trimmed.push({reason:'context_budget',count:chosen.length-entries.length});
  return {term:topic.term,entries,omitted,partial,warnings,...(trimmed.length?{trimmed}:{}),...(topic.conflict?{conflict:true}:{})};
}

export const beijing = (at:number)=>new Date(at+8*3600000).toISOString().slice(0,16).replace('T',' ');
export function withKnowledge(t:EvidenceTimeline,pack:ReturnType<typeof contextPack>):EvidenceTimeline {
  if (!pack.items.length && !pack.omitted && !pack.conflict) return t;
  const warnings=[...pack.warnings,...t.warnings];
  // Compare explicit definitions only. Mere mentions, plans and meeting
  // titles cannot supersede a published definition.
  const normalizeDefinition=(s:string)=>entityKey(s).replace(/[。.!！]+$/u,'');
  const conflict=t.conflict || pack.conflict || pack.items.some(item=>item.conflict || t.entries.some(e=>
    e.evidence?.relation==='defines' && !normalizeDefinition(e.excerpt).includes(normalizeDefinition(item.definition))));
  if (conflict && !pack.conflict && !t.conflict) warnings.unshift('来源中的定义可能与正式口径冲突，需核对适用范围。');
  if (pack.omitted) warnings.push('部分正式口径未能放入本次上下文，不能据此确认唯一口径。');
  return {...t,official:pack.items,warnings,conflict:!!conflict};
}

export function guardAnswer(answer:string,t:EvidenceTimeline) {
  return t.conflict ? '口径冲突尚未解决，请先核对适用范围和生效时间。\n'+answer : answer;
}

export function officialContext(t:EvidenceTimeline,key:(ref:string)=>string) {
  return t.official?.map((item,i)=>'['+key('K'+(i+1))+'] '+JSON.stringify({
    term:item.term,definition:item.definition,metric:item.metric,status:item.status,version:item.version,
    validFrom:beijing(item.validFrom),validUntil:item.validUntil?beijing(item.validUntil):null,
    stale:item.stale,confidence:item.confidence,
  }))??[];
}

export function timelineContext(t:EvidenceTimeline) {
  const official=officialContext(t,ref=>ref);
  const lines = t.entries.map(e=>
    '['+e.ref+'] '+beijing(e.occurredAt)+' '+(e.source==='meeting'?'日程':'群消息')+' · '+e.stage+' · '+JSON.stringify(e.excerpt));
  return ['主题 '+t.term+'（北京时间，按记录时间排列）',...t.warnings,
    ...(official.length?['优先引用有效正式口径 [K编号]，如有差异须明确说明。',...official]:[]),'自动关联的候选证据，未认证。按原始编号引用，区分计划、讨论和确认结果。',...lines].join('\n');
}

export function invalidReferences(answer:string,timeline:EvidenceTimeline) {
  const allowed = new Set([...timeline.entries.map(x=>x.ref),...(timeline.official??[]).map((_,i)=>'K'+(i+1))]);
  const refs = Array.from(answer.matchAll(/\[([\sGHK0-9,，、/…–—-]+)\]/gi))
    .flatMap(m=>m[1]!.toUpperCase().match(/[GHK]\d+/g)??[]);
  return [...new Set(refs.filter(ref=>!allowed.has(ref)))];
}
