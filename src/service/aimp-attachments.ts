import {existsSync,lstatSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fields,KTeamError,record,text} from '../errors.js';
import type {AttachmentSharing,CollaborationJob,CollaborationView} from '../protocol/aimp-network.js';
import {check,digest,hash,hex32,kinds,maxBytes,routes,safeText,validateGrid,type Grid,type Kind,type Route} from '../vendor/aimp-attachments/contract.js';
import {Exchange,newGrid,readView,terminal,type Host,type Snapshot} from '../vendor/aimp-attachments/session.js';
import {load} from '../vendor/aimp-attachments/wire.js';
import {extract} from '../vendor/aimp-attachments/materials.js';
import {probe} from '../vendor/aimp-attachments/storage.js';
import {AimpFileStorage} from './aimp-file-storage.js';
import {fileTransport,localPeer} from './aimp-file-transport.js';
import {plainAimpText} from './aimp-assistant-turn.js';
import type {AimpCollaboration} from './aimp-collaboration.js';
import {collaborationBinding,type AimpNetwork} from './aimp-network.js';
import {createHash} from 'node:crypto';
import type {ComposerAttachments} from './composer-attachments.js';

type Network=Pick<AimpNetwork,'noticeScope'|'attachmentSession'|'attachmentMembers'|'conversation'|'collaborationAuthority'>;
type Model=(body:string,signal:AbortSignal,purpose:'attachment')=>Promise<string>;
type Active={scope:string;exchange:Exchange;abort:AbortController;poll:()=>Promise<void>};
type Author=Pick<ComposerAttachments,'content'>;
const stale=()=>new KTeamError('aimp_stale',409);
const busy=()=>new KTeamError('aimp_busy',409);
const denied=()=>new KTeamError('aimp_invalid_attachments');
const phases:Record<Snapshot['phase'],CollaborationJob['phase']>={
 negotiating:'planning',preparing:'planning',exchanging:'dispatching',analyzing:'waiting',
 confirming:'waiting',summarizing:'summarizing',completed:'complete',failed:'failed',cancelled:'cancelled'
};

// Handle earlier jobs as well. A forwarded stop can contain the coordinator's
// prefix followed by the original peer. Display the responsible party once.
export function attachmentFailure(code:string){
 const source=code.match(/^(?:peer_k_)?peer_([abk])_([a-z_]+)$/);
 const who=source?.[1]==='a'?'协作者 A ':source?.[1]==='b'?'协作者 B ':'小K';
 const reasons:Record<string,string>={
  invalid_series:'生成的示例未通过校验',
  series_format:'返回的示例格式无法读取',
  series_metric:'给出的指标名无效',
  series_count:'给出的示例期数无效',
  series_value:'给出的数值超出 1 到 100 的整数范围',
  series_peak_index:'指定的峰值期号无效',
  series_peak_conflict:'重做示例时改变了峰值期或期数',
  series_role_conflict:'的示例要求有冲突或超出范围，请核对期数、趋势和峰值位置',
  series_trend:'生成的示例不符合指定的逐期变化趋势',
  invalid_peak:'生成的示例未满足唯一峰值要求',
  sample_write_failed:'未能保存生成的示例',
  source_changed:'的附件与原始内容不符',
  uncertain_control:'无法确认协作消息是否送达，已停止后续传输',
  control_network:'连接中断，未能确认协作消息，已停止后续传输',
  control_timeout:'等待协作消息回执超时，已停止后续传输',
  control_busy:'发送协作消息时遇到限流，已停止后续传输',
  control_unavailable:'暂时无法连接中继服务，已停止后续传输',
  control_denied:'未通过协作消息授权检查，已停止后续传输',
  control_conflict:'的协作消息标识冲突，已停止后续传输',
 };
 const key=source?.[2]??code;
 if(Object.hasOwn(reasons,key))return who+reasons[key]+'。';
 return '附件任务未完成（'+code+'）。仅已核验的文件计入回执。';
}

function project(s:Snapshot):CollaborationJob{
 const {id,goal,created,until,phase,summary,error,peers,expected,counts,expectedAnalyses,rows,analyses,verified,cloudChecks,acknowledged,routes,lan,source}=s;
 return {id,created,until,goal,summary,phase:phases[phase],
  error:error&&phase==='failed'?attachmentFailure(error):undefined,
  members:peers.slice(1).map(address=>({address})),
  attachments:{phase,expected,counts,expectedAnalyses,rows,analyses,verified,cloudChecks,acknowledged,routes,lan,source,
   ...(s.uncovered?.length?{uncovered:s.uncovered}:{})}};
}

