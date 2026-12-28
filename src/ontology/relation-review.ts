import {KTeamError} from '../errors.js';
import {digest} from './evidence.js';
import {entityKey} from './mentions.js';
import type {Connectors} from './relation-source.js';
import type {RelationStore,Feed} from './relation-store.js';
import {sourceLoader,type Proof,type Key} from './relation-read.js';
import type {QuestionCatalog} from './question-plan.js';

// Only the host chooses records. Prefer literal definitions and cover both
// messages and meetings when possible. Never replay an arbitrary group ID.
function select(store:RelationStore,feeds:Feed[],term:string){
  const all:Proof[]=[];
  const query=store.db.prepare(`SELECT o.scope,o.source,o.kind,o.occurred,o.version,n.name,e.relation AS role,m.strength,r.mask
    FROM edges e JOIN origins o USING(seq) JOIN streams s USING(feed,scope) LEFT JOIN stream_names n USING(feed,scope)
    LEFT JOIN source_rank r ON r.seq=o.seq AND r.version=o.version
    LEFT JOIN link_match m ON m.seq=r.seq AND m.label=e.label
    WHERE feed=? AND hidden=0 AND removed=0 AND e.label=? AND coalesce(m.strength,1)>0
      AND o.kind IN ('message','meeting') ORDER BY o.occurred DESC,o.seq`);
  for(const feed of feeds){
    if(feed.provider==='mcp'||!feed.enabled)continue;
    const label=store.labels(feed.id).get(entityKey(term));
    if(!label)continue;
    for(const row of query.all(feed.id,label))all.push({...row,feed,label} as Proof);
  }
  const quality=(row:Proof)=>row.role==='defines'?4:row.role==='mentions'?1:row.role==='discusses'?2:3;
  all.sort((a,b)=>quality(b)-quality(a)||b.occurred-a.occurred);
  const priority=[all[0],all.find(r=>r.kind==='message'),all.find(r=>r.kind==='meeting'),...all];
  const chosen=[...new Set(priority)].filter((r):r is Proof=>!!r).slice(0,6);
  if(!chosen.length)throw new KTeamError('ontology_no_readable_source',409);
  if(new Set(all.map(r=>r.source)).size!==all.length)throw new KTeamError('ontology_source_changed',409);
  return {chosen,all,limited:chosen.length<all.length};
}

// Preserve the preview reference numbers but never limit a question to its
// examples. The catalog and version keys stay inside this authorized scan.
function questionCatalog(term:string,chosen:Proof[],all:Proof[]):QuestionCatalog{
  const ordered=[...new Set([...chosen,...all])];
  const edges=ordered.map(({source:sourceId,kind:source,occurred:occurredAt,role:relation,version,mask,strength},i)=>({
    sourceId,source,occurredAt,version,ref:(source==='message'?'G':'H')+i,mask,strength,
    strictVersion:relation==='mentions',
    evidence:{relation,confidence:0.5,status:'candidate' as const,version:version.slice(0,16)},
  }));
  return {term,edges,partial:all.some(r=>!!r.feed.issue)};
}

export async function reviewSources(store:RelationStore,feeds:Feed[],term:string,connector:Connectors,
  signal:AbortSignal,paused:()=>boolean){
  const {chosen,all,limited}=select(store,feeds,term);
  const load=sourceLoader(store,all,connector,paused);
  const records=await load(chosen.map(r=>({sourceId:r.source,version:r.version})),signal);
  const readBatch=async(refs:Key[],abort:AbortSignal=signal)=>new Map((await load(refs,abort)).map(r=>[r.sourceId,r.text]));
  const verify=async(sourceId:string,version:string,abort:AbortSignal=signal)=>{
    if(!chosen.some(c=>c.source===sourceId))throw new KTeamError('ontology_source_changed',409);
    await load([{sourceId,version}],abort);
  };
  const accounts=[...new Set(chosen.map(c=>c.feed.account))].sort();
  const account=accounts.length===1?accounts[0]!:digest(accounts);
  return {records,account,readBatch,verify,catalog:questionCatalog(term,chosen,all),partial:limited,
    stats:{minutes:records.filter(r=>r.kind==='meeting'&&r.text.includes('\n')).length}};
}
