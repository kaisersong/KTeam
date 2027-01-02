import {type VoiceVocabulary} from '../protocol/voice-vocabulary.js';
import {randomUUID} from 'node:crypto';
import {fields,KTeamError,record} from '../errors.js';
import {readIntegrations,integrationRevision} from './integration-settings.js';
import {dangerousVoiceControl} from '../protocol/voice-control.js';
import {prepareShortClip} from './voice-short-clip.js';
import {isVoiceConfirmation,prepareVoiceUtterance,stripLeadingFillers} from '../protocol/voice-utterance.js';
import {applyPersonalWords} from '../protocol/voice-personal-words.js';
import {volcHeaders} from './voice.js';
import {openVolcengine} from './voice-volcengine.js';

type Socket=ReturnType<typeof openVolcengine>;
type Tail={audio:Buffer[];preview?:{command:string;object:string};silence:number;voiced:number;resuming?:number;sealed?:number;open:(protectLead?:boolean)=>Socket};
type Capture={id:string;revision:string;next:number;bytes:number;socket:Socket;personalWords:string[];tail?:Tail};
function release(capture:Capture){
 const tail=capture.tail;
 capture.tail=undefined;
 if(tail)for(const bytes of tail.audio)bytes.fill(0);
}

// The hint is not a transcript or an endpoint. Count only consecutive
// quiet 20 ms PCM frames in the authenticated stream, even across packets.
function measurePause(tail:Tail,bytes:Buffer){
 if(bytes.length%640){
  tail.silence=0;tail.resuming=undefined;tail.voiced=Infinity;
  return false;
 }
 let resumed=false;
 for(let i=0;i<bytes.length;i+=640){
  let energy=0;
  for(let j=i;j<i+640;j+=2)energy+=bytes.readInt16LE(j)**2;
  if(energy<=320*240**2){
   tail.silence+=640;tail.resuming=undefined;
   continue;
  }
  // A short leading word, a breath of at least 600 ms, then three
  // consecutive voiced frames. A single noise spike cannot restart ASR.
  if(tail.silence>=30*640&&tail.voiced>=5&&tail.voiced<=25)tail.resuming=0;
  tail.silence=0;tail.voiced++;
  if(tail.resuming!==undefined&&++tail.resuming===3)resumed=true;
 }
 return resumed;
}

// A partial can flag a truncated final, never supply the target. Only
// simple, affirmative navigation in a control session is eligible.
function navigation(text:string){
 const spoken=stripLeadingFillers(text);
 if(spoken.length>72||dangerousVoiceControl.test(spoken)||/别|不|取消|然后|接着|或者|填写|输入|说|吗|么|呢/u.test(spoken))return;
 const line=spoken.normalize('NFKC').replace(/\s+/gu,'').replace(/[。.!]$/u,'');
 const match=/^((?:请|麻烦)?你?(?:帮我)?先?(?:展开|显示|隐藏|切换到|切换至|选择|点击|点按|单击))([\p{L}\p{N}]{0,24})$/u.exec(line);
 if(match)return {command:match[1]!,object:match[2]!};
}

