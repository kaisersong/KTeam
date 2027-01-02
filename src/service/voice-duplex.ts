import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import {KTeamError,fields,record,text} from '../errors.js';
import {integrationRevision,readIntegrations} from './integration-settings.js';

const endpoint='wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue';
const session={model:'1.2.6.1',audio:{input:{format:{type:'pcm',rate:16000}},output:{format:{type:'pcm_s16le',rate:24000},voice:'zh_female_vv_jupiter_bigtts'}}};
const failed=()=>new KTeamError('voice_call_failed',502);
const rejected=()=>new KTeamError('voice_call_rejected',502);

// The same 5xx provider code can also accompany a permanent quota or
// parameter error. Only the local category may leave this process.
function providerError(code:unknown,detail=''){
 const value=String(code),reason=value+' '+detail;
 if(/^(402|429)$/.test(value)||/quota|throttl|rate.?limit|arrearage|concurrent.*limit|balance|并发超限|欠费|额度不足/i.test(reason))
  return new KTeamError('voice_quota_exceeded',502);
 if(/^(401|403)$/.test(value)||/unauthoriz|authentication|forbidden|invalid.?api.?key|permission.?denied|鉴权|未授权/i.test(reason))
  return new KTeamError('voice_call_auth_failed',502);
 if(/ClientError|InvalidSpeaker|unknown escape character|invalid.?request/i.test(reason))return rejected();
 return /^5(?:\d{2}|\d{7})$/.test(value)||value==='408'||/server_error|stream recv timeout/i.test(reason)?failed():rejected();
}

type TranscriptEvent={type:string;item_id?:string;delta?:string;text?:string;code?:unknown;message?:string;
 error?:{type?:string;code?:unknown;message?:string}};
const asr='conversation.item.input_audio_transcription.';
type Target={roomId:string;botId:string};

// The input delta is the entire current hypothesis, including punctuation revisions.
// Only the assistant's output text protocol emits append-only fragments.
export class CallTranscript {
 private item?:string;
 private started=false;
 private ended=false;
 final=false;
 text='';
 update(event:TranscriptEvent){
  if(event.type===asr+'started'){
   if(event.item_id&&event.item_id===this.item)return;
   this.item=event.item_id;this.started=true;this.ended=this.final=false;this.text='';return true;
  }
  if(this.ended||this.item&&event.item_id&&this.item!==event.item_id)return;
  if(event.type===asr+'completed')this.ended=true;
  else if(event.type!==asr+'delta')return;
  const value=this.ended?event.text:event.delta;
  if(typeof value==='string'&&value.trim()){
   this.text=value.slice(-4096);
   // An empty completion can leave a partial caption visible, never final.
   this.final=this.ended&&this.started&&value.length<=4096&&(!this.item||this.item===event.item_id);
  }
 }
}

