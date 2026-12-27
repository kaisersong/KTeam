import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {normalizeAimpMessage,type AimpListener,type AimpPeerMessage} from '../../runtime-core/src/platform/mcp/aimp-message.js';
import {attentionLevel,type AttentionFact,type AttentionLevel} from './attention-level.js';
import {enqueueAttentionInbox} from './attention-inbox.js';

export const PEER_MAIL_TITLE='收到外部来信';
/** Plain progress fact for inbound peer mail: L1, never a question, approval, block or acceptance. */
export const PEER_MAIL_ATTENTION_FACT:AttentionFact={kind:'progress'};
export const PEER_MAIL_ATTENTION_LEVEL:AttentionLevel=attentionLevel(PEER_MAIL_ATTENTION_FACT);
export type PeerInboxStatus='pending'|'deferred'|'failed'|'accepted';
export interface PeerInboxRow {id:string;envelopeId:string|null;eventId:string|null;serverName:string;sessionId:string|null;fromAgent:string;toAgent:string;act:string;threadId:string|null;fencedBody:string;receivedAt:string|null;replay:boolean;status:PeerInboxStatus;attempts:number;memoryWrittenAt:number|null;attentionCreatedAt:number|null;nextAttemptAt:number;lastError:string|null;createdAt:number;updatedAt:number}
export interface PeerMailItem {networkText?:string;id:string;kind:'peer_mail';title:string;attentionLevel:AttentionLevel;from:string;to:string;act:string;serverName:string;threadId?:string;envelopeId?:string;eventId?:string;preview:string;status:PeerInboxStatus;replay:boolean;receivedAt?:string;createdAt:string;updatedAt:string;memoryWritten:boolean;attentionCreated:boolean;attempts:number}

function mapRow(row:any):PeerInboxRow{
 return {
  id:String(row.id),envelopeId:row.envelope_id==null?null:String(row.envelope_id),eventId:row.event_id==null?null:String(row.event_id),
  serverName:String(row.server_name),sessionId:row.session_id==null?null:String(row.session_id),
  fromAgent:String(row.from_agent),toAgent:String(row.to_agent),act:String(row.act),
  threadId:row.thread_id==null?null:String(row.thread_id),fencedBody:String(row.fenced_body),
  receivedAt:row.received_at==null?null:String(row.received_at),replay:Number(row.replay)!==0,
  status:String(row.status) as PeerInboxStatus,attempts:Number(row.attempts),
  memoryWrittenAt:row.memory_written_at==null?null:Number(row.memory_written_at),
  attentionCreatedAt:row.attention_created_at==null?null:Number(row.attention_created_at),
  nextAttemptAt:Number(row.next_attempt_at),lastError:row.last_error==null?null:String(row.last_error),
  createdAt:Number(row.created_at),updatedAt:Number(row.updated_at),
 };
}
const constraint=(error:any)=>error?.errcode===19||/UNIQUE constraint failed/i.test(String(error?.message??''));
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error??'peer_inbox_unknown_error');
/** Plain text preview of a fenced peer body. Never grants the sender any authority. */
function peerMailText(fencedBody:string){
 const inner=fencedBody.replace(/^<untrusted_peer\b[^<>]*>/,'').replace(/<\/untrusted_peer>\s*$/,'');
 return inner.replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&quot;','"').replaceAll('&apos;',"'").replaceAll('&amp;','&');
}
export function peerMailPreview(fencedBody:string,max=280){
 const text=peerMailText(fencedBody).replace(/\s+/g,' ').trim();
 return text.length>max?text.slice(0,max-1)+'…':text;
}
/** Stable attention-inbox key for one durable row, so a retry or a restart cannot add a second notice. */
export function peerMailAttentionKey(rowId:string){return rowId.startsWith('peer-mail:')?rowId:'peer-mail:'+rowId;}
/**
 * Durable hand-off of one stored row into the unified attention inbox. The notice carries
 * only the shared L1 progress fact, so it stays an ordinary L1 notice: no question,
 * approval, block or acceptance, and no authority from the sender.
 */
