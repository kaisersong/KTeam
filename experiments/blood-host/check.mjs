import {build} from 'esbuild';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import * as reference from '../../dist/src/service/host-decisions.js';
const require=createRequire(import.meta.url);
await build({entryPoints:['experiments/blood-host/adapter.mjs'],platform:'node',bundle:true,format:'cjs',outfile:'build/host-lab/test-adapter.cjs'});
const native=require('../../build/host-lab/test-adapter.cjs');
const raw=require('../../build/host-lab/kernel.node');
let count=0;
function compare(name,...args){
 assert.deepEqual(native[name](...args),reference[name](...args),name+' '+JSON.stringify(args));count++;
}
for(let mask=0;mask<32;mask++){
 const bits=Array.from({length:5},(_,i)=>!!(mask&(1<<i)));
 compare('sourceScope',...bits);
 if(mask<8)for(const name of ['access','submission'])compare(name,...bits.slice(0,3));
}
const states=['reserved','unknown','responded','failed','cancelled'];
for(const prior of states)for(const next of states)compare('settlement',prior,next);
const limits=[0,1,4,5,6,10,20,21,64,1024,2**32,Number.MAX_SAFE_INTEGER];
for(const legacy of [undefined,...limits]){
 for(const configured of [null,...limits])for(const staged of [true,false])compare('allowance',legacy,configured,staged);
 for(const calls of limits)for(const review of [true,false])for(let held=0;held<=4;held++)
  for(let used=0;used<=6;used++)compare('full',calls,legacy,review,held,used);
}
for(const args of [[],[0],[1,1],[8],[6,1,-1,1,0,0],[4,NaN,0],[2,1,0,1,1,0,0]]){
 assert.throws(()=>raw(...args),/invalid_host_decision/);
}
console.log({count});
