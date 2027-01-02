import {voiceBinary} from './voice-blood.generated.js';
import {pitchPeriod as originalPitch} from '../../../src/protocol/voice-pitch.js';

export const boundaries=['default','open','sentence','navigation','disclosure','sequence','halt','continuation','utility','question','dictation','thought'] as const;
export type Boundary=typeof boundaries[number];
type Engine={
 energy:(pcm:Int16Array)=>number;
 pitch:(pcm:Int16Array,mean:number)=>number;
 silence:(base:number,control:boolean,samples:number,kind:Boundary)=>number;
};
type ABI={
 memory:WebAssembly.Memory;__wasm_call_ctors:()=>void;
 blood_alloc:(size:number,align:number)=>number;
 voice_abi:()=>number;pitch_period:(ptr:number,n:number,mean:number)=>bigint;
 frame_energy:(ptr:number,n:number)=>number;
 end_silence:(base:number,control:number,samples:number,kind:number)=>number;
};

// Built-in, import-free code. The instance and its one 20 ms scratch frame
// belong to this JS context. No network, worklet or per-frame IPC is involved.
export function createVoiceKernel():Engine{
 const bytes=Uint8Array.from(atob(voiceBinary),c=>c.charCodeAt(0));
 const module=new WebAssembly.Module(bytes);
 if(WebAssembly.Module.imports(module).length)throw Error('voice_kernel_import');
 const api=new WebAssembly.Instance(module).exports as unknown as ABI;
 api.__wasm_call_ctors();
 if(api.voice_abi()!==1||api.memory.buffer.byteLength>2**21)throw Error('voice_kernel_version');
 const ptr=api.blood_alloc(640,16)>>>0;
 if(!ptr)throw Error('voice_kernel_memory');
 const frame=new Int16Array(api.memory.buffer,ptr,320);
 const copy=(pcm:Int16Array)=>{
  if(pcm.length!==320)throw Error('voice_kernel_frame');
  frame.set(pcm);
 };
 return {
  energy(pcm){
   copy(pcm);
   try{return api.frame_energy(ptr,320);}
   finally{frame.fill(0);}
  },
  pitch(pcm,mean){
   copy(pcm);
   try{return Number(api.pitch_period(ptr,320,mean));}
   finally{frame.fill(0);}
  },
  silence:(base,control,samples,kind)=>api.end_silence(base,+control,samples,boundaries.indexOf(kind)),
 };
}
let kernel:Engine|null|undefined;
// Only the standalone voice window enables Wasm. Calls elsewhere keep their
// original detector. A failed engine is discarded for the rest of this window.
export function startVoiceKernel(){
 if(kernel===undefined){
  try{kernel=createVoiceKernel();}catch{kernel=null;}
 }
 return !!kernel;
}
export function measuredEnergy(frame:Int16Array){
 if(kernel&&frame.length===320){
  try{
   const value=kernel.energy(frame);
   if(value>=0&&value<=320*32768**2)return value;
  }catch{/* Use the original samples below. */}
  kernel=null;
 }
 let sum=0;
 for(const x of frame)sum+=x*x;
 return sum;
}
export function pitchPeriod(frame:Int16Array,mean:number){
 if(kernel&&frame.length===320){
  try{return kernel.pitch(frame,mean);}catch{kernel=null;}
 }
 return originalPitch(frame,mean);
}
export function pauseLimit(base:number,control:boolean,samples:number,kind:Boundary){
 if(kernel&&Number.isInteger(base)&&base>0&&base<=10000){
  try{
   const ms=kernel.silence(base,control,samples,kind);
   if(ms>0&&ms<=10000)return ms;
  }catch{/* A trap invalidates the instance. */}
  kernel=null;
 }
 // Conservative legacy timing when WebAssembly is unavailable.
 if(kind==='continuation')return Math.max(base,2200);
 if(control&&kind==='thought')return Math.max(base,1800);
 if(!control||samples<25&&kind!=='open'&&kind!=='halt')return base;
 if(kind==='navigation')return 240;
 if(kind==='disclosure')return 380;
 if(kind==='sequence')return 260;
 if(kind==='halt')return 320;
 return Math.max(base,kind==='sentence'?800:1300);
}
