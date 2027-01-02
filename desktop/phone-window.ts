import {phoneWindowIntent} from '../src/service/voice-phone-intent.js';

export type CallAudio={user:string;reply:string;audio:string;interrupt:number;final?:boolean;windowAnswer?:boolean};
type Job={turn:number;controller:AbortController;answer?:string};
type Work=(id:string,turn:number,signal:AbortSignal)=>Promise<string>;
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
 constructor(readonly id:string,private work:Work){}
 cancel(){
  this.consumed=this.suppressed=true;
  this.job?.controller.abort();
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
   void this.work(this.id,job.turn,job.controller.signal).catch(explain).then(answer=>{
    if(this.job===job&&!job.controller.signal.aborted)job.answer=answer;
   });
  }
  // A partial may mute a premature generic response but never start work.
  if(this.suppressed||!packet.final&&phoneWindowIntent(packet.user))
   return {...packet,audio:'',reply:this.job?.answer??'',windowAnswer:true};
  return packet;
 }
}
