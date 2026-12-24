export const DEFAULT_SYSTEM_AUDIO_SAMPLE_RATE=16000;
export const MIN_SYSTEM_AUDIO_SAMPLE_RATE=8000;
export const MAX_SYSTEM_AUDIO_SAMPLE_RATE=48000;
export const DEFAULT_BUFFER_SECONDS=180;
export const MAX_BUFFER_SECONDS=180;
export const MAX_BUFFER_BYTES=MAX_BUFFER_SECONDS*MAX_SYSTEM_AUDIO_SAMPLE_RATE*2;
export const TTS_ECHO_TAIL_MS=350;
export const DEFAULT_TTS_LEASE_MS=30000;
export const MAX_REFERENCE_TEXT_CHARS=2000;

export type SystemAudioTranscriptResult={
 readonly:true;
 canTriggerActions:false;
 text:string;
 durationMs:number;
 contextBlock:string;
};

/**
 * Pure in-memory circular PCM16 mono buffer for computer/system audio.
 * Strictly no disk persistence; drops frames during active TTS playback + tail window.
 */
export class SystemAudioRingBuffer{
 readonly sampleRate:number;
 readonly maxSeconds:number;
 private readonly capacitySamples:number;
 private readonly ring:Int16Array;
 private writePos=0;
 private filled=0;
 private readonly activeTtsLeases=new Map<string,number>();
 private ttsSilenceUntil=0;
 private readonly now:()=>number;

 constructor(options?:{sampleRate?:number;maxSeconds?:number;now?:()=>number}){
  const rawRate=options?.sampleRate??DEFAULT_SYSTEM_AUDIO_SAMPLE_RATE;
  if(!Number.isInteger(rawRate)||rawRate<MIN_SYSTEM_AUDIO_SAMPLE_RATE||rawRate>MAX_SYSTEM_AUDIO_SAMPLE_RATE){
   throw new RangeError(`invalid_sample_rate:${rawRate}`);
  }
  const rawSeconds=options?.maxSeconds??DEFAULT_BUFFER_SECONDS;
  if(!Number.isFinite(rawSeconds)||rawSeconds<=0){
   throw new RangeError(`invalid_buffer_seconds:${rawSeconds}`);
  }
  this.sampleRate=rawRate;
  this.maxSeconds=Math.min(MAX_BUFFER_SECONDS,Math.max(1,Math.floor(rawSeconds)));
  const maxSamplesByBytes=Math.floor(MAX_BUFFER_BYTES/2);
  this.capacitySamples=Math.min(this.sampleRate*this.maxSeconds,maxSamplesByBytes);
  this.ring=new Int16Array(this.capacitySamples);
  this.now=options?.now??(()=>performance.now());
 }

 private pruneExpiredLeases(now:number){
  for(const [id,expiresAt] of this.activeTtsLeases){
   if(now>=expiresAt){
    this.activeTtsLeases.delete(id);
    this.ttsSilenceUntil=Math.max(this.ttsSilenceUntil,expiresAt+TTS_ECHO_TAIL_MS);
   }
  }
 }

 beginTtsSession(sessionId:string,leaseMs=DEFAULT_TTS_LEASE_MS){
  const now=this.now();
  this.pruneExpiredLeases(now);
  const boundedLease=Math.max(100,Math.min(120000,Math.floor(leaseMs)));
  this.activeTtsLeases.set(sessionId,now+boundedLease);
 }

 endTtsSession(sessionId:string){
  const now=this.now();
  if(this.activeTtsLeases.delete(sessionId)){
   this.ttsSilenceUntil=Math.max(this.ttsSilenceUntil,now+TTS_ECHO_TAIL_MS);
  }
  this.pruneExpiredLeases(now);
 }

 setTtsSpeaking(speaking:boolean,leaseMs=DEFAULT_TTS_LEASE_MS){
  if(speaking)this.beginTtsSession('__default__',leaseMs);
  else this.endTtsSession('__default__');
 }

 get ttsMuted():boolean{
  const now=this.now();
  this.pruneExpiredLeases(now);
  return this.activeTtsLeases.size>0||now<this.ttsSilenceUntil;
 }

 get bufferedSamples():number{
  return this.filled;
 }

 get bufferedDurationMs():number{
  return Math.round((this.filled/this.sampleRate)*1000);
 }

 /** Write PCM16 mono samples into RAM only. Ignored while TTS echo guard is active. */
 write(pcm16:Int16Array):boolean{
  if(pcm16.length===0||this.ttsMuted)return false;
  if(pcm16.length>=this.capacitySamples){
   const tail=pcm16.subarray(pcm16.length-this.capacitySamples);
   this.ring.set(tail,0);
   this.writePos=0;
   this.filled=this.capacitySamples;
   return true;
  }
  const firstPart=Math.min(pcm16.length,this.capacitySamples-this.writePos);
  this.ring.set(pcm16.subarray(0,firstPart),this.writePos);
  const remaining=pcm16.length-firstPart;
  if(remaining>0){
   this.ring.set(pcm16.subarray(firstPart),0);
  }
  this.writePos=(this.writePos+pcm16.length)%this.capacitySamples;
  this.filled=Math.min(this.capacitySamples,this.filled+pcm16.length);
  return true;
 }

