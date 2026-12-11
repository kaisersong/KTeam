import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {test} from 'node:test';

const script=await import(pathToFileURL(resolve('scripts/ensure-connector-cli.mjs')).href);

test('connector CLI install waits longer after a rejected download and then stops',()=>{
 assert.deepEqual([2,3,4,5,6].map(script.bundledCliRetryDelay),[15000,30000,45000,60000,60000]);
 assert.throws(()=>script.bundledCliRetryDelay(1),/invalid_cli_install_attempt/);
 assert.throws(()=>script.bundledCliRetryDelay(7),/invalid_cli_install_attempt/);
 assert.throws(()=>script.bundledCliRetryDelay(1.5),/invalid_cli_install_attempt/);
});

test('a missing connector binary is installed again after a silent failure and a thrown failure',async()=>{
 const waits:number[]=[];
 let present=false;
 let calls=0;
 await script.installBundledCliUntilPresent({
  present:()=>present,
  install:()=>{calls+=1;if(calls===1)return;if(calls===2)throw Error('installer_crash');present=true;},
  wait:async(ms:number)=>{waits.push(ms);},
 });
 assert.deepEqual(waits,[15000,30000]);
 assert.equal(calls,3);
});

test('a connector download that never produces a binary fails closed',async()=>{
 const waits:number[]=[];
 await assert.rejects(script.installBundledCliUntilPresent({
  present:()=>false,
  install:()=>{},
  wait:async(ms:number)=>{waits.push(ms);},
 }),/bundled_cli_download_failed/);
 assert.deepEqual(waits,[15000,30000,45000,60000,60000]);
});

test('the last connector installer failure is not replaced when the binary is still missing',async()=>{
 await assert.rejects(script.installBundledCliUntilPresent({
  present:()=>false,
  install:()=>{throw Error('cdn_forbidden');},
  wait:async()=>{},
  attempts:1,
 }),/cdn_forbidden/);
});

test('an already present connector binary is not installed again',async()=>{
 let calls=0;
 await script.installBundledCliUntilPresent({
  present:()=>true,
  install:()=>{calls+=1;},
  wait:async()=>{throw Error('waited');},
 });
 assert.equal(calls,0);
});

test('connector install hooks cannot be omitted or widened',async()=>{
 await assert.rejects(script.installBundledCliUntilPresent({present:()=>false,install:()=>{},wait:async()=>{},attempts:0}),/invalid_cli_install_attempt/);
 await assert.rejects(script.installBundledCliUntilPresent({present:()=>false,install:()=>{},wait:async()=>{},attempts:7}),/invalid_cli_install_attempt/);
 await assert.rejects(script.installBundledCliUntilPresent({install:()=>{},wait:async()=>{}}),/invalid_cli_install_hooks/);
});