export function sharing(raw:unknown):AttachmentSharing{
 const value=record(raw);
 fields(value,['routes','lan','uploads','mode']);
 const list=value.routes,lan=value.lan;
 if(!Array.isArray(list)||list.length<1||list.length>routes.length||new Set(list).size!==list.length||
    !list.every(item=>routes.includes(item))||lan!=='peers'&&lan!=='all')throw denied();
 const mode=value.mode;
 if(mode!==undefined&&(mode!=='auto'&&mode!=='verify'||lan!=='all'||mode==='verify'&&list.length<2))throw denied();
 const result:AttachmentSharing={routes:list as Route[],lan,...(mode?{mode}:{})};
 if(value.uploads!==undefined){
  const u=record(value.uploads);
  fields(u,['roomId','ids']);
  if(!Array.isArray(u.ids)||!u.ids.length||u.ids.length>kinds.length||new Set(u.ids).size!==u.ids.length||
     (list.includes('lan')&&lan==='peers'))throw denied();
  result.lan='all';
  result.uploads={roomId:text(u.roomId,'room_id'),ids:u.ids.map(id=>text(id,'upload'))};
 }
 return result;
}

export async function selectedFiles(settings:AttachmentSharing,author:Author,room:()=>unknown){
 if(!settings.uploads)return;
 const {ids,roomId}=settings.uploads;
 const pair:Partial<Record<Kind,Buffer>>={};
 for(const id of ids){
  if(room()!==roomId)throw stale();
  const file=await author.content({roomId,id});
  const kind=kinds.find(k=>String(file.name).toLowerCase().endsWith('.'+k));
  if(file.id!==id||!kind||pair[kind]||file.bytes>maxBytes||room()!==roomId)throw denied();
  const bytes=Buffer.from(file.data,'base64');
  if(bytes.length!==file.bytes)throw denied();
  try{extract(kind,bytes);}catch{throw denied();}
  pair[kind]=bytes;
 }
 return pair;
}

