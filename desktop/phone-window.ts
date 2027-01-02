import {phoneWindowIntent} from '../src/service/voice-phone-intent.js';

export type CallAudio={user:string;reply:string;audio:string;interrupt:number;final?:boolean;windowAnswer?:boolean};
type Job={turn:number;controller:AbortController;answer?:string;audio?:Buffer};
type Work=(id:string,turn:number,signal:AbortSignal)=>Promise<string>;
type Speech=(text:string,signal:AbortSignal)=>Promise<Buffer|undefined>;

// Speak a short introduction while leaving the complete explanation in
// the caption. Never read out part of a word or an unfinished instruction.
function readback(answer:string){
 const text=answer.replace(/[*`#]/gu,'').trim();
 if([...text].length<=28)return text;
 const lead=[...text].slice(0,32).join('');
 const end=lead.match(/^.{5,}?[。！？!?\n]/u)?.[0]??lead.match(/^.{5,}[，,；;。！？\n]/u)?.[0];
 return end?.trim().replace(/[，,；;]$/u,'。')||'详细内容请看字幕。';
}
function explain(error:unknown){
 const code=error instanceof Error?error.message:'';
 if(/assist_opt_in|assist_disabled/.test(code))return '请先在电脑操作设置中开启窗口协作和语音操作当前窗口。';
 if(/voice_asr_unconfigured/.test(code))return '请在语音设置中配置语音识别，再使用窗口协作。';
 if(/assist_no_vision/.test(code))return '当前成员的模型不能看图，请检查模型设置。';
 if(/assist_effect_unknown/.test(code))return '没能确认应用是否已经切换，请先核对。我不会重复操作。';
 if(/assist_capture_sensitive/.test(code))return '当前窗口包含敏感内容，已停止看屏。';
 if(/assist_permission/.test(code))return '请检查屏幕录制和辅助功能权限，通话会继续。';
 if(/assist_no_window|assist_changed|assist_taken_over/.test(code))return '窗口已变化或无法识别，请切回目标窗口再说。';
 return '这次窗口协作没能完成，通话还在。请核对当前窗口。';
}

// The media pump must keep flowing while a native lookup or vision request
// is pending. Only the host can exchange the current call/turn for a receipt.
export class PhoneWindow {
 private job?:Job;
 private latest=0;
 private consumed=false;
 private suppressed=false;
 private closed=false;
 constructor(readonly id:string,private work:Work,private speak?:Speech){}
 cancel(){
  this.consumed=this.suppressed=true;
  this.job?.controller.abort();
  this.job?.audio?.fill(0);
  this.job=undefined;
 }
 close(){this.closed=true;this.cancel();}
 audio(packet:CallAudio,muted:boolean):CallAudio{
  if(this.closed||packet.interrupt<this.latest)return {...packet,audio:'',reply:''};
  if(packet.interrupt>this.latest){
   this.cancel();this.latest=packet.interrupt;
   this.consumed=this.suppressed=false;
  }
  if(muted)this.cancel();
  const fresh=!this.consumed&&this.latest>0&&packet.final;
  if(packet.final)this.consumed=true;
  if(fresh&&phoneWindowIntent(packet.user)){
   this.suppressed=true;
   const job:Job={turn:packet.interrupt,controller:new AbortController()};
   this.job=job;
   const {signal}=job.controller;
   void this.work(this.id,job.turn,signal).catch(explain).then(async answer=>{
    if(this.job!==job||signal.aborted)return;
    job.answer=answer;
    if(!this.speak||!answer)return;
    // Never block the audio pump on synthesis. Only the live job can
    // publish audio, even if a cancelled synthesizer finishes late.
    const audio=await this.speak(readback(answer),signal);
    if(!audio?.length)return;
    if(this.job!==job||signal.aborted||audio.length%2||audio.length>1_920_000)audio.fill(0);
    else job.audio=audio;
   }).catch(()=>{/* Preserve the caption if local speech is unavailable. */});
  }
  // A partial may mute a premature generic response but never start work.
  if(this.suppressed||!packet.final&&phoneWindowIntent(packet.user)){
   const job=this.job;
   const audio=job?.audio?.toString('base64')??'';
   if(job?.audio){job.audio.fill(0);job.audio=undefined;}
   return {...packet,audio,reply:job?.answer??'',windowAnswer:true};
  }
  return packet;
 }
}
