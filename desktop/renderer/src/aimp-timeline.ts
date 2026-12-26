import type {AimpConversationView} from '../../../src/protocol/aimp-network.js';

// Keep the original room sequence intact even when room timestamps are missing.
export function aimpTimeline(items:{message:{createdAt?:string}}[],view:AimpConversationView){
 const letters=[...view.incoming,...view.outgoing].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 // A delivery is evidence of a response on this thread, not acceptance of the
 // task or a Relay receipt. Link only the closest preceding proposal by this peer.
 const proposals=view.outgoing.filter(m=>m.act==='propose'&&m.thread).reverse();
 const deliveries=new Set<string>();
 for(const mail of view.incoming){
  if(mail.act!=='deliver'||!mail.thread)continue;
  const proposal=proposals.find(p=>p.address===mail.address&&p.thread===mail.thread&&Date.parse(p.at)<=Date.parse(mail.at));
  if(proposal)deliveries.add(proposal.id);
 }
 const seen=new Set<string>();
 let index=0;
 return letters.flatMap(m=>{
  const id=(m.status?'aimp-out-':'aimp-in-')+m.id;
  if(seen.has(id))return [];
  seen.add(id);
  while(index<items.length&&!(Date.parse(items[index]?.message.createdAt??'')>Date.parse(m.at)))index++;
  return [{index,id,m,receivedDelivery:!!m.status&&deliveries.has(m.id)}];
 });
}
