import type {WorkInsights} from './insights/collector.js';
import type {AimpCollaboration} from './aimp-collaboration.js';
import {normalizeAimpMessage} from '../../runtime-core/src/platform/mcp/aimp-message.js';
import type {AimpNetwork} from './aimp-network.js';
import type {AimpAutoReply} from './aimp-auto-reply.js';
import type {PeerInbox} from './peer-inbox.js';

/** Incoming text is an untrusted notice. Only a local inbox decision clears it. */
export class AimpNotices{
 private timer?:NodeJS.Timeout;
 private running?:Promise<void>;
 private checking?:Promise<void>;
 private verifying?:Promise<void>;
 private replyTimer?:NodeJS.Timeout;
 private refreshing?:Promise<void>;
 private closed=false;
 constructor(private network:AimpNetwork,private inbox:PeerInbox,private changed:()=>void,private replies?:AimpAutoReply,private collaboration?:AimpCollaboration,
    private attachments?:{tick():Promise<void>;receiveLate?(scope:string,jobs:string[]):Promise<void>;close():Promise<void>},private insights?:WorkInsights){}
 start(){
  if(this.timer||this.closed)return;
  const tick=()=>void this.scan().catch(()=>{/* Offline or revoked: retry reads only on the next tick. */});
  // Outgoing receipts do not depend on new inbox mail or on opt-in
  // to automatic replies. Never block inbox polling on a slow recipient.
  const receipts=()=>{
   this.verifying??=this.network.refreshReplyAccess().then(updated=>{
    if(updated&&!this.closed)this.changed();
   }).catch(()=>{/* Retain the wait on network errors. */}).finally(()=>{this.verifying=undefined;});
   this.checking??=this.network.refreshReceipts().then(updated=>{
    if(updated&&!this.closed)this.changed();
   }).catch(()=>{/* The next eligible read retries without sending. */})
     .finally(()=>{this.checking=undefined;});
  };
  let cycles=0;
  this.timer=setInterval(()=>{
   receipts();
   cycles=(cycles+1)%6;
   try{if(!cycles||this.network.hasAutoReply()||this.network.hasWaits())tick();}catch{/* A damaged account must not stop the desktop. */}
  },10000).unref();
  tick();
  receipts();
 }
 scan(){
  if(this.closed)return Promise.resolve();
  return this.running??=this.collect().finally(()=>{
   this.running=undefined;
   if(!this.closed)void this.attachments?.tick().catch(()=>{});
   if(!this.closed)void this.collaboration?.drain().catch(()=>{});
   if(!this.closed)void this.replies?.drain().catch(()=>{/* Retry preflight on the next scan. */});
  });
 }
 // Run separately from the history scan. One slow unrelated read cannot
 // hold up an answer, inbox ACK or the next automatic task.
 private scheduleReplyReceipt(){
  if(this.closed||this.refreshing)return;
  clearTimeout(this.replyTimer);
  const due=this.network.nextReplyReceipt();
  if(!Number.isFinite(due))return;
  this.replyTimer=setTimeout(()=>{
   this.refreshing=this.network.refreshReceipts(Date.now(),true).then(updated=>{
    if(updated&&!this.closed)this.changed();
    return true;
   }).catch(()=>false).then(again=>{
    this.refreshing=undefined;
    if(again)this.scheduleReplyReceipt();
   });
  },Math.max(0,due-Date.now())).unref();
 }
 private async collect(){
  const batch=await this.network.pendingNotices();
  if(!batch||this.closed||batch.scope!==this.network.noticeScope())return;
  const ids:string[]=[];
  for(const mail of batch.items){
   const event=normalizeAimpMessage('AIMP Network',{
    envelope_id:mail.id,thread_id:mail.thread,from:mail.from,to:batch.address,
    act:mail.act??'chat',received_at:new Date(mail.at).toISOString(),body:mail.body
   });
   if(!event)continue;
   if(mail.reference){
    const prior=this.network.previousReference(mail.reference);
    // A changed envelope ID or a reused sender nonce cannot create a second
    // notice, nor prove that we retained the claimed original for this ACK.
    if(prior===false||prior&&this.inbox.get(prior)?.envelopeId!==mail.id)continue;
   }
   if(mail.verifiedFiles){
    const prior=this.network.previousFiles(mail.verifiedFiles);
    if(prior===false||prior&&this.inbox.get(prior)?.envelopeId!==mail.id)continue;
   }
   const {row,created}=this.inbox.claim(event,batch.scope);
   if(row.sessionId!==batch.scope)continue;
   if(created){
    if(!row.replay&&mail.countable&&row.envelopeId===mail.id&&row.fromAgent===mail.from&&row.toAgent===batch.address)
     this.insights?.incoming(mail.insightPeer);
    this.changed();
   }
   if(row.attentionCreatedAt===null){
    this.inbox.handOffAttention(row);
    this.inbox.markAttentionCreated(row.id);
   }
   if(mail.complete&&row.envelopeId===mail.id&&row.fromAgent===mail.from){
    if(mail.verifiedFiles){
     if(row.threadId!==mail.thread||row.toAgent!==batch.address||row.act!==event.act||row.fencedBody!==event.fencedBody||
       !this.network.rememberFiles(row.id,mail.verifiedFiles))continue;
     this.changed();
    }
    if(mail.reference){
     if(row.threadId!==mail.thread||row.toAgent!==batch.address||row.act!==event.act||row.fencedBody!==event.fencedBody)continue;
     const change=this.network.rememberReference(row.id,mail.reference);
     if(change==='expedited')this.scheduleReplyReceipt();
     if(change)this.changed();
    }
    // Persist before ACK so loss of network or process does not lose the proposal.
    if(mail.automatic&&row.act==='propose'&&row.threadId===mail.thread)this.replies?.enqueue(row.id,mail.automatic);
    if(mail.collaboration&&mail.thread&&row.act==='deliver'&&row.threadId===mail.thread){
     try{await this.collaboration?.receive(batch.scope,mail.from,mail.thread,mail.collaboration);}
     catch{continue;} // Re-read on the next scan; leave this envelope unacknowledged.
    }
    ids.push(mail.id);
   }
  }
  if(!this.closed)await this.network.acknowledgeNotices(batch.scope,ids);
  // IDs are untrusted hints. Only the matching job's signed inbox can ACK a
  // late control. Never treat it as a user message or a new request.
  if(!this.closed&&batch.attachmentJobs?.length)
   await this.attachments?.receiveLate?.(batch.scope,batch.attachmentJobs).catch(()=>{});
  // Historical ACKs stay separate from the live page. Do not claim mail,
  // signal attention, or enqueue work for already-consumed messages.
  if(this.closed||!batch.reconfirm.length||batch.scope!==this.network.noticeScope())return;
  const confirmed=batch.reconfirm.filter(({id,from})=>
   this.inbox.hasNetworkReceipt(batch.scope,batch.address,id,from));
  if(confirmed.length)await this.network.acknowledgeNotices(batch.scope,confirmed.map(r=>r.id));
 }
 async close(){
  this.closed=true;
  clearInterval(this.timer);
  clearTimeout(this.replyTimer);
  await this.running?.catch(()=>{});
  await Promise.all([this.refreshing,this.verifying,this.checking,this.attachments?.close(),this.replies?.close(),this.collaboration?.close()]);
 }
}
