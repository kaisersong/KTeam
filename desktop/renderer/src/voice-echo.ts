const rate=16000,frameSize=320,maxDelay=Math.round(.32*rate);

/** Remove only a recognisable copy of the local readback left by browser AEC. */
export class ReadbackEcho{
 private readonly reference:Float32Array;

 constructor(samples:Int16Array){
  // 24 kHz mono to the 16 kHz microphone clock. Zero padding lets the
  // first and last partial frames match without trimming microphone input.
  const length=Math.floor(samples.length*2/3);
  this.reference=new Float32Array(length+2*frameSize);
  for(let i=0;i<length;i++){
   const j=Math.floor(i*1.5);
   this.reference[frameSize+i]=i%2?(samples[j]!+samples[j+1]!)/2:samples[j]!;
  }
 }

 filter(frame:Int16Array,elapsed:number):void{
  if(frame.length!==frameSize||!Number.isFinite(elapsed)||elapsed<0)return;
  const ref=this.reference,now=frameSize+Math.round(elapsed*rate);
  const first=Math.max(1,now-maxDelay),last=Math.min(now,ref.length-frameSize-1);
  if(last<first)return;

  // Search integer delays at sparse points, then verify on *every*
  // sample. The sparse match alone must never suppress a microphone frame.
  let energy=0,sum=0,sparse=0;
  for(let i=0;i<frameSize;i++){
   const y=frame[i]!;
   sum+=y;energy+=y*y;
   if(i%7===0)sparse+=y*y;
  }
  // DC bias can make two unrelated, nearly silent recordings appear
  // strongly correlated. Leave DC-dominated frames alone.
  if(!sparse||sum*sum>frameSize*energy*.5)return;
  let best=-1,peak=.6*sparse;
  for(let start=first;start<=last;start++){
   let dot=0,power=0;
   for(let i=0;i<frameSize;i+=7){
    const x=ref[start+i]!;
    dot+=x*frame[i]!;power+=x*x;
   }
   if(power&&dot*dot>peak*power){peak=dot*dot/power;best=start;}
  }
  if(best<0)return;

  // Allow fractional device delay and polarity inversion. Require one
  // scaled copy to explain at least 98% of the full frame's energy.
  let explained=.98*energy,gain=0,fraction=0;
  for(let f=-.5;f<=.5;f+=.125){
   const adjacent=best+(f<0?-1:1),weight=Math.abs(f);
   let dot=0,power=0;
   for(let i=0;i<frameSize;i++){
    const x=ref[best+i]!*(1-weight)+ref[adjacent+i]!*weight;
    dot+=x*frame[i]!;power+=x*x;
   }
   if(Math.abs(dot)<=2*power&&dot*dot>explained*power){
    explained=dot*dot/power;gain=dot/power;fraction=f;
   }
  }
  if(!gain)return;
  // A quiet interruption can coexist with a loud match. Subtract the
  // fitted waveform only, leaving the rest of the signal for ASR.
  const adjacent=best+(fraction<0?-1:1),weight=Math.abs(fraction);
  for(let i=0;i<frameSize;i++){
   const x=ref[best+i]!*(1-weight)+ref[adjacent+i]!*weight;
   const residual=Math.round(frame[i]!-gain*x);
   frame[i]=Math.max(-32768,Math.min(32767,residual));
  }
 }
}
