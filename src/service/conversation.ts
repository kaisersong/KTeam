import{hostname}from'node:os';import{createHash,randomUUID}from'node:crypto';import{join,extname,basename}from'node:path';import{mkdirSync,openSync,closeSync,fstatSync,readFileSync,writeFileSync,fsyncSync,renameSync,existsSync,realpathSync,unlinkSync,constants}from'node:fs';
import{Upstreams}from'../adapters/upstream.js';import{TeamStore}from'./team-store.js';import{KTeamError,record,fields,text}from'../errors.js';import{visibleWorkspace}from'./kteam-space.js';
import{modelIdentity,sharedRuntime}from'../runtime/native.js';
import{attachmentImageType,ATTACHMENT_EXTENSIONS,type AttachmentMessage}from'../protocol/message-attachments.js';
const hash=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const DOCUMENTS=ATTACHMENT_EXTENSIONS;
export function decodeLibraryUpload(value:unknown){const input=record(value);fields(input,['name','data']);const name=text(input.name,'file_name',256),extension=extname(name).slice(1).toLowerCase();if(basename(name)!==name||/[\\/\0]/.test(name)||!DOCUMENTS.has(extension))throw new KTeamError('library_file_type_unsupported');if(typeof input.data!=='string'||input.data.length>6*1024*1024)throw new KTeamError('library_file_too_large');const bytes=Buffer.from(input.data,'base64');if(bytes.length>4*1024*1024||bytes.toString('base64')!==input.data)throw new KTeamError('library_import_invalid');return {name,extension,bytes};}
export const libraryFileIdentity=(roomId:string,name:string,sha256:string,hostId=hostname())=>hash([roomId,hostId,name,sha256].join('\n'));
export class ConversationService{
 constructor(private root:string,private upstream:Upstreams,private store:TeamStore){}
 async scope(roomId:string){if(!this.store.settings(roomId))throw new KTeamError('conversation_not_managed',403);const membership=await this.upstream.membership(roomId);if((membership.room as any)?.status!=='active'||!(membership.members as any[]).some(m=>m.status==='active'&&m.subject?.kind==='user'&&m.subject.userId==='user.local'))throw new KTeamError('team_scope_changed',403);return membership;}
 async owner(roomId:string){const current=await this.scope(roomId);if(!(current.members as any[]).some(m=>m.status==='active'&&m.role==='owner'&&m.subject?.kind==='user'&&m.subject.userId==='user.local'))throw new KTeamError('room_actor_forbidden',403);}
 libraryDirectory(roomId:string,create=false){const dir=join(this.root,'room-libraries',hash(roomId).slice(0,32));if(create)mkdirSync(dir,{recursive:true,mode:0o700});if(existsSync(dir)&&realpathSync(dir)!==dir)throw new KTeamError('library_path_invalid',403);return dir;}
 async data(roomId:string):Promise<Record<string,any>>{await this.scope(roomId);const data=await this.upstream.conversationData(roomId),shared=data.shared as any,source=this.store.state<any>('shared-provenance:'+roomId+':'+shared.revision);let sourceRef=source?.sourceRef;if(sourceRef){try{await this.scope(sourceRef.roomId);}catch{sourceRef=undefined;}}return {...data,shared:{...shared,sourceKind:shared.sourceMessageIds?.length?'messages':source?.sourceKind??'unknown',...(sourceRef?{sourceRef}:{})}};}
 async shared(roomId:string,value:unknown,assertCurrent?:()=>void){await this.scope(roomId);assertCurrent?.();const input=record(value);fields(input,['text','expectedRevision','requestId','sourceMessageIds']);const result=await this.upstream.updateConversation(roomId,{operation:'shared.replace',text:typeof input.text==='string'&&input.text.length<=8192?input.text:(()=>{throw new KTeamError('invalid_input');})(),expectedRevision:input.expectedRevision,requestId:text(input.requestId,'request_id'),sourceMessageIds:input.sourceMessageIds??[]},false,assertCurrent);const shared=result.shared as any;const settings=this.store.settings(roomId);if(shared&&!result.reused&&settings?.kind==='group'){this.store.configure({...settings},settings.revision);for(const op of this.store.operationsWithPrefix('tool-approval:').filter(op=>op.status==='pending'&&(op.roomId===roomId||op.displayRoomId===roomId)))this.store.saveOperation({...op,status:'cancelled',reason:'decision_changed',cancelledAt:Date.now()},op.revision);}if(shared)this.store.stateOnce('shared-provenance:'+roomId+':'+shared.revision,{sourceKind:shared.sourceMessageIds?.length?'messages':'manual'});return result;}
 async message(roomId:string,messageId:string){await this.scope(roomId);return this.upstream.conversationMessage(roomId,messageId);}
 async search(roomId:string,query:string,before?:number){await this.scope(roomId);if(query.length>256||before!==undefined&&(!Number.isSafeInteger(before)||before<1))throw new KTeamError('invalid_input');return this.upstream.searchConversation(roomId,query,before);}
 async updateMessage(roomId:string,value:unknown,assertCurrent?:()=>void){await this.scope(roomId);assertCurrent?.();const input=record(value);fields(input,['messageId','action','value','emoji','requestId']);if(!['pin','react'].includes(String(input.action)))throw new KTeamError('invalid_input');return this.upstream.updateConversation(roomId,{operation:input.action==='pin'?'message.pin':'message.react',messageId:text(input.messageId,'message_id'),value:input.value,...(input.action==='react'?{emoji:input.emoji}:{}),requestId:text(input.requestId,'request_id')});}
 async libraryTools(roomId:string,assertCurrent:()=>Promise<void>,attachmentIds?:ReadonlySet<string>){
  const data=await this.data(roomId);
  if(!(data.library as any[]).some(file=>!attachmentIds||attachmentIds.has(file.fileId)))return [];
  const core=await sharedRuntime();
  return [{
   permission:'safe',
   definition:{name:'read_material',description:'按 fileId 只读当前会话内已提交的材料，无需审批或本地路径。可提取文本、PDF、Office 内容；支持看图的模型会收到图片。扫描件或图片无法读取时会明确说明。',inputSchema:{type:'object',additionalProperties:false,required:['fileId'],properties:{fileId:{type:'string'},offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:200},max_chars:{type:'integer',minimum:100,maximum:16000}}}},
   execute:async(input:Record<string,unknown>,context:any)=>{
    await assertCurrent();
    const fileId=String(input.fileId);
    if(attachmentIds&&!attachmentIds.has(fileId))throw new KTeamError('library_file_not_found',404);
    const value=await this.file(roomId,fileId);
    const mediaType=attachmentImageType(value.file.extension);
    if(mediaType){
     if(context?.modelSupportsImageInput!==true||!context.emitToolImage)return '当前模型无法读取该会话图片。附件原件已保留。';
     const prepared=await core.prepareConversationImage(value.body,mediaType).catch(()=>undefined);
     await assertCurrent();
     if(!prepared)return '无法解码这份会话图片，可使用会话中的原件核对。';
     context.signal?.throwIfAborted();
     context.emitToolImage(prepared.image);
     return prepared.firstFrame?'已读取会话图片的第一帧。':'已读取会话图片。';
    }
    const reader=core.createReadTool({cwd:this.libraryDirectory(roomId)});
    const result=await reader.execute({file_path:value.path,offset:input.offset,limit:input.limit,max_chars:Math.min(16000,Math.max(100,Number(input.max_chars)||12000))},context);
    const current=await this.file(roomId,fileId);
    if(current.file.sha256!==value.file.sha256)throw new KTeamError('library_file_changed');
    await assertCurrent();
    return result;
   }
  }];
 }
 async importFile(roomId:string,value:unknown,expectedRoomRevision?:number,hostId=hostname()){await this.owner(roomId);const {name,extension,bytes}=decodeLibraryUpload(value);const directory=this.libraryDirectory(roomId,true),sha256=hash(bytes),fileId=libraryFileIdentity(roomId,name,sha256,hostId),destination=join(directory,fileId+'.'+extension);if(!existsSync(destination)){const stage=destination+'.'+randomUUID(),output=openSync(stage,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{writeFileSync(output,bytes);fsyncSync(output);}finally{closeSync(output);}renameSync(stage,destination);}else{const fd=openSync(destination,constants.O_RDONLY|constants.O_NOFOLLOW|(constants.O_NONBLOCK??0));try{const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size!==bytes.length||hash(readFileSync(fd))!==sha256)throw new KTeamError('library_file_changed',409);}finally{closeSync(fd);}}await this.scope(roomId);return this.upstream.updateConversation(roomId,{operation:'library.register',requestId:'file-'+fileId+'-'+randomUUID(),expectedRoomRevision,file:{fileId,name,bytes:bytes.length,sha256,extension,hostId}});}

 async file(roomId:string,fileId:string){
  if(!/^[a-f0-9]{64}$/.test(fileId))throw new KTeamError('library_file_not_found',404);
  const data=await this.data(roomId),file=(data.library as any[]).find(f=>f.fileId===fileId);
  if(!file)throw new KTeamError('library_file_not_found',404);
  if(!DOCUMENTS.has(file.extension))throw new KTeamError('library_file_type_unsupported');
  const previousHost=file.hostId!==hostname();
  // A hostname can change between publishing and opening. In that case require
  // the original Room file identity and the verified copy in the local library.
  if(previousHost&&fileId!==libraryFileIdentity(roomId,file.name,file.sha256,file.hostId))throw new KTeamError('library_file_other_host',409);
  const path=join(this.libraryDirectory(roomId),fileId+'.'+file.extension);
  let fd:number;
  try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|(constants.O_NONBLOCK??0));}
  catch(error){
   if(previousHost&&(error as NodeJS.ErrnoException).code==='ENOENT')throw new KTeamError('library_file_other_host',409);
   throw error;
  }
  let body:Buffer;
  try{
   const stat=fstatSync(fd);
   if(!stat.isFile()||stat.nlink!==1||stat.size>64*1024*1024||stat.size!==file.bytes)throw new KTeamError('library_file_changed',409);
   body=readFileSync(fd);
   if(hash(body)!==file.sha256)throw new KTeamError('library_file_changed',409);
  }finally{closeSync(fd);}
  await this.scope(roomId);
  return {file,path,body};
 }
 async attachmentInputs(roomId:string,payload:AttachmentMessage,supportsImages:boolean,assertCurrent:()=>Promise<void>){
  const core=await sharedRuntime();
  const images=[];
  const materials=[];
  for(const {fileId,name,extension,sha256,bytes,hostId} of payload.attachments){
   const item={fileId,name};
   const mediaType=attachmentImageType(extension);
   if(!mediaType){materials.push({...item,access:'read_material'});continue;}
   if(!supportsImages){materials.push({...item,access:'image_unavailable',reason:'model_has_no_vision'});continue;}
   await assertCurrent();
   const value=await this.file(roomId,fileId).catch(error=>{
    if(['ENOENT','library_file_not_found','library_file_other_host','library_file_changed'].includes(error?.code))return undefined;
    throw error;
   });
   if(!value||value.file.sha256!==sha256||value.file.bytes!==bytes||
      value.file.name!==name||value.file.extension!==extension||value.file.hostId!==hostId){
    materials.push({...item,access:'image_unavailable',reason:'verified_file_unavailable'});
    continue;
   }
   const prepared=await core.prepareConversationImage(value.body,mediaType).catch(()=>undefined);
   if(prepared){
    materials.push({...item,access:'image_input',imageNumber:images.length+1,resized:prepared.resized,firstFrame:prepared.firstFrame});
    images.push(prepared.image);
   }else materials.push({...item,access:'image_unavailable',reason:'invalid_or_oversized_image'});
  }
  await assertCurrent();
  return {images,materials,limited:materials.some(file=>file.access==='image_unavailable')};
 }
 async nativeMaterials(roomId:string,assertCurrent:()=>Promise<void>){const data=await this.data(roomId),tools=await this.libraryTools(roomId,assertCurrent),reader=tools[0];let remaining=24000;const materials=[];for(const file of data.library as any[]){if(remaining<=0)break;if(file.hostId!==hostname())continue;if(!['md','txt','csv','json','log','html','pdf','docx','pptx','xlsx'].includes(file.extension)){materials.push({fileId:file.fileId,name:file.name,content:'此格式暂不投影到原生 Agent 文本上下文；可在本机目录提供可读文本。'});continue;}await assertCurrent();const output=String(await reader!.execute({fileId:file.fileId,max_chars:Math.min(12000,remaining)},{}));remaining-=output.length;materials.push({fileId:file.fileId,name:file.name,content:output});}return materials;}
 previewFile(value:{file:any;body:Buffer}){if(!['md','txt','csv','json','log','html'].includes(value.file.extension))return {ok:true,file:value.file,preview:null};return {ok:true,file:value.file,preview:value.body.subarray(0,256*1024).toString('utf8'),truncated:value.body.length>256*1024};}
 async preview(roomId:string,fileId:string){return this.previewFile(await this.file(roomId,fileId));}
 async removeFile(roomId:string,fileId:string,requestId:string){await this.owner(roomId);const file=await this.file(roomId,fileId),cleanup=()=>{try{unlinkSync(file.path);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}};try{await this.upstream.updateConversation(roomId,{operation:'library.remove',fileId,requestId});}catch(error){if(error instanceof KTeamError&&error.code==='upstream_operation_unknown'){await this.owner(roomId);const current=await this.data(roomId);if(!(current.library as any[]).some(f=>f.fileId===fileId))cleanup();}throw error;}await this.owner(roomId);cleanup();return {ok:true};}

 async computer(roomId:string){const m=await this.scope(roomId),agents=(await this.upstream.listBots()).agents as any[];return {ok:true,host:hostname(),platform:process.platform,architecture:process.arch,bots:await Promise.all((m.members as any[]).filter(m=>m.status==='active'&&m.subject.kind==='agent').map(async m=>{const bot=agents.find(b=>b.id===m.subject.logicalAgentId),binding=this.store.binding(m.subject.logicalAgentId);return {id:m.subject.logicalAgentId,name:bot?.name,agent:binding?.kind==='local-native'?binding.modelId.slice('local-agent:'.length):binding?'KTeam · 内置':'原Agent连接',model:binding?.model??null,imageInput:binding?.kind==='xiaok-hosted'?await modelIdentity(binding.modelId).then(value=>value.adapter.getCapabilities?.().supportsImageInput===true?'supported':'unavailable').catch(()=>'unknown'):'unknown',workspace:binding?visibleWorkspace(this.store,m.subject.logicalAgentId,roomId,bot?.kteamProfile?.workspace)??'':bot?.kteamProfile?.workspace??'',native:binding?.kind==='local-native',bindingRevision:binding?.revision??0};}))};}
 async usage(roomId:string){await this.scope(roomId);const jobs=this.store.recordedJobs(roomId),results=jobs.flatMap(j=>[...(j.results??[]).slice().reverse(),...(j.routing?.usage?[j.routing]:[])].map((r:any)=>({...r,at:j.finishedAt??j.createdAt}))),known=results.filter(r=>r.usageReported||r.usage?.inputTokens>0||r.usage?.outputTokens>0),latest=known[0];let contextLimit:number|null=null;if(latest){const binding=this.store.binding(latest.botId);if(binding?.kind==='xiaok-hosted'&&latest.fingerprint===binding.fingerprint){try{const model=await modelIdentity(binding.modelId),limit=model.adapter.getCapabilities?.().contextLimit;if(model.fingerprint===binding.fingerprint&&Number.isSafeInteger(limit)&&limit>0)contextLimit=limit;}catch{}}}return {ok:true,scope:'最近10000条本机调度记录',runs:jobs.length,calls:jobs.reduce((n,j)=>n+(j.calls??0),0),reportedRuns:known.length,inputTokens:known.reduce((n,r)=>n+Number(r.usage?.inputTokens??0),0),outputTokens:known.reduce((n,r)=>n+Number(r.usage?.outputTokens??0),0),latest:latest?{model:latest.model,inputTokens:latest.usage.inputTokens,outputTokens:latest.usage.outputTokens,at:latest.at,contextLimit}:null,cost:null};}
 async regenerate(roomId:string,value:unknown){await this.scope(roomId);const input=record(value);fields(input,['messageId','requestId']);const messageId=text(input.messageId,'message_id'),requestId=text(input.requestId,'request_id'),message=(await this.upstream.conversationMessage(roomId,messageId)).message as any,prior=this.store.jobForMessage(roomId,messageId);if(message.sender?.kind!=='agent'||!prior||prior.state!=='delivered'||prior.artifactPeerReview)throw new KTeamError('regeneration_unavailable',409);const botId=message.sender.logicalAgentId,binding=this.store.binding(botId);if(!binding||binding.kind!=='xiaok-hosted')throw new KTeamError('regeneration_readonly_unavailable',409);const id='regenerate:'+requestId,old=this.store.operation(id),intent={roomId,messageId,botId};if(old&&JSON.stringify(old.data)!==JSON.stringify(intent))throw new KTeamError('operation_conflict');if(old)return {ok:true,jobId:old.jobId,reused:true};if(this.store.settings(roomId)?.paused)throw new KTeamError('team_paused',409);const jobId='job-'+id;this.store.transaction(()=>{this.store.saveOperation({id,status:'queued',data:intent,jobId},0);this.store.enqueueFollowup({id:jobId,roomId,originId:prior.originId,trigger:'regenerate',regenerationOf:messageId,regenerationRoot:prior.regenerationRoot??messageId,regenerationBotId:botId,regenerationBinding:binding});});return {ok:true,jobId};}
}
