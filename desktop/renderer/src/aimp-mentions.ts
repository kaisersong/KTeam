import type {NetworkView} from '../../../src/protocol/aimp-network.js';

export function aimpQuery(text:string,cursor:number){
 const match=/(?:^|[\s，。！？：:（(])[@＠]([\w.-]*(?:@[\w.-]*)?)$/u.exec(text.slice(0,cursor));
 return match?{start:cursor-match[1]!.length-1,end:cursor,query:match[1]!}:undefined;
}

export function aimpChoices(network:NetworkView,query:string){
 if(network.status!=='connected'||!network.directory)return [];
 const addresses=new Map<string,'同账号'|'已关联的本人账号'|'好友'>();
 for(const contact of network.directory.contacts){
  const group=contact.own?'同账号':contact.ownerLink?.status==='active'?'已关联的本人账号':'好友';
  for(const address of contact.agents)if(!addresses.has(address))addresses.set(address,group);
 }
 const key=query.toLowerCase();
 const order=['同账号','已关联的本人账号','好友'];
 return [...addresses].filter(([address])=>address!==network.address&&address.toLowerCase().includes(key))
  .sort((a,b)=>order.indexOf(a[1])-order.indexOf(b[1]))
  .map(([address,group])=>({address,name:address.split('@')[0]!,group}));
}
