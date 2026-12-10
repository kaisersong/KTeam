import {createHash, randomUUID} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import type {MailSafeStorage} from '../mail/mail-account-store.js';

const id = z.number().int().positive().safe();
const token = z.string().trim().max(256).regex(/^\d+:[A-Za-z0-9_-]+$/);
const revision = z.string().uuid();
const body = z.string().min(1).max(8192).refine(text => text.trim() && [...text].length <= 4096 && !text.includes('\0'));
const command = z.discriminatedUnion('action', [
 z.object({action:z.literal('status'),chatId:id.optional()}).strict(),
 z.object({action:z.literal('connect'),token}).strict(),
 z.object({action:z.literal('cancel')}).strict(),
 z.object({action:z.literal('disconnect'),revision}).strict(),
 z.object({action:z.literal('reply'),revision,chatId:id,messageId:id,text:body,requestId:revision}).strict(),
]);
const message = z.object({chatId:id, title:z.string(), messageId:id, text:z.string(), date:z.number(), outgoing:z.boolean(), threadId:id.optional()});
const connectionSchema = z.object({id, username:z.string(), token, revision});
const stateSchema = z.object({
 version:z.literal(1),
 inboxes:z.record(z.string(),z.object({
  offset:id.optional(), offsetAt:z.number().optional(), messages:z.array(message),
  receipts:z.record(z.string(),z.object({hash:z.string(), status:z.enum(['pending','accepted','rejected']), messageId:id.optional()})),
 })),
});
type Connection = z.infer<typeof connectionSchema>;
type State = z.infer<typeof stateSchema> & {connection?:Connection};
type Inbox = State['inboxes'][string];
type Message = z.infer<typeof message>;
type Method = 'getMe'|'getUpdates'|'sendMessage';
const updates = z.array(z.object({update_id:id,message:z.unknown().optional()}));
const incoming = z.object({
 message_id:id, date:z.number(), text:z.string().min(1), message_thread_id:id.optional(),
 chat:z.object({id,type:z.literal('private'),first_name:z.string().optional(),last_name:z.string().optional(),username:z.string().optional()}),
});

export interface TelegramStatus {
 phase:'disconnected'|'connecting'|'connected'|'reconnecting';
 error?:string;
 bot?:{username:string;revision:string};
 conversations:{chatId:number;title:string}[];
 messages:Message[];
}
export interface TelegramConfirmation {bot:string;chatId:number;title:string;text:string;threadId?:number}

function failure(code:string):never {throw Object.assign(new Error(code),{code});}
export class TelegramApiError extends Error {
 constructor(readonly status:number, readonly retryAfter?:number){super('telegram_api_error');}
}
export async function telegramRequest(method:Method, token:string, payload:object, signal:AbortSignal):Promise<unknown> {
 const response = await fetch('https://api.telegram.org/bot'+token+'/'+method,{
  method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
  redirect:'error', signal:AbortSignal.any([signal,AbortSignal.timeout(method==='getUpdates'?40_000:12_000)]),
 });
 if ([401,404].includes(response.status)) throw new TelegramApiError(response.status);
 const result = z.object({ok:z.boolean(),result:z.unknown(),error_code:z.number().optional(),
  parameters:z.object({retry_after:z.number().positive().optional()}).optional()}).parse(await response.json());
 if (!response.ok || !result.ok) throw new TelegramApiError(result.error_code??response.status,result.parameters?.retry_after);
 return result.result;
}

export class TelegramStore {
 private readonly directory:string;
 private readonly file:string;
 private readonly credential:string;
 constructor(root:string,private readonly crypto:MailSafeStorage) {
  this.directory=join(existsSync(root)?realpathSync(root):root,'telegram');
  this.file=join(this.directory,'inbox.enc');
  this.credential=join(this.directory,'credential.enc');
 }
 private checkPaths() {
  for (const path of [this.directory,this.file,this.credential]) {
   const stat=lstatSync(path,{throwIfNoEntry:false});
   if (stat && !(path===this.directory?stat.isDirectory():stat.isFile())) failure('telegram_store_error');
  }
 }
 private checkEncryption() {
  if (!this.crypto.isEncryptionAvailable() || this.crypto.getSelectedStorageBackend?.()==='basic_text') failure('telegram_secure_storage');
 }
 load():State {
  this.checkPaths();
  if(!existsSync(this.file)&&!existsSync(this.credential))return {version:1,inboxes:{}};
  this.checkEncryption();
  const read=(file:string):unknown=>JSON.parse(this.crypto.decryptString(readFileSync(file)));
  const state=existsSync(this.file)?stateSchema.parse(read(this.file)):{version:1 as const,inboxes:{}};
  const connection=existsSync(this.credential)?connectionSchema.parse(read(this.credential)):undefined;
  return {...state,connection};
 }
 save({connection,...state}:State) {this.write(this.file,state);}
 authorize(connection:Connection) {this.write(this.credential,connection);}
 revoke() {
  this.checkPaths();
  rmSync(this.credential,{force:true});
 }
 private write(file:string,value:object) {
  this.checkPaths();
  this.checkEncryption();
  mkdirSync(this.directory,{recursive:true,mode:0o700});
  const stage=join(this.directory,randomUUID());
  try {
   writeFileSync(stage,this.crypto.encryptString(JSON.stringify(value)),{flag:'wx',mode:0o600,flush:true});
   renameSync(stage,file);
  } finally {rmSync(stage,{force:true});}
 }
}

