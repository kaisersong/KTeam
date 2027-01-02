import {createHash} from 'node:crypto';
import type {TeamWasm} from '../../src/protocol/team-plugins.js';

// Construct a real, deterministic wasm32 library without requiring a compiler on CI.
// The allocator uses a private bump pointer. run copies one result (or the input) to the supplied span.
const natural=(n:number):number[]=>n<128?[n]:[(n&127)|128,...natural(n>>>7)];
const i32=(n:number)=>{
 const bytes=natural(n);
 if(bytes.at(-1)!&64){bytes[bytes.length-1]!|=128;bytes.push(0);}
 return [0x41,...bytes];
};
const vector=(data:number[])=>[...natural(data.length),...data];
const name=(value:string)=>vector([...Buffer.from(value)]);
const section=(id:number,body:number[])=>[id,...vector(body)];
const fn=(ops:number[])=>vector([0,...ops,0x0b]);
const local=(index:number)=>[0x20,index];

export function packagedWasm(bytes:Buffer):TeamWasm{
 return {kind:'wasm',abi:1,sha256:createHash('sha256').update(bytes).digest('hex'),module:bytes.toString('base64')};
}

type Mode='normal'|'missing'|'badSignature'|'imports'|'start'|'large'|'grow'|'overlap'|'trap'|'spin'|'length'|'echo';
export function wasmLibrary(mode:Mode='normal',value:string|Buffer='{"rows":[{"name":"金额","amount":29.75}]}'){
 const output=[...Buffer.from(value)],size=i32(output.length);
 const imported=Number(mode==='imports');
 const alloc=mode==='overlap'?i32(8):[0x23,0,0x23,0,...local(0),0x6a,0x24,0];
 const copy=[...local(2),...i32(0),...size,0xfc,10,0,0,...size];
 const run=mode==='trap'?[0]:mode==='spin'?[3,0x40,12,0,11,...i32(0)]:
  mode==='length'?[...local(3),...i32(1),0x6a]:
  mode==='echo'?[...local(2),...local(0),...local(1),0xfc,10,0,0,...local(1)]:
  mode==='grow'?[...i32(512),0x40,0,0x41,0x7f,0x47,4,0x40,0,11,...copy]:copy;
 const data=Buffer.from([
  0,97,115,109,1,0,0,0,
  ...section(1,[3,0x60,2,127,127,1,127,0x60,4,127,127,127,127,1,127,0x60,0,0]),
  ...(imported?section(2,[1,...name('env'),...name('clock'),0,2]):[]),
  ...section(3,[3,0,1,2]),
  ...section(5,[1,0,...natural(mode==='large'?513:24)]),
  ...section(6,[1,127,1,...i32(4096),11]),
  ...section(7,[3,...name('memory'),2,0,...name('blood_alloc'),0,imported,
   ...name(mode==='missing'?'old':'kteam_run_v1'),0,imported+(mode==='badSignature'?0:1)]),
  ...(mode==='start'?section(8,[2]):[]),
  ...section(10,[3,...fn(alloc),...fn(run),...fn([])]),
  ...section(11,[1,0,...i32(0),11,...vector(output)]),
 ]);
 if(!WebAssembly.validate(data))throw Error('Invalid test module');
 return packagedWasm(data);
}
