import {KTeamError} from '../errors.js';
import {replyIdValid} from '../service/assistant-daily-replies.js';
import {digest} from './evidence.js';
import {entityKey} from './mentions.js';
import {enterpriseReader} from './relation-enterprise.js';
import {day,groupScope,mismatch,retryCloudRead,sourceIdentity,yunzhijiaReader,type Connectors,type Group} from './relation-source.js';
import type {RelationStore,Feed} from './relation-store.js';
import type {SourceItem} from './relation-extract.js';
import {cloudReader} from './yunzhijia.js';

type Proof={
  feed:Feed;scope:string;source:string;kind:'message'|'meeting';occurred:number;version:string;
  name?:string;role:string;label:string;cursor?:string;
};
type Key={sourceId:string;version:string};
const {read,date,stamp,excerpt}=cloudReader;
const value=(s:unknown)=>typeof s==='string'?s.trim():'';
const fail=()=>new KTeamError('ontology_source_changed',409);

// Only the host chooses records. Prefer literal definitions and cover both
// messages and meetings when possible. Never replay an arbitrary group ID.
function select(store:RelationStore,feeds:Feed[],term:string){
  const all:Proof[]=[];
  const query=store.db.prepare(`SELECT o.scope,o.source,o.kind,o.occurred,o.version,n.name,e.relation AS role
    FROM edges e JOIN origins o USING(seq) JOIN streams s USING(feed,scope) LEFT JOIN stream_names n USING(feed,scope)
    WHERE feed=? AND hidden=0 AND removed=0 AND e.label=? ORDER BY o.occurred DESC`);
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
  return {chosen,limited:chosen.length<all.length};
}

async function room(connector:Connectors,row:Proof,signal:AbortSignal){
  const {account}=row.feed;
  if(row.name&&!row.name.startsWith('-')&&!row.name.includes('…')){
    const result=await read(connector,signal,['im','group','search','--keyword',row.name,'--limit','20','--page','1'],
      '{success,data:{list:[.data.list[]|{groupId,groupType}]}}');
    if(Array.isArray(result.list))for(const group of result.list){
      const id=group?.groupId;
      if(typeof id==='string'&&replyIdValid(id)&&(group.groupType==null||group.groupType===2)
        &&groupScope(account,id)===row.scope)return id;
    }
  }
  const groups=await yunzhijiaReader(connector,account,signal).groups(row.occurred,row.occurred);
  const match=groups.find(g=>g.scope===row.scope);
  if(!match)throw fail();
  return match.id;
}

// Search can be stale and may round the timestamp to seconds. Use it only
// to locate a history page, never as the evidence returned to the caller.
async function locate(connector:Connectors,row:Proof,id:string,signal:AbortSignal){
  if(!row.label||row.label.startsWith('-'))return;
  try{
    const hits=await read(connector,signal,['im','message','search','--keyword',row.label,'--group-id',id,
      '--start',String(row.occurred-60000),'--end',String(row.occurred+60000),'--limit','20'],
      '{success,data:{list:[.data.list[]|{groupId:.group.groupId,groupType:.group.groupType,ids:[.messages[].message.msgId]}]}}');
    if(!Array.isArray(hits.list))return;
    const group=hits.list.find(g=>g?.groupId===id&&g.groupType===2);
    if(!Array.isArray(group?.ids))return;
    const key=group.ids.find((k:unknown)=>typeof k==='string'&&replyIdValid(k)&&digest([row.scope,k,null])===row.source);
    if(!key)return;
    const next=await read(connector,signal,['im','message','list','--group-id',id,'--type','new','--msg-id',key,'--limit','20'],
      '{success,data:{groupId:.data.groupId,groupType:.data.groupType,list:[.data.list[]|{msgId,sendTime}]}}');
    if(next.groupId!==id||next.groupType!=null&&next.groupType!==2||!Array.isArray(next.list))return;
    let cursor:string|undefined,earliest=Infinity;
    for(const item of next.list){
      const time=stamp(item?.sendTime);
      if(time>=row.occurred&&time<earliest&&typeof item.msgId==='string'&&replyIdValid(item.msgId)){
        cursor=item.msgId;earliest=time;
      }
    }
    return cursor;
  }catch(e){
    signal.throwIfAborted();
    if(e instanceof KTeamError&&e.status===403)throw e;
    // Older connector versions can still verify the exact history record.
    return;
  }
}

