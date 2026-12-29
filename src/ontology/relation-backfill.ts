import {communicationWriter} from './communication.js';
import type {SourceItem} from './relation-extract.js';
import type {yunzhijiaProfile} from './yunzhijia.js';
import {KTeamError} from '../errors.js';
import {enterpriseReader} from './relation-enterprise.js';
import {sourceLoader,type Proof} from './relation-read.js';
import {yunzhijiaReader,type Connectors,type Group} from './relation-source.js';
import type {RelationStore,Feed} from './relation-store.js';

// Migrate older catalogs in small portions on successful, authorized syncs.
// No rewind of the source watermark and no replacement of the original links.
// A missing or changed source remains unranked until it can be verified.
export async function backfillRanks(store:RelationStore,feed:Feed,connector:Connectors,groups:Group[],
  signal:AbortSignal,paused:()=>boolean,check:()=>Promise<unknown>,at:number){
  if(feed.provider==='mcp'||!feed.enabled)return;
  const pending=`FROM origins o JOIN streams s USING(feed,scope)
    LEFT JOIN source_rank r ON r.seq=o.seq AND r.version=o.version
    WHERE o.feed=? AND s.hidden=0 AND o.removed=0 AND r.seq IS NULL
      AND EXISTS(SELECT 1 FROM edges e WHERE e.seq=o.seq)`;
  const scopes=store.db.prepare(`SELECT o.scope,min(o.occurred) AS first,max(o.occurred) AS last
    `+pending+" AND o.kind='message' GROUP BY o.scope ORDER BY first DESC").all(feed.id);
  const dates=store.db.prepare(`SELECT o.scope,o.source,o.occurred,o.version,o.kind
    `+pending+" AND o.kind='meeting' ORDER BY o.occurred DESC").all(feed.id);
  if(!dates.length&&!scopes.length)return;
  const budget=AbortSignal.any([signal,AbortSignal.timeout(60000)]);
  const reader=feed.provider==='yzj'?yunzhijiaReader(connector,feed.account,budget):
    enterpriseReader(connector,feed.provider,feed.account,budget);
  const visible=new Map(groups.map(group=>[group.scope,group]));
  // Rotate failures out of the head of the queue, even after a restart.
  const portion=<T>(rows:T[])=>{
    const offset=rows.length?Math.floor(at/1800000)%rows.length:0;
    return [...rows.slice(offset),...rows.slice(0,offset)].slice(0,8);
  };
  for(const {scope,first,last}of portion(scopes)){
    const group=visible.get(String(scope));
    if(!group)continue;
    if(budget.aborted||paused())return;
    await check();
    const rows=await reader.messages(group,Number(first),Number(last)).catch(()=>undefined);
    if(!rows?.length)continue;
    await check();
    store.indexExisting(feed,rows);
  }
  for(const date of portion(dates)){
    if(budget.aborted||paused())return;
    store.check(feed);
    const current=store.byId(feed.id);
    const proof={...date,feed:current,label:'',role:'mentions'} as Proof;
    const load=sourceLoader(store,[proof],connector,paused);
    const records=await load([{sourceId:proof.source,version:proof.version}],budget).catch(()=>undefined);
    if(records)store.indexExisting(feed,records);
  }
}

// An existing installation has author and version proofs but no style features.
// Only enrich the identical, still-visible message. Never advance a cursor here.
export function indexCommunication(store:RelationStore,feed:Feed,rows:SourceItem[]){
  if(feed.provider!=='yzj')return 0;
  return store.transaction(()=>{
    store.check(feed);
    const select=store.db.prepare("SELECT seq FROM origins o JOIN streams s USING(feed,scope) WHERE feed=? AND scope=? AND source=? AND o.kind='message' AND s.calendar=0 AND o.occurred=? AND o.version=? AND s.hidden=0 AND o.removed=0");
    const write=communicationWriter(store.db);
    let count=0;
    for(const row of rows){
      if(row.kind!=='message'||!row.communication||!row.version||row.removed)continue;
      const source=select.get(feed.id,row.scope,row.sourceId,row.occurredAt,row.version);
      if(source)count+=write(Number(source.seq),row.version,row.communication);
    }
    if(count)store.db.prepare('UPDATE feeds SET generation=generation+1 WHERE id=?').run(feed.id);
    return count;
  });
}

export async function backfillCommunication(store:RelationStore,feed:Feed,connector:Connectors,groups:Group[],
  signal:AbortSignal,paused:()=>boolean,check:()=>Promise<unknown>,at:number,profile:Awaited<ReturnType<typeof yunzhijiaProfile>>){
  if(feed.provider!=='yzj'||!profile.id||profile.account!==feed.account)return;
  store.check(feed);
  const visible=new Map(groups.map(g=>[g.scope,g]));
  const pending=store.db.prepare("WITH recent AS (SELECT o.*,row_number() OVER (PARTITION BY o.scope ORDER BY o.occurred DESC,o.seq DESC) AS position "+
    "FROM origins o JOIN streams s USING(feed,scope) WHERE o.feed=? AND o.kind='message' AND o.occurred>=? AND o.occurred<=? AND o.removed=0 AND s.hidden=0) "+
    "SELECT o.scope, min(o.occurred) AS first, max(o.occurred) AS last,"+
    "sum(EXISTS(SELECT 1 FROM interactions i WHERE i.seq=o.seq AND i.role IN ('reply_out','mention_out'))) AS outgoing "+
    "FROM recent o LEFT JOIN communication_features c ON c.seq=o.seq AND c.version=o.version "+
    "WHERE o.position<=60 AND c.seq IS NULL GROUP BY o.scope ORDER BY outgoing DESC,last DESC")
    .all(feed.id,at-180*86400000,at).filter(row=>visible.has(String(row.scope)));
  if(!pending.length)return;
  const budget=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
  const reader=yunzhijiaReader(connector,feed.account,budget,profile,true);
  // Prioritize conversations with proven outgoing replies and rotate the rest.
  const offset=Math.floor(at/1800000)%pending.length;
  const portion=new Set([...pending.slice(0,3),...pending.slice(offset),...pending.slice(0,offset)]);
  for(const row of [...portion].slice(0,6)){
    if(budget.aborted||paused())return;
    const group=visible.get(String(row.scope));
    if(!group)continue;
    await check();
    let records:SourceItem[];
    try{records=await reader.messages(group,Number(row.first),Number(row.last));}
    catch(error){
      signal.throwIfAborted();
      if(error instanceof KTeamError&&error.status===403){
        await check();
        if(budget.aborted||paused())return;
        store.hide(feed,[group.scope],at);
      }
      continue;
    }
    await check();
    if(budget.aborted||paused())return;
    indexCommunication(store,feed,records);
  }
}
