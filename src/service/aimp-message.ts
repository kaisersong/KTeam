import {createHash,randomBytes,sign} from 'node:crypto';
import {failureId,failureText,isTaskFailure,type TaskFailure} from '../protocol/aimp-task-failure.js';
import {canonical} from '../vendor/aimp-attachments/contract.js';
import type {FileFields} from '../protocol/aimp-mail-files.js';
import type {AimpProgress,AimpAct} from '../protocol/aimp-network.js';

function uri(address:string){
 const [agent,owner]=address.split('@');
 return 'agent://'+owner+'/'+agent;
}
export function envelope(sender:{key:string;address:string;fingerprint:string},to:string,body:string,at:string,thread?:string,act:AimpAct='chat',
 options:{track?:boolean;replyTo?:string;files?:FileFields;failure?:TaskFailure}={}){
 const random=()=>randomBytes(16).toString('hex');
 if(options.failure!==undefined&&(!isTaskFailure(options.failure)||!thread||act!=='deliver'||options.track||
    options.files||!/^evt_r1_[a-f0-9]{32}$/.test(options.replyTo??'')||failureText[options.failure]!==body))
  throw Error('invalid_task_failure');
 const id=options.failure?failureId(options.failure,random()):(options.track?'evt_r1_':'evt_')+random();
 const payload={aimp:'1.0',id,...(options.replyTo?{reply_to:options.replyTo}:{}),thread_id:thread??'thr_'+random(),from:uri(sender.address),to:[uri(to)],ts:at,act,source_level:'peer',body,...options.files};
 const headers={
  aimp_relay:'0.1-draft',from:sender.address,to,sender_key_id:sender.fingerprint,sent_at:at,
  expires_at:new Date(Date.parse(at)+86400000).toISOString(),nonce:random(),idempotency_key:'idk_'+random(),
  content_type:'application/aimp+json',payload_hash:createHash('sha256').update(canonical(payload)).digest('hex')
 };
 const sig=sign(null,Buffer.from('AIMP-RELAY/1/envelope\0'+canonical(headers)),sender.key).toString('base64');
 return {...headers,sig,payload};
}
export function delivery(status:unknown){
 return status==='waiting'||status==='delivered'||status==='held_for_review'||status==='expired'?status:'unknown';
}
export function incoming(messages:unknown,from:string,to:string):AimpProgress['incoming']{
 if(!Array.isArray(messages))return;
 const seen=new Set<string>();
 return messages.flatMap(row=>{
  const {id,status,envelope:e}=row??{},p=e?.payload;
  if(!['waiting','delivered'].includes(status)||typeof id!=='string'||seen.has(id)||e?.from!==from||e.to!==to||
    p?.from!==uri(from)||p.to?.length!==1||p.to[0]!==uri(to)||typeof p.body!=='string'||typeof p.ts!=='string'||
    !Number.isFinite(Date.parse(p.ts))||!(Date.parse(e.expires_at)>Date.now()))return [];
  seen.add(id);
  const act:AimpAct=p.act==='deliver'||p.act==='propose'||p.act==='request'?p.act:'chat';
  return [{id,act,at:p.ts,thread:typeof p.thread_id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(p.thread_id)?p.thread_id:undefined,body:p.body.slice(0,4000)+(p.body.length>4000?'…':'')}];
 }).slice(-10);
}
