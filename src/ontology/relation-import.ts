import {isNebulaSnapshot,nebulaGraph} from './nebula.js';
import {safeSourceText} from './extract.js';
import {digest} from './evidence.js';
import {entityKey} from './mentions.js';
import {invalid,changed,denied,RelationStore} from './relation-store.js';
import {relationTopics,type SourceItem} from './relation-extract.js';
import {writeNetwork} from './relation-network.js';
import {rankExisting} from './relation-rank.js';

type Bindings={
  format:1;account:string;cut:number;from:number;count:number;
  groups:[scope:string,last:number][];
  rows:[sequence:number,scope:string,sourceId:string,occurredAt:number,version:string][];
};
const hash=(value:string)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

// Report snapshots can have rewritten labels. Require fresh connector
// observations in the order of the verified binding ledger and derive every
// label from those observations. No exported graph is a migration input.
export function verifiedProjection(account:string,records:SourceItem[],verified:Bindings,now:number){
  if(!hash(account)||verified.account!==account)throw denied();
  const {from,cut,count,rows,groups}=verified;
  if(verified.format!==1||!Array.isArray(records)||records.length!==count||rows.length!==count||
    !Number.isSafeInteger(from)||from<=0||!Number.isSafeInteger(cut)||cut<from||cut>now)throw invalid();
  const calendar=digest([account,'calendar']);
  const allowed=new Set(groups.map(([scope])=>scope));
  if(allowed.size!==groups.length||allowed.has(calendar)||Array.from(allowed).some(x=>!hash(x)))throw invalid();
  const index=new Map(rows.map(r=>[r[0],r]));
  if(index.size!==count||new Set(rows.map(row=>row[2])).size!==count)throw invalid();
  records.forEach((item,i)=>{
    const row=index.get(i+1);
    if(!row||!hash(row[2])||!Number.isSafeInteger(row[3])||row[3]<from||row[3]>cut||
      item.scope!==row[1]||item.sourceId!==row[2]||item.occurredAt!==row[3]||item.version!==row[4]||
      (item.scope!==calendar&&!allowed.has(item.scope))||item.kind!==(item.scope===calendar?'meeting':'message')||
      item.removed||typeof item.text!=='string'||digest([item.text,item.occurredAt,item.actor])!==row[4])throw invalid();
  });
  const graph=nebulaGraph(relationTopics(records).index);
  if(!isNebulaSnapshot(graph)||new Set(graph.topics.map(entityKey)).size!==graph.topics.length||
    graph.topics.some(t=>!safeSourceText(t)))throw invalid();
  return graph;
}

export function importVerifiedGraph(store:RelationStore,account:string,records:SourceItem[],verified:Bindings,now:number){
  const graph=verifiedProjection(account,records,verified,now);
  const {from,cut,count,groups}=verified,calendar=digest([account,'calendar']);
  const ref=graph.sources.map(([id])=>Number(id.slice(1))+1);
  return store.transaction(()=>{
    // This operation constructs a new private projection before the file is
    // installed. Never replace an existing user's feeds or pending edits.
    if(store.feeds().length||store.db.prepare('SELECT 1 FROM origins LIMIT 1').get())throw changed();
    const feed=store.add('yzj',account,from,now);
    const stream=store.db.prepare("INSERT INTO streams VALUES(?,?,?,?,?,'',0)");
    stream.run(feed.id,calendar,1,cut,now);
    for(const [scope] of groups)stream.run(feed.id,scope,0,cut,now);
    const put=store.db.prepare('INSERT INTO origins VALUES(?,?,?,?,?,?,?,0,0)');
    const network=writeNetwork(store.db);
    for(const [i,item] of records.entries()){
      put.run(i+1,feed.id,item.scope,item.sourceId,item.kind,item.occurredAt,item.version!);
      if(item.people?.length)network(i+1,item.kind,item.people);
    }
    const link=store.db.prepare('INSERT INTO edges VALUES(?,?,?)');
    for(const [topic,source,relation]of graph.links)link.run(ref[source]!,graph.topics[topic]!,relation);
    rankExisting(store.db,feed.id,records);
    store.db.prepare('UPDATE feeds SET through=?,last=? WHERE id=?').run(cut,cut,feed.id);
    store.db.prepare('INSERT INTO baselines VALUES(?,?)').run(feed.id,cut);
    store.db.prepare("INSERT INTO changes(feed,action,at,affected) VALUES(?,'import',?,?)").run(feed.id,now,count);
    return store.byId(feed.id);
  });
}