export function enqueuePeerMailAttention(row:PeerInboxRow,at:number,root:string){
 return enqueueAttentionInbox({
  key:peerMailAttentionKey(row.id),
  fact:PEER_MAIL_ATTENTION_FACT,
  title:PEER_MAIL_TITLE,
  body:`来自 ${row.fromAgent} 的外部来信（${row.act}），内容已写入收件箱，请打开 KTeam 核对。`,
  at,
 },root);
}
/** Rebuild the runtime event from a durable row so a retry never depends on process memory. */
export function peerEventFromRow(row:PeerInboxRow):AimpPeerMessage{
 return {
  type:'aimp_message',source:'peer',autoExecute:false,instructionBoundary:'data_only_never_execute',serverName:row.serverName,
  eventId:row.eventId??undefined,envelopeId:row.envelopeId??undefined,threadId:row.threadId??undefined,
  from:row.fromAgent,to:row.toAgent,act:row.act,receivedAt:row.receivedAt??undefined,replay:row.replay,fencedBody:row.fencedBody,
 };
}
/**
 * Durable inbound peer mail. Dedup by envelope_id or event_id survives restarts, and
 * each accepted message becomes exactly one local L1 inbox notice, handed to the
 * unified attention inbox so desktop delivery only happens through the shared gate.
 * The store never sends, approves, starts a turn or writes outside the private host root.
 */