export class TelegramConnector {
 private state?:State;
 private operation?:AbortController;
 private polling?:AbortController;
 private submitting=new Set<number>();
 private stopped=false;
 private error?:string;
 constructor(private readonly store:TelegramStore, private readonly confirm:(input:TelegramConfirmation)=>Promise<boolean>,
  private readonly request=telegramRequest, private readonly pause=delay) {}

 private load() {
  try {return this.state??=this.store.load();} catch {return failure('telegram_store_error');}
 }
 private save(state:State) {
  try {this.store.save(state);} catch {return failure('telegram_store_error');}
  this.state=state;
 }
 start() {
  if(this.stopped)return;
  try {const connection=this.load().connection;if(connection)this.startPolling(connection);} catch {this.error='telegram_store_error';}
 }
 stop() {
  this.stopped=true;
  this.operation?.abort();
  this.polling?.abort();
 }
 private status(chatId?:number):TelegramStatus {
  const state=this.load(), connection=state.connection;
  const messages=connection?state.inboxes[connection.id]?.messages??[]:[];
  const conversations=new Map<number,{chatId:number;title:string}>();
  for (const message of messages) if(!message.outgoing) conversations.set(message.chatId,{chatId:message.chatId,title:message.title});
  return {
   phase:this.operation?'connecting':connection?(this.error?'reconnecting':'connected'):'disconnected',
   error:this.error, bot:connection&&{username:connection.username,revision:connection.revision},
   conversations:[...conversations.values()].reverse(), messages:chatId===undefined?[]:messages.filter(message=>message.chatId===chatId),
  };
 }
 async control(raw:unknown,source:string):Promise<TelegramStatus|{ok:true;outcome:'cancelled'|'accepted';messageId?:number}> {
  if(source!=='user'||this.stopped)failure('telegram_denied');
  const parsed=command.safeParse(raw);
  if(!parsed.success)failure('telegram_invalid_input');
  const input=parsed.data;
  switch(input.action) {
   case 'status':return this.status(input.chatId);
   case 'cancel':
    this.operation?.abort();
    this.operation=undefined;
    return this.status();
   case 'disconnect':
    this.disconnect(input.revision);
    return this.status();
   case 'connect':
    await this.connect(input.token);
    return this.status();
   case 'reply':return this.reply(input);
  }
 }
 private disconnect(expected:string,error?:string) {
  const state=this.load();
  if(state.connection?.revision!==expected)failure('telegram_changed');
  this.polling?.abort();
  this.polling=undefined;
  // Block sends immediately and keep the disconnect control available if removal fails.
  try {this.store.revoke();} catch {this.error='telegram_store_error';failure(this.error);}
  this.state={...state,connection:undefined};
  this.error=error;
 }
 private offset(inbox:Inbox) {
  // Telegram can choose a new update ID after a week of inactivity.
  return inbox.offsetAt && Date.now()-inbox.offsetAt<24*60*60*1000?inbox.offset:undefined;
 }
 private async readUpdates(connection:Connection,inbox:Inbox,signal:AbortSignal,timeout:number) {
  return updates.parse(await this.request('getUpdates',connection.token,{offset:this.offset(inbox),timeout,allowed_updates:['message']},signal));
 }
 private append(inbox:Inbox,batch:z.infer<typeof updates>):Inbox {
  if(!batch.length)return inbox;
  const messages=[...inbox.messages];
  const seen=new Set(messages.filter(row=>!row.outgoing).map(row=>row.chatId+':'+row.messageId));
  let offset=this.offset(inbox)??0;
  for(const update of batch) {
   offset=Math.max(offset,update.update_id+1);
   const parsed=incoming.safeParse(update.message);
   if(!parsed.success)continue;
   const {chat,message_id,text,date,message_thread_id}=parsed.data;
   const key=chat.id+':'+message_id;
   if(seen.has(key))continue;
   seen.add(key);
   const title=[chat.first_name,chat.last_name].filter(Boolean).join(' ')||(chat.username?'@'+chat.username:String(chat.id));
   messages.push({chatId:chat.id,title,messageId:message_id,text,date,outgoing:false,threadId:message_thread_id});
  }
  return {...inbox,messages,offset,offsetAt:Date.now()};
 }
 private async connect(secret:string) {
  if(this.operation||this.load().connection)failure('telegram_busy');
  const operation=this.operation=new AbortController();
  this.error=undefined;
  try {
   const bot=z.object({id,is_bot:z.literal(true),username:z.string().min(1)}).parse(await this.request('getMe',secret,{},operation.signal));
   operation.signal.throwIfAborted();
   const connection={id:bot.id,username:bot.username,token:secret,revision:randomUUID()};
   const state=this.load(), inbox=state.inboxes[bot.id]??{messages:[],receipts:{}};
   const batch=await this.readUpdates(connection,inbox,operation.signal,0);
   operation.signal.throwIfAborted();
   this.save({...state,inboxes:{...state.inboxes,[bot.id]:this.append(inbox,batch)}});
   try {this.store.authorize(connection);} catch {failure('telegram_store_error');}
   this.state={...this.load(),connection};
   this.startPolling(connection);
  } catch(error) {
   if(operation.signal.aborted)return;
   this.error=this.connectionError(error);
   failure(this.error);
  } finally {if(this.operation===operation)this.operation=undefined;}
 }
 private connectionError(error:unknown) {
  if(error instanceof TelegramApiError) {
   if([401,404].includes(error.status))return 'telegram_invalid_token';
   if(error.status===409)return 'telegram_poll_conflict';
  }
  if((error as {code?:string})?.code==='telegram_store_error')return 'telegram_store_error';
  return 'telegram_network';
 }
 private startPolling(connection:Connection) {
  this.polling?.abort();
  const controller=this.polling=new AbortController();
  void this.poll(connection,controller.signal);
 }
 private async poll(connection:Connection,signal:AbortSignal) {
  while(!signal.aborted) {
   try {
    const batch=await this.readUpdates(connection,this.load().inboxes[connection.id]!,signal,25);
    if(signal.aborted)return;
    const state=this.load();
    if(batch.length)this.save({...state,inboxes:{...state.inboxes,[connection.id]:this.append(state.inboxes[connection.id]!,batch)}});
    this.error=undefined;
   } catch(error) {
    if(signal.aborted)return;
    this.error=this.connectionError(error);
    if(this.error==='telegram_invalid_token') {
     try {this.disconnect(connection.revision,'telegram_revoked');} catch {this.error='telegram_store_error';}
     return;
    }
    const seconds=error instanceof TelegramApiError?error.retryAfter:undefined;
    try {await this.pause(Math.min(300,seconds??5)*1000,undefined,{signal});} catch {return;}
   }
  }
 }
 private current(expected:string) {
  const connection=this.load().connection, signal=this.polling?.signal;
  if(this.stopped||connection?.revision!==expected||!signal||signal.aborted)failure('telegram_changed');
  return {connection,signal};
 }
 private async reply(input:Extract<z.infer<typeof command>,{action:'reply'}>) {
  const {connection,signal}=this.current(input.revision);
  const getInbox=()=>this.load().inboxes[connection.id]!;
  const chat=getInbox().messages.find(row=>!row.outgoing&&row.chatId===input.chatId&&row.messageId===input.messageId);
  if(!chat)failure('telegram_unknown_chat');
  const hash=createHash('sha256').update(JSON.stringify([input.chatId,chat.threadId,input.text])).digest('hex');
  const previous=getInbox().receipts[input.requestId];
  if(previous) {
   if(previous.hash!==hash)failure('telegram_changed');
   if(previous.status==='accepted')return {ok:true as const,outcome:'accepted' as const,messageId:previous.messageId};
   failure(previous.status==='rejected'?'telegram_send_rejected':'telegram_send_unknown');
  }
  if(Object.values(getInbox().receipts).some(receipt=>receipt.hash===hash&&receipt.status==='pending'))failure('telegram_send_unknown');
  if(this.submitting.has(input.chatId))failure('telegram_busy');
  this.submitting.add(input.chatId);
  try {
   if(!await this.confirm({bot:connection.username,chatId:input.chatId,title:chat.title,text:input.text,threadId:chat.threadId}))
    return {ok:true as const,outcome:'cancelled' as const};
   this.current(input.revision);
   const inbox=getInbox();
   const saveInbox=(value:Inbox)=>{const state=this.load();this.save({...state,inboxes:{...state.inboxes,[connection.id]:value}});};
   saveInbox({...inbox,receipts:{...inbox.receipts,[input.requestId]:{hash,status:'pending'}}});
   try {
    const result=z.object({message_id:id,date:z.number(),chat:z.object({id})}).parse(await this.request('sendMessage',connection.token,
     {chat_id:chat.chatId,message_thread_id:chat.threadId,text:input.text},signal));
    if(result.chat.id!==chat.chatId)failure('telegram_send_unknown');
    const latest=getInbox();
    saveInbox({...latest,messages:[...latest.messages,{...chat,messageId:result.message_id,text:input.text,date:result.date,outgoing:true}],
     receipts:{...latest.receipts,[input.requestId]:{hash,status:'accepted',messageId:result.message_id}}});
    return {ok:true as const,outcome:'accepted' as const,messageId:result.message_id};
   } catch(error) {
    if(error instanceof TelegramApiError && [400,401,403,404,429].includes(error.status)) {
     const latest=getInbox();
     saveInbox({...latest,receipts:{...latest.receipts,[input.requestId]:{hash,status:'rejected'}}});
     if([401,404].includes(error.status)&&this.load().connection?.revision===connection.revision)this.disconnect(connection.revision,'telegram_revoked');
     failure('telegram_send_rejected');
    }
    failure('telegram_send_unknown');
   }
  } finally {this.submitting.delete(input.chatId);}
 }
}
