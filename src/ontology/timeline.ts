import {KTeamError} from '../errors.js';
import type {Candidate, EvidenceEvent, EvidenceTimeline, Observation} from './types.js';
import {candidates as groupCandidates,digest,type Snippet} from './evidence.js';
import {safeSourceText} from './extract.js';
import {priorities,rankingHints} from './retrieval.js';
import type {contextPack} from './context.js';
import {planQuestion,type QuestionCatalog} from './question-plan.js';
import {episode} from './episode.js';
import {calendarPrefixes, entityKey, exactMentionSpan, exactSubjects, incidentalSubject, mentionSpan} from './mentions.js';

export type Edge = Pick<Snippet,'sourceId'|'version'|'occurredAt'> & Pick<EvidenceEvent,'ref'|'source'|'evidence'> & {strictVersion?:boolean};
type Topic = {term:string; edges:Edge[]; conflict:boolean; series?:boolean; titleMention?:boolean};
export type TopicIndex = Map<string,Topic> & {hints?:Map<string,Set<number>>};
type ReadBatch = (sources:Edge[],signal:AbortSignal)=>Promise<Map<string,string>>;

// Preserve scan-local links without retaining chat messages, calendar titles as
// excerpts, or anything from an earlier account's scan of the same domain.
export function indexTopics(records:Observation[], snippets:Snippet[], candidates:Candidate[]):TopicIndex {
  const sequence=new Map<string,number>();
  for (const [i,row] of records.entries()) {
    const prior=sequence.get(row.sourceId);
    if (prior===undefined) sequence.set(row.sourceId,i);
    else {
      const other=records[prior];
      if (!other || other.kind!==row.kind || other.occurredAt!==row.occurredAt || other.scope!==row.scope ||
          other.version!==row.version || other.text!==row.text || other.actor!==row.actor) sequence.set(row.sourceId,-1);
    }
  }
  // Suppress conflicting identifiers before full-text matching too. A text
  // hit must not make a stale version or a mismatched locator eligible again.
  for (const s of snippets) {
    const row=records[sequence.get(s.sourceId)??-1];
    if (row && (s.source!==row.kind || s.occurredAt!==row.occurredAt || (row.version||digest(row.text))!==s.version))
      sequence.delete(s.sourceId);
  }
  const valid=snippets.filter(s=>(s.source==='message' || s.source==='meeting') && (sequence.get(s.sourceId)??-1)>=0);
  const index:TopicIndex = new Map();
  // The preview is paged and byte-limited. It must not be the search catalog.
  const preview=new Map(candidates.map(c=>[entityKey(c.term),c]));
  for (const candidate of groupCandidates(valid)) {
    const key=entityKey(candidate.term),shown=preview.get(key);
    index.set(key,{term:shown?.term??candidate.term,conflict:candidate.conflict||!!shown?.conflict,edges:[]});
  }
  const linked=new Map<string,Set<string>>();
  function add(key:string,number:number,confidence:number,relation:Snippet['relation'],strictVersion=false) {
    const row=records[number]!;
    const {sourceId,kind:source,occurredAt}=row;
    if (source==='document') return;
    const known=linked.get(sourceId)??new Set<string>();
    if (known.has(key)) return;
    known.add(key);
    linked.set(sourceId,known);
    const version=row.version||digest(row.text);
    const ref=(source==='message'?'G':'H')+number;
    index.get(key)!.edges.push({ref,sourceId,source,version,occurredAt,strictVersion,
      evidence:{confidence,relation,version:version.slice(0,16),status:'candidate'}});
  }
  for (const s of valid) add(entityKey(s.term),sequence.get(s.sourceId)!,s.confidence,s.relation);
  const titles=new Map(valid.filter(s=>s.source==='meeting' && s.relation==='discusses').map(s=>[s.sourceId,s.term]));
  const names=new Set(valid.map(s=>entityKey(s.term)));
  for (const [key,term] of calendarPrefixes(titles.values())) {
    if (!index.has(key)) index.set(key,{term,conflict:false,edges:[],series:true});
    names.add(key);
  }
  const match=exactSubjects(names);
  index.hints=new Map();
  for (const [sourceId,i] of sequence) {
    const row=records[i];
    if (!row || row.kind==='document') continue;
    const text=safeSourceText(row.text,row.kind==='meeting');
    if (!text) continue;
    if (row.kind==='meeting') {
      // A reference inside minutes is weaker than an exact title mention.
      // Store only the signal, never the title or the source text.
      for (const key of match(text.split('\n',1)[0]!)) index.get(key)!.titleMention=true;
    }
    for (const key of match(text)) add(key,i,0.5,'mentions',true);
    if (linked.has(sourceId)) index.hints.set(sourceId,rankingHints(text));
  }
  for (const topic of index.values())
    topic.edges.sort((a,b)=>a.occurredAt-b.occurredAt || a.ref.localeCompare(b.ref));
  return index;
}

