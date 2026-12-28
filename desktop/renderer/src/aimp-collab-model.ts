import type {AttachmentProgress,CollaborationJob,NetworkView} from '../../../src/protocol/aimp-network.js';
import {collaborationFailure} from '../../../src/protocol/aimp-collab-failure.js';

type Delivery=Pick<AttachmentProgress['rows'][number],'from'|'to'|'status'>;

// Counts alone do not show which devices actually exchanged files.
export function attachmentDirections(rows:Delivery[],expected:number){
 if(!expected||rows.length!==expected||rows.some(r=>r.status!=='received'))return '';
 const names={k:'小K',a:'A',b:'B'};
 const pairs=[['k','a'],['k','b'],['a','b']] as const;
 const links=new Set(rows.map(r=>r.from+r.to));
 if(links.size===6)return '三方互传';
 return pairs.flatMap(([a,b])=>{
  const forward=links.has(a+b),back=links.has(b+a);
  if(!forward&&!back)return [];
  return [forward?names[a]+(back?' ↔ ':' → ')+names[b]:names[b]+' → '+names[a]];
 }).join('，');
}

export type Collaborator={address:string;handle:string;link:string};

export function collaborationCandidates(network?:NetworkView):Collaborator[]{
 if(!network||network.status!=='connected'||network.issue||!network.directory)return [];
 const peers:Collaborator[]=[];
 for(const contact of network.directory.contacts){
  const {handle,ownerLink:link}=contact;
  if(contact.own||handle===network.handle||link?.status!=='active'||!link.id)continue;
  const granted=(address:string,mine:boolean)=>contact.grants?.some(g=>
   g.mine===mine&&g.peer===handle&&g.address===address&&g.tier==='L3');
  if(!granted(network.address,true))continue;
  for(const address of contact.agents){
   const rule=network.rules?.find(r=>r.address===address);
   if(!rule?.ownerBound||rule.blocked||rule.keyword||!network.autoReply?.includes(address)||!granted(address,false))continue;
   if(!address.endsWith('@'+handle+'.aimp.space')||peers.some(p=>p.address===address))continue;
   peers.push({address,handle,link:link.id});
  }
 }
 return peers;
}

export function canSelect(chosen:Collaborator[],candidate:Collaborator){
 return chosen.length<2&&chosen.every(p=>p.handle!==candidate.handle&&p.link!==candidate.link);
}

export function readyToShare(current:Collaborator[],chosen:Collaborator[],goal:string){
 const [a,b]=chosen;
 return !!a&&!!b&&chosen.length===2&&canSelect([a],b)&&
  chosen.every(peer=>current.some(c=>c.address===peer.address&&c.link===peer.link&&c.handle===peer.handle))&&
  !!goal.trim()&&goal.length<=2000;
}

export const stages:Record<CollaborationJob['phase'],string>={
 planning:'小K正在分工',dispatching:'正在发送提案',waiting:'等待双方互评与修订',
 summarizing:'小K正在汇总',complete:'汇总完成',failed:'协作失败',cancelled:'已取消',
};
export const isActive=(job:CollaborationJob)=>['planning','dispatching','waiting','summarizing'].includes(job.phase);

// This is a display-only preview. Only the host may admit a signed result
// into a collaboration, and nothing in the preview can trigger an action.
export function collaborationPreview(letter:{thread?:string;act?:string;body:string;status?:string}){
 const prefix='AIMP-COLLAB/1\n';
 const thread=/^collab_([a-f0-9]{32})_([ab])$/.exec(letter.thread??'');
 if(!thread||!letter.body.startsWith(prefix)||letter.body.length>4000)return;
 try{
  const data=JSON.parse(letter.body.slice(prefix.length));
  if(data?.id!==thread[1]||data.slot!==thread[2])return;
  const assignment=letter.status&&letter.act==='propose'&&data.kind==='assign';
  const result=!letter.status&&letter.act==='deliver'&&data.kind==='result';
  if(!letter.status&&letter.act==='deliver'&&data.kind==='failure'){
   const text=collaborationFailure(letter.body,thread[1]!,thread[2]!);
   if(text)return {title:'联合任务 · 失败报告',text};
  }
  if(!assignment&&!result)return;
  const body=assignment?data.task:data.revision;
  if(typeof body!=='string'||!body.trim())return;
  const preview=Array.from(body.trim().replace(/\s+/gu,' '));
  return {title:assignment?'联合任务 · 小K分工':'联合任务 · 修订稿',text:preview.slice(0,140).join('')+(preview.length>140?'…':'')};
 }catch{return;}
}
