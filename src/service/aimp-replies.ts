import {MailStore} from './aimp-mail-store.js';
import {readFailure,isTaskFailure,type TaskFailure} from '../protocol/aimp-task-failure.js';
import type {FileFields,MailFile} from '../protocol/aimp-mail-files.js';
import {createHash} from 'node:crypto';
import {chmodSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {KTeamError} from '../errors.js';
import type {AimpAct,AimpLetter,NetworkContact,ReplyStatus} from '../protocol/aimp-network.js';
import {redactSecrets} from '../../runtime-core/src/shared/stream-safety/redact.js';
import {trackedId,verifyText} from './aimp-verify-proposal.js';
import type {SentLetter} from './aimp-receipts.js';

export type ReplyOptions={attachment?:{fields:FileFields;files:MailFile[]};waitId?:string;replyTo?:string;automatic?:boolean;failure?:TaskFailure};
type Request={scope:string;room:string;peer:string;waitId:string;innerId:string;act:string;thread:string;
 digest:string;binding:string;deadline:number};
type Stored=Request&{state:ReplyStatus['state'];mail:string|null};
type Reference={peer:string;thread:string;act:string;innerId:string;replyTo?:string;
 expires:number;digest:string;nonce:string;binding:string};
export type IncomingReference=Reference&{scope:string;failure?:TaskFailure};
type Item=Reference&{mail:string;room:string|null};
export const replyHash=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const noWait=()=>new KTeamError('aimp_wait_not_found',404);
export function ordinaryText(body:string,thread?:string){
 return !/^AIMP-(COLLAB|ATTACH|FILE)\//.test(body.trimStart())&&
  (!thread||(!/^(collab|attach|file)_/.test(thread)&&!redactSecrets(thread).redacted));
}

export function replyBinding(contact:NetworkContact|undefined,self:string,peer:string,keys:Record<string,unknown>,proposal:boolean){
 if(!contact?.agents.includes(peer)||self===peer||keys.address!==peer||!Array.isArray(keys.devices)||keys.devices.length!==1)return;
 const d=keys.devices[0];
 if(!d||!d.device_id||typeof d.device_id!=='string'||d.revoked_at!=null||(d.status!==undefined&&d.status!=='active')||
    typeof d.public_key_b64!=='string'||(d.address!==undefined&&d.address!==peer))return;
 const raw=Buffer.from(d.public_key_b64,'base64');
 if(raw.length!==32||raw.toString('base64')!==d.public_key_b64||
    d.key_fingerprint!=='SHA256:'+createHash('sha256').update(raw).digest('base64'))return;
 const owner=contact.own?'self':contact.ownerLink?.status==='active'?contact.ownerLink.id:undefined;
 for(const mine of [true,false]){
  const grants=contact.grants?.filter(g=>g.mine===mine&&g.address===(mine?self:peer));
  if(grants?.length!==1||grants[0]!.tier<(owner?'L3':proposal?'L2':'L1'))return;
 }
 return replyHash(self,peer,d.device_id,d.key_fingerprint,owner??'peer');
}

// A reference is produced only from the original, verified wire object. Never
// accept normalized inbox text, an asserted trust level or a room from a peer.
export function verifyReference(scope:string,contact:NetworkContact|undefined,self:string,peer:string,
 keys:Record<string,unknown>,outer:unknown,act:string,now=Date.now()):IncomingReference|undefined{
 if(act!=='chat'&&act!=='inform'&&act!=='propose'&&act!=='deliver')return;
 const p=verifyText(outer,keys,self,now,act);
 if(!p||p.from!==peer||!ordinaryText(p.body,p.thread)||redactSecrets(p.eventId).redacted||
    (!p.replyTo&&(!trackedId.test(p.eventId)||act==='deliver')))return;
 const binding=replyBinding(contact,self,peer,keys,act==='deliver'||act==='propose');
 const e=outer as {payload_hash:string;nonce:string};
 const failure=act==='deliver'&&p.replyTo?readFailure(p.eventId,p.body):undefined;
 if(p.eventId.startsWith('evt_f1_')&&!failure)return;
 return {scope,peer,act,thread:p.thread,innerId:p.eventId,replyTo:p.replyTo,expires:p.expiresAt,
  digest:e.payload_hash,nonce:e.nonce,binding:binding??'',...(failure?{failure}:{})};
}

// Only correlation metadata lives here. Text, receipts, read state and
// deletion remain owned by the existing sent history and PeerInbox.
export class AimpReplyBook{
 readonly files:MailStore;
 private readonly db:DatabaseSync;
 constructor(root:string,private room:()=>string|undefined){
  const path=join(root,'aimp-replies.sqlite');
  this.db=new DatabaseSync(path);
  chmodSync(path,0o600);
  const version=this.db.prepare('PRAGMA user_version').get()?.user_version;
  if(version!==0&&version!==1){this.db.close();throw new KTeamError('aimp_reply_schema_unsupported');}
  this.files=new MailStore(this.db);
  this.db.exec(`PRAGMA busy_timeout=3000;
   PRAGMA synchronous=FULL;
   CREATE TABLE IF NOT EXISTS waits(
    scope TEXT NOT NULL,room TEXT NOT NULL,peer TEXT NOT NULL,waitId TEXT NOT NULL,
    innerId TEXT NOT NULL,act TEXT NOT NULL,thread TEXT NOT NULL,digest TEXT NOT NULL,
    binding TEXT NOT NULL,deadline INTEGER NOT NULL,state TEXT NOT NULL,mail TEXT,
    PRIMARY KEY(scope,waitId),UNIQUE(scope,innerId));
   CREATE TABLE IF NOT EXISTS refs(
    scope TEXT NOT NULL,peer TEXT NOT NULL,innerId TEXT NOT NULL,mail TEXT NOT NULL,
    act TEXT NOT NULL,thread TEXT NOT NULL,replyTo TEXT,expires INTEGER NOT NULL,
    digest TEXT NOT NULL,nonce TEXT NOT NULL,binding TEXT NOT NULL,room TEXT,
    PRIMARY KEY(scope,peer,innerId),UNIQUE(scope,mail),UNIQUE(scope,peer,nonce));
   CREATE TABLE IF NOT EXISTS wait_failures(
    scope TEXT NOT NULL,waitId TEXT NOT NULL,mail TEXT NOT NULL,code TEXT NOT NULL,
    PRIMARY KEY(scope,waitId,mail));
   PRAGMA user_version=1;`);
 }
 close(){this.db.close();}
 origin(){
  const room=this.room();
  if(!room)throw new KTeamError('aimp_assistant_unavailable',409);
  return room;
 }
 get(scope:string,waitId:string){
  const row=this.db.prepare('SELECT * FROM waits WHERE scope=? AND waitId=?').get(scope,waitId) as Stored|undefined;
  if(row&&row.room!==this.room())throw noWait();
  return row;
 }
 reserve(r:Request){
  if(this.origin()!==r.room)throw noWait();
  if(!this.db.prepare(`INSERT OR IGNORE INTO waits(scope,room,peer,waitId,innerId,act,thread,digest,binding,deadline,state,mail)
   VALUES(?,?,?,?,?,?,?,?,?,?,'pending',NULL)`)
   .run(r.scope,r.room,r.peer,r.waitId,r.innerId,r.act,r.thread,r.digest,r.binding,r.deadline).changes)
   throw new KTeamError('aimp_wait_conflict',409);
 }
 stop(scope:string,waitId:string,state:'blocked'|'closed'){
  this.db.prepare("UPDATE waits SET state=? WHERE scope=? AND waitId=? AND state='pending'").run(state,scope,waitId);
 }
 // A successful authority read can stop a stale wait even if no answer arrives.
 check(scope:string,contacts:NetworkContact[],self:string,peers:Map<string,Record<string,unknown>>){
  let changed=false;
  for(const row of this.pending(scope)){
   const contact=contacts.find(c=>c.agents.includes(row.peer));
   const keys=peers.get(row.peer);
   if(contact&&!keys)continue;
   if(!contact||replyBinding(contact,self,row.peer,keys!,row.act==='propose')!==row.binding){
    this.stop(scope,row.waitId,'blocked');
    changed=true;
   }
  }
  return changed;
 }
 pending(scope:string){
  return this.db.prepare("SELECT * FROM waits WHERE scope=? AND state='pending' AND deadline>?").all(scope,Date.now()) as Stored[];
 }
 private status(r:Stored,letter:SentLetter):ReplyStatus{
  const closed=r.deadline<=Date.now()||letter.last.status==='rejected'||letter.last.status==='expired';
  // Keep the original wait table layout for clients rolling back to an older app.
  const failure=r.state==='replied'&&r.mail?this.db.prepare('SELECT code FROM wait_failures WHERE scope=? AND waitId=? AND mail=?')
   .get(r.scope,r.waitId,r.mail)?.code:undefined;
  return {waitId:r.waitId,deadline:r.deadline,state:r.state==='pending'&&closed?'closed':r.state,...(r.mail?{mail:r.mail}:{}),
   ...(isTaskFailure(failure)?{failure}:{})};
 }
 progress(scope:string,letter:SentLetter){
  if(!letter.waitId)return;
  const r=this.get(scope,letter.waitId);
  if(!r||r.innerId!==letter.innerId||r.peer!==letter.to)throw noWait();
  return this.status(r,letter);
 }
 parent(scope:string,peer:string,id:string,thread:string|undefined,act:AimpAct,binding:string){
  const row=this.db.prepare('SELECT * FROM refs WHERE scope=? AND peer=? AND innerId=?').get(scope,peer,id) as Item|undefined;
  if(!row||!binding||row.binding!==binding||row.expires<=Date.now()||row.replyTo||!trackedId.test(id)||
     thread!==undefined&&row.thread!==thread||
     !(row.act==='propose'?act==='deliver':(row.act==='chat'||row.act==='inform')&&act==='chat'))
   throw new KTeamError('aimp_reply_unsupported',409);
  return row.thread;
 }
 previous(r:IncomingReference){
  const old=this.db.prepare('SELECT * FROM refs WHERE scope=? AND peer=? AND (innerId=? OR nonce=?)')
   .all(r.scope,r.peer,r.innerId,r.nonce) as Item[];
  if(!old.length)return;
  const row=old[0]!;
  return old.length===1&&row.digest===r.digest&&row.nonce===r.nonce&&row.innerId===r.innerId?row.mail:false;
 }
 remember(mail:string,r:IncomingReference){
  const now=Date.now();
  if(r.expires<=now)return false;
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const wait=r.replyTo?this.db.prepare('SELECT * FROM waits WHERE scope=? AND peer=? AND innerId=?')
    .get(r.scope,r.peer,r.replyTo) as Stored|undefined:undefined;
   const paired=!!wait&&wait.thread===r.thread&&(wait.act==='propose'?r.act==='deliver':r.act==='chat'||r.act==='inform');
   const result=this.db.prepare('INSERT OR IGNORE INTO refs VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(r.scope,r.peer,r.innerId,mail,r.act,r.thread,r.replyTo??null,r.expires,r.digest,r.nonce,r.binding,paired?wait.room:null);
   let replied=false;
   if(result.changes&&paired&&wait.state==='pending'){
    if(wait.deadline<=now)this.stop(wait.scope,wait.waitId,'closed');
    else if(wait.binding!==r.binding||wait.room!==this.room())this.stop(wait.scope,wait.waitId,'blocked');
    else replied=!!this.db.prepare("UPDATE waits SET state='replied',mail=? WHERE scope=? AND waitId=? AND state='pending'")
      .run(mail,r.scope,wait.waitId).changes;
    if(replied&&r.failure)this.db.prepare('INSERT INTO wait_failures(scope,waitId,mail,code) VALUES(?,?,?,?)')
     .run(r.scope,wait.waitId,mail,r.failure);
   }
   this.db.exec('COMMIT');
   return replied&&wait?{waitId:wait.waitId}:!!result.changes;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 outgoing(scope:string,sent:SentLetter[]):AimpLetter[]{
  const room=this.room();
  const find=this.db.prepare('SELECT * FROM waits WHERE scope=? AND waitId=?');
  return sent.flatMap(letter=>{
   const {to,body,thread,act,last,waitId,innerId,replyTo}=letter;
   if(!body)return [];
   const r=waitId?find.get(scope,waitId) as Stored|undefined:undefined;
   if(waitId&&(!r||r.room!==room||r.innerId!==innerId||r.peer!==to))return [];
   return [{id:last.id??'local-'+(innerId??last.at),address:to,body,thread,act,at:last.at,status:last.status,...(letter.files?{files:letter.files}:{}),
    ...(innerId?{innerId}:{}),...(replyTo?{replyTo}:{}),...(r?{reply:this.status(r,letter)}:{})}];
  });
 }
 incoming(scope:string,letters:AimpLetter[]){
  const room=this.room();
  const find=this.db.prepare('SELECT * FROM refs WHERE scope=? AND mail=?');
  return letters.flatMap(m=>{
   const ref=find.get(scope,m.id) as Item|undefined;
   if(!ref)return [m];
   if(ref.room&&ref.room!==room)return [];
   if(ref.peer!==m.address||ref.thread!==m.thread||!ref.binding)return [m];
   const failure=ref.replyTo&&ref.act==='deliver'?readFailure(ref.innerId,m.body):undefined;
   return [{...m,innerId:ref.innerId,...(ref.replyTo?{replyTo:ref.replyTo}:{}),...(failure?{taskFailure:failure}:{})}];
  });
 }
}
