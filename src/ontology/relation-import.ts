import {isNebulaSnapshot,type NebulaSnapshot} from './nebula.js';
import {safeSourceText} from './extract.js';
import {digest} from './evidence.js';
import {entityKey} from './mentions.js';
import {invalid,changed,denied,RelationStore} from './relation-store.js';

type Bindings={
  format:1;account:string;cut:number;from:number;count:number;
  groups:[scope:string,last:number][];
  rows:[sequence:number,scope:string,sourceId:string,occurredAt:number,version:string][];
};
const hash=(value:string)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);

// For a verified local migration only. A user-opened JSON file alone is never
// proof of which connector, group or message its scan-local numbers stood for.
export function importVerifiedGraph(store:RelationStore,account:string,graph:NebulaSnapshot,verified:Bindings,now:number){
  if(!hash(account)||verified.account!==account)throw denied();
  const {from,cut,count,rows,groups}=verified;
  if(verified.format!==1||!isNebulaSnapshot(graph)||rows.length!==count||
    !Number.isSafeInteger(from)||from<=0||!Number.isSafeInteger(cut)||cut<from||cut>now||
    new Set(graph.topics.map(entityKey)).size!==graph.topics.length||
    graph.topics.some(t=>!safeSourceText(t)))throw invalid();
  const calendar=digest([account,'calendar']);
  const allowed=new Set(groups.map(([scope])=>scope));
  if(allowed.size!==groups.length||allowed.has(calendar)||Array.from(allowed).some(x=>!hash(x)))throw invalid();
  const index=new Map(rows.map(r=>[r[0],r]));
  if(index.size!==count||new Set(rows.map(row=>row[2])).size!==count)throw invalid();
  const ref=graph.sources.map(([id,t])=>{
    const n=Number(id.slice(1))+1,row=index.get(n);
    if(!row||row[3]!==t||id[0]!== (row[1]===calendar?'H':'G'))throw invalid();
    return n;
  });
  return store.transaction(()=>{
    // This operation constructs a new private projection before the file is
    // installed. Never replace an existing user's feeds or pending edits.
    if(store.feeds().length||store.db.prepare('SELECT 1 FROM origins LIMIT 1').get())throw changed();
    const feed=store.add('yzj',account,from,now);
    const stream=store.db.prepare("INSERT INTO streams VALUES(?,?,?,?,?,'',0)");
    stream.run(feed.id,calendar,1,cut,now);
    for(const scope of allowed)stream.run(feed.id,scope,0,cut,now);
    const put=store.db.prepare('INSERT INTO origins VALUES(?,?,?,?,?,?,?,0,0)');
    for(let seq=1;seq<=count;seq++){
      const record=index.get(seq);
      if(!record)throw invalid();
      const [,scope,key,at,version]=record;
      if(!hash(key)||!hash(version)||!(scope===calendar||allowed.has(scope))||!Number.isSafeInteger(at)||at<from||at>cut)throw invalid();
      put.run(seq,feed.id,scope,key,scope===calendar?'meeting':'message',at,version);
    }
    const link=store.db.prepare('INSERT INTO edges VALUES(?,?,?)');
    for(const [topic,source,relation]of graph.links)link.run(ref[source]!,graph.topics[topic]!,relation);
    store.db.prepare('UPDATE feeds SET through=?,last=? WHERE id=?').run(cut,cut,feed.id);
    store.db.prepare('INSERT INTO baselines VALUES(?,?)').run(feed.id,cut);
    store.db.prepare("INSERT INTO changes(feed,action,at,affected) VALUES(?,'import',?,?)").run(feed.id,now,count);
    return store.byId(feed.id);
  });
}
