// The capture context resamples to 16 kHz. Emit a mono 20 ms packet.
class VoicePcm extends AudioWorkletProcessor {
 constructor(){super();this.frame=new Int16Array(320);this.offset=0;}
 process(inputs){
  const input=inputs[0]?.[0];
  if(!input)return true;
  for(const sample of input){
   this.frame[this.offset++]=Math.max(-32768,Math.min(32767,sample*32768));
   if(this.offset===320){
    this.port.postMessage(this.frame,[this.frame.buffer]);
    this.frame=new Int16Array(320);this.offset=0;
   }
  }
  return true;
 }
}
registerProcessor('voice-pcm',VoicePcm);
