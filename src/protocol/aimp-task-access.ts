import type {NetworkContact,NetworkView} from './aimp-network.js';

// Grants are from an account to a specific Agent. A reverse grant for a
// different local Agent cannot complete a round trip for this one.
export function taskAccess(person:NetworkContact,own:string,peer:string,enabled=false){
 const direction=(mine:boolean,address:string)=>{
  const rows=person.grants?.filter(g=>g.mine===mine&&g.address===address&&g.peer===person.handle);
  if(rows?.length===1&&rows[0]?.agent===address.split('@')[0])return rows[0];
 };
 const outbound=direction(false,peer),inbound=direction(true,own);
 const linked=!!person.own||person.ownerLink?.status==='active';
 const allowed=!!outbound&&!!inbound&&person.agents.includes(peer)&&peer!==own&&
  (linked?outbound.tier==='L3'&&inbound.tier==='L3':outbound.tier!=='L1'&&inbound.tier!=='L1');
 const pairs=(person.bilateral??[]).filter(r=>r.status==='pending'&&
   (r.from===own||r.to===own||r.to===peer||r.from===peer));
 const pending=!!pairs.length||[outbound,inbound].some(g=>g?.request?.status==='pending');
 const canPair=!!(enabled&&outbound&&inbound&&!linked&&!pending&&
  (outbound.tier!=='L3'||inbound.tier!=='L3'));
 const code:keyof typeof outcome=!outbound?'missing_peer':!inbound?'missing_return':allowed?'ready':
  outbound.tier==='L1'?(inbound.tier==='L1'?'both_low':'outbound_low'):inbound.tier==='L1'?'return_low':'unknown';
 const signature=JSON.stringify([own,peer,person.ownerLink?.id,person.ownerLink?.status,person.own,
   outbound?.tier,inbound?.tier,code,canPair,pairs.map(r=>r.id),inbound?.request?.status,outbound?.request?.status]);
 return {own,peer,outbound,inbound,allowed,linked,canPair,pending,pairs,code,signature};
}
export type TaskAccess=ReturnType<typeof taskAccess>;
export function accessFor(network:NetworkView|undefined,address?:string){
 if(network?.status!=='connected'||!network.directory||!address)return;
 const peers=network.directory.contacts.filter(c=>c.agents.includes(address));
 if(peers.length!==1)return;
 return taskAccess(peers[0]!,network.address,address,network.directory.bilateral);
}
export const outcome={
 ready:'往返权限满足',missing_peer:'对方尚未共享该 Agent',missing_return:'你尚未向对方共享当前发件 Agent',
 both_low:'发任务和收结果都需要至少 L2',outbound_low:'发任务需要对方授权至少 L2',
 return_low:'对方回传结果需要你授权至少 L2',unknown:'暂时无法确认任务往返权限',
};
