import type {AimpConversationView} from '../../../src/protocol/aimp-network.js';

// Keep the original room sequence intact even when room timestamps are missing.
export function aimpTimeline(items:{message:{createdAt?:string}}[],view:AimpConversationView){
 const letters=[...view.incoming,...view.outgoing].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 // Preserve the historical thread hint only on legacy-only threads.
 // Tracked rows use the host's committed match, even after a cold start.
 const tracked=view.outgoing.filter(m=>m.reply&&m.innerId);
 const proposals=view.outgoing.filter(m=>m.act==='propose'&&m.thread&&!m.reply&&!m.innerId).reverse();
 const deliveries=new Set<string>();
 for(const mail of view.incoming){
  if(mail.act!=='deliver'||!mail.thread||mail.replyTo||tracked.some(p=>p.address===mail.address&&p.thread===mail.thread))continue;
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
  const requests=m.status?[]:tracked.filter(p=>p.address===m.address&&p.thread===m.thread);
  const parent=requests.find(p=>m.replyTo===p.innerId&&p.reply?.state==='replied'&&
   (p.act==='propose'?m.act==='deliver':m.act==='chat'));
  const note=parent?(parent.reply?.mail===m.id?'对应回信':'后续回复'):
   requests.length&&(m.act==='deliver'||m.act==='chat')?'未关联的回复':undefined;
  return [{index,id,m,receivedDelivery:!!m.status&&deliveries.has(m.id),note,parent}];
 });
}
