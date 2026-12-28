import {pitchPeriod} from '../protocol/voice-pitch.js';

// Only run after an explicitly blank response with no prior words. No
// inference from silence, stationary tones, clicks or a single noisy frame.
export function prepareShortClip(clip:Buffer){
 const frameBytes=640;
 if(clip.length%frameBytes||clip.length>32000*3)return false;
 const samples=new Int16Array(320);
 const levels:number[]=[];
 let low=0,peak=0;
 try{
  // A quiet speaker can be masked by low-frequency room noise. Remove
  // rumble without gating away weak consonants or changing the time base.
  for(let j=0;j<clip.length;j+=2){
   const x=clip.readInt16LE(j);
   low+=.035*(x-low);
   const high=Math.min(32767,Math.max(-32768,Math.round(x-low)));
   clip.writeInt16LE(high,j);
   peak=Math.max(peak,Math.abs(high));
  }
  for(let j=0;j<clip.length;j+=frameBytes){
   let energy=0;
   for(let i=0;i<frameBytes;i+=2)energy+=clip.readInt16LE(i+j)**2;
   levels.push(Math.sqrt(energy/320));
  }
  const floor=[...levels].sort((a,b)=>a-b)[Math.floor(levels.length/5)]??0;
  const threshold=Math.max(240,floor*3);
  const periods:number[]=[];
  for(const [index,level] of levels.entries()){
   if(level<threshold)continue;
   for(let i=0;i<320;i++)samples[i]=clip.readInt16LE(index*frameBytes+i*2);
   const period=pitchPeriod(samples,0);
   if(period)periods.push(period);
  }
  if(periods.length<6||Math.max(...periods)-Math.min(...periods)<4)return false;
  const gain=Math.min(4,28000/peak);
  if(gain>1)for(let j=0;j<clip.length;j+=2)clip.writeInt16LE(Math.round(clip.readInt16LE(j)*gain),j);
  return true;
 }finally{samples.fill(0);}
}
