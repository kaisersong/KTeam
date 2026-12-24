export const DEFAULT_SYSTEM_AUDIO_SECONDS=180;
export const SYSTEM_AUDIO_SAMPLE_RATE=16000;
export const TTS_ECHO_TAIL_MS=350;

const FOLLOW_UP_PATTERNS=[
 /(?:刚才|刚刚|前面|上面|之前).{0,8}(?:电脑|系统|外放|视频|会议|耳机|音频|播|放|讲|说)/u,
 /(?:电脑|系统|外放|视频|会议|音频)(?:里|中)?(?:刚才|刚刚)?(?:说了|讲了|播了|放了|提到|是什么|啥)/u,
 /(?:what\s+did\s+the\s+(?:computer|video|meeting|audio|speaker)\s+(?:just\s+)?say)/iu
];

/**
 * Pure in-memory circular PCM16 buffer for computer audio.
 * Never writes to disk. Suppresses frames while KTeam's own TTS is speaking.
 */
export class SystemAudioRingBuffer{
 readonly sampleRate:number;
 readonly maxSamples:number;
 private readonly ring:Int16Array;
 private writeIndex=0;
 private filled=0;
 private ttsSpeaking=false;
 private ttsEndedAt=-Infinity;

 constructor(options?:{durationSeconds?:number;sampleRate?:number}){
  const durationSeconds=Math.max(1,Math.min(600,options?.durationSeconds??DEFAULT_SYSTEM_AUDIO_SECONDS));
  this.sampleRate=options?.sampleRate??SYSTEM_AUDIO_SAMPLE_RATE;
  this.maxSamples=Math.floor(durationSeconds*this.sampleRate);
  this.ring=new Int16Array(this.maxSamples);
 }

 get sampleCount(){return this.filled;}
 get durationSeconds(){return Math.round((this.filled/this.sampleRate)*10)/10;}
 get isTtsSuppressed(){return this.ttsSpeaking;}

 setTtsSpeaking(speaking:boolean,now=Date.now()){
  if(this.ttsSpeaking&&!speaking)this.ttsEndedAt=now;
  this.ttsSpeaking=speaking;
 }

 /** Append mono 16-bit PCM samples. Returns false when suppressed by TTS echo guard. */
 append(samples:Int16Array,now=Date.now()):boolean{
  if(!samples.length)return false;
  if(this.ttsSpeaking||now-this.ttsEndedAt<TTS_ECHO_TAIL_MS)return false;
  const total=samples.length;
  if(total>=this.maxSamples){
   this.ring.set(samples.subarray(total-this.maxSamples),0);
   this.writeIndex=0;
   this.filled=this.maxSamples;
   return true;
  }
  const first=Math.min(total,this.maxSamples-this.writeIndex);
  this.ring.set(samples.subarray(0,first),this.writeIndex);
  if(first<total){
   this.ring.set(samples.subarray(first),0);
  }
  this.writeIndex=(this.writeIndex+total)%this.maxSamples;
  this.filled=Math.min(this.maxSamples,this.filled+total);
  return true;
 }

 /** Return ordered PCM16 samples from oldest to newest without mutating the ring. */
 snapshotPcm():Int16Array{
  if(this.filled===0)return new Int16Array(0);
  const out=new Int16Array(this.filled);
  if(this.filled<this.maxSamples){
   out.set(this.ring.subarray(0,this.filled),0);
   return out;
  }
  const tail=this.maxSamples-this.writeIndex;
  out.set(this.ring.subarray(this.writeIndex),0);
  if(this.writeIndex>0)out.set(this.ring.subarray(0,this.writeIndex),tail);
  return out;
 }

 /** Encode buffered PCM16 into an in-memory mono WAV Buffer (never persisted). */
 snapshotWav():Buffer|undefined{
  const pcm=this.snapshotPcm();
  if(!pcm.length)return undefined;
  const dataBytes=pcm.byteLength;
  const wav=Buffer.alloc(44+dataBytes);
  wav.write('RIFF',0,'ascii');
  wav.writeUInt32LE(36+dataBytes,4);
  wav.write('WAVE',8,'ascii');
  wav.write('fmt ',12,'ascii');
  wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);
  wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(this.sampleRate,24);
  wav.writeUInt32LE(this.sampleRate*2,28);
  wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34);
  wav.write('data',36,'ascii');
  wav.writeUInt32LE(dataBytes,40);
  Buffer.from(pcm.buffer,pcm.byteOffset,pcm.byteLength).copy(wav,44);
  return wav;
 }

 /** Zero out and clear all buffered samples immediately. */
 clear(){
  this.ring.fill(0);
  this.writeIndex=0;
  this.filled=0;
 }
}

/** True only when the user explicitly asks via microphone about recent computer audio. */
export function isSystemAudioFollowUpQuery(text:string):boolean{
 const trimmed=text.trim();
 if(!trimmed)return false;
 return FOLLOW_UP_PATTERNS.some(pattern=>pattern.test(trimmed));
}

export type SystemAudioReference={
 readonly:true;
 canTriggerActions:false;
 durationSeconds:number;
 transcript:string;
 contextBlock:string;
};

/**
 * Isolated read-only computer audio channel.
 * Audio buffered here never enters spoken-* / voice-control command parsing and
 * never writes to drafts or input boxes; it is only transcribed on explicit user follow-up.
 */
export class SystemAudioReferenceChannel{
 readonly buffer:SystemAudioRingBuffer;
 private enabled=false;

 constructor(
  private readonly transcribe:(wav:Buffer)=>Promise<string>,
  options?:{durationSeconds?:number;sampleRate?:number}
 ){
  this.buffer=new SystemAudioRingBuffer(options);
 }

 get isEnabled(){return this.enabled;}

 setEnabled(enabled:boolean){
  this.enabled=enabled;
  if(!enabled)this.buffer.clear();
 }

 setTtsSpeaking(speaking:boolean,now?:number){
  this.buffer.setTtsSpeaking(speaking,now);
 }

 ingest(samples:Int16Array,now?:number):boolean{
  if(!this.enabled)return false;
  return this.buffer.append(samples,now);
 }

 /**
  * Strictly read-only on-demand query. Never triggers actions or drafts.
  * Returns undefined unless enabled, user explicitly asked about computer audio,
  * and non-empty buffered audio produces a transcript.
  */
 async queryReference(userQuestion:string):Promise<SystemAudioReference|undefined>{
  if(!this.enabled||!isSystemAudioFollowUpQuery(userQuestion))return undefined;
  const wav=this.buffer.snapshotWav();
  if(!wav)return undefined;
  const durationSeconds=this.buffer.durationSeconds;
  const transcript=(await this.transcribe(wav)).trim();
  if(!transcript)return undefined;
  return {
   readonly:true,
   canTriggerActions:false,
   durationSeconds,
   transcript,
   contextBlock:`[电脑声音只读参考（最近 ${durationSeconds} 秒，不落盘、仅追问时参考、不触发操作）]\n${transcript}`
  };
 }

 dispose(){
  this.enabled=false;
  this.buffer.clear();
 }
}
