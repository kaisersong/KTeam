import {randomUUID} from 'node:crypto';
import {fields,KTeamError,record} from '../errors.js';
import {readIntegrations,integrationRevision} from './integration-settings.js';
import {volcHeaders} from './voice.js';
import {openVolcengine} from './voice-volcengine.js';

type Capture={id:string;revision:string;next:number;bytes:number;socket:ReturnType<typeof openVolcengine>};
export class VoiceStream {
 private active?:Capture;
 private timeout?:NodeJS.Timeout;
 private stopped=false;
 private end(capture?:Capture){
  if(!capture||capture!==this.active)return;
  clearTimeout(this.timeout);
  this.active=undefined;
  capture.socket.close();
 }
 close(){this.stopped=true;this.end(this.active);}
 private resetTimeout(capture:Capture,ms=10000){
  clearTimeout(this.timeout);
  this.timeout=setTimeout(()=>this.end(capture),ms);
 }
 async handle(value:unknown){
  const v=record(value);
  if(v.action==='start'){
   fields(v,['action','expectedRevision']);
   const revision=await integrationRevision();
   if(v.expectedRevision!==revision)throw new KTeamError('integration_changed',409);
   const {voice}=await readIntegrations('voice');
   const profile=voice.profiles[voice.defaultProfileId];
   if(!voice.asrEnabled||profile?.provider!=='volcengine'||!/^wss?:/.test(profile.baseUrl))throw new KTeamError('voice_asr_unconfigured');
   if(revision!==await integrationRevision())throw new KTeamError('integration_changed',409);
   if(this.stopped||this.active)throw new KTeamError('voice_stream_busy',409);
   const id=randomUUID();
   this.active={id,revision,next:0,bytes:0,socket:openVolcengine(profile,volcHeaders(profile))};
   this.resetTimeout(this.active);
   return {ok:true,id};
  }
  const capture=this.active;
  if(v.action==='cancel'){
   fields(v,['action','id']);
   if(capture&&capture.id===v.id)this.end(capture);
   return {ok:true};
  }
  fields(v,['action','id','sequence','pcm']);
  if(!capture||v.id!==capture.id)throw new KTeamError('voice_stream_closed',409);
  const final=v.action==='finish';
  if(!final&&v.action!=='audio')throw new KTeamError('voice_audio_invalid');
  if(capture.revision!==await integrationRevision()){
   this.end(capture);throw new KTeamError('integration_changed',409);
  }
  if(this.active!==capture||capture.next!==v.sequence||capture.next<0)throw new KTeamError('voice_stream_closed',409);
  try{
   if(typeof v.pcm!=='string'||v.pcm.length>9000)throw new KTeamError('voice_audio_invalid');
   const pcm=Buffer.from(v.pcm,'base64');
   if(!pcm.length||pcm.length%2||pcm.length>6400||!final&&pcm.length<640||pcm.toString('base64')!==v.pcm||
      (capture.bytes+=pcm.length)>16000*2*60)throw new KTeamError('voice_audio_invalid');
   capture.next=final?-1:capture.next+1;
   this.resetTimeout(capture,final?15000:10000);
   const text=capture.socket.write(pcm,final);
   if(!final)return {ok:true,text};
   try{return {ok:true,text:await capture.socket.result};}finally{this.end(capture);}
  }catch(error){this.end(capture);throw error;}
 }
}