function write(capture:Capture,pcm:Buffer,final:boolean,quiet:boolean){
 const tail=capture.tail;
 if(!tail)return capture.socket.write(pcm,final);
 // Finish collecting the bounded, in-memory control clip after a socket
 // reset or transient provider failure. A cancelled clip cannot resume.
 if(capture.socket.recoverable&&capture.bytes<=8*32000){
  tail.audio.push(pcm);
  return '';
 }
 const last=tail.silence;
 const resumed=measurePause(tail,pcm);
 const protectLead=resumed&&!final&&capture.bytes<=3*32000&&tail.sealed===undefined&&capture.socket.awaitingFirstWord;
 if(tail.sealed!==undefined){
  const partial=capture.socket.partial;
  if(quiet&&tail.silence===last+pcm.length){
   // Allow the full 1300 ms pause plus packet slack. A stuck hint must
   // neither retain an unbounded clip nor trigger another recognition.
   if(capture.bytes-tail.sealed>2*32000)throw new KTeamError('voice_audio_invalid');
   tail.audio.push(pcm);
   return partial;
  }
 }
 if(tail.sealed!==undefined||protectLead){
  // Both paths consume the same one-shot buffer. Retiring it also
  // disables final-result recovery and any further socket replacement.
  capture.socket.close();
  capture.socket=tail.open(protectLead);
  for(const bytes of tail.audio)capture.socket.write(bytes,false);
  release(capture);
 }else if(capture.bytes<=8*32000){
  tail.audio.push(pcm);
  if(!final&&quiet&&tail.silence>=5*640&&capture.bytes-tail.silence>=10*640){
   tail.sealed=capture.bytes;
   return capture.socket.write(pcm,true);
  }
 }else release(capture);
 return capture.socket.write(pcm,final,capture.tail===tail&&tail.silence>=pcm.length);
}
export class VoiceStream {
 private active?:Capture;
 get occupied(){return !!this.active;}
 private timeout?:NodeJS.Timeout;
 private stopped=false;
 private end(capture?:Capture){
  if(!capture||capture!==this.active)return;
  clearTimeout(this.timeout);
  this.active=undefined;
  release(capture);
  capture.socket.close();
 }
 close(){this.stopped=true;this.end(this.active);}
 private deliver(result:string,personalWords?:readonly string[]){
  // Pure filler is silence for dispatch. Confirmation replies never match this path.
  return prepareVoiceUtterance(applyPersonalWords(result,personalWords));
 }
 private resetTimeout(capture:Capture,ms=10000){
  clearTimeout(this.timeout);
  this.timeout=setTimeout(()=>this.end(capture),ms);
 }
 private async recognizeAgain(capture:Capture,tail:Tail,short=false){
  // Charge the same utterance at most one extra recognition. Consume its
  // audio before awaiting a result; never replay a control or a model call.
  const revision=await integrationRevision();
  if(this.active!==capture||capture.tail!==tail)throw new KTeamError('voice_stream_closed',409);
  if(revision!==capture.revision)throw new KTeamError('integration_changed',409);
  const clip=Buffer.concat(tail.audio);
  release(capture);
  try{
   if(short&&!prepareShortClip(clip))throw new KTeamError('voice_no_speech',502);
   capture.socket=tail.open();
   for(let i=0;i<clip.length;i+=6400)capture.socket.write(clip.subarray(i,i+6400),i+6400>=clip.length);
  }finally{clip.fill(0);}
  const result=await capture.socket.result;
  if(capture.revision!==await integrationRevision())throw new KTeamError('integration_changed',409);
  if(this.active!==capture)throw new KTeamError('voice_stream_closed',409);
  return result;
 }
 async handle(value:unknown,{prepareFinal=false,quiet=false,vocabulary}:{prepareFinal?:boolean;quiet?:boolean;vocabulary?:VoiceVocabulary}={}){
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
   const open=(protectLead=false)=>openVolcengine(profile,volcHeaders(profile),vocabulary,prepareFinal&&protectLead);
   const personalWords=Array.isArray(voice.personalWords)?voice.personalWords:[];
   this.active={id,revision,next:0,bytes:0,socket:open(),personalWords,tail:prepareFinal?{audio:[],silence:0,voiced:0,open}:undefined};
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
   let text:string;
   try{text=write(capture,pcm,final,quiet);}
   finally{if(capture.tail?.audio.at(-1)!==pcm)pcm.fill(0);}
   const tail=capture.tail;
   if(!final){
    if(tail&&text){
     const hint=navigation(text);
     if(hint?.object)tail.preview=hint;
     else if(!hint||hint.command!==tail.preview?.command)tail.preview=undefined;
    }
    return {ok:true,text:applyPersonalWords(text,capture.personalWords)};
   }
   try{
    const originalSocket=capture.socket;
    let result:string;
    try{result=await originalSocket.result;}
    catch(error){
     if(!tail||this.active!==capture||capture.bytes>8*32000)throw error;
     if(originalSocket.recoverable)return {ok:true,text:this.deliver(await this.recognizeAgain(capture,tail),capture.personalWords)};
     if(!(error instanceof KTeamError)||error.code!=='voice_no_speech')throw error;
     if(originalSocket.explicitSilence&&capture.bytes<=3*32000&&!tail.sealed){
      // An absent result, a retracted partial and an explicit empty
      // result are different. Only the last can use acoustic recovery.
      const raw=await this.recognizeAgain(capture,tail,true);
      const text=this.deliver(raw,capture.personalWords);
      if(!text||[raw,text].some(s=>dangerousVoiceControl.test(s)||isVoiceConfirmation(stripLeadingFillers(s))))throw error;
      return {ok:true,text};
     }
     if(!originalSocket.blankPreview)throw error;
     result='';
    }
    if(this.active!==capture)throw new KTeamError('voice_stream_closed',409);
    const blank=originalSocket.blankPreview;
    if(tail&&blank&&capture.bytes<=8*32000&&!dangerousVoiceControl.test(blank)&&
       (blank.match(/[\p{L}\p{N}]/gu)?.length??0)>=4){
     const second=await this.recognizeAgain(capture,tail);
     // Even punctuation must match. Never substitute the withdrawn text.
     if(second!==blank)throw new KTeamError('voice_no_speech',502);
     return {ok:true,text:this.deliver(second,capture.personalWords)};
    }
    if(!result)throw new KTeamError('voice_no_speech',502);
    const seen=tail?.preview;
    const last=tail&&originalSocket.finalPreview&&navigation(originalSocket.finalPreview);
    const original=last&&navigation(result);
    // The provider may send a longer partial immediately before the
    // final, after the last renderer poll. Do not combine disagreeing
    // targets, a withdrawal, a different verb or a late negation.
    if(tail&&last&&original&&!original.object&&original.command===last.command&&
       (!seen||last.command===seen.command&&(!last.object||last.object.toLowerCase().startsWith(seen.object.toLowerCase())))&&
       (last.object||seen?.object)){
     const prefix=last.object||seen!.object;
     const second=await this.recognizeAgain(capture,tail);
     const verified=navigation(second);
     // A conflicting target remains unresolved. Only the full final
     // transcript ever reaches the planner, with its original punctuation.
     if(verified?.object&&verified.command===original.command&&
        verified.object.toLowerCase().startsWith(prefix.toLowerCase()))result=second;
    }
    if(this.active!==capture)throw new KTeamError('voice_stream_closed',409);
    const spoken=this.deliver(result,capture.personalWords);
    if(!spoken)return {ok:true,text:''};
    return {ok:true,text:spoken};
   }finally{this.end(capture);}
  }catch(error){this.end(capture);throw error;}
 }
}