class Call {
 readonly id=randomUUID();
 private ws:WebSocket;
 private ready:Promise<void>;
 private failure?:KTeamError;
 private rejectStart?:(error:KTeamError)=>void;
 private deadline?:NodeJS.Timeout;
 private seq=0;
 private input:string[]=[];
 private output:Buffer[]=[];
 private size=0;
 private beat?:NodeJS.Timeout;
 private pump(){
  let due=performance.now();
  const tick=()=>{
   this.beat=undefined;
   if(this.failure||this.muted||!this.input.length)return;
   // Keep the original 20 ms clock. A late callback can make up at most
   // two extra frames, and only if they were already due when it began.
   const now=performance.now();
   for(let sent=0;sent<3&&due<=now&&this.input.length;sent++){
    this.send('input_audio_buffer.append',{audio:this.input.shift()!});
    if(this.failure)return;
    due+=20;
   }
   this.beat=setTimeout(tick,Math.max(10,Math.ceil(due-performance.now())));
  };
  tick();
 }
 private transcript=new CallTranscript();
 private reply='';
 private interrupt=0;
 private muted=false;
 private eligible=false;
 private completedAt?:number;
 constructor(key:string,instructions:string,readonly revision:string,readonly target:Target,private release:(error?:KTeamError)=>void){
  this.ws=new WebSocket(endpoint,{headers:{'X-Api-Key':key},handshakeTimeout:9000,followRedirects:false,maxPayload:1024*1024});
  this.ready=new Promise<void>((resolve,reject)=>{
   this.rejectStart=reject;
   this.arm(12000);
   this.ws.on('open',()=>this.send('session.create',{session:{...session,instructions}}));
   this.ws.on('unexpected-response',(_,res)=>{
    res.resume();
    this.close(providerError(res.statusCode));
   });
   this.ws.on('error',()=>this.close(failed()));
   this.ws.on('close',(code,reason)=>this.close(providerError(
    [1000,1001,1005,1006,1011,1012,1013,1014].includes(code)?503:code,reason.toString())));
   this.ws.on('message',raw=>{
    try{
     const event=JSON.parse(raw.toString());
     if(event.type==='session.created'){
      this.rejectStart=undefined;this.arm();resolve();return;
     }
     this.receive(event);
    }catch{this.close(rejected());}
   });
  });
 }
 private arm(ms=4500){
  clearTimeout(this.deadline);
  this.deadline=setTimeout(()=>this.close(new KTeamError('voice_request_timeout',504)),ms);
 }
 private send(type:string,payload:object={}){
  if(this.ws.readyState!==WebSocket.OPEN||this.ws.bufferedAmount>128000){this.close(failed());return;}
  this.ws.send(JSON.stringify({type,...payload}));
 }
 private receive(event:TranscriptEvent){
  if(event.type.startsWith(asr)){
   if(event.type===asr+'started'){
    if(!this.transcript.update(event))return;
    this.interrupt++;this.output=[];this.size=0;this.reply='';
    this.eligible=!this.muted;this.completedAt=undefined;
    return;
   }
   this.transcript.update(event);
   if(this.eligible&&this.transcript.final){
    this.completedAt=performance.now();this.eligible=false;
   }
   return;
  }
  switch(event.type){
   case 'error':this.close(providerError(event.error?.code??event.code,
    [event.error?.type,event.error?.message,event.message].join(' ')));break;
   case 'response.output_text.delta':this.reply=(this.reply+(event.delta??'')).slice(-4096);break;
   case 'response.output_text.done':this.reply=event.text?.slice(-4096)??this.reply;break;
   case 'response.output_audio.delta':{
    const chunk=Buffer.from(event.delta??'','base64');
    if(!chunk.length||chunk.length%2||(this.size+=chunk.length)>480000){this.close(rejected());return;}
    this.output.push(chunk);break;
   }
  }
 }
 async start(){await this.ready;return {ok:true,id:this.id};}
 consumeTranscript(interrupt:number){
  if(this.failure||this.ws.readyState!==WebSocket.OPEN||this.muted||interrupt!==this.interrupt||this.completedAt===undefined||
     performance.now()-this.completedAt>5000)return;
  this.completedAt=undefined;
  return this.transcript.text;
 }
 exchange(sequence:unknown,pcm:unknown,muted:unknown){
  if(this.failure)throw this.failure;
  if(sequence!==this.seq||this.rejectStart)throw new KTeamError('voice_stream_closed',409);
  if(this.ws.readyState!==WebSocket.OPEN)throw failed();
  if(typeof muted!=='boolean'||typeof pcm!=='string'||pcm.length>8600)throw new KTeamError('voice_audio_invalid');
  const bytes=Buffer.from(pcm,'base64');
  if(bytes.length%640||bytes.length>6400||bytes.toString('base64')!==pcm||(muted?bytes.length!==0:!bytes.length))throw new KTeamError('voice_audio_invalid');
  this.arm();this.seq++;
  if(muted!==this.muted){
   clearTimeout(this.beat);this.beat=undefined;
   this.input=[];this.muted=muted;
   this.eligible=false;this.completedAt=undefined;
   this.send(muted?'input_audio_mute.commit':'input_audio_unmute.commit');
  }
  for(let i=0;i<bytes.length;i+=640)this.input.push(bytes.subarray(i,i+640).toString('base64'));
  if(this.input.length>75){this.close(failed());throw this.failure;}
  if(!this.beat)this.pump();
  if(this.failure)throw this.failure;
  const audio=Buffer.concat(this.output).toString('base64');
  this.output=[];this.size=0;
  return {ok:true,audio,user:this.transcript.text,reply:this.reply,interrupt:this.interrupt,bufferedFrames:this.input.length,
   ...(this.transcript.final?{final:true}:{})};
 }
 close(error?:KTeamError){
  if(this.failure)return;
  this.failure=error??failed();this.rejectStart?.(this.failure);
  clearTimeout(this.deadline);clearTimeout(this.beat);
  this.input=[];this.output=[];this.ws.terminate();this.release(error);
 }
}

export class VoiceDuplex {
 constructor(private context:(roomId:string,botId:string)=>Promise<string>){}
 private call?:Call;
 private disconnected?:{id:string;error:KTeamError};
 private stopped=false;
 close(){this.stopped=true;this.call?.close();}
 consumeTranscript(id:string,interrupt:number,target:Target,revision:string):string|undefined{
  const call=this.call;
  if(!call||call.id!==id||call.revision!==revision||call.target.roomId!==target.roomId||call.target.botId!==target.botId)return;
  return call.consumeTranscript(interrupt);
 }
 async handle(value:unknown){
  const v=record(value);
  if(v.action==='start'){
   fields(v,['action','expectedRevision','roomId','botId']);
   const revision=await integrationRevision();
   if(revision!==v.expectedRevision)throw new KTeamError('integration_changed',409);
   const {voice}=await readIntegrations('realtime');
   if(voice.realtimeEnabled===false)throw new KTeamError('integration_changed',409);
   const key=voice.realtimeApiKey;
   if(!key)throw new KTeamError('voice_call_key_required',409);
   if(this.call||this.stopped)throw new KTeamError('voice_stream_busy',409);
   const target={roomId:text(v.roomId,'room_id'),botId:text(v.botId,'bot_id')};
   const instructions=await this.context(target.roomId,target.botId);
   if(revision!==await integrationRevision())throw new KTeamError('integration_changed',409);
   if(this.call||this.stopped)throw new KTeamError('voice_stream_busy',409);
   this.disconnected=undefined;
   const call:Call=new Call(key,instructions,revision,target,error=>{
    if(this.call!==call)return;
    this.call=undefined;
    // A socket can close between PCM batches. Preserve its cause for that
    // session's next poll without holding audio, transcripts or credentials.
    if(error)this.disconnected={id:call.id,error};
   });
   this.call=call;
   return call.start();
  }
  const current=this.call;
  if(v.action==='end'){
   fields(v,['action','id']);
   if(current&&v.id===current.id)current.close();
   if(this.disconnected?.id===v.id)this.disconnected=undefined;
   return {ok:true};
  }
  fields(v,['action','id','sequence','pcm','muted']);
  if(v.action==='audio'&&this.disconnected&&v.id===this.disconnected.id)throw this.disconnected.error;
  if(!current||current.id!==v.id||v.action!=='audio')throw new KTeamError('voice_stream_closed',409);
  if(current.revision!==await integrationRevision()){current.close();throw new KTeamError('integration_changed',409);}
  return current.exchange(v.sequence,v.pcm,v.muted);
 }
}
