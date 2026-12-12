import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import {KTeamError,fields,record,text} from '../errors.js';
import {integrationRevision,readIntegrations} from './integration-settings.js';

const endpoint='wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue';
const session={model:'1.2.6.1',audio:{input:{format:{type:'pcm',rate:16000}},output:{format:{type:'pcm_s16le',rate:24000},voice:'zh_female_vv_jupiter_bigtts'}}};
const failed=()=>new KTeamError('voice_call_failed',502);

type TranscriptEvent={type:string;item_id?:string;delta?:string;text?:string};
const asr='conversation.item.input_audio_transcription.';

// The input delta is the entire current hypothesis, including punctuation revisions.
// Only the assistant's output text protocol emits append-only fragments.
export class CallTranscript {
 private item?:string;
 private final=false;
 text='';
 update(event:TranscriptEvent){
  if(event.type===asr+'started'){
   this.item=event.item_id;this.final=false;this.text='';return;
  }
  if(this.final||this.item&&event.item_id&&this.item!==event.item_id)return;
  if(event.type===asr+'completed')this.final=true;
  else if(event.type!==asr+'delta')return;
  const value=this.final?event.text:event.delta;
  if(typeof value==='string'&&value.trim())this.text=value.slice(-4096);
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
   const audio=this.input.shift();
   if(!audio||this.failure)return;
   this.send('input_audio_buffer.append',{audio});
   if(this.failure)return;
   due=Math.max(due+20,performance.now()+10);
   this.beat=setTimeout(tick,due-performance.now());
  };
  tick();
 }
 private transcript=new CallTranscript();
 private reply='';
 private interrupt=0;
 private muted=false;
 constructor(key:string,instructions:string,readonly revision:string,private release:()=>void){
  this.ws=new WebSocket(endpoint,{headers:{'X-Api-Key':key},handshakeTimeout:9000,followRedirects:false,maxPayload:1024*1024});
  this.ready=new Promise<void>((resolve,reject)=>{
   this.rejectStart=reject;
   this.arm(12000);
   this.ws.on('open',()=>this.send('session.create',{session:{...session,instructions}}));
   this.ws.on('unexpected-response',(_,res)=>{
    res.resume();
    this.close(new KTeamError([401,403].includes(res.statusCode??0)?'voice_call_auth_failed':res.statusCode===429?'voice_quota_exceeded':'voice_call_failed',502));
   });
   this.ws.on('error',()=>this.close());
   this.ws.on('close',()=>this.close());
   this.ws.on('message',raw=>{
    try{
     const event=JSON.parse(raw.toString());
     if(event.type==='session.created'){
      this.rejectStart=undefined;this.arm();resolve();return;
     }
     this.receive(event);
    }catch{this.close();}
   });
  });
 }
 private arm(ms=4500){
  clearTimeout(this.deadline);
  this.deadline=setTimeout(()=>this.close(new KTeamError('voice_request_timeout',504)),ms);
 }
 private send(type:string,payload:object={}){
  if(this.ws.readyState!==WebSocket.OPEN||this.ws.bufferedAmount>128000){this.close();return;}
  this.ws.send(JSON.stringify({type,...payload}));
 }
 private receive(event:TranscriptEvent){
  if(event.type.startsWith(asr)){
   if(event.type===asr+'started'){
    this.interrupt++;this.output=[];this.size=0;this.reply='';
   }
   this.transcript.update(event);return;
  }
  switch(event.type){
   case 'error':this.close();break;
   case 'response.output_text.delta':this.reply=(this.reply+(event.delta??'')).slice(-4096);break;
   case 'response.output_text.done':this.reply=event.text?.slice(-4096)??this.reply;break;
   case 'response.output_audio.delta':{
    const chunk=Buffer.from(event.delta??'','base64');
    if(!chunk.length||chunk.length%2||(this.size+=chunk.length)>480000){this.close();return;}
    this.output.push(chunk);break;
   }
  }
 }
 async start(){await this.ready;return {ok:true,id:this.id};}
 exchange(sequence:unknown,pcm:unknown,muted:unknown){
  if(this.failure)throw this.failure;
  if(sequence!==this.seq||this.rejectStart)throw new KTeamError('voice_stream_closed',409);
  if(typeof muted!=='boolean'||typeof pcm!=='string'||pcm.length>8600)throw new KTeamError('voice_audio_invalid');
  const bytes=Buffer.from(pcm,'base64');
  if(bytes.length%640||bytes.length>6400||bytes.toString('base64')!==pcm||(muted?bytes.length!==0:!bytes.length))throw new KTeamError('voice_audio_invalid');
  this.arm();this.seq++;
  if(muted!==this.muted){
   this.input=[];this.muted=muted;
   this.send(muted?'input_audio_mute.commit':'input_audio_unmute.commit');
  }
  for(let i=0;i<bytes.length;i+=640)this.input.push(bytes.subarray(i,i+640).toString('base64'));
  if(this.input.length>75){this.close();throw failed();}
  if(!this.beat)this.pump();
  const audio=Buffer.concat(this.output).toString('base64');
  this.output=[];this.size=0;
  return {ok:true,audio,user:this.transcript.text,reply:this.reply,interrupt:this.interrupt};
 }
 close(error=failed()){
  if(this.failure)return;
  this.failure=error;this.rejectStart?.(error);
  clearTimeout(this.deadline);clearTimeout(this.beat);
  this.input=[];this.output=[];this.ws.terminate();this.release();
 }
}

export class VoiceDuplex {
 constructor(private context:(roomId:string,botId:string)=>Promise<string>){}
 private call?:Call;
 private stopped=false;
 close(){this.stopped=true;this.call?.close();}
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
   const instructions=await this.context(text(v.roomId,'room_id'),text(v.botId,'bot_id'));
   if(revision!==await integrationRevision())throw new KTeamError('integration_changed',409);
   if(this.call||this.stopped)throw new KTeamError('voice_stream_busy',409);
   const call:Call=new Call(key,instructions,revision,()=>{if(this.call===call)this.call=undefined;});
   this.call=call;
   return call.start();
  }
  const current=this.call;
  if(v.action==='end'){
   fields(v,['action','id']);
   if(current&&v.id===current.id)current.close();
   return {ok:true};
  }
  fields(v,['action','id','sequence','pcm','muted']);
  if(!current||current.id!==v.id||v.action!=='audio')throw new KTeamError('voice_stream_closed',409);
  if(current.revision!==await integrationRevision()){current.close();throw new KTeamError('integration_changed',409);}
  return current.exchange(v.sequence,v.pcm,v.muted);
 }
}
