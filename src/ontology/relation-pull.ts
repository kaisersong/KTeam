import {KTeamError} from '../errors.js';
import {digest} from './evidence.js';
import {enterpriseReader} from './relation-enterprise.js';
import {extractLinks,type SourceItem} from './relation-extract.js';
import {day,mismatch,sourceIdentity,yunzhijiaReader,type Connectors,type Group} from './relation-source.js';
import {denied,type Feed,type RelationStore,type Update} from './relation-store.js';
import {yunzhijiaProfile} from './yunzhijia.js';
import {backfillCommunication,backfillRanks} from './relation-backfill.js';

export const frequency=30*60_000;
export const retry=5*60_000;
const overlap=15*60_000;
const calendarOverlap=14*day;
type Pending=Omit<Update,'items'>&{records:SourceItem[]};

// Successful partitions advance independently. A cutoff is captured before
// enumeration, so traffic arriving during a long scan remains eligible.
export async function pullRelations(store:RelationStore,feed:Feed,connector:Connectors,
  signal:AbortSignal,now=Date.now,paused=()=>false){
  const {provider,account}=feed;
  if(provider==='mcp'||!feed.enabled)throw denied();
  const cutoff=now();
  if(cutoff<feed.through)throw mismatch();
  const check=async()=>{
    signal.throwIfAborted();
    if(paused())throw new KTeamError('work_paused',409);
    const profile=provider==='yzj'?await yunzhijiaProfile(connector,signal):undefined;
    const identity=profile?.account??await sourceIdentity(connector,provider,signal);
    signal.throwIfAborted();
    if(paused())throw new KTeamError('work_paused',409);
    if(identity!==account)throw mismatch();
    store.check(feed);
    return profile;
  };
  const profile=await check();
  const reader=provider==='yzj'?yunzhijiaReader(connector,account,signal,profile):enterpriseReader(connector,provider,account,signal);
  const prior=store.cursors(feed.id),calendar=digest([account,'calendar']);
  // Allow for command latency inside the seven-day history window.
  // A verified archive carries a different extraction/version scheme. Overlap
  // applies only within this collector's own history, never to that baseline.
  const floor=store.incrementalStart(feed);
  const earliest=provider==='wecom'?Math.max(floor,cutoff-7*day+5*60_000):floor;
  const start=Math.max(earliest,feed.through-overlap);
  let issue=false,gap=provider==='wecom'&&feed.last>0&&feed.through<earliest;
  const pending:Pending[]=[],blocked:string[]=[];
  async function flush(){
    await check();
    store.hide(feed,blocked.splice(0),cutoff);
    const records=pending.flatMap(p=>p.records);
    const items=extractLinks(records,store.labels(feed.id));
    const mapped=new Map(items.map(i=>[i.sourceId,i]));
    const updates=pending.splice(0).map(({records,...rest})=>({...rest,items:records.map(r=>mapped.get(r.sourceId)!)}));
    signal.throwIfAborted();
    store.apply(feed,updates);
  }
  // Never treat a partial directory as an empty list of authorized groups.
  let groups:Group[]=[];
  try{
    groups=await reader.groups(start,cutoff);
    if(provider!=='wecom'){
      const current=new Map(groups.map(g=>[g.scope,g]));
      const missing=[...prior].filter(([scope,c])=>scope!==calendar&&!c.hidden&&!current.has(scope));
      if(missing.length){
        // Activity can reorder two adjacent pages during enumeration.
        for(const group of await reader.groups(start,cutoff))current.set(group.scope,group);
        for(const [scope]of missing)if(!current.has(scope))blocked.push(scope);
        groups=[...current.values()];
      }
    }
  }catch{
    signal.throwIfAborted();
    issue=true;
  }
  await check();
  const previousCalendar=prior.get(calendar);
  const calendarStart=Math.max(floor,(previousCalendar?.through??floor)-calendarOverlap);
  try{
    const {records,partial}=await reader.calendar(calendarStart,cutoff);
    if(partial)issue=true;
    pending.push({scope:calendar,calendar:true,from:calendarStart,through:partial?previousCalendar?.through??floor:cutoff,
      checked:cutoff,marker:'',records,reconcile:!partial});
  }catch(e){
    signal.throwIfAborted();
    if(e instanceof KTeamError&&e.status===403)blocked.push(calendar);
    issue=true;
  }
  await flush();
  const sorted=groups.sort((a,b)=>(prior.get(a.scope)?.checked??0)-(prior.get(b.scope)?.checked??0));
  let audit=24;
  const due=sorted.filter(g=>{
    const cursor=prior.get(g.scope);
    if(!cursor)return true;
    if(cursor.hidden||!Number.isFinite(g.last)||g.last>cursor.through||g.marker&&cursor.marker&&g.marker!==cursor.marker)return true;
    return cutoff-cursor.checked>=day && audit-- > 0;
  });
  for(let i=0;i<due.length;i+=2){
    signal.throwIfAborted();
    if(paused())throw new KTeamError('work_paused',409);
    await Promise.all(due.slice(i,i+2).map(async group=>{
      const cursor=prior.get(group.scope);
      if(provider==='wecom'&&cursor&&cursor.through<earliest)gap=true;
      const from=Math.max(earliest,(cursor?.through??(provider==='wecom'?start:feed.start))-overlap);
      try{
        const records=await reader.messages(group,from,cutoff);
        pending.push({scope:group.scope,calendar:false,from,through:cutoff,checked:cutoff,marker:group.marker,records,reconcile:true});
      }catch(e){
        if(e instanceof KTeamError&&e.code==='ontology_group_unverified')blocked.push(group.scope);
        else{
          if(e instanceof KTeamError&&e.status===403)blocked.push(group.scope);
          issue=true;
        }
      }
    }));
    if(pending.length+blocked.length>=12||pending.some(p=>p.records.length>=500))await flush();
  }
  if(pending.length||blocked.length)await flush();
  await check();
  if(!issue&&!gap){
    if(profile)await backfillCommunication(store,feed,connector,groups,signal,paused,check,cutoff,profile);
    await backfillRanks(store,feed,connector,groups,signal,paused,check,cutoff);
    await check();
  }
  const at=now();
  store.nameGroups(feed,groups,at);
  store.finish(feed,at,issue?feed.through:cutoff,issue?'partial':gap?'gap':null,at+(issue?retry:frequency));
}
