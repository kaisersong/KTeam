import {createHash} from 'node:crypto';
import type {TeamWasm} from '../../protocol/team-plugins.js';

export const moduleLimit=256*1024;
export const resultLimit=512*1024;
export const inputLimit=resultLimit+64*1024;

function invalid():never{throw new Error('team_wasm_invalid');}

export function moduleBytes(source:Pick<TeamWasm,'module'|'sha256'>){
 if(!source.module||source.module.length>4*Math.ceil(moduleLimit/3))invalid();
 const bytes=Buffer.from(source.module,'base64');
 if(!bytes.length||bytes.length>moduleLimit||bytes.toString('base64')!==source.module||
   createHash('sha256').update(bytes).digest('hex')!==source.sha256)invalid();
 return bytes;
}

// The engine validates the original bytes first, inside the disposable child.
// This additional pass admits a small scalar ABI and bounds the resources of each instance.
class Reader{
 offset=0;
 constructor(readonly data:Buffer){}
 get left(){return this.data.length-this.offset;}
 byte(){if(!this.left)invalid();return this.data[this.offset++]!;}
 take(size:number){
  if(size>this.left)invalid();
  const part=this.data.subarray(this.offset,this.offset+size);
  this.offset+=size;
  return part;
 }
 u32(max=0xffff_ffff){
  let value=0;
  for(let i=0;i<5;i++){
   const b=this.byte();
   value+=(b&127)*2**(7*i);
   if(value>max)invalid();
   if(b<128)return value;
  }
  return invalid();
 }
 vector<T>(max:number,item:()=>T){
  return Array.from({length:this.u32(max)},item);
 }
}

function integer(n:number){
 const bytes:number[]=[];
 do{bytes.push((n&127)|(n>127?128:0));n>>>=7;}while(n);
 return bytes;
}

function limits(section:Reader,cap:number){
 // No shared or 64-bit memory. Blood may omit a maximum; add it without changing the signed input.
 const flags=section.byte();
 if(flags>1)invalid();
 const min=section.u32(cap),max=flags===1?section.u32(cap):cap;
 if(min>max)invalid();
 return [1,...integer(min),...integer(max)];
}

const signatures=new Map([
 ['blood_alloc','127,127:127'],
 ['kteam_run_v1','127,127,127,127:127'],
 ['__wasm_call_ctors',':'],
]);
const scalar=(r:Reader)=>{
 const code=r.byte();
 if(code<0x7c||code>0x7f)invalid();
 return code;
};

/** Validate without instantiating or calling any plugin. Never called in the renderer or host. */
export function boundedModule(bytes:Buffer<ArrayBuffer>){
 if(!WebAssembly.validate(bytes))invalid();
 const reader=new Reader(bytes),parts=[reader.take(8)];
 let types:string[]=[],functions:number[]=[],hasMemory=false;
 const required=new Set(['memory','blood_alloc','kteam_run_v1']);
 while(reader.left){
  const id=reader.byte(),r=new Reader(reader.take(reader.u32()));
  let body=r.data;
  switch(id){
   case 0:continue; // No custom names or debugging data enter the executable.
   case 1:
    types=r.vector(2048,()=>{
     if(r.byte()!==0x60)invalid();
     return r.vector(64,()=>scalar(r)).join(',')+':'+r.vector(8,()=>scalar(r)).join(',');
    });
    break;
   case 2:if(r.u32()!==0)invalid();break;
   case 3:functions=r.vector(4096,()=>r.u32());break;
   case 4:{
    const tables=r.vector(1,()=>{
     if(r.byte()!==0x70)invalid();
     return [0x70,...limits(r,4096)];
    });
    body=Buffer.from([tables.length,...tables.flat()]);
    break;
   }
   case 5:
    if(r.u32()!==1)invalid();
    body=Buffer.from([1,...limits(r,512)]); // 32 MiB
    hasMemory=true;
    break;
   case 7:
    r.vector(64,()=>{
     const name=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(r.take(r.u32(128)));
     const kind=r.byte(),index=r.u32();
     if(name==='memory'&&(kind!==2||index!==0))invalid();
     const expected=signatures.get(name);
     if(expected&&(kind!==0||types[functions[index]!]!==expected))invalid();
     required.delete(name);
    });
    break;
   case 6:case 9:case 10:case 11:case 12:
    // Globals, element segments, code and data have already passed the engine validator.
    r.take(r.left);
    break;
   default:invalid(); // Includes automatic start functions and unknown extensions.
  }
  if(r.left)invalid();
  parts.push(Buffer.from([id,...integer(body.length)]),body);
 }
 if(!hasMemory||required.size)invalid();
 const mod=new WebAssembly.Module(Buffer.concat(parts));
 if(WebAssembly.Module.imports(mod).length)invalid();
 return mod;
}
