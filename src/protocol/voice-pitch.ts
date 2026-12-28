// 20 ms of mono PCM at 16 kHz. A vowel repeats at its pitch period. Compare
// overlapping energy, so a louder microphone or an isolated tap isn't evidence
// of speech. Decimate by two for the lag search. No PCM leaves this frame.
export function pitchPeriod(frame:Int16Array,mean:number){
 let best=.55,pitch=0,previous=1,rising=false;
 // Accept periods of 32–210 samples (500–76 Hz). Prefer the first strong peak to
 // its nearly equal multiples, which would look like a change of pitch.
 for(let lag=8;lag<=212;lag+=2){
  let product=0,power=0;
  for(let i=lag;i<frame.length;i+=2){
   const a=(frame[i]!+frame[i+1]!)*.5-mean,b=(frame[i-lag]!+frame[i-lag+1]!)*.5-mean;
   product+=a*b;power+=a*a+b*b;
  }
  const correlation=power?2*product/power:0;
  if(rising&&previous>correlation&&previous>best){
   best=previous+.09;
   pitch=lag-2;
  }
  rising=correlation>=previous;previous=correlation;
 }
 return pitch>=32?pitch:0;
}
