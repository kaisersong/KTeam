import {normalizeAimpMessage} from '../../runtime-core/src/platform/mcp/aimp-message.js';
import type {AimpNetwork} from './aimp-network.js';
import type {PeerInbox} from './peer-inbox.js';

/** Incoming text is an untrusted notice. Only a local inbox decision clears it. */
export class AimpNotices{
 private timer?:NodeJS.Timeout;
 private running?:Promise<void>;
 private closed=false;
 constructor(private network:AimpNetwork,private inbox:PeerInbox,private changed:()=>void){}
 start(){
  if(this.timer||this.closed)return;
  const tick=()=>void this.scan().catch(()=>{/* Offline or revoked: retry reads only on the next tick. */});
  this.timer=setInterval(tick,60000).unref();
  tick();
 }
 scan(){
  if(this.closed)return Promise.resolve();
  return this.running??=this.collect().finally(()=>{this.running=undefined;});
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
   const {row,created}=this.inbox.claim(event,batch.scope);
   if(row.sessionId!==batch.scope)continue;
   if(created)this.changed();
   if(row.attentionCreatedAt===null){
    this.inbox.handOffAttention(row);
    this.inbox.markAttentionCreated(row.id);
   }
   if(mail.complete&&row.envelopeId===mail.id&&row.fromAgent===mail.from)ids.push(mail.id);
  }
  if(!this.closed)await this.network.acknowledgeNotices(batch.scope,ids);
 }
 async close(){
  this.closed=true;
  clearInterval(this.timer);
  await this.running?.catch(()=>{});
 }
}
