import {MAX_ATTACHMENT_TEXT} from '../protocol/message-limits.js';
import {verifyMessageReferences} from './message-references.js';
import {createHash,randomUUID} from 'node:crypto';
import {hostname} from 'node:os';
import {join} from 'node:path';
import {mkdirSync,realpathSync,existsSync,openSync,closeSync,readFileSync,writeFileSync,fsyncSync,renameSync,unlinkSync,fstatSync,constants} from 'node:fs';
import {KTeamError,fields,record,text} from '../errors.js';
import {intentHash,validateL0} from '../protocol/aimp.js';
import {encodeAttachmentMessage,parseAttachmentMessage,artifactReplyAttachment,attachmentImageType,type MessageAttachment} from '../protocol/message-attachments.js';
import {mobileDownloadExtensions} from '../protocol/mobile-offline-asset.js';
import type {TeamStore} from './team-store.js';
import type {Upstreams} from '../adapters/upstream.js';
import {ConversationService,decodeLibraryUpload,libraryFileIdentity} from './conversation.js';
import {CollaborationService,LOCAL_HUMAN} from './collaboration.js';
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const sending=new Set<string>();
const uploadId=(value:unknown)=>{const id=text(value,'upload_id',64);if(!/^upload_[a-f0-9]{32}$/.test(id))throw new KTeamError('attachment_invalid');return id;};
const equalFile=(a:any,b:any)=>['fileId','name','bytes','sha256','hostId','extension'].every(key=>a?.[key]===b?.[key]);
/** Private pending bytes; published files and message bodies retain their original owners. */
function unlinkIfPresent(path:string){
 try{unlinkSync(path);}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
}
export class ComposerAttachments {
 constructor(private root:string,private upstream:Upstreams,private store:TeamStore,private conversations:ConversationService,private reconcile:(roomId:string)=>Promise<void>=async()=>{},private acceptMessage?:(roomId:string,id:string,messageId:string)=>Promise<void>){}
 private save(op:any,changes:any){return this.store.saveOperation({...op,...changes},op.revision);}
 private entry(id:string,roomId:string){const op=this.store.operation('composer-upload:'+id);if(!op||op.roomId!==roomId)throw new KTeamError('attachment_not_found',404);return op;}
 private directory(){const path=join(this.root,'composer-uploads');mkdirSync(path,{recursive:true,mode:0o700});if(realpathSync(path)!==path)throw new KTeamError('attachment_storage_invalid',403);return path;}
 private path(id:string){return join(this.directory(),uploadId(id)+'.bin');}
 private bytes(op:any){const fd=openSync(this.path(op.uploadId),constants.O_RDONLY|constants.O_NOFOLLOW|(constants.O_NONBLOCK??0));try{const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size!==op.file.bytes||stat.size>4*1024*1024)throw new KTeamError('attachment_changed',409);const bytes=readFileSync(fd);if(sha(bytes)!==op.file.sha256)throw new KTeamError('attachment_changed',409);return bytes;}finally{closeSync(fd);}}
 private cleanup(id:string){unlinkIfPresent(this.path(id));}
 private project(op:any){return {id:op.uploadId,status:op.status,file:op.file,sendId:op.sendId,createdAt:op.createdAt};}
 async stage(value:unknown){
  const input=record(value);fields(input,['roomId','id','name','data']);const roomId=text(input.roomId,'room_id'),id=uploadId(input.id);await this.conversations.owner(roomId);const decoded=decodeLibraryUpload({name:input.name,data:input.data}),checksum=sha(decoded.bytes),intent=digest([roomId,decoded.name,checksum]);let op=this.store.operation('composer-upload:'+id);
  if(op){if(op.roomId!==roomId||op.intent&&op.intent!==intent)throw new KTeamError('attachment_id_conflict',409);if(op.status==='cancelled')return op.duplicateOf?{ok:true,duplicateOf:String(op.duplicateOf)}:{ok:true,cancelled:true};if(op.sendId||op.status==='attached')throw new KTeamError('attachment_already_used',409);try{this.bytes(op);if(op.status==='writing')op=this.save(op,{status:'staged'});return {ok:true,reused:true,upload:this.project(op)};}catch(error){if(!(error instanceof KTeamError)||error.code!=='attachment_changed'){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}}
  const hostId=hostname();
  const file:MessageAttachment={fileId:libraryFileIdentity(roomId,decoded.name,checksum,hostId),name:decoded.name,extension:decoded.extension,hostId,bytes:decoded.bytes.length,sha256:checksum};
  op=this.store.transaction(()=>{
   if(op)return this.save(op,{status:'writing'});
   const duplicate=this.store.composerUploads(roomId).find(other=>!other.sendId&&['staged','writing'].includes(other.status)&&other.file?.name===file.name&&other.file?.sha256===checksum);
   const createdAt=Date.now(),operation={id:'composer-upload:'+id,uploadId:id,roomId,intent,createdAt};
   if(duplicate){
    try{this.bytes(duplicate);}catch(error){
     if(!(error instanceof KTeamError&&error.code==='attachment_changed')&&(error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
     this.save(duplicate,{status:'needs_reupload'});
    }
    if(this.store.operation(duplicate.id)?.status!=='needs_reupload')
     return this.store.saveOperation({...operation,status:'cancelled',duplicateOf:duplicate.uploadId},0);
   }
   const usage=this.store.composerUploadUsage(roomId);
   if(usage.roomCount>=4||usage.totalCount>=64||usage.totalBytes+decoded.bytes.length>64*1024*1024)throw new KTeamError('attachment_limit',409);
   return this.store.saveOperation({...operation,file,status:'writing'},0);
  });
  if(op.duplicateOf)return {ok:true,duplicateOf:String(op.duplicateOf)};
  const path=this.path(id),temporary=path+'.'+randomUUID();let fd:number|undefined;try{fd=openSync(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);writeFileSync(fd,decoded.bytes);fsyncSync(fd);closeSync(fd);fd=undefined;renameSync(temporary,path);}finally{if(fd!==undefined)closeSync(fd);unlinkIfPresent(temporary);}
  await this.conversations.scope(roomId);const current=this.entry(id,roomId);if(current.status==='cancelled'){this.cleanup(id);return {ok:true,cancelled:true};}op=this.save(current,{status:'staged'});return {ok:true,upload:this.project(op)};
 }
 async cancel(value:unknown){const input=record(value);fields(input,['roomId','id']);const roomId=text(input.roomId,'room_id'),id=uploadId(input.id);await this.conversations.scope(roomId);const op=this.store.operation('composer-upload:'+id);if(op&&op.roomId!==roomId)throw new KTeamError('attachment_not_found',404);if(op?.status==='attached'||op?.sendId)throw new KTeamError('attachment_already_used',409);if(!op)this.store.saveOperation({id:'composer-upload:'+id,uploadId:id,roomId,status:'cancelled',createdAt:Date.now()},0);else if(op.status!=='cancelled')this.save(op,{status:'cancelled'});this.cleanup(id);return {ok:true};}
 private async register(op:any){
  const data=await this.conversations.data(op.roomId),existing=(data.library as any[]).find(file=>file.fileId===op.file.fileId);if(existing){if(!equalFile(existing,op.file))throw new KTeamError('attachment_changed',409);return this.save(op,{status:'registered'});}
  if(op.status==='registering'||op.status==='registered')throw new KTeamError('attachment_registration_unknown',503);if(op.status!=='staged')throw new KTeamError('attachment_not_ready',409);const bytes=this.bytes(op);op=this.save(op,{status:'registering'});
  try{const result=await this.conversations.importFile(op.roomId,{name:op.file.name,data:bytes.toString('base64')},undefined,op.file.hostId);if(!equalFile(result.file,op.file))throw new KTeamError('attachment_changed',409);return this.save(this.entry(op.uploadId,op.roomId),{status:'registered'});}
  catch(error){const actual=(await this.conversations.data(op.roomId)).library as any[],known=actual.find(file=>file.fileId===op.file.fileId);if(known&&equalFile(known,op.file))return this.save(this.entry(op.uploadId,op.roomId),{status:'registered'});throw error;}
 }
 private async confirm(op:any){const submission=this.store.submission(op.messageId),messageId=op.originId??submission?.originId;if(!messageId)return undefined;const message=(await this.upstream.conversationMessage(op.roomId,messageId)).message as any;if(message.sender?.kind!=='user'||message.sourceRef?.kind!=='aimp_l0'||message.sourceRef.envelope?.id!==op.messageId||sha(message.text)!==op.bodyHash||message.sourceRef.intentHash!==op.envelopeHash)throw new KTeamError('attachment_message_changed',409);await this.conversations.scope(op.roomId);
  const membership=await this.upstream.membership(op.roomId),hasHosted=(membership.members as any[]).some(m=>m.status==='active'&&m.subject?.kind==='agent'&&this.store.binding(m.subject.logicalAgentId));if(submission?.state==='pending'){if(this.acceptMessage&&hasHosted&&this.store.settings(op.roomId)?.delivery!=='external-agent')await this.acceptMessage(op.roomId,op.messageId,messageId);else this.store.completeSubmission(op.messageId,messageId,hasHosted&&this.store.settings(op.roomId)?.delivery!=='external-agent');}this.store.transaction(()=>{for(const id of op.uploadIds){const upload=this.entry(id,op.roomId);if(upload.sendId!==op.messageId)throw new KTeamError('attachment_id_conflict',409);if(upload.status!=='attached')this.save(upload,{status:'attached',originId:messageId});}const current=this.store.operation(op.id);if(current.status!=='complete')this.save(current,{status:'complete',originId:messageId});});let cleanupPending=false;for(const id of op.uploadIds){try{this.cleanup(id);}catch{cleanupPending=true;}}return {ok:true,reused:true,messageId,cleanupPending};
 }
 async send(value:unknown){
  const input=record(value);fields(input,['roomId','id','text','uploadIds','replyToMessageId','mentions']);const roomId=text(input.roomId,'room_id'),id=text(input.id,'message_id',64);if(!/^msg_[a-f0-9]{32}$/.test(id)||typeof input.text!=='string'||input.text.length>MAX_ATTACHMENT_TEXT||!Array.isArray(input.uploadIds)||input.uploadIds.length<1||input.uploadIds.length>4)throw new KTeamError('attachment_invalid');const uploadIds=input.uploadIds.map(uploadId);if(new Set(uploadIds).size!==uploadIds.length)throw new KTeamError('attachment_invalid');await this.conversations.owner(roomId);if(input.replyToMessageId!==undefined)await this.upstream.conversationMessage(roomId,text(input.replyToMessageId,'message_id'));
  const mentions=validateL0({aimp:'1.0',id,room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:input.mentions??[],ts:new Date().toISOString(),act:'chat',source_level:'principal',classification:'internal',body:input.text.trim()?input.text:'[附件]'}).mentions;const collaboration=new CollaborationService(this.upstream,this.store);
  await collaboration.assertTargets(roomId,await this.upstream.membership(roomId),[],mentions);
  const operationId='composer-send:'+id,key=this.root+':'+id,intent=digest([roomId,input.text,uploadIds,input.replyToMessageId??null,...(mentions.length?[mentions]:[])]);if(sending.has(key))throw new KTeamError('attachment_send_busy',409);sending.add(key);
  try{let op=this.store.operation(operationId);if(op&&(op.roomId!==roomId||op.intent!==intent))throw new KTeamError('attachment_id_conflict',409);if(op){if(op.status==='cancelled')throw new KTeamError('attachment_send_cancelled',409);await this.reconcile(roomId);const known=await this.confirm(op);if(known)return known;if(op.status==='message_sending')throw new KTeamError('attachment_delivery_unknown',503);}else if(this.store.submission(id)||this.store.operation('work-input:'+id))throw new KTeamError('attachment_id_conflict',409);
   await verifyMessageReferences(this.upstream,roomId,input.text);
   const uploads=uploadIds.map(upload=>this.entry(upload,roomId));for(const upload of uploads)if(upload.sendId&&upload.sendId!==id||['cancelled','attached','writing'].includes(upload.status))throw new KTeamError('attachment_not_ready',409);if(new Set(uploads.map(upload=>upload.file.fileId)).size!==uploads.length)throw new KTeamError('attachment_duplicate',409);let body:string;try{body=encodeAttachmentMessage(input.text,uploads.map(upload=>upload.file));}catch{throw new KTeamError('attachment_message_invalid');}const envelope=validateL0({aimp:'1.0',id,room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions,ts:new Date().toISOString(),act:'chat',source_level:'principal',classification:'internal',...(input.replyToMessageId?{reply_to:input.replyToMessageId}:{}),body}),envelopeHash=intentHash(envelope);
   if(!op)op=this.store.transaction(()=>{for(const upload of uploads)this.save(upload,{sendId:id});this.store.prepareSubmission(id,roomId,envelopeHash,envelope);return this.store.saveOperation({id:operationId,roomId,messageId:id,intent,bodyHash:sha(body),envelopeHash,mentions,uploadIds,status:'registering_files',createdAt:Date.now()},0);});
   for(const upload of uploadIds)await this.register(this.entry(upload,roomId));for(const upload of uploads){const actual=await this.conversations.file(roomId,upload.file.fileId);if(!equalFile(actual.file,upload.file))throw new KTeamError('attachment_changed',409);}await this.conversations.owner(roomId);op=this.save(this.store.operation(operationId),{status:'message_sending'});
   const result=await collaboration.send(envelope,actual=>this.store.prepareSubmission(id,roomId,intentHash(actual),actual),()=>this.conversations.owner(roomId));op=this.save(this.store.operation(operationId),{originId:String(result.messageId)});const confirmed=await this.confirm(op);if(!confirmed)throw new KTeamError('attachment_delivery_unknown',503);return {...confirmed,reused:false};
  }finally{sending.delete(key);}
 }
 async view(roomId:string){await this.conversations.scope(roomId);await this.reconcile(roomId);for(const upload of this.store.composerUploads(roomId).filter(op=>op.status==='writing')){try{this.bytes(upload);this.save(upload,{status:'staged'});}catch{this.save(upload,{status:'needs_reupload'});}}for(const op of this.store.composerSends(roomId)){if(op.status==='message_sending'||op.status==='registering_files'&&this.store.submission(op.messageId)?.state==='sent'){try{await this.confirm(op);}catch{/* Only confirmed facts advance receipts. */}}}const current=await this.conversations.scope(roomId);return {ok:true,canAttach:(current.members as any[]).some(m=>m.status==='active'&&m.role==='owner'&&m.subject?.kind==='user'&&m.subject.userId==='user.local'),uploads:this.store.composerUploads(roomId).map(op=>this.project(op)),sends:this.store.composerSends(roomId).map(op=>({id:op.messageId,status:op.status,messageId:op.originId,active:sending.has(this.root+':'+op.messageId),replyToMessageId:this.store.submissionEnvelope(op.messageId)?.reply_to,mentions:op.mentions??this.store.submissionEnvelope(op.messageId)?.mentions??[],uploadIds:op.uploadIds,createdAt:op.createdAt,text:parseAttachmentMessage(this.store.submissionEnvelope(op.messageId)?.body)?.text}))};}
 async cancelSend(value:unknown){
  const input=record(value);fields(input,['roomId','id']);const roomId=text(input.roomId,'room_id'),id=text(input.id,'message_id',64),key=this.root+':'+id;await this.conversations.scope(roomId);if(sending.has(key))throw new KTeamError('attachment_send_busy',409);sending.add(key);
  try{let op=this.store.operation('composer-send:'+id);if(!op||op.roomId!==roomId)throw new KTeamError('attachment_not_found',404);if(op.status==='cancelled')return {ok:true,reused:true};await this.reconcile(roomId);if(await this.confirm(op))throw new KTeamError('attachment_already_sent',409);op=this.store.operation(op.id);if(op.status!=='registering_files')throw new KTeamError('attachment_delivery_unknown',409);await this.conversations.scope(roomId);this.store.transaction(()=>{this.store.cancelComposerSubmission(id);for(const uploadId of op.uploadIds){const upload=this.entry(uploadId,roomId);if(upload.sendId!==id)throw new KTeamError('attachment_id_conflict',409);this.save(upload,{status:'cancelled'});}this.save(op,{status:'cancelled'});});let cleanupPending=false;for(const uploadId of op.uploadIds){try{this.cleanup(uploadId);}catch{cleanupPending=true;}}return {ok:true,cancelled:true,registeredFilesRemain:true,cleanupPending};
  }finally{sending.delete(key);}
 }
 async content(value:unknown){const input=record(value);fields(input,['roomId','id']);const roomId=text(input.roomId,'room_id'),id=uploadId(input.id);await this.conversations.scope(roomId);const op=this.entry(id,roomId);if(op.status!=='staged')throw new KTeamError('attachment_not_found',404);const bytes=this.bytes(op);return {ok:true,id:op.uploadId,name:op.file.name,extension:op.file.extension,bytes:bytes.length,data:bytes.toString('base64')};}
 async preview(value:unknown,allowDownload=false){
  const actual=await this.publishedFile(value);
  const mediaType=attachmentImageType(actual.file.extension);
  if(mediaType)return {ok:true,file:actual.file,preview:null,image:{mediaType,base64:actual.body.toString('base64')}};
  if(allowDownload&&actual.body.length<=1024*1024&&mobileDownloadExtensions.includes('.'+actual.file.extension))
   return {ok:true,file:actual.file,preview:null,download:actual.body.toString('base64')};
  return this.conversations.previewFile(actual);
 }
 async publishedFile(value:unknown){
  const input=record(value);fields(input,['roomId','messageId','fileId']);
  const roomId=text(input.roomId,'room_id'),messageId=text(input.messageId,'message_id'),fileId=text(input.fileId,'file_id');
  await this.conversations.scope(roomId);
  const message=(await this.upstream.conversationMessage(roomId,messageId)).message as any;
  const ref=message.sourceRef;
  const agent=artifactReplyAttachment(message);
  const human=message.sender?.kind==='user'&&ref?.kind==='aimp_l0'&&ref.envelope?.body===message.text?parseAttachmentMessage(message.text):undefined;
  const file=(agent??human)?.attachments.find(file=>file.fileId===fileId);
  if(!file||message.roomId!==roomId)throw new KTeamError('attachment_not_found',404);
  if(agent){
   const original=(await this.upstream.conversationMessage(roomId,ref.artifactReplyMessageId)).message as any;
   if(original.roomId!==roomId||original.threadId!==message.threadId||original.sender?.kind!=='agent'||original.sender.logicalAgentId!==message.sender.logicalAgentId
    ||original.sourceRef?.kind!=='aimp_reply'||original.sourceRef.taskRef!==ref.taskRef||original.sourceRef.artifactFileId)throw new KTeamError('attachment_message_changed',409);
  }else if(ref.envelope.from!==LOCAL_HUMAN||ref.envelope.room_id!==roomId||intentHash(ref.envelope)!==ref.intentHash)throw new KTeamError('attachment_message_changed',409);
  const actual=await this.conversations.file(roomId,fileId);
  if(!equalFile(actual.file,file))throw new KTeamError('attachment_changed',409);
  return actual;
 }
}