// A full-text link is evidence of a mention, not a second independent
// subject. In particular a word from a meeting note is not its title.
function subjectStrength(topic:Topic) {
  const calendar=topic.edges.some(e=>e.source==='meeting' && !e.strictVersion);
  if (!calendar) return topic.series?1:0;
  return topic.edges.some(e=>e.source==='message' && !e.strictVersion)?2:1;
}
type Hit = {topic:Topic; start:number; end:number; exact:boolean; strength:number; quoted:boolean};

function questionTopics(index:TopicIndex,question:string) {
  const hits:Hit[] = [];
  for (const topic of index.values()) {
    if (!topic.edges.length) continue;
    const exact = exactMentionSpan(question,topic.term);
    const match = exact ?? mentionSpan(question,topic.term);
    if (!match) continue;
    const quoted=/["“「《【]\s*$/u.test(question.slice(0,match.start)) && /^\s*["”」》】]/u.test(question.slice(match.end));
    if (!quoted && incidentalSubject(topic.term)) continue;
    hits.push({...match,topic,exact:!!exact,strength:subjectStrength(topic),quoted});
  }
  // Collapse only overlapping names. A shorter term mentioned independently
  // elsewhere in the question is still a possible second subject.
  hits.sort((a,b)=>a.start-b.start || b.end-a.end || Number(b.exact)-Number(a.exact));
  const visible:Hit[] = [];
  const anchors=hits.filter(h=>h.strength===2 && h.exact);
  for (const hit of hits) {
    // Partially overlapping matches cannot be syntactically independent.
    // Preserve a separate later occurrence, e.g. an explicit comparison.
    const anchor=!hit.strength && !hit.quoted && anchors.find(a=>a.start<hit.end && hit.start<a.end);
    if (anchor) {
      const after=Math.max(anchor.end,hit.end);
      const next=exactMentionSpan(question.slice(after),hit.topic.term);
      if (next) visible.push({...hit,exact:true,start:after+next.start,end:after+next.end});
      continue;
    }
    const enclosing = visible.find(v=>v.start<=hit.start && v.end>=hit.end);
    if (!enclosing) {visible.push(hit);continue;}
    if (hit.end===enclosing.end && hit.start===enclosing.start) {
      if (hit.exact===enclosing.exact) return [];
      continue;
    }
    const repeat = exactMentionSpan(question.slice(enclosing.end),hit.topic.term);
    if (repeat) visible.push({...hit,exact:true,start:enclosing.end+repeat.start,end:enclosing.end+repeat.end});
  }
  return visible.sort((a,b)=>a.start-b.start);
}

const short=(h:Hit)=>!h.quoted && /^\p{Script=Han}{2,3}$/u.test(h.topic.term);
const join=/^(?:和|与|及|或|跟|同|以及|还是|还有|对比|相比|比较|并且|and|or|versus|vs\.?|[、/&+])$/i;
const contrast=/(?:对比|相比|比较|相较|\bversus|\bvs\.?)\s*$/i;
const coordinated=/(?:和|与|及|或|跟|同|以及|还有|还是|并且|\b(?:and|or)|[、/&+])$/i;
const restart=/(?:再说说|再看|另[外请]|再问|再谈谈|换成|换到)\s*$/;

