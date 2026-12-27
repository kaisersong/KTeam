import {prepareLocalVoiceModel} from './voice-local-model.js';
import {appendVoiceMetrics} from './voice-diagnostics.js';

// One sampler per lease and request kind. No text, targets, frames or model
// replies are cached. A fast visual model leaves less time for speculation.
export class VoiceLocalPace{
 private memberMs?:number;
 private localMs?:number;
 private misses=0;
 private retryAt=0;
 private update(previous:number|undefined,ms:number){
  if(!Number.isFinite(ms)||ms<=0)return previous;
  return previous===undefined?ms:(previous*2+ms)/3;
 }
 member(ms:number){this.memberMs=this.update(this.memberMs,ms);}
 local(now:number,ms:number,used:boolean){
  if(used){
   this.localMs=this.update(this.localMs,ms);
   this.misses=0;
  }else if(++this.misses>=2){
   this.retryAt=now+15000;
   this.misses=0;
  }
 }
 timeout(now:number,overviewMs?:number){
  if(now<this.retryAt)return;
  // Allow jitter and admission checks without spending the old fixed
  // 750 ms waiting for an endpoint that normally answers in tens of ms.
  // A completed overview on this very utterance is the only cold-start
  // hint. Do not pre-empt the first text result at 500 ms on a busy GPU.
  // A measured text or member latency still takes precedence.
  const initial=overviewMs!==undefined&&Number.isFinite(overviewMs)?Math.max(500,overviewMs):500;
  const warm=this.localMs===undefined?initial:this.localMs*1.5+100;
  const fallback=this.memberMs===undefined?750:this.memberMs*0.8;
  return Math.round(Math.max(200,Math.min(750,warm,fallback)));
 }
}

// Readiness is evidence of recent local inference, never permission to act.
// A pending, expired or failed probe cannot delay the member's planner.
export class VoiceReadiness{
 private lastSuccess?:number;
 constructor(protected now=()=>performance.now(),private freshness=2000){}
 ready(signal:AbortSignal){
  signal.throwIfAborted();
  if(this.lastSuccess===undefined)return false;
  const age=this.now()-this.lastSuccess;
  // The inference engine may already be paging idle weights back out.
  // This freshness window does not control how often probes are billed.
  return age>=0&&age<this.freshness;
 }
 selected(ok:boolean){
  this.lastSuccess=ok?this.now():undefined;
 }
}

export class VoicePreparation extends VoiceReadiness{
 readonly completed:Promise<boolean>;
 constructor(target:Parameters<typeof prepareLocalVoiceModel>[0],root:string,visionStartMs:number,
  signal:AbortSignal,reserve:Parameters<typeof prepareLocalVoiceModel>[2],now=()=>performance.now(),startup=false){
  super(now,startup?4000:2000);
  const started=performance.now(),prepareStartMs=Date.now();
  let admitted=false;
  this.completed=prepareLocalVoiceModel(target,signal,async(witness,inTime)=>{
   await reserve(witness,inTime);
   admitted=true;
  },startup?30000:undefined,startup).catch(()=>({error:'aborted',usage:undefined})).then(result=>{
   const failed=!!result.error||signal.aborted;
   this.selected(!failed);
   if(admitted){
    const input=result.usage?.prompt_tokens,output=result.usage?.completion_tokens;
    const reported=Number.isSafeInteger(input)&&input!>0&&Number.isSafeInteger(output)&&output!>=0;
    try{
     appendVoiceMetrics(root,'voice-preparation.jsonl',{atMs:Date.now(),visionStartMs,prepareStartMs,
      ...(startup?{prepareStartup:1}:{}),prepareCalls:1,prepareMs:performance.now()-started,prepareFailed:Number(failed),
      prepareCancelled:Number(signal.aborted),prepareTimedOut:Number(!signal.aborted&&result.error==='local_model_timeout'),
      prepareUsageReported:Number(reported),prepareInputTokens:reported?input!:0,prepareOutputTokens:reported?output!:0});
    }catch{/* Diagnostics never retry a request. */}
   }
   return !failed;
  });
 }
}
