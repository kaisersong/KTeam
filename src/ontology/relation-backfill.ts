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
