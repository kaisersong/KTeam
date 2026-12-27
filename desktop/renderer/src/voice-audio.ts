import {pitchPeriod,SpokenInterruption} from './voice-interruption.js';

/** PCM16 WAV is accepted by both Chinese ASR services regardless of MediaRecorder's container. */
export function encodeMonoWav(samples:Float32Array,sampleRate=16000):ArrayBuffer {
 const buffer=new ArrayBuffer(44+samples.length*2),view=new DataView(buffer);
 const text=(offset:number,value:string)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};
 text(0,'RIFF');view.setUint32(4,36+samples.length*2,true);text(8,'WAVE');text(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,samples.length*2,true);
 for(let i=0;i<samples.length;i++){const value=Math.max(-1,Math.min(1,samples[i]??0));view.setInt16(44+i*2,value<0?value*32768:value*32767,true);}return buffer;
}
export async function prepareVoiceAudio(blob:Blob,provider:string){
 if(blob.size===0||blob.size>8*1024*1024)throw Error('voice_audio_invalid');
 let audio=blob;
 if(provider==='volcengine'){
  const context=new AudioContext();
  try{
   const decoded=await context.decodeAudioData(await blob.arrayBuffer());
   if(!decoded.duration||decoded.duration>60)throw Error('voice_audio_invalid');
   const renderer=new OfflineAudioContext(1,Math.ceil(decoded.duration*16000),16000),source=renderer.createBufferSource();source.buffer=decoded;source.connect(renderer.destination);source.start();
   const pcm=await renderer.startRendering();audio=new Blob([encodeMonoWav(pcm.getChannelData(0))],{type:'audio/wav'});
  }catch{throw Error('voice_audio_conversion_failed');}finally{await context.close();}
 }
 const audioBase64=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(Error('voice_audio_invalid'));reader.onload=()=>resolve(String(reader.result).split(',')[1]??'');reader.readAsDataURL(audio);});
 return {audioBase64,mimeType:audio.type};
}

export type SpeechBoundary='open'|'sentence'|'navigation'|'disclosure'|'sequence'|'halt'|'continuation';
export type SpeechEndpoint=Exclude<SpeechBoundary,'halt'|'disclosure'|'continuation'>|'default';

// Speaker playback uses fixed microphone gain with echo suppression off.
// Measure pauses separately so amplified room noise cannot hold a turn
// open. The detector never gates or truncates the audio sent to ASR.
export class PlaybackMeter {
 private bass=0;
 private levels:number[]=[];
 private noise=0;
 private unvoiced=0;
 private rise?:{prior:number;left:number;period:number};
 measure(pcm:Int16Array,speaking:boolean){
  const band=new Int16Array(pcm.length);
  let energy=0;
  for(let i=0;i<pcm.length;i++){
   const x=pcm[i]!;
   this.bass+=.09*(x-this.bass); // roughly 240 Hz at 16 kHz
   const high=Math.min(32767,Math.max(-32768,x-this.bass));
   band[i]=high;
   energy+=high*high;
  }
  const rms=Math.sqrt(energy/pcm.length);
  // Startup padding and quantization noise below the detector's initial
  // floor are not a sample of room audio.
  if(rms<80){
   this.rise=undefined;
   this.unvoiced=0;
   return band;
  }
  // A microphone can ramp up after opening. Adapt before five loud
  // frames falsely start a turn. During speech require a longer stretch
  // of steady, unpitched energy so a vowel does not become the noise floor.
  const period=rms>180?pitchPeriod(band,0):0;
  this.unvoiced=rms>180&&!period?this.unvoiced+1:0;
  // A leading fricative can resemble a jump in background hiss. A
  // following vowel must independently show two adjacent, compatible
  // periods above that new floor. Restore only the previous estimate,
  // never an onset or a transcript. Let the normal onset detector decide.
  const rise=this.rise;
  if(rise){
   if(speaking||--rise.left<=0||rms<this.noise*.7)this.rise=undefined;
   else{
    const voiced=period&&rms>this.noise*1.2&&playbackVowel(band,period)?period:0;
    if(voiced&&rise.period&&Math.abs(voiced-rise.period)<=rise.period*.2){
     this.noise=rise.prior;
     this.levels=[this.noise];
     this.rise=undefined;
    }else rise.period=voiced;
   }
  }
  this.levels.push(rms);
  if(this.levels.length>50)this.levels.shift();
  const span=speaking?15:4;
  if(this.unvoiced>=span){
   const recent=this.levels.slice(-span);
   const low=Math.min(...recent);
   // Never learn a sustained loud foreground sound as room noise,
   // even if it sits above the pitch detector's range.
   if(low<1024&&Math.max(...recent)<low*1.7&&low>this.noise*1.25){
    if(!speaking&&!this.rise&&this.noise>=80&&low>2*this.noise)
     this.rise={prior:this.noise,left:12,period:0};
    this.noise=low;
    this.levels=recent;
   }
  }
  const sorted=this.levels.slice().sort((a,b)=>a-b);
  const floor=sorted[Math.floor(sorted.length/5)]!;
  this.noise=Math.min(floor,speaking?this.noise:Math.max(480,this.noise));
  const scale=1-Math.min(1,(this.noise-80)*1.65/rms);
  for(let i=0;i<band.length;i++)band[i]=band[i]!*scale;
  return band;
 }
}

