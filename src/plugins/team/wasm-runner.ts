import {spawn} from 'node:child_process';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {KTeamError} from '../../errors.js';
import type {TeamWasm} from '../../protocol/team-plugins.js';
import {inputLimit,resultLimit} from './wasm-format.js';

// Only the owner's own entry point can run. No plugin paths, caller-supplied commands,
// model credentials, host settings or renderer scripts are accepted here.
const worker=typeof __dirname==='string'?join(__dirname,'plugin-worker.cjs'):
 fileURLToPath(new URL('./wasm-worker.js',import.meta.url));
const failure=(code:string)=>new KTeamError(code,code==='team_wasm_busy'?429:400);

export class TeamWasmRunner{
 private readonly active=new Set<AbortController>();
 private closed=false;
 close(){
  this.closed=true;
  for(const controller of this.active)controller.abort();
 }
 async run(provider:TeamWasm,input?:string,signal?:AbortSignal){
  if(this.closed||signal?.aborted)throw failure('team_plugin_changed');
  if(this.active.size>=4)throw failure('team_wasm_busy');
  if(input!==undefined&&Buffer.byteLength(input)>inputLimit)throw failure('team_plugin_fields');
  const controller=new AbortController();
  this.active.add(controller);
  const abort=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
  const {module,sha256}=provider;
  try{
   return await this.invoke(JSON.stringify({module,sha256,input}),input===undefined,abort);
  }finally{this.active.delete(controller);}
 }
 private invoke(job:string,check:boolean,signal:AbortSignal){
  const fail=check?'team_wasm_invalid':'team_wasm_failed';
  const env:NodeJS.ProcessEnv={};
  if(process.versions.electron)env.ELECTRON_RUN_AS_NODE='1';
  if(process.platform==='win32')env.SystemRoot=process.env.SystemRoot;
  const child=spawn(process.execPath,[worker],{cwd:dirname(worker),env,windowsHide:true,stdio:['pipe','pipe','ignore']});
  return new Promise<string>((resolve,reject)=>{
   const chunks:Buffer[]=[];
   let size=0,problem='';
   const stop=(code:string)=>{
    problem||=code;
    if(child.pid&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
   };
   const cancel=()=>stop('team_plugin_changed');
   const timeout=setTimeout(()=>stop('team_wasm_timeout'),5000);
   signal.addEventListener('abort',cancel,{once:true});
   child.stdout.on('data',(chunk:Buffer)=>{
    size+=chunk.length;
    if(size>resultLimit)stop(fail);
    else chunks.push(chunk);
   });
   child.once('error',()=>{problem||='team_wasm_unavailable';});
   child.stdout.once('error',()=>stop(fail));
   child.stdin.once('error',()=>stop(fail));
   child.once('close',code=>{
    clearTimeout(timeout);
    signal.removeEventListener('abort',cancel);
    if(problem||code!==0||!size)return reject(failure(problem||(code===124?'team_wasm_timeout':fail)));
    try{
     const output=new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks));
     if(check&&output!=='checked')return reject(failure(fail));
     resolve(output);
    }catch{reject(failure('team_wasm_result'));}
   });
   if(signal.aborted)cancel();
   else child.stdin.end(job);
  });
 }
}
