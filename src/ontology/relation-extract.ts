import type {CommunicationFeature} from './communication.js';
import {observations,digest} from './evidence.js';
import {entityKey,exactSubjects} from './mentions.js';
import {indexTopics} from './timeline.js';
import {safeSourceText} from './extract.js';
import type {Observation} from './types.js';
import type {Relation,RelationKind} from './relation-types.js';
import type {Collaboration} from './relation-people.js';
import {sourceRanking,type Ranking} from './relation-rank.js';

export type SourceItem=Observation & {communication?:CommunicationFeature;title?:string;sequence?:number;removed?:boolean;people?:Collaboration[]};
export type IndexedItem={
  sourceId:string;kind:RelationKind;at:number;version:string;sequence:number;removed:boolean;
  communication?:CommunicationFeature;links:Map<string,Relation>;people?:Collaboration[];ranking?:Ranking;
};

export function safeLabel(value:string){
  const label=safeSourceText(value).trim();
  if(!label||label.length>80||/[\p{Cc}\p{Cf}\p{Cs}<>…]/u.test(label))return;
  return label;
}

// Keep the same per-source distinct terms as the evidence store, without
// writing evidence or publishing a definition.
export function relationTopics(records:Observation[]){
  const rows=observations(records,'local');
  const snippets=rows.flatMap((row,i)=>{
    const seen=new Set<string>();
    return row.signals.flatMap((signal,j)=>{
      const key=entityKey(signal.term);
      if(seen.has(key))return [];
      seen.add(key);
      return [{...signal,source:row.source,sourceId:row.sourceId,occurredAt:row.occurredAt,version:row.version,id:i+'/'+j}];
    });
  });
  return {index:indexTopics(records,snippets,[]),snippets};
}

// Extraction is independent of governance. The private projection does not
// retain bodies, raw account IDs or connector cursors.
export function extractLinks(input:SourceItem[],known:ReadonlyMap<string,string>):IndexedItem[]{
  const items=new Map<string,IndexedItem>(),labels=new Map(known);
  const records:SourceItem[]=[];
  for(const row of input){
    const version=row.version??digest([row.kind,row.occurredAt,row.text,row.title,row.removed]);
    const item:IndexedItem={sourceId:row.sourceId,kind:row.kind,at:row.occurredAt,
      version,sequence:row.sequence??0,removed:!!row.removed,links:new Map(),people:row.people,communication:row.communication};
    items.set(row.sourceId,item);
    if(row.removed)continue;
    records.push(row);
  }
  const attach=(item:IndexedItem,name:string,relation:Relation)=>{
    const term=safeLabel(name);
    if(!term)return;
    const key=entityKey(term),label=labels.get(key)??term;
    labels.set(key,label);
    if(!item.links.has(label))item.links.set(label,relation);
  };
  const {index,snippets}=relationTopics(records);
  for(const {term,edges} of index.values())for(const edge of edges){
    attach(items.get(edge.sourceId)!,term,edge.evidence?.relation??'mentions');
  }
  for(const row of records){
    if(row.title)attach(items.get(row.sourceId)!,row.title,'mentions');
  }
  for(const s of snippets)if(s.source==='document')attach(items.get(s.sourceId)!,s.term,s.relation);
  const match=exactSubjects(labels.keys());
  for(const row of records){
    const text=safeSourceText(row.text,row.kind==='meeting');
    const item=items.get(row.sourceId)!;
    for(const key of match(text))attach(item,labels.get(key)!,'mentions');
    item.ranking=sourceRanking(row,item.links,item.version);
  }
  return [...items.values()];
}
