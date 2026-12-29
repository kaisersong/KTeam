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

// Suggestions are display data only. Never retain a grant or pass this
// projection to permission checks, even while the same account is connected.
type Suggestions={
 status:'ready'|'recent';self:string;revision:string;expires:number;
 choices:ReturnType<typeof aimpChoices>;unshared:string[];ownMissing:boolean;
};
export type MentionDirectory=Suggestions|{status:'pending'|'disconnected'|'offline'|'unauthorized'|'invalid'};
export type ExternalMentions={
 directory?:MentionDirectory;checking:boolean;refresh:()=>void;
 select:(address:string,body:string,revision:string)=>void;
};

export function updateMentionDirectory(previous:MentionDirectory|undefined,next:NetworkView|undefined,now:number):MentionDirectory{
 if(!next)return {status:'offline'};
 if(next.status!=='connected')return {status:next.status};
 if(next.issue==='offline'&&previous&&'choices' in previous&&previous.self===next.address&&
    previous.revision===next.revision&&now<previous.expires)return {...previous,status:'recent'};
 if(next.issue||!next.directory)return {status:next.issue??'invalid'};
 return {status:'ready',self:next.address,revision:next.revision,expires:now+60_000,
  choices:aimpChoices(next,''),ownMissing:next.ownDirectoryAvailable===false,
  unshared:next.directory.contacts.filter(c=>!c.own&&!c.agents.length).map(c=>c.handle)};
}

export function mentionResults(directory:MentionDirectory|undefined,query:string,checking:boolean,now:number){
 const key=query.toLowerCase();
 const list=directory&&'choices' in directory&&directory.expires>now?directory:undefined;
 const choices=list?.choices.filter(row=>row.address.toLowerCase().includes(key))??[];
 const result=(hint:string,action?:string)=>({choices,hint,action,revision:choices.length?list?.revision:undefined});
 if(choices.length){
  if(list?.status==='recent')return checking?result('正在更新最近的联系人…'):result('最近的联系人 · 发送前核对权限','重试');
  return result('');
 }
 if(!directory||checking)return result('正在查询可联系的 Agent…');
 if(directory.status==='unauthorized')return result('设备授权已失效，请在设置的 AIMP Network 中重新连接');
 if(directory.status==='pending')return result('正在等待授权，请在设置的 AIMP Network 中完成连接');
 if(directory.status==='disconnected')return result('请先在设置中连接 AIMP Network');
 if(directory.status==='invalid')return result('联系人目录不可用，请检查 AIMP Network','重试');
 if(!list||list.status==='recent')return result('暂时无法更新联系人','重试');
 if(list.unshared.some(handle=>handle.includes(key)))return result('已连接的用户尚未共享可联系的 Agent','刷新');
 if(list.ownMissing)return result('同账号目录不可用，未找到匹配的好友','刷新');
 return result(key?'没有匹配的外部 Agent':'还没有可联系的 Agent','刷新');
}
