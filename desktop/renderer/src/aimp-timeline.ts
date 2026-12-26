import type {AimpConversationView} from '../../../src/protocol/aimp-network.js';

// Keep the original room sequence intact even when room timestamps are missing.
export function aimpTimeline(items:{message:{createdAt?:string}}[],view:AimpConversationView){
 const letters=[...view.incoming,...view.outgoing].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
 const seen=new Set<string>();
 let index=0;
 return letters.flatMap(m=>{
  const id=(m.status?'aimp-out-':'aimp-in-')+m.id;
  if(seen.has(id))return [];
  seen.add(id);
  while(index<items.length&&!(Date.parse(items[index]?.message.createdAt??'')>Date.parse(m.at)))index++;
  return [{index,id,m}];
 });
}