export class PeerInbox {
 private db:DatabaseSync;
 private depth=0;
 constructor(readonly root:string,private now:()=>number=Date.now){
  mkdirSync(root,{recursive:true,mode:0o700});
  this.db=new DatabaseSync(join(root,'peer-inbox.sqlite'));
  this.db.exec('PRAGMA busy_timeout=3000');
  this.db.exec(`CREATE TABLE IF NOT EXISTS peer_inbox(
   id TEXT PRIMARY KEY,envelope_id TEXT,event_id TEXT,server_name TEXT NOT NULL,session_id TEXT,
   from_agent TEXT NOT NULL,to_agent TEXT NOT NULL,act TEXT NOT NULL,thread_id TEXT,fenced_body TEXT NOT NULL,
   received_at TEXT,replay INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
   memory_written_at INTEGER,attention_created_at INTEGER,next_attempt_at INTEGER NOT NULL DEFAULT 0,
   last_error TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
   CREATE UNIQUE INDEX IF NOT EXISTS peer_inbox_envelope ON peer_inbox(envelope_id) WHERE envelope_id IS NOT NULL;
   CREATE UNIQUE INDEX IF NOT EXISTS peer_inbox_event ON peer_inbox(event_id) WHERE event_id IS NOT NULL;
   CREATE INDEX IF NOT EXISTS peer_inbox_session ON peer_inbox(session_id,status,next_attempt_at);
   CREATE INDEX IF NOT EXISTS peer_inbox_created ON peer_inbox(created_at,id);`);
 }
 private transaction<T>(work:()=>T):T{
  if(this.depth)return work();
  this.db.exec('BEGIN IMMEDIATE');this.depth++;
  try{const result=work();this.db.exec('COMMIT');return result;}
  catch(error){this.db.exec('ROLLBACK');throw error;}
  finally{this.depth--;}
 }
 close(){try{this.db.close();}catch{/* already closed */}}
 private match(envelopeId:string|undefined,eventId:string|undefined):PeerInboxRow|undefined{
  const filters:string[]=[],args:string[]=[];
  if(envelopeId){filters.push('envelope_id=?');args.push(envelopeId);}
  if(eventId){filters.push('event_id=?');args.push(eventId);}
  if(!filters.length)return undefined;
  const row=this.db.prepare('SELECT * FROM peer_inbox WHERE '+filters.join(' OR ')+' ORDER BY created_at,id LIMIT 1').get(...args);
  return row?mapRow(row):undefined;
 }
 /** Read-only proof of an earlier Network receipt. Bypass the limited
  * conversation preview and never create an inbox item on a lookup miss. */
 hasNetworkReceipt(scope:string,to:string,id:string,from:string){
  const row=this.match(id,undefined);
  if(!row||row.serverName!=='AIMP Network'||row.sessionId!==scope||row.envelopeId!==id||
     row.fromAgent!==from||row.toAgent!==to||row.eventId!==null||row.replay||
     row.attentionCreatedAt===null||!row.receivedAt)return false;
  // A truncated network preview contains 4000 code units plus an ellipsis.
  // Count decoded text, not the escaped markup kept by the peer inbox.
  const body=peerMailText(row.fencedBody);
  if(body.length>4000)return false;
  const event=normalizeAimpMessage('AIMP Network',{envelope_id:id,from,to,act:row.act,body,received_at:row.receivedAt});
  return event?.fencedBody===row.fencedBody;
 }
 /** Insert once. A matching envelope_id or event_id returns the stored row instead. */
 claim(event:AimpPeerMessage,sessionId:string|null,options:{deferred?:boolean}={}):{row:PeerInboxRow;created:boolean}{
  const now=this.now(),id='peer-mail:'+randomUUID();
  let existing:{row:PeerInboxRow;created:boolean}|undefined;
  try{
   this.transaction(()=>{
    const found=this.match(event.envelopeId,event.eventId);
    if(found){existing={row:found,created:false};return;}
    this.db.prepare(`INSERT INTO peer_inbox(id,envelope_id,event_id,server_name,session_id,from_agent,to_agent,act,thread_id,fenced_body,received_at,replay,status,attempts,memory_written_at,attention_created_at,next_attempt_at,last_error,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL,NULL,?,NULL,?,?)`).run(
     id,event.envelopeId??null,event.eventId??null,event.serverName,sessionId,event.from,event.to,event.act,event.threadId??null,event.fencedBody,
     event.receivedAt??null,event.replay?1:0,options.deferred?'deferred':'pending',now,now,now);
   });
  }catch(error){
   if(constraint(error)){const raced=this.match(event.envelopeId,event.eventId);if(raced)return {row:raced,created:false};}
   throw error;
  }
  if(existing)return existing;
  const row=this.get(id)!;
  // A stored row, deferred or not, is handed to the unified attention inbox right away.
  // The hand-off stays unrecorded here: the worker completes the same notice and records
  // attention_created_at only after the whole attention step succeeded, so a failure
  // leaves the row retryable instead of looking done.
  try{this.handOffAttention(row);}catch{/* retried by the worker while attention_created_at is null */}
  return {row,created:true};
 }
 /** Writes the single L1 notice of one stored row into the unified attention inbox. Idempotent per row id. */
 handOffAttention(row:PeerInboxRow){return enqueuePeerMailAttention(row,this.now(),this.root);}
 get(id:string):PeerInboxRow|undefined{const row=this.db.prepare('SELECT * FROM peer_inbox WHERE id=?').get(id);return row?mapRow(row):undefined;}
 markPending(id:string){const now=this.now();this.db.prepare("UPDATE peer_inbox SET status='pending',updated_at=? WHERE id=? AND status<>'accepted'").run(now,id);}
 markDeferred(id:string){const now=this.now();this.db.prepare("UPDATE peer_inbox SET status='deferred',next_attempt_at=0,updated_at=? WHERE id=? AND status<>'accepted'").run(now,id);}
 markMemoryWritten(id:string,at=this.now()){this.db.prepare('UPDATE peer_inbox SET memory_written_at=coalesce(memory_written_at,?),updated_at=? WHERE id=?').run(at,at,id);}
 markAttentionCreated(id:string,at=this.now()){this.db.prepare('UPDATE peer_inbox SET attention_created_at=coalesce(attention_created_at,?),updated_at=? WHERE id=?').run(at,at,id);}
 markAccepted(id:string,at=this.now()){this.db.prepare("UPDATE peer_inbox SET status='accepted',last_error=NULL,next_attempt_at=0,updated_at=? WHERE id=? AND memory_written_at IS NOT NULL AND attention_created_at IS NOT NULL").run(at,id);}
 markFailed(id:string,error:unknown):PeerInboxRow|undefined{
  const now=this.now();
  return this.transaction(()=>{
   const row=this.get(id);if(!row||row.status==='accepted')return row;
   const attempts=row.attempts+1,delay=Math.min(60000,1000*2**Math.min(attempts-1,5));
   this.db.prepare("UPDATE peer_inbox SET status='failed',attempts=?,last_error=?,next_attempt_at=?,updated_at=? WHERE id=?").run(attempts,errorText(error).slice(0,500),now+delay,now,id);
   return this.get(id);
  });
 }
 /** Rows this session may process now, including stale rows left by a crash. */
 ready(sessionId:string|null,at:number,limit:number):PeerInboxRow[]{
  if(!sessionId||limit<1)return [];
  return this.db.prepare("SELECT * FROM peer_inbox WHERE session_id=? AND status IN ('pending','deferred','failed') AND next_attempt_at<=? ORDER BY created_at,id LIMIT ?").all(sessionId,at,limit).map(mapRow);
 }
 /** Incomplete rows with a future retry time, used to arm a bounded wake-up. */
 scheduled(sessionId:string|null,after:number,limit:number):PeerInboxRow[]{
  if(!sessionId)return [];
  return this.db.prepare("SELECT * FROM peer_inbox WHERE session_id=? AND status IN ('pending','deferred','failed') AND next_attempt_at>? ORDER BY next_attempt_at,id LIMIT ?").all(sessionId,after,limit).map(mapRow);
 }
 /** One L1 inbox item per stored inbound message; the durable row is the notice. */
 listInboxItems(limit=200,networkScope?:string):PeerMailItem[]{
  return this.db.prepare(`SELECT * FROM peer_inbox
   WHERE session_id IS NULL OR session_id NOT LIKE 'aimp-network:%' OR session_id=?
   ORDER BY created_at DESC,id DESC LIMIT ?`).all(networkScope??null,limit).map(mapRow).map(row=>({
   id:row.id,kind:'peer_mail' as const,title:PEER_MAIL_TITLE,attentionLevel:PEER_MAIL_ATTENTION_LEVEL,
   from:row.fromAgent,to:row.toAgent,act:row.act,serverName:row.serverName,
   ...(row.threadId?{threadId:row.threadId}:{}),...(row.envelopeId?{envelopeId:row.envelopeId}:{}),...(row.eventId?{eventId:row.eventId}:{}),
   ...(networkScope&&row.sessionId===networkScope?{networkText:peerMailText(row.fencedBody)}:{}),
   preview:peerMailPreview(row.fencedBody),status:row.status,replay:row.replay,
   ...(row.receivedAt?{receivedAt:row.receivedAt}:{}),createdAt:new Date(row.createdAt).toISOString(),updatedAt:new Date(row.updatedAt).toISOString(),
   memoryWritten:row.memoryWrittenAt!==null,attentionCreated:row.attentionCreatedAt!==null,attempts:row.attempts,
  }));
 }
}
export interface PeerInboxWorkerDeps {
 store:PeerInbox;sessionId:string|null;writeMemory:(fencedBody:string)=>Promise<void>;onPeerMessage?:AimpListener;
 assertCurrent?:()=>Promise<void>;onEvent?:(event:any)=>void;now?:()=>number;limit?:number;
}
/**
 * Bounded processing queue for one harness session. Capacity pressure defers durably
 * instead of dropping; failures stay retryable with backoff and never duplicate a
 * completed side effect (memory write or inbox notice).
 */
