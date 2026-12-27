import {KTeamError} from '../errors.js';
import type {Candidate, EvidenceEvent, EvidenceTimeline, Observation} from './types.js';
import type {Snippet} from './evidence.js';
import {episode} from './episode.js';
import {entityKey, mentionSpan} from './mentions.js';

type Edge = Pick<Snippet,'sourceId'|'version'|'occurredAt'> & Pick<EvidenceEvent,'ref'|'source'>;
type Topic = {term:string; edges:Edge[]; conflict:boolean};
export type TopicIndex = Map<string,Topic>;
type ReadBatch = (sources:Edge[],signal:AbortSignal)=>Promise<Map<string,string>>;

// Preserve scan-local links without retaining chat messages, calendar titles as
// excerpts, or anything from an earlier account's scan of the same domain.
export function indexTopics(records:Observation[], snippets:Snippet[], candidates:Candidate[]):TopicIndex {
  const sequence = new Map(records.map((v,i)=>[v.sourceId,i]));
  const index:TopicIndex = new Map();
  for (const {term,conflict} of candidates) index.set(entityKey(term),{term,conflict,edges:[]});
  for (const {sourceId,version,occurredAt,source,term} of snippets) {
    if (source!=='message' && source!=='meeting') continue;
    const number = sequence.get(sourceId);
    if (number===undefined) continue;
    const ref = (source==='message'?'G':'H')+number;
    index.get(entityKey(term))?.edges.push({ref,sourceId,source,version,occurredAt});
  }
  for (const topic of index.values())
    topic.edges.sort((a,b)=>a.occurredAt-b.occurredAt || a.ref.localeCompare(b.ref));
  return index;
}

function resolve(index:TopicIndex,term:string|undefined,question:string) {
  if (term!==undefined) return index.get(entityKey(term));
  const hits = [...index.values()].filter(t=>mentionSpan(question,t.term));
  // Prefer the specific entity over a substring, but never merge two subjects
  // just because the same question mentions them.
  const longest = hits.sort((a,b)=>entityKey(b.term).length-entityKey(a.term).length)[0];
  if (longest && hits.every(t=>entityKey(longest.term).includes(entityKey(t.term)))) return longest;
}

// Keep both ends of the history and the latest of each source when the
// available context cannot contain a long sequence of recurring events.
function priorities<T extends {source:string}>(items:T[]) {
  const latest = [...items].reverse();
  const first = items.slice(0,1);
  return [...new Set([...latest.slice(0,1),...first,...new Map(items.map(x=>[x.source,x])).values(),...latest])];
}

export async function buildTimeline(index:TopicIndex,term:string|undefined,question:string,
    partial:boolean,readBatch:ReadBatch,signal:AbortSignal):Promise<EvidenceTimeline> {
  const topic = resolve(index,term,question);
  if (!topic?.edges.length) throw new KTeamError('ontology_topic_missing',404);
  const chosen = priorities(topic.edges).slice(0,64);
  const fresh = await readBatch(chosen,signal);
  signal.throwIfAborted();
  const entries:EvidenceEvent[] = [];
  let bytes = 0;
  for (const {sourceId,occurredAt,source,ref} of chosen) {
    const text = fresh.get(sourceId);
    if (!text) throw new KTeamError('ontology_source_changed',409);
    const event = episode({sourceId,scope:'',kind:source,occurredAt,text},topic.term);
    if (!event) continue;
    const entry = {ref,source,occurredAt,...event};
    const size = Buffer.byteLength(JSON.stringify(entry))+1;
    if (bytes+size>16000) continue;
    bytes+=size;
    entries.push(entry);
  }
  if (!entries.length) throw new KTeamError('ontology_source_changed',409);
  entries.sort((a,b)=>a.occurredAt-b.occurredAt || a.ref.localeCompare(b.ref));
  const warnings = ['自动关联的证据仅供核对。日程不证明参会或决议，提议和计划不证明获批或交付。'];
  const omitted = topic.edges.length-entries.length;
  if (topic.conflict) warnings.push('检测到不同定义，须核对适用范围和时间。');
  if (partial || omitted) warnings.push('材料不完整，不能据此统计总数或断定没有其他进展。');
  return {term:topic.term,entries,omitted,partial,warnings};
}

const beijing = (at:number)=>new Date(at+8*3600000).toISOString().slice(0,16).replace('T',' ');
export function timelineContext(t:EvidenceTimeline) {
  const lines = t.entries.map(e=>
    '['+e.ref+'] '+beijing(e.occurredAt)+' '+(e.source==='meeting'?'日程':'群消息')+' · '+e.stage+' · '+JSON.stringify(e.excerpt));
  return ['主题 '+t.term+'（北京时间，按记录时间排列）',...t.warnings,...lines].join('\n');
}

export function invalidReferences(answer:string,timeline:EvidenceTimeline) {
  const allowed = new Set(timeline.entries.map(x=>x.ref));
  const refs = Array.from(answer.matchAll(/\[([\sGH0-9,，、/…–—-]+)\]/gi))
    .flatMap(m=>m[1]!.toUpperCase().match(/[GH]\d+/g)??[]);
  return [...new Set(refs.filter(ref=>!allowed.has(ref)))];
}
