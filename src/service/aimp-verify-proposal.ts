import {createHash,createPublicKey,verify} from 'node:crypto';
import {canonical} from '../vendor/aimp-attachments/contract.js';
import {fields,record} from '../errors.js';

const headerKeys=['aimp_relay','from','to','sender_key_id','sent_at','expires_at','nonce','idempotency_key','content_type','payload_hash'].sort();
export const trackedId=/^evt_r1_[a-f0-9]{32}$/;
const messageKeys=['aimp','id','thread_id','from','to','ts','act','source_level','body'].sort();
const address=/^([a-z0-9][a-z0-9_-]{0,62})@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.aimp\.space$/;
const reserved=new Set(['admin','relay','system','support','abuse','postmaster','security','www','api']);
const id=/^[a-zA-Z0-9_-]{1,128}$/;
const maxTTL=7*24*60*60*1000;

function uri(value:string){
 const match=address.exec(value);
 if(!match||reserved.has(match[1]!)||reserved.has(match[2]!))return;
 return 'agent://'+match[2]+'.aimp.space/'+match[1];
}

function timestamp(value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))return NaN;
 const ms=Date.parse(value);
 const normalized=value.length===20?value.slice(0,-1)+'.000Z':value;
 return Number.isFinite(ms)&&new Date(ms).toISOString()===normalized?ms:NaN;
}

function bytes(value:unknown,size:number){
 if(typeof value!=='string'||value.length!==4*Math.ceil(size/3))return;
 const data=Buffer.from(value,'base64');
 if(data.length===size&&data.toString('base64')===value)return data;
}

export type VerifiedText={from:string;thread:string;body:string;sentAt:number;expiresAt:number;eventId:string;replyTo?:string};

// A signature authenticates the text only. Grants, opt-in and replay checks belong to the receiver.
export function verifyProposal(outer:unknown,directoryResponse:unknown,self:string,now:number){
 return verifyText(outer,directoryResponse,self,now,'propose');
}
export function verifyDelivery(outer:unknown,directoryResponse:unknown,self:string,now:number){
 return verifyText(outer,directoryResponse,self,now,'deliver');
}
export function verifyText(outer:unknown,directoryResponse:unknown,self:string,now:number,act:'deliver'|'propose'|'chat'|'inform'):VerifiedText|undefined{
 return verifyLetter(outer,directoryResponse,self,now,act);
}

// File mail is never a text proposal, a wait response, an execution request or a permission grant.
export function verifyFileLetter(outer:unknown,directory:unknown,self:string,now:number){
 return verifyLetter(outer,directory,self,now,'chat',true);
}
function verifyLetter(outer:unknown,directoryResponse:unknown,self:string,now:number,act:string,file=false):VerifiedText|undefined{
 try{
  const e=record(outer),p=record(e.payload),directory=record(directoryResponse);
  fields(e,[...headerKeys,'payload','sig','id','received_at','queued_at']);
  const ref=p.reply_to;
  if(ref!==undefined&&(typeof ref!=='string'||!trackedId.test(ref)||ref===p.id||act==='propose'||
      /^AIMP-(ATTACH|COLLAB|FILE)\//.test(String(p.body).trimStart())||
      /^(attach|file|collab)_/.test(String(p.thread_id))))return;
  const member=p.inline_attachments!==undefined?'inline_attachments':'artifacts';
  if(file){
   if(ref!==undefined||trackedId.test(String(p.id))||!['chat','inform','deliver'].includes(String(p.act))||
     !Array.isArray(p[member])||!p[member].length||p[member].length>4)return;
   act=String(p.act);
  }
  const keys=file?[...messageKeys,member]:ref===undefined?messageKeys:[...messageKeys,'reply_to'].sort();
  fields(p,keys);
  if(e.aimp_relay!=='0.1-draft'||e.content_type!=='application/aimp+json'||e.to!==self||
     typeof e.from!=='string'||e.from===self||typeof e.nonce!=='string'||!/^[a-f0-9]{32}$/.test(e.nonce)||
     typeof e.idempotency_key!=='string'||!id.test(e.idempotency_key))return;
  const sender=uri(e.from),recipient=uri(self);
  if(!sender||!recipient||directory.address!==e.from||
     (directory.aimp_uri!==undefined&&directory.aimp_uri!==sender)||!Array.isArray(directory.devices))return;
  if(p.aimp!=='1.0'||p.act!==act||p.source_level!=='peer'||p.from!==sender||
     !Array.isArray(p.to)||p.to.length!==1||p.to[0]!==recipient||
     typeof p.id!=='string'||!id.test(p.id)||typeof p.thread_id!=='string'||!id.test(p.thread_id))return;
  if(typeof p.body!=='string'||p.body.length>4000||!p.body.replace(/\p{Default_Ignorable_Code_Point}/gu,'').trim()||
     /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(p.body))return;
  const sentAt=timestamp(e.sent_at),expiresAt=timestamp(e.expires_at),created=timestamp(p.ts);
  // Offline delivery may be delayed. Bound both the signed lifetime and the inner event's age at submission.
  if(!(Number.isSafeInteger(now)&&created<=sentAt&&sentAt-created<=300000&&sentAt<=now&&
       now<expiresAt&&expiresAt-sentAt<=maxTTL))return;
  if(Buffer.byteLength(JSON.stringify(e))>256*1024)return;
  if(createHash('sha256').update(file?canonical(p):JSON.stringify(p,keys)).digest('hex')!==e.payload_hash)return;
  const device=directory.devices.find(item=>item?.key_fingerprint===e.sender_key_id);
  if(!device||(device.status!==undefined&&device.status!=='active')||device.revoked_at!=null||
     (device.address!==undefined&&device.address!==e.from))return;
  const raw=bytes(device.public_key_b64,32),signature=bytes(e.sig,64);
  if(!raw||!signature||'SHA256:'+createHash('sha256').update(raw).digest('base64')!==e.sender_key_id)return;
  const key=createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:raw.toString('base64url')}});
  if(!verify(null,Buffer.from('AIMP-RELAY/1/envelope\0'+JSON.stringify(e,headerKeys)),key,signature))return;
  return {from:e.from,thread:p.thread_id,body:p.body,sentAt,expiresAt,eventId:p.id,...(ref===undefined?{}:{replyTo:ref})};
 }catch{return undefined;}
}