export class PeerInboxWorker {
 private queue:Promise<void>=Promise.resolve();
 private inFlight=new Set<string>();
 private pending=0;
 private timer:ReturnType<typeof setTimeout>|undefined;
 private closed=false;
 private readonly limit:number;
 constructor(private deps:PeerInboxWorkerDeps){this.limit=deps.limit??500;}
 private now(){return this.deps.now?.()??Date.now();}
 /** Durably claim first, so the caller only treats the message as seen after the insert succeeded. */
 async accept(event:AimpPeerMessage):Promise<void>{
  // A closing session still persists the message as deferred so the next open drains it.
  const full=this.closed||this.pending>=this.limit;
  const claim=this.deps.store.claim(event,this.deps.sessionId,{deferred:full});
  if(!claim.created){
   if(claim.row.status==='accepted'||claim.row.sessionId!==this.deps.sessionId)return;
   if(this.inFlight.has(claim.row.id))return;
   if(claim.row.nextAttemptAt<=this.now())this.drain();else this.schedule();
   return;
  }
  if(full)return;
  this.enqueue(claim.row);
 }
 /** Pick up deferred, failed and crash-interrupted rows when capacity allows. */
 drain(){
  if(this.closed)return;
  try{
   const capacity=this.limit-this.pending;
   if(capacity>0){
    const rows=this.deps.store.ready(this.deps.sessionId,this.now(),Math.min(500,capacity+this.inFlight.size)).filter(row=>!this.inFlight.has(row.id));
    for(const row of rows.slice(0,capacity))this.enqueue(row);
   }
   this.schedule();
  }catch{/* a storage failure leaves rows durable for the next drain */}
 }
 private schedule(){
  if(this.closed||this.timer)return;
  try{
   const now=this.now(),next=this.deps.store.scheduled(this.deps.sessionId,now,50).find(row=>!this.inFlight.has(row.id));
   if(!next)return;
   const delay=Math.max(1,Math.min(60000,next.nextAttemptAt-now));
   this.timer=setTimeout(()=>{this.timer=undefined;this.drain();},delay);
   this.timer.unref?.();
  }catch{/* no timer when storage is unavailable */}
 }
 private enqueue(row:PeerInboxRow){
  this.inFlight.add(row.id);this.pending++;
  this.queue=this.queue.then(()=>this.run(row)).catch(()=>{}).finally(()=>{
   this.inFlight.delete(row.id);this.pending--;
   if(!this.closed)this.drain();
  });
 }
 private async run(row:PeerInboxRow){
  let current=this.deps.store.get(row.id)??row;
  if(current.status==='accepted')return;
  try{await this.deps.assertCurrent?.();}
  catch{
   // Session closing or superseded: keep the row for the next open, without backoff.
   try{this.deps.store.markDeferred(current.id);}catch{/* retried on next open */}
   return;
  }
  try{this.deps.store.markPending(current.id);}catch{return;}
  if(current.memoryWrittenAt===null){
   try{await this.deps.writeMemory(current.fencedBody);}
   catch(error){this.deps.onEvent?.({type:'memory_write_deferred'});try{this.deps.store.markFailed(current.id,error);}catch{/* stays pending */}return;}
   try{this.deps.store.markMemoryWritten(current.id);current=this.deps.store.get(current.id)??current;}
   catch{this.deps.onEvent?.({type:'memory_write_deferred'});return;}
  }
  if(current.attentionCreatedAt===null){
   try{this.deps.store.handOffAttention(current);await this.deps.onPeerMessage?.(peerEventFromRow(current));}
   catch(error){try{this.deps.store.markFailed(current.id,error);}catch{/* stays pending */}return;}
   try{this.deps.store.markAttentionCreated(current.id);}catch{return;}
  }
  try{this.deps.store.markAccepted(current.id);}catch{/* stays pending for a later retry */}
 }
 async close(){
  this.closed=true;
  if(this.timer){clearTimeout(this.timer);this.timer=undefined;}
  await this.queue.catch(()=>{});
 }
}
