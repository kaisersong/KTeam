import type {NetworkView} from '../../../src/protocol/aimp-network.js';

export function aimpQuery(text:string,cursor:number){
 const match=/(?:^|[\s，。！？：:（(])[@＠]([\w.-]*(?:@[\w.-]*)?)$/u.exec(text.slice(0,cursor));
 return match?{start:cursor-match[1]!.length-1,end:cursor,query:match[1]!}:undefined;
}

export function aimpChoices(network:NetworkView,query:string){
 if(network.status!=='connected'||!network.directory)return [];
 const addresses=new Set(network.directory.contacts.flatMap(c=>c.agents));
 const key=query.toLowerCase();
 return [...addresses].filter(address=>address!==network.address&&address.toLowerCase().includes(key))
  .map(address=>({address,name:address.split('@')[0]!}));
}