// The only entry point for file jobs is the authenticated start action with
// explicit sharing options. A chat, offer or incoming packet cannot start one.
export class AimpAttachments{
 private active?:Active;
 private pending?:Promise<void>;
 private starting=false;
 private closed=false;
 constructor(private root:string,private network:Network,private plain:Pick<AimpCollaboration,'action'>,
   private model:Model,private available:()=>boolean,private changed:()=>void,private author:Author,
   private room:()=>unknown,private storage=new AimpFileStorage(root,network)){}
 private directory(scope:string){return join(this.root,'aimp-attachments',digest(scope));}
 private history(scope:string){
  const root=join(this.directory(scope),'jobs');
  if(!existsSync(root))return [];
  return readdirSync(root).filter(hex32).flatMap(id=>{
   try{return [readView(root,id)];}catch{return [];}
  }).sort((a,b)=>b.created-a.created);
 }
 private grant(scope:string,g:Grid){
  const s=this.network.attachmentSession(scope);
  const ids=[g.peers.a,g.peers.b].map(p=>{
   const rule=s.autoReply?.find(r=>r.address===p.address);
   if(!rule?.ownerId||rule.rule?.keyword)throw stale();
   return [rule.id,rule.ownerId,p.address];
  });
  return digest({scope,g,ids});
 }
 private session(scope:string,g:Grid,local=this.grant(scope,g)){
  const root=this.directory(scope);
  const abort=new AbortController();
  const addresses=[g.peers.a.address,g.peers.b.address];
  const transport=fileTransport(root,g,()=>{
   // The transport also checks the current enrollment before each signature,
   // including an inbound direct connection while another turn is running.
   if(this.closed||Date.now()>=g.until||!this.available()||local!==this.grant(scope,g))throw stale();
   return this.network.attachmentSession(scope);
  },()=>host.authorize(g,'k',local));
  let configuration:ReturnType<AimpFileStorage['read']>|undefined;
  const host:Host={...transport,root:join(root,'jobs'),changed:this.changed,
   live:(grid,me,key)=>{
    try{
     return me==='k'&&!this.closed&&grid.id===g.id&&this.available()&&this.grant(scope,grid)===key&&
      digest(localPeer(this.network.attachmentSession(scope)))===digest(grid.peers.k);
    }catch{return false;}
   },
   authorize:async(grid,me,key)=>{
    if(!host.live(grid,me,key))return false;
    try{
     const current=await this.network.collaborationAuthority(addresses);
     const s=this.network.attachmentSession(scope);
     // Bind the fresh directory result to the exact enrollment recorded in the signed plan.
     return current.scope===scope&&[grid.peers.a,grid.peers.b].every((p,i)=>{
      const grant=s.autoReply?.find(r=>r.address===p.address);
      return grant&&current.grants[i]===collaborationBinding(grant,{address:p.address,devices:[{
       device_id:p.deviceId,public_key_b64:p.publicKeyB64,
       key_fingerprint:'SHA256:'+createHash('sha256').update(Buffer.from(p.publicKeyB64,'base64')).digest('base64')
      }]});
     })&&host.live(grid,me,key);
    }catch(e){
     if(e instanceof KTeamError&&[401,403,409].includes(e.status))return false;
     throw e;
    }
   },
   cloud:()=>configuration??=this.storage.read(scope),
   turn:async(_,body,until)=>{
    const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(Math.max(0,until-Date.now()))]);
    return await this.model(body,signal,'attachment');
   }};
  return {host,scope,abort,poll:transport.poll};
 }
 private resume(scope:string){
  if(this.active&&this.active.scope!==scope){
   this.active.abort.abort();this.active.exchange.close();this.active=undefined;
  }
  if(this.active?.exchange.finished)this.active=undefined;
  if(this.active)return this.active;
  const pending=this.history(scope).find(s=>!terminal(s.phase));
  if(!pending)return;
  const root=join(this.directory(scope),'jobs');
  const {g,grant}=load<{g:Grid;grant:string}>(join(root,pending.id,'exchange.json'));
  check(g.id===pending.id);
  const session=this.session(scope,g,grant);
  const exchange=Exchange.resume(session.host,pending.id);
  return this.active={...session,exchange};
 }
 // A peer may have already queued a control when the coordinator closes.
 // Keep the original exchange and ephemeral key closed. Only its durable,
 // signature-checked control inbox remains eligible until the original expiry.
 async receiveLate(scope:string,jobs:string[]){
  for(const id of new Set(jobs)){
   if(this.closed||!this.available()||scope!==this.network.noticeScope())return;
   if(!hex32(id)||this.active?.exchange.id===id&&!this.active.exchange.finished)continue;
   const file=join(this.directory(scope),'jobs',id,'exchange.json');
   if(!existsSync(file))continue;
   try{
    const {g,grant,phase,me}=load<{g:Grid;grant:string;phase:Snapshot['phase'];me:string}>(file);
    if(g.id!==id||me!=='k'||!terminal(phase)||grant!==this.grant(scope,g))continue;
    validateGrid(g,g.peers);
    const session=this.session(scope,g,grant);
    if(await session.host.authorize(g,'k',grant))await session.poll();
   }catch{/* Stale, expired, offline or revoked. Never clear unverifiable mail. */}
  }
 }
 private async advance(){
  const scope=this.network.noticeScope();
  if(!scope){
   this.active?.abort.abort();this.active?.exchange.close();this.active=undefined;
   return;
  }
  const active=this.resume(scope);
  if(!active)return;
  if(this.available()&&!active.exchange.finished&&Date.now()<active.exchange.snapshot().until){
   try{await active.poll();}catch{/* Reads can retry on the next service tick. */}
  }
  if(!this.closed&&this.active===active)await active.exchange.advance();
 }
 tick(){
  if(this.closed)return Promise.resolve();
  return this.pending??=this.advance().finally(()=>{this.pending=undefined;});
 }
 async close(){
  this.closed=true;
  this.active?.exchange.close();
  this.active?.abort.abort();
  await this.pending?.catch(()=>{});
 }
 // A manual export can only copy verified local bytes to the main process.
 // A remotely reported receipt does not give this host access to the file.
 exportCopy(value:unknown){
  const input=record(value),scope=this.network.noticeScope();
  fields(input,['job','id']);
  const {job,id}=input;
  if(!scope||!hex32(job)||!hex32(id))throw stale();
  const root=join(this.directory(scope),'jobs');
  const snap=readView(root,job);
  const matches=snap.rows.filter(r=>r.id===id);
  const row=matches[0];
  if(matches.length!==1||!row||snap.id!==job||row.from!=='k'&&row.to!=='k'||row.size>maxBytes||
     row.name!=='资料-'+row.from.toUpperCase()+'.'+row.kind||!kinds.includes(row.kind))throw denied();
  const path=row.from==='k'?join(root,job,'out',row.name):join(root,job,'files','received',id,'content');
  const stat=lstatSync(path);
  if(!stat.isFile()||stat.size!==row.size)throw denied();
  const raw=readFileSync(path);
  if(hash(raw)!==row.sha256||scope!==this.network.noticeScope())throw denied();
  extract(row.kind,raw);
  return {name:row.name,data:raw.toString('base64')};
 }
 async configure(value:unknown){
  const input=record(value);
  fields(input,['path','revision']);
  const scope=this.network.noticeScope(),revision=text(input.revision,'revision');
  if(!scope||this.closed)throw stale();
  return this.storage.import(scope,text(input.path,'file',4096),()=>!this.closed&&
    scope===this.network.noticeScope()&&revision===this.network.conversation().revision);
 }
 hasStorage(){
  const scope=this.network.noticeScope();
  return !!scope&&this.storage.configured(scope);
 }
 private async start(input:Record<string,unknown>){
  fields(input,['action','peers','goal','revision','attachments']);
  const settings=sharing(input.attachments);
  if(!Array.isArray(input.peers)||input.peers.length!==2)throw denied();
  const peers=input.peers.map(p=>text(p,'address',138));
  const goal=plainAimpText(text(input.goal,'goal',1600));
  if(!safeText(goal,1600))throw denied();
  const revision=text(input.revision,'revision');
  const scope=this.network.noticeScope();
  if(!scope||revision!==this.network.conversation().revision||this.closed)throw stale();
  const selected=await selectedFiles(settings,this.author,this.room);
  if(settings.routes.includes('r2')&&settings.mode!=='auto'){
   try{await probe(this.storage.read(scope));}catch{throw new KTeamError('aimp_storage_locked',403);}
  }
  const members=await this.network.attachmentMembers(peers,revision);
  if(scope!==members.scope||this.closed||!this.available()||this.active&&!this.active.exchange.finished)throw stale();
  const self=localPeer(this.network.attachmentSession(scope));
  const g=newGrid({k:self,a:members.remote[0]!,b:members.remote[1]!},settings.routes,settings.lan,Object.keys(selected??{}) as Kind[],settings.mode);
  const session=this.session(scope,g);
  const exchange=Exchange.create(session.host,g,'k',this.grant(scope,g),{goal,selected});
  this.active={...session,exchange};
  void this.tick().catch(()=>{});
 }
 async action(value:unknown):Promise<CollaborationView>{
  const input=record(value);
  const write=input.action==='start';
  if(write&&this.starting)throw busy();
  if(write)this.starting=true;
  try{
   const scope=this.network.noticeScope();
   if(input.action==='cancel'&&scope&&this.resume(scope)?.exchange.id===input.id&&this.active){
    fields(input,['action','id']);
    const stopped=this.active;
    stopped.abort.abort();
    await stopped.exchange.cancel();
   }else if(write){
    if(!scope||this.closed)throw stale();
    if(!this.available())throw new KTeamError('aimp_assistant_unavailable',503);
    if(this.resume(scope))throw busy();
    if(input.attachments!==undefined){
     const {jobs}=await this.plain.action({action:'list'});
     if(jobs.some(j=>!['complete','cancelled','failed'].includes(j.phase)))throw busy();
     await this.start(input);
    }else await this.plain.action(value);
   }else if(input.action!=='list')await this.plain.action(value);
   if(input.action==='list')fields(input,['action']);
   const view=await this.plain.action({action:'list'});
   if(scope!==this.network.noticeScope())throw stale();
   if(!scope)return view;
   return {jobs:[...view.jobs,...this.history(scope).map(project)].sort((a,b)=>b.created-a.created).slice(0,20)};
  }finally{if(write)this.starting=false;}
 }
}
