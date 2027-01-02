import {createHash} from 'node:crypto';
import {extname} from 'node:path';
import {KTeamError} from '../errors.js';
import {ATTACHMENT_EXTENSIONS,artifactReplyAttachment,type MessageAttachment} from '../protocol/message-attachments.js';
import {fileLinkTargets} from '../protocol/artifact-continuation.js';
import {generatedFileBytes} from '../runtime/generated-files.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {ConversationService} from './conversation.js';
import {findOwnerMessage} from './room-reads.js';
import type {TeamStore} from './team-store.js';

const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const renderers=new Set(['mcp__report-renderer__render_report','mcp__slide-renderer__render_slide']);
function referencesFile(reply:string,path:string){
 const uri=path.startsWith('/')?'file://'+path:'file:///'+path;
 return [path,uri].some(candidate=>{
  const encoded=encodeURI(candidate);
  return [candidate,encoded,encoded.replace(/%[0-9A-F]{2}/g,part=>part.toLowerCase())].some(value=>{
   const escaped=value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
   return new RegExp('(?:^|[\\s(<`])'+escaped+'(?=$|[\\s>)`])','u').test(reply);
  });
 });
}

// The broker measures UTF-16 units after group prefixes are added. Only the
// actual outbound body may become a text attachment, never a model-supplied path.
export function roomReply(text:string){
 if(text.length<=32768)return {text};
 const data=Buffer.from(text);
 if(data.length>4*1024*1024)throw new KTeamError('library_file_too_large',413);
 const name='完整答复-'+hash(data).slice(0,12)+'.md';
 return {text:'本次答复超过单条消息上限，全文见附件「'+name+'」。',document:{name,data}};
}

// A recovery can finish a file written before interruption. Follow only
// authenticated recovery edges, never a room-wide filename search.
export function deliveryFiles(store:TeamStore,roomId:string,jobId:string,botId:string,reply:string){
 const paths=new Set<string>(),ids:string[]=[];
 let job=store.job(jobId);
 const visited=new Set<string>();
 while(job&&job.roomId===roomId&&!visited.has(job.id)){
  visited.add(job.id);
  for(const record of store.generatedFilesForJob(roomId,job.id)){
   if(record.botId!==botId)continue;
   const receipts=store.generatedFilesForTool(roomId,String(record.id));
   const receipt=receipts[0],file=receipt?.facts.file;
   if(receipts.length!==1||receipt.facts.jobId!==job.id||receipt.botId!==botId||typeof file?.path!=='string')continue;
   const path=file.path.replaceAll('\\','/');
   if(paths.has(path))continue;
   paths.add(path);
   if(file.bytes>4*1024*1024||!ATTACHMENT_EXTENSIONS.has(extname(file.path).slice(1).toLowerCase()))continue;
   if(job.id===jobId?referencesFile(reply,path)||renderers.has(receipt.facts.toolName)
      :fileLinkTargets(reply,file.name).has(path))ids.push(String(record.id));
  }
  if(job.trigger!=='recovery'||!job.recoveryOf||!job.recoveryBindings?.[botId]||!job.originId)break;
  const edge=store.operation('work-recovery:'+job.recoveryOf),source=store.job(job.recoveryOf);
  if(!source||edge?.sourceJobId!==source.id||edge.jobId!==job.id||source.originId!==job.originId||
     !['blocked','stopped'].includes(source.state)||source.stopResultUnknown||source.reason==='upstream_operation_unknown'||source.delivery==='room'||
     source.results?.some((r:any)=>r.botId===botId))break;
  job=source;
 }
 return ids;
}

/** Disk files require a verified receipt from this work, including a proven recovery chain. */
export async function publishGeneratedAttachments(input:{
 upstream:Upstreams;store:TeamStore;conversations:ConversationService;jobId:string;roomId:string;botId:string;
 replyMessageId:string;replyText:string;document?:{name:string;data:Buffer};admission:Record<string,unknown>;guard:()=>Promise<number|undefined>;
}){
 const {upstream,store,conversations,jobId,roomId,botId,replyMessageId,replyText,admission,guard}=input;
 const delivered:{ref:string;version:number;sha256:string;media_type:string}[]=[];
 const normalizedReply=(input.document?.data.toString('utf8')??replyText).replaceAll('\\','/');
 const candidates=deliveryFiles(store,roomId,jobId,botId,normalizedReply);
 const document=input.document;
 if(!candidates.length&&!document)return delivered;
 const capabilities=await upstream.aimp(roomId,'status').then(result=>result.capabilities as string[]|undefined).catch(()=>undefined);
 if(!capabilities?.includes('room-artifact-reply-v1')){
  if(document)throw new KTeamError('aimp_artifact_verification_failed',409);
  return delivered;
 }

 const sentFileIds=new Set<string>();
 for(const toolCallId of (document?[null,...candidates]:candidates).slice(0,8)){
  if(toolCallId!==null&&document&&!delivered.length)break;
  try{
   const importRevision=await guard();
   if(importRevision===undefined)break;
   await upstream.aimp(roomId,'execution-check',admission);
   const {name,data}=toolCallId===null?document!:generatedFileBytes(store,roomId,toolCallId);
   const imported=await conversations.importFile(roomId,{name,data:data.toString('base64')},importRevision);
   const file=imported.file as MessageAttachment;
   if(file?.name!==name||file?.sha256!==hash(data)||file.bytes!==data.length||sentFileIds.has(file.fileId))continue;
   const expectedRoomRevision=await guard();
   if(expectedRoomRevision===undefined)break;
   const matches=(message:any)=>message?.roomId===roomId&&message.sender?.logicalAgentId===botId
    &&message.sourceRef?.taskRef===admission.taskRef&&message.sourceRef.artifactReplyMessageId===replyMessageId
    &&artifactReplyAttachment(message)?.attachments[0]?.sha256===file.sha256
    &&message.sourceRef.artifactFileId===file.fileId;
   let message;
   try{
    message=(await upstream.aimp(roomId,'chat',{...admission,expectedRoomRevision,artifact:{fileId:file.fileId,replyMessageId}})).message;
   }catch(error){
    if(!(error instanceof KTeamError)||error.code!=='upstream_operation_unknown')throw error;
    message=await findOwnerMessage(upstream,roomId,matches);
   }
   if(matches(message)){
    sentFileIds.add(file.fileId);
    delivered.push({ref:`message://${roomId}/${message.messageId}`,version:1,sha256:hash(message.text),media_type:'text/plain'});
   }
  }catch(error){if(toolCallId===null)throw error;/* The original reply and file receipts stay available. Unknown sends are observed only. */}
 }
 if(document&&!delivered.length)throw new KTeamError('aimp_artifact_verification_failed',409);
 return delivered;
}
