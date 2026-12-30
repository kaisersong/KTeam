import type {NetworkDirectory} from '../protocol/aimp-network.js';
import {authorized,type AutoGrant} from './aimp-rules.js';
import type {WorkInsights} from './insights/collector.js';

const proofLifetime=60_000;
type Scope={address:string;device:string;autoReply?:AutoGrant[]};
function category(s:Scope,g:AutoGrant){
 return JSON.stringify([s.address,s.device,g.ownerId,g.id,g.address]);
}
function labels(s:Scope,include:(grant:AutoGrant)=>boolean){
 return (s.autoReply??[]).flatMap(g=>{
  const name=g.address.split('@')[0];
  return g.ownerId&&g.id&&name&&include(g)?[{id:category(s,g),name}]:[];
 });
}

/** Observe normal signed directory reads only. Never poll, store a roster or authorize an action.
 * No proof (restart, timeout, malformed or unavailable directory) hides labels without pruning.
 * Confirmed loss of authority retires those buckets, including any pending receipts. */
export class AimpInsightLabels {
 private sequence=0;
 private proof?:{device:string;at:number;ids:Set<string>};
 constructor(private stats?:WorkInsights){}
 begin(){return ++this.sequence;}
 invalidate(){
  this.sequence++;
  this.proof=undefined;
 }
 restrict(s:Scope,keep:(grant:AutoGrant)=>boolean){
  this.invalidate();
  this.stats?.reconcile({peer:labels(s,keep)});
 }
 observe(ticket:number,s:Scope,view:NetworkDirectory,raw:Record<string,unknown>){
  if(ticket!==this.sequence||!this.stats)return;
  const previous=this.proof;
  this.proof=undefined;
  const grants=s.autoReply?.filter(g=>g.ownerId&&g.id);
  if(!grants?.length)return;
  if(grants.some(g=>g.ownerId==='self')&&!Array.isArray(raw.own_agents))return;
  if(!Array.isArray(raw.friends)||raw.friends.length!==view.contacts.filter(c=>!c.own).length+view.pending.length)return;
  // An incomplete list of either side's exposures is not evidence of a downgrade.
  for(const row of raw.friends){
   if(row.status==='active'&&grants.some(g=>g.address.endsWith('@'+row.handle+'.aimp.space'))&&
      (!Array.isArray(row.my_exposed_agents)||!Array.isArray(row.peer_exposed_agents)))return;
  }
  const ids=new Set(grants.filter(g=>authorized(view,s.address,g)).map(g=>g.id));
  this.proof={device:s.device,ids,at:Date.now()};
  if(previous?.device===s.device&&previous.ids.size===ids.size&&[...ids].every(id=>previous.ids.has(id)))return;
  this.stats.reconcile({peer:labels(s,g=>ids.has(g.id))});
 }
 failed(ticket:number,unauthorized:boolean){
  if(ticket!==this.sequence)return;
  this.invalidate();
  if(unauthorized)this.stats?.reconcile({peer:[]});
 }
 get until(){return this.proof&&this.proof.at+proofLifetime;}
 private verified(s:Scope){
  const p=this.proof;
  if(!p||s.device!==p.device)return;
  const age=Date.now()-p.at;
  if(age>=0&&age<proofLifetime)return p.ids;
  this.proof=undefined;
 }
 directory(s:Scope){
  if(!s.autoReply?.some(g=>g.ownerId&&g.id))return [];
  const ids=this.verified(s);
  return ids&&labels(s,g=>ids.has(g.id));
 }
 peer(s:Scope,address:string){
  const grant=s.autoReply?.find(g=>g.address===address);
  if(grant?.ownerId&&this.verified(s)?.has(grant.id))return category(s,grant);
 }
}
