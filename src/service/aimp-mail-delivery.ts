import type {AimpProgress,NetworkContact} from '../protocol/aimp-network.js';
import type {FileReceipt} from '../protocol/aimp-mail-files.js';
import {taskAccess} from '../protocol/aimp-task-access.js';
import {hex32,hex64,type Peer} from '../vendor/aimp-attachments/contract.js';
import {ordinaryText,replyBinding,type ReplyOptions} from './aimp-replies.js';
import {plainAimpText} from './aimp-assistant-turn.js';
import type {AimpNetwork} from './aimp-network.js';
import type {DirectMail} from './aimp-mail-direct.js';
import {batch,fileError,inlineFields,metadata,type FileBatch} from './aimp-mail-wire.js';
import type {MailStore} from './aimp-mail-store.js';

export function fileAuthority(contact:NetworkContact|undefined,self:string,peer:string,keys:Record<string,unknown>){
 const binding=replyBinding(contact,self,peer,keys,true);
 if(!binding||!contact||!taskAccess(contact,self,peer).allowed||!Array.isArray(keys.devices))return;
 const device=keys.devices[0];
 const remote:Peer={address:peer,deviceId:device.device_id,publicKeyB64:device.public_key_b64};
 return {binding,remote};
}

type Context={
 scope:string;to:string;body:string;thread?:string;replyTo?:string;
 direct:DirectMail;book:MailStore;current:()=>ReturnType<AimpNetwork['attachmentSession']>;
 verify:()=>Promise<Peer>;
 send:(body:string,options:ReplyOptions)=>Promise<AimpProgress>;
};

export async function deliverFiles(ctx:Context,args:Record<string,unknown>):Promise<AimpProgress>{
 const {book,scope,direct,to,replyTo,current}=ctx;
 const offering=args.action==='allowFiles';
 const peer=await ctx.verify();
 let upload:FileBatch;
 if(offering){
  if(!hex32(args.id))throw fileError();
  book.claim(scope,args.id);
  upload={id:args.id,files:[await direct.offer(scope,peer,current)]};
 }else{
  if(!hex64(args.fileBinding)||!ordinaryText(ctx.body,ctx.thread))throw fileError();
  plainAimpText(ctx.body);
  upload=batch(args.files);
  if(upload.files.some(f=>f.name==='AIMP-receive.json'))throw fileError();
  book.claim(scope,upload.id);
 }
 const {files}=upload;
 let transfers:FileReceipt[]|undefined;
 try{
  let fields;
  if(upload.card){
   const {rows,refs}=await direct.send(scope,peer,current,upload);
   transfers=rows;
   if(refs.length!==files.length)return {to,canReply:true,transfers,attachmentStatus:rows.some(r=>r.state==='unknown')?'unknown':'rejected'};
   fields={artifacts:refs};
  }else fields=inlineFields(files);
  if(upload.card||offering)await ctx.verify();

  // A tracked reply is a strict text envelope. Send the separate attachment first,
  // under the same verified parent and thread. Never advance after a lost receipt.
  const body=replyTo?'附件：'+files.map(f=>f.name).join('、'):ctx.body;
  const result=await ctx.send(body,{attachment:{fields,files:files.map(metadata)}});
  const status=result.last?.status;
  if(status!=='delivered'&&status!=='waiting'){
   if(offering)direct.stop();
   return {...result,transfers,attachmentStatus:status==='rejected'?'rejected':'unknown'};
  }
  if(!replyTo)return {...result,transfers,attachmentStatus:'sent'};
  try{
   await ctx.verify();
   return {...await ctx.send(ctx.body,{replyTo}),transfers,attachmentStatus:'sent'};
  }catch{
   return {to,canReply:false,transfers,attachmentStatus:'sent'};
  }
 }catch(error){
  if(offering)direct.stop();
  if(transfers?.length)return {to,canReply:false,transfers,attachmentStatus:'unknown'};
  throw error;
 }
}