type Pages=Map<string,ReturnType<typeof cloudReader.history>>;
async function message(connector:Connectors,row:Proof,id:string,signal:AbortSignal,pages:Pages){
  let cursor=row.cursor??'';
  const seen=new Set<string>();
  for(let i=0;i<2000;i++){
    const cacheKey=row.scope+'/'+cursor;
    if(!pages.has(cacheKey)){
      if(pages.size>=12)pages.delete(pages.keys().next().value!);
      pages.set(cacheKey,cloudReader.history(connector,signal,id,cursor,true));
    }
    const page=await pages.get(cacheKey)!;
    let earliest=Infinity,next='';
    for(const {id:key,time,msg} of page.entries){
      if(time<earliest){earliest=time;next=key;}
      if(time!==row.occurred||digest([row.scope,key,null])!==row.source)continue;
      const text=excerpt(msg.content,12000),by=value(msg.fromOpenId);
      const actor=by?digest([row.feed.account,by]):undefined;
      if(!text||digest([text,time,actor])!==row.version)throw fail();
      row.cursor=cursor;
      return {text,actor};
    }
    if(!page.more||earliest<row.occurred||!next||seen.has(next))break;
    if(!cursor&&row.cursor===undefined){
      const anchor=await locate(connector,row,id,signal);
      if(anchor)next=anchor;
    }
    seen.add(next);cursor=next;
  }
  throw fail();
}

async function meeting(connector:Connectors,row:Proof,signal:AbortSignal){
  const d=date(row.occurred);
  const result=await read(connector,signal,['calendar','event','list','--start',d,'--end',d],
    cloudReader.calendar.replace('{id,title,','{id,title,content,'));
  if(!Array.isArray(result.list)||result.more)throw fail();
  const entry=result.list.find(e=>stamp(e.startDate)===row.occurred&&digest([row.scope,e.id,row.occurred])===row.source);
  if(!entry||!replyIdValid(entry.id)||value(entry.cancelReason)||stamp(entry.cancelDate)>0)throw fail();
  const by=value(entry.openid),actor=by?digest([row.feed.account,by]):undefined;
  const live=await cloudReader.meetingEvidence(connector,signal,entry,true);
  if(live?.fingerprint===row.version)return {text:live.text,actor};
  // The original full collection included agenda and available minutes.
  // A title match alone must never validate that earlier version.
  const detail=await read(connector,signal,['calendar','event','get','--id',entry.id],
    '{success,data:(.data|{id,startDate,endDate,cancelTime,cancelReason,note:.recordInfo.content})}');
  if(detail.id!==entry.id||stamp(detail.startDate)!==row.occurred||stamp(detail.endDate)!==stamp(entry.endDate)
    ||stamp(detail.cancelTime)>0||value(detail.cancelReason))throw fail();
  const title=excerpt(value(entry.title).replace(/(?<!\S)(20\d\d)-?(0[1-9]|1[0-2])-?(0[1-9]|[12]\d|3[01])(?!\S)/g,'$1年$2月$3日'),12000);
  const agenda=excerpt(entry.content,12000),note=excerpt(detail.note,12000);
  const text=[title,agenda&&agenda!==title?'日程说明 '+agenda:'',note?'会议纪要 '+note:''].filter(Boolean).join('\n');
  if(!text||digest([text,row.occurred,actor])!==row.version)throw fail();
  return {text,actor};
}