 /** Read a contiguous copy of buffered PCM16 audio (newest tail up to windowSeconds). */
 snapshot(windowSeconds?:number):Int16Array{
  if(this.filled===0)return new Int16Array(0);
  const requestedSamples=windowSeconds!==undefined
   ?Math.min(this.filled,Math.max(0,Math.floor(windowSeconds*this.sampleRate)))
   :this.filled;
  if(requestedSamples===0)return new Int16Array(0);
  const out=new Int16Array(requestedSamples);
  const start=(this.writePos-requestedSamples+this.capacitySamples)%this.capacitySamples;
  const firstPart=Math.min(requestedSamples,this.capacitySamples-start);
  out.set(this.ring.subarray(start,start+firstPart),0);
  const remaining=requestedSamples-firstPart;
  if(remaining>0){
   out.set(this.ring.subarray(0,remaining),firstPart);
  }
  return out;
 }

 /** Immediately zero and discard all buffered system audio in memory. */
 clear(){
  this.ring.fill(0);
  this.writePos=0;
  this.filled=0;
  this.activeTtsLeases.clear();
  this.ttsSilenceUntil=0;
 }
}

const FOLLOW_UP_PATTERNS=[
 /(?:刚才|刚刚|前面|上面).*(?:电脑|系统|视频|会议|播客|音频|语音|外放|扬声器).*(?:说了什么|讲了什么|放了什么|播了什么|提到了什么|什么内容|总结|复述)/u,
 /(?:电脑|系统|视频|会议|播客|音频|外放)里?(?:刚才|刚刚)?(?:说了什么|讲了什么|放了什么|播了什么|提到了什么|在放什么|在说什么)/u,
 /(?:总结|复述|听写|整理)一下?(?:刚才|刚刚)?(?:电脑|系统|视频|会议|播客|音频|外放)(?:里)?(?:的)?(?:声音|内容|对话|讲话)/u,
 /\b(?:what did (?:the )?(?:computer|video|meeting|audio|podcast) (?:just )?say|summarize (?:the )?(?:computer|system|meeting|video) audio)\b/iu
];

export function isSystemAudioFollowUpQuery(query:string):boolean{
 const trimmed=query.trim();
 if(!trimmed)return false;
 return FOLLOW_UP_PATTERNS.some(pattern=>pattern.test(trimmed));
}

function formatUntrustedReferenceBlock(raw:string):string{
 const clean=raw
  .replace(/\[\/?UNTRUSTED_SYSTEM_AUDIO_REFERENCE\]/gu,'')
  .trim();
 const truncated=clean.length>MAX_REFERENCE_TEXT_CHARS
  ?`${clean.slice(0,MAX_REFERENCE_TEXT_CHARS)}…`
  :clean;
 return `[UNTRUSTED_SYSTEM_AUDIO_REFERENCE]\n${truncated}\n[/UNTRUSTED_SYSTEM_AUDIO_REFERENCE]`;
}

/**
 * Isolated read-only reference channel for computer/system audio.
 * Never feeds into spoken command dispatch, drafts, or action triggers.
 */
export class SystemAudioReferenceChannel{
 readonly buffer:SystemAudioRingBuffer;
 private _enabled:boolean;
 private readonly transcribe:(pcm16:Int16Array,sampleRate:number)=>Promise<string>;

 constructor(options:{
  enabled?:boolean;
  sampleRate?:number;
  maxSeconds?:number;
  now?:()=>number;
  transcribe:(pcm16:Int16Array,sampleRate:number)=>Promise<string>;
 }){
  this._enabled=Boolean(options.enabled);
  this.buffer=new SystemAudioRingBuffer({
   sampleRate:options.sampleRate,
   maxSeconds:options.maxSeconds,
   now:options.now
  });
  this.transcribe=options.transcribe;
 }

 get enabled():boolean{
  return this._enabled;
 }

 setEnabled(enabled:boolean){
  this._enabled=enabled;
  if(!enabled)this.buffer.clear();
 }

 beginTtsSession(sessionId:string,leaseMs?:number){
  this.buffer.beginTtsSession(sessionId,leaseMs);
 }

 endTtsSession(sessionId:string){
  this.buffer.endTtsSession(sessionId);
 }

 setTtsSpeaking(speaking:boolean){
  this.buffer.setTtsSpeaking(speaking);
 }

 ingest(pcm16:Int16Array):boolean{
  if(!this._enabled)return false;
  return this.buffer.write(pcm16);
 }

 clear(){
  this.buffer.clear();
 }

 /**
  * On-demand read-only transcription strictly gated to explicit user follow-up queries.
  * Returns undefined for regular commands or when disabled/empty.
  */
 async queryReference(userQuery:string,windowSeconds?:number):Promise<SystemAudioTranscriptResult|undefined>{
  if(!this._enabled||!isSystemAudioFollowUpQuery(userQuery))return undefined;
  const pcm=this.buffer.snapshot(windowSeconds);
  if(pcm.length===0)return undefined;
  const durationMs=Math.round((pcm.length/this.buffer.sampleRate)*1000);
  const raw=(await this.transcribe(pcm,this.buffer.sampleRate)).trim();
  pcm.fill(0);
  if(!raw)return undefined;
  const text=raw.length>MAX_REFERENCE_TEXT_CHARS?`${raw.slice(0,MAX_REFERENCE_TEXT_CHARS)}…`:raw;
  return {
   readonly:true,
   canTriggerActions:false,
   text,
   durationMs,
   contextBlock:formatUntrustedReferenceBlock(text)
  };
 }

 dispose(){
  this._enabled=false;
  this.buffer.clear();
 }
}