// A single knock or an initial pause must not complete an utterance.
export class PauseDetector {
 private voiced=0;
 private weak=0;
 private quiet=0;
 private interruption?:SpokenInterruption;
 private following?:SpokenInterruption;
 started=false;
 endpointKind:SpeechEndpoint='default';
 get silentMs(){return this.started?this.quiet:0;}
 private foreground=0;
 private samples=0;
 constructor(private pauseMs=1600,private floor=80,private reference=0,private rejected=0){}
 next(){return new PauseDetector(this.pauseMs,this.floor,this.foreground);}
 afterSilence(candidate:PauseDetector){
  // The rejected segment is not a new speaker. Keep the previous reference
  // and discard accumulated onset frames. Bound the noise correction so
  // even after repeated silence a deliberate short word can still interrupt.
  const level=Math.max(candidate.reference,this.interruption?.onsetLevel??0);
  const background=Math.min(640,this.reference*.255,Math.max(this.rejected,level*1.4));
  return new PauseDetector(this.pauseMs,this.floor,this.reference,background);
 }
 push(frame:Int16Array,interrupting=false,allowClausePause=false,boundary?:SpeechBoundary){
  if(interrupting&&!this.started){
   const gate=this.interruption??=new SpokenInterruption(this.floor,this.reference,this.rejected);
   this.started=gate.push(frame);
   this.floor=gate.floor;
   return false;
  }
  if(!this.started&&this.interruption){
   // Noise learned while waiting for an answer can exceed a quieter
   // second speaker. Start a fresh articulation check without carrying
   // a partial interruption into the next turn.
   if(allowClausePause&&this.reference>0&&this.floor>80)
    this.following=new SpokenInterruption(Math.min(350,this.floor));
   this.interruption=undefined;
  }
  let energy=0;
  for(const sample of frame)energy+=sample*sample;
  const rms=Math.sqrt(energy/frame.length);
  if(this.following){
   if(this.started||this.floor<=80)this.following=undefined;
   else if(this.following.push(frame)){
    // Lower the excessive noise estimate only after a voiced syllable.
    // The normal five-frame onset gate and final ASR are still required.
    this.floor=Math.min(this.floor,rms/4);
    this.following=undefined;
   }
  }
  // Release below the onset threshold so background sound after a
  // correction cannot keep a suspended operation waiting for silence.
  const release=this.interruption?Math.min(640,this.reference*.18):0;
  // A soft ending can bridge voiced frames, but it must never start
  // speech or keep an open microphone recording a steady background.
  this.weak=rms>240?0:this.weak+1;
  const threshold=allowClausePause&&this.started&&this.weak<16?190:240;
  const speech=rms>Math.max(threshold,this.floor*3,release);
  // A scalar from the last utterance, never the microphone samples. Ignore
  // the trailing silence so the replacement threshold won't decay with it.
  if(speech)this.foreground+=(rms-this.foreground)/++this.samples;
  // Learn rising room noise between utterances. Inside a control phrase
  // a weak syllable must not raise the threshold for the next one.
  if(!speech&&(!allowClausePause||!this.started||rms<this.floor))this.floor=this.floor*.95+Math.min(Math.max(350,this.floor),rms)*.05;
  this.voiced=speech?this.voiced+1:Math.max(0,this.voiced-1);
  if(this.voiced>=5)this.started=true;
  this.quiet=speech?0:this.quiet+20;
  const kind=this.endpoint(allowClausePause,boundary);
  if(!kind)return false;
  this.endpointKind=kind;
  return true;
 }
 // An ASR reply can change the boundary between two microphone frames.
 // Recheck the accumulated PCM silence without advancing the detector.
 endpoint(allowClausePause:boolean,boundary?:SpeechBoundary):SpeechEndpoint|undefined{
  // Keep the long pause for uncertain boundaries and unfinished clauses.
  // A stable sentence hint may shorten a pause, never replace PCM silence.
  let endpoint=this.pauseMs;
  let kind:SpeechEndpoint='default';
  if(boundary==='continuation'){
   endpoint=Math.max(endpoint,2200);
   kind='open';
  }else if(allowClausePause&&(this.samples>=25||boundary==='open'||boundary==='halt')){
   kind=boundary==='halt'?'sentence':boundary==='disclosure'?'navigation':boundary??'default';
   if(boundary==='navigation')endpoint=240;
   // A complete toggle can also be the first half of a reversible pair.
   // Leave a short gap for its continuation, including on a delayed ACK.
   else if(boundary==='disclosure')endpoint=380;
   else if(boundary==='sequence')endpoint=260;
   else if(boundary==='halt')endpoint=320;
   else endpoint=Math.max(endpoint,boundary==='sentence'?800:1300);
  }
  if(this.started&&this.quiet>=endpoint)return kind;
 }
}