type Batch={rooms:Map<string,Group>;scopes:Map<string,Promise<string>>;pages:Pages};
async function retrieve(connector:Connectors,row:Proof,signal:AbortSignal,{rooms,scopes,pages}:Batch){
  const {feed,scope,kind,occurred:at,version,source:sourceId}=row;
  if(feed.provider==='mcp')throw fail();
  if(feed.provider==='yzj'){
    if(kind==='message'&&!scopes.has(scope))scopes.set(scope,room(connector,row,signal));
    const evidence=kind==='meeting'?await meeting(connector,row,signal):await message(connector,row,await scopes.get(scope)!,signal,pages);
    return {sourceId,kind,scope,version,occurredAt:at,...evidence};
  }
  const reader=enterpriseReader(connector,feed.provider,feed.account,signal);
  const from=Math.max(feed.start,at-60_000),to=Math.min(Date.now(),at+(kind==='meeting'?day:60_000));
  if(kind==='message'&&!rooms.has(scope))for(const g of await reader.groups(from,to))rooms.set(g.scope,g);
  if(kind==='message'&&!rooms.has(scope))throw fail();
  const items=kind==='message'?await reader.messages(rooms.get(scope)!,from,to):(await reader.calendar(from,to)).records;
  const match=items.find(r=>r.sourceId===sourceId&&r.occurredAt===at&&r.version===version&&r.kind===kind&&r.scope===scope);
  if(!match)throw fail();
  return match;
}

function sourceLoader(store:RelationStore,chosen:Proof[],connector:Connectors,paused:()=>boolean){
  const rows=new Map(chosen.map(row=>[row.source,row]));
  const cloud=retryCloudRead(connector);
  return async(refs:Key[],abort:AbortSignal)=>{
    const selected=refs.map(ref=>{
      const row=rows.get(ref.sourceId);
      if(!row||row.version!==ref.version)throw fail();
      return row;
    });
    const active=new Set(selected.map(r=>r.feed));
    const check=async()=>{
      for(const feed of active){
        abort.throwIfAborted();
        if(paused()||feed.provider==='mcp')throw fail();
        if(await sourceIdentity(connector,feed.provider,abort)!==feed.account)throw mismatch();
        abort.throwIfAborted();
        store.check(feed);
        if(paused()||store.byId(feed.id).generation!==feed.generation)throw fail();
      }
    };
    await check();
    const batch:Batch={rooms:new Map(),scopes:new Map(),pages:new Map()};
    const records:SourceItem[]=[],controller=new AbortController();
    const signal=AbortSignal.any([abort,controller.signal]);
    const width=selected.every(row=>row.feed.provider==='yzj')?2:1;
    try{
      for(let i=0;i<selected.length;i+=width){
        signal.throwIfAborted();
        if(paused())throw fail();
        records.push(...await Promise.all(selected.slice(i,i+width).map(row=>
          retrieve(row.feed.provider==='yzj'?cloud:connector,row,signal,batch))));
      }
      await check();
      return records;
    }finally{controller.abort();}
  };
}

// A saved draft can outlive the temporary preview. Derive its single
// authorized source from the stored evidence link, never a renderer field.
export async function recheckLinked(store:RelationStore,key:Key,connector:Connectors,signal:AbortSignal,paused:()=>boolean){
  const row=store.db.prepare(`SELECT o.feed,o.scope,o.source,o.kind,o.occurred,o.version,n.name,e.label,e.relation AS role
    FROM origins o JOIN streams s USING(feed,scope) JOIN edges e USING(seq) LEFT JOIN stream_names n USING(feed,scope)
    WHERE source=? AND version=? AND hidden=0 AND removed=0 LIMIT 1`).get(key.sourceId,key.version);
  if(!row)return false;
  const feed=store.byId(String(row.feed));
  if(!feed.enabled||feed.provider==='mcp')throw fail();
  await sourceLoader(store,[{...row,feed} as Proof],connector,paused)([key],signal);
  return true;
}

export async function reviewSources(store:RelationStore,feeds:Feed[],term:string,connector:Connectors,
  signal:AbortSignal,paused:()=>boolean){
  const {chosen,limited}=select(store,feeds,term);
  const load=sourceLoader(store,chosen,connector,paused);
  const records=await load(chosen.map(r=>({sourceId:r.source,version:r.version})),signal);
  const readBatch=async(refs:Key[],abort:AbortSignal=signal)=>new Map((await load(refs,abort)).map(r=>[r.sourceId,r.text]));
  const verify=async(sourceId:string,version:string,abort:AbortSignal=signal)=>{await load([{sourceId,version}],abort);};
  const accounts=[...new Set(chosen.map(c=>c.feed.account))].sort();
  const account=accounts.length===1?accounts[0]!:digest(accounts);
  return {records,account,readBatch,verify,partial:limited,stats:{minutes:records.filter(r=>r.kind==='meeting'&&r.text.includes('\n')).length}};
}
