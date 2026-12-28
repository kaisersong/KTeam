import {fields,KTeamError} from '../errors.js';
import {domainTags,matchesTopic,subjectTags,tagCounts,unclassified} from './domain-tags.js';
import {entityKey} from './mentions.js';
import type {Candidate,Definition,PackItem} from './types.js';

export type HomeView='all'|'pending'|'current'|'evidence'|'history';
export type HomeQuery={view?:HomeView;offset?:number;query?:string;tag?:string};
export type LocalKnowledge={domain:string;items:Definition[];current:PackItem[];decisions?:PackItem[];candidates:Candidate[]};
export type KnowledgeEntry={
  domain:string;tags:string[];item:PackItem|Definition;
  revision?:Pick<Definition,'author'|'reason'|'recordedAt'|'evidence'>;
  evidence?:Candidate; current?:PackItem; conflict:boolean;
};
export type HomeEntry=KnowledgeEntry|{domain:string;tags:string[];candidate:Candidate};
export type HomePage={
  domain:string;shared:boolean;limited:boolean;entries:HomeEntry[];
  counts:Record<HomeView,number>;tags:ReturnType<typeof tagCounts>;next?:number;
};
export type OntologyMap={topics:{term:string;tags:string[]}[];limited:boolean;shared?:boolean};
type Row={view:Exclude<HomeView,'all'>;time:number;term:string;entry:HomeEntry};
type Options={domain:string;shared:boolean;limited:boolean};

const views=new Set<HomeView>(['all','current','evidence','pending','history']);
export function homeQuery(input:Record<string,unknown>):Required<HomeQuery>{
  fields(input,['view','offset','query','tag']);
  const {view='all',offset=0,query='',tag=''}=input;
  if (!views.has(view as HomeView) || typeof offset!=='number' || !Number.isSafeInteger(offset) || offset<0 ||
      typeof query!=='string' || query.length>120 || typeof tag!=='string' || tag.length>48)
    throw new KTeamError('ontology_invalid_input');
  return {view:view as HomeView,offset,query,tag};
}

// The personal view is a projection of the owner's readable scopes. Keep
// every write target and revision separate, including equally named entries.
export function withScopeConflicts(items:PackItem[]) {
  const keys=new Map<string,string>(), repeated=new Set<string>();
  const key=(item:PackItem)=>JSON.stringify([
    ['Concept','Page','Rule','Metric'].includes(item.kind)?'definition':item.kind,entityKey(item.term),
  ]);
  for(const item of items) {
    if(item.kind==='Decision') continue;
    const id=key(item);
    const value=JSON.stringify([item.kind,item.definition,item.metric]);
    if(keys.has(id)&&keys.get(id)!==value) repeated.add(id);
    keys.set(id,value);
  }
  return items.map(item=>repeated.has(key(item)) ? {...item,conflict:true} : item);
}

function rows(scopes:LocalKnowledge[]) {
  const result:Row[]=[];
  const conflicts=new Set(withScopeConflicts(scopes.flatMap(s=>s.current)).filter(i=>i.conflict).map(i=>i.id));
  for (const {domain,items,current,decisions=[],candidates} of scopes) {
    const revisions=new Map(items.map(i=>[i.id,i]));
    const live=new Map(current.map(i=>[i.id,i]));
    const applied=new Set(current.map(i=>i.source.approval));
    const snippets=new Map(candidates.map(i=>[i.id,i]));
    const pending=new Map<string,number>();
    for (const item of items) {
      if (item.status==='draft'||item.status==='review') pending.set(item.concept,(pending.get(item.concept)??0)+1);
    }
    for (const item of current) {
      const revision=revisions.get(item.source.approval);
      const evidence=revision?.evidence?snippets.get(revision.evidence):undefined;
      const tags=domainTags(item.term,item.definition);
      result.push({view:'current',term:item.term,time:item.recordedAt,entry:{
        domain,tags,item,conflict:conflicts.has(item.id)||!!evidence?.conflict,evidence,
        revision:revision && {author:revision.author,recordedAt:revision.recordedAt,reason:revision.reason,evidence:revision.evidence},
      }});
    }
    for(const item of decisions){
      if(!item.term || (item.status!=='decided'&&item.status!=='superseded'))continue;
      result.push({view:item.status==='decided'?'current':'history',term:item.term,time:item.recordedAt,
        entry:{domain,item,conflict:false,tags:domainTags(item.term,item.definition)}});
    }
    for (const item of items) {
      if(applied.has(item.id))continue;
      const active=item.status==='draft'||item.status==='review';
      const evidence=item.evidence?snippets.get(item.evidence):undefined;
      const tags=domainTags(item.term,item.definition);
      result.push({view:active?'pending':'history',term:item.term,time:item.recordedAt,entry:{
        domain,tags,item,evidence,conflict:!!evidence?.conflict||active&&(pending.get(item.concept)??0)>1,
        current:active?live.get(item.concept):undefined,
      }});
    }
    for (const candidate of candidates) {
      result.push({view:'evidence',term:candidate.term,time:candidate.occurredAt,
        entry:{domain,candidate,tags:domainTags(candidate.term,candidate.excerpt)}});
    }
  }
  const visible=result.filter(row=>row.view!=='history');
  const labels=subjectTags(visible.map(row=>row.term),visible.map(row=>row.entry.tags));
  visible.forEach((row,i)=>{row.entry.tags=labels[i]!;});
  return result.sort((a,b)=>b.time-a.time);
}

export function homePage(scopes:LocalKnowledge[],opts:Options,input:Required<HomeQuery>):HomePage {
  const {view,query,tag,offset}=input;
  const counts={all:0,current:0,pending:0,evidence:0,history:0};
  const entries:HomeEntry[]=[],facets:string[][]=[];
  let bytes=0;
  const list=rows(scopes);
  // A deep link from the graph must reach the exact topic on page one.
  if(query)list.sort((a,b)=>Number(b.term===query)-Number(a.term===query));
  for(const row of list){
    if(query && !matchesTopic(row.term,query))continue;
    const visible=view==='all'?row.view!=='history':view===row.view;
    if(visible)facets.push(row.entry.tags);
    if(tag && !row.entry.tags.includes(tag))continue;
    counts[row.view]++;
    if(row.view!=='history')counts.all++;
    if(!visible || counts[view]<=offset || entries.length>=40 || bytes>=4_000_000)continue;
    bytes+=Buffer.byteLength(JSON.stringify(row.entry));
    entries.push(row.entry);
  }
  const end=offset+entries.length;
  return {...opts,entries,counts,tags:tagCounts(facets),...(end<counts[view]?{next:end}:{})};
}

export function homeMap(scopes:LocalKnowledge[],limited=false):OntologyMap {
  const topics=new Map<string,{term:string;tags:string[]}>();
  for(const {view,term,entry} of rows(scopes)) {
    if(view==='history')continue;
    const key=entityKey(term);
    const prior=topics.get(key);
    if(!prior && topics.size>=8_000){limited=true;continue;}
    const tags=new Set([...(prior?.tags??[]),...entry.tags]);
    if(tags.size>1)tags.delete(unclassified);
    topics.set(key,{term:prior?.term??term,tags:[...tags]});
  }
  return {topics:[...topics.values()],limited};
}