// The onset detector deliberately tolerates uncertain pitch. A single
// chance match in a quiet 20 ms frame must not open the ASR gain. Check
// the full-rate signal at the candidate period without changing onset.
function playbackVowel(frame:Int16Array,period=pitchPeriod(frame,0)){
 if(!period)return false;
 let error=0,power=0;
 for(let i=period;i<frame.length;i++){
  const x=frame[i]!,y=frame[i-period]!;
  error+=(x-y)**2;
  power+=x*x+y*y;
 }
 return power>0&&error<.22*power;
}

// Applied only to the ASR copy of an opted-in speaker recording, after
// endpoint detection. One 140 Hz second-order Butterworth high-pass at
// 16 kHz. Keep the two delays across packets, never across utterances.
export class PlaybackSpeechFilter {
 private static readonly k=Math.tan(Math.PI*140/16000);
 private static readonly b=1/(1+Math.SQRT2*this.k+this.k*this.k);
 private static readonly a1=2*(this.k*this.k-1)*this.b;
 private static readonly a2=(1-Math.SQRT2*this.k+this.k*this.k)*this.b;
 private first=0;
 private second=0;
 private readonly noise:number;
 private readonly detailNoise:number;
 private envelope=1;
 constructor(lead:readonly Int16Array[]=[]){
  // A steady, unpitched floor at the start of the retained pre-roll is
  // evidence of the room. Leave short starts, tones and speech untouched.
  // Never learn from a pause in the middle of dictation.
  this.noise=this.detailNoise=0;
  if(lead.length<20)return;
  const levels:number[]=[],details:number[]=[],copy=new Int16Array(320);
  const {b,a1,a2}=PlaybackSpeechFilter;
  let first=0,second=0;
  try{
   for(const frame of lead.slice(0,12)){
    if(frame.length!==320)return;
    let energy=0,detail=0;
    for(let i=0;i<320;i++){
     const x=b*frame[i]!,y=x+first;
     first=second-2*x-a1*y;second=x-a2*y;
     copy[i]=Math.min(32767,Math.max(-32768,Math.round(y)));
     energy+=y*y;
     if(i)detail+=(copy[i]!-copy[i-1]!)**2;
    }
    if(!playbackVowel(copy)){
     levels.push(Math.sqrt(energy/320));
     details.push(Math.sqrt(detail/319));
    }
   }
  }finally{copy.fill(0);}
  levels.sort((a,b)=>a-b);
  if(levels.length<6)return;
  details.sort((a,b)=>a-b);
  const middle=Math.floor(levels.length/2),floor=levels[middle]!;
  if(floor>=80&&floor<=540&&levels.at(-2)!<levels[1]!*1.7){
   this.noise=floor;
   this.detailNoise=Math.max(30,details[middle]!);
   this.envelope=.2;
  }
 }
 private gain=2.8;
 apply(samples:Int16Array){
  const {b,a1,a2}=PlaybackSpeechFilter;
  for(let start=0;start<samples.length;start+=320){
   const end=Math.min(samples.length,start+320);
   let peak=0,energy=0;
   for(let i=start;i<end;i++){
    const x=b*samples[i]!,y=x+this.first;
    this.first=this.second-2*x-a1*y;
    this.second=x-a2*y;
    peak=Math.max(peak,Math.abs(y));energy+=y*y;
    samples[i]=Math.min(32767,Math.max(-32768,Math.round(y)));
   }
   // Bound distant speech gain. Reduce it before the loud frame itself,
   // then recover slowly so syllable boundaries do not pump the signal.
   this.gain=Math.min(2.8,this.gain*1.04,28500/Math.max(1,peak));
   // Soft expansion only on the ASR copy. Never gate a sample, change
   // endpoint timing, or suppress a voiced syllable at the ambient level.
   let target=1;
   if(this.noise&&end-start===320){
    // Quiet fricatives can have the same RMS as low-frequency room
    // noise. Compare first-difference energy against the same pre-roll
    // before attenuating, so the consonants distinguishing names survive.
    let detail=0;
    for(let i=start+1;i<end;i++)detail+=(samples[i]!-samples[i-1]!)**2;
    const rise=Math.sqrt(detail/319)/this.detailNoise-1;
    const ratio=Math.max(Math.sqrt(energy/320)/this.noise,1+2.5*rise);
    if(ratio<2.5&&!playbackVowel(samples.subarray(start,end)))target=Math.max(.2,(ratio-1)/1.5);
   }
   for(let i=start;i<end;i++){
    this.envelope+=(target-this.envelope)*(target>this.envelope?1/16:1/290);
    samples[i]=Math.round(samples[i]!*this.gain*this.envelope);
   }
  }
 }
}