function resolve(index:TopicIndex,term:string|undefined,question:string) {
  if (term!==undefined) return index.get(entityKey(term));
  const hits=questionTopics(index,question);
  if (hits.length<2) return hits[0]?.topic;
  // Select the first independently corroborated name, even after a
  // descriptive preamble. Never merge the other candidate's sources.
  const names=hits.filter(h=>h.exact && h.strength);
  // When no independently named calendar subject exists, a unique exact
  // topic supported by both a chat and a title may break a tie. Keep all
  // coordination checks below and do not fall back to popularity.
  const corroborated=names.length?[]:hits.filter(h=>h.exact && h.topic.titleMention &&
    h.topic.edges.some(e=>e.source==='message' && !e.strictVersion));
  const subject=names.find(h=>h.strength===2 && !short(h)) ?? names.find(h=>h.strength===2) ??
    names.find(h=>!short(h)) ?? names[0] ?? (corroborated.length===1?corroborated[0]:undefined);
  if (!subject) return;
  const links=new Set(subject.topic.edges.map(e=>e.sourceId));
  for (const hit of hits) {
    if (hit===subject) continue;
    const [left,right]=hit.start<subject.start?[hit,subject]:[subject,hit];
    if (left.end>right.start) return;
    const gap=question.slice(left.end,right.start).trim().replace(/^[”」》】"]|[“「《【"]$/gu,'').trim();
    const tail=question.slice(right.end).trim();
    const independent=hit.strength>0 && hit.topic.edges.some(e=>e.source==='meeting' && !e.strictVersion &&
      (!e.evidence || e.evidence.relation==='discusses'));
    // Directly joined names, comparisons and explicit shifts of subject
    // still need clarification. A list of attributes in a later clause does
    // not become a comparison merely because it contains a conjunction.
    if (join.test(gap) || contrast.test(gap) || restart.test(gap) ||
        (/[。？！?!;；,，]$/.test(gap) && /^[”」》】"]?\s*(?:呢|分别|对比|相比|[？?]?$)/.test(tail))) return;
    const predicate=gap.replace(coordinated,'').trim();
    if (predicate!==gap && predicate.length>=2 && tail.startsWith(predicate)) return;
    if (!independent) {
      if (hit.quoted && !names.length) return;
      continue;
    }
    if (short(hit) && gap!=='的') continue;
    if (gap!=='的' || !hit.topic.edges.some(e=>links.has(e.sourceId))) return;
  }
  return subject.topic;
}

export const defaultEvidenceNotice='自动关联的证据仅供核对。日程不证明参会或决议，提议和计划不证明获批或交付。';

export async function buildTimeline(index:TopicIndex,term:string|undefined,question:string,
    partial:boolean,readBatch:ReadBatch,signal:AbortSignal,catalog?:QuestionCatalog):Promise<EvidenceTimeline> {
  signal.throwIfAborted();
  const topic = resolve(index,term,question);
  if (!topic?.edges.length) throw new KTeamError('ontology_topic_missing',404);
  const scoped=question&&catalog&&entityKey(catalog.term)===entityKey(topic.term)?catalog:undefined;
  const plan=scoped?planQuestion(scoped,question):undefined;
  const chosen:Edge[]=plan?.initial??priorities(topic.edges,question,topic.term,index.hints).slice(0,64);
  const initial=chosen.length;
  const total=scoped?.edges.length??topic.edges.length;
  if(scoped)partial=scoped.partial;
  const entries:EvidenceEvent[] = [];
  // Each item pays for one separator. Reserve the remaining array bracket.
  let bytes = 1;
  const append=async(batch:Edge[])=>{
    if(!batch.length)return;
    const fresh=await readBatch(batch,signal);
    signal.throwIfAborted();
    for (const {sourceId,occurredAt,source,ref,evidence,strictVersion} of batch) {
      const text = fresh.get(sourceId);
      if (!text) throw new KTeamError('ontology_source_changed',409);
      const row={sourceId,scope:'',kind:source,occurredAt,text};
      const event = plan?plan.passage(row,strictVersion):episode(row,topic.term,question,strictVersion);
      if (!event) continue;
      const entry:EvidenceEvent = {ref,source,occurredAt,...event,...(evidence?{evidence}:{})};
      if(source==='meeting'&&text.includes('\n')){
        // A mention in minutes may describe a different, future meeting.
        const title=safeSourceText(text.split('\n',1)[0]!);
        if(!mentionSpan(title,topic.term,strictVersion))entry.calendarOrigin='detail';
        // A source may have a body even when the bounded evidence contains
        // exactly its title. Only a mixed excerpt needs the more cautious mode.
        else if(entityKey(title)!==entityKey(event.excerpt))entry.calendarOrigin='mixed';
      }
      const size = Buffer.byteLength(JSON.stringify(entry))+1;
      if (bytes+size>16000) continue;
      bytes+=size;
      entries.push(entry);
    }
  };
  await append(chosen);
  if(plan){
    const extra=plan.supplement(entries);
    await append(extra);
    chosen.push(...extra);
  }
  if (!entries.length) throw new KTeamError('ontology_source_changed',409);
  entries.sort((a,b)=>a.occurredAt-b.occurredAt || a.ref.localeCompare(b.ref));
  const warnings = [defaultEvidenceNotice];
  const omitted = total-entries.length;
  const retrieval=plan?{linked:total,checked:chosen.length,supplemented:chosen.length-initial,
    calendarVerified:plan.calendarVerified(entries)}:undefined;
  if (topic.conflict) warnings.push('检测到不同定义，须核对适用范围和时间。');
  if (partial || omitted) warnings.push(retrieval?.calendarVerified?
    '日程统计只覆盖本体中匹配的标题，群消息为摘录，不能断定没有其他进展。':'材料不完整，不能据此统计总数或断定没有其他进展。');
  const trimmed:NonNullable<EvidenceTimeline['trimmed']>=[];
  if (chosen.length<total) trimmed.push({reason:'source_limit',count:total-chosen.length});
  if (chosen.length>entries.length) trimmed.push({reason:'context_budget',count:chosen.length-entries.length});
  return {term:topic.term,entries,omitted,partial,warnings,...(retrieval?{retrieval}:{}),
    ...(trimmed.length?{trimmed}:{}),...(topic.conflict?{conflict:true}:{})};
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
