import type {KTeamUsage} from './kteam-usage.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID,createHash} from 'node:crypto';
export type RequestKind='chat'|'routing'|'retry'|'embedding'|'distill'|'tool-web'|'observation';
export interface RequestWitness {version:1;attemptId:string;logicalCallId:string;kind:RequestKind;adapter:string;attempt:number;phase:'reserved'|'responded'|'unknown';status?:number;requestDigest?:string}
type Receipt=(usage?:KTeamUsage)=>void;
interface Scope {
 kind:RequestKind;
 observe:(witness:RequestWitness)=>Promise<void>|void;
 beginUsage?:(attempt:{kind:RequestKind;adapter:string;retry:boolean})=>Receipt|undefined;
}
interface Logical {id:string;attempt:number;started:number;finish?:Receipt}
const logicalCalls=new AsyncLocalStorage<Logical>();
function finish(stream:Logical,value?:KTeamUsage){
 const receipt=stream.finish;
 stream.finish=undefined;
 // Accounting is optional. It cannot make the SDK retry a completed request.
 try{receipt?.(value);}catch{/* observer is isolated from provider flow */}
}
export function kteamTerminalUsage(value?:KTeamUsage){
 const stream=logicalCalls.getStore();
 if(stream)finish(stream,value);
}
export function kteamLogicalStream<T>(start:()=>AsyncIterable<T>):AsyncIterable<T>{
 return {[Symbol.asyncIterator](){
  const logical:Logical={id:randomUUID(),attempt:0,started:0};
  const iterator=logicalCalls.run(logical,()=>start()[Symbol.asyncIterator]());
  return {
   next:()=>logicalCalls.run(logical,async()=>{
    try{const result=await iterator.next();if(result.done)finish(logical);return result;}
    catch(error){finish(logical);throw error;}
   }),
   return:()=>logicalCalls.run(logical,async()=>{
    try{return iterator.return?await iterator.return():{done:true as const,value:undefined};}
    finally{finish(logical);}
   }),
  };
 }};
}
function started(scope:Scope,kind:RequestKind,adapter:string,logical?:Logical){
 if(!scope.beginUsage||kind==='tool-web'||kind==='observation')return;
 try{
  const stream=kind==='embedding'?undefined:logical;
  if(stream)finish(stream);
  const receipt=scope.beginUsage({kind,adapter,retry:stream?stream.started++>0:false});
  if(stream)stream.finish=receipt;
  else receipt?.();
 }catch{/* observation must not affect the request */}
}
const scopes=new AsyncLocalStorage<Scope>(),physical=new AsyncLocalStorage<boolean>();
export function withKTeamRequestScope<T>(scope:Scope,work:()=>T):T{return scopes.run(scope,work);}
export function withKTeamRequestKind<T>(kind:RequestKind,work:()=>T):T{const scope=scopes.getStore();return scope?scopes.run({...scope,kind},work):work();}
export const isKTeamPhysicalRequest=()=>physical.getStore()===true;
/** Installed only at host-owned provider boundaries; never read classifications from headers or model input. */
export function kteamRequestFetch(adapter:string,transport:typeof fetch,kind?:RequestKind):typeof fetch{

 return async(input,init)=>{
  const scope=scopes.getStore();if(!scope||physical.getStore())return transport(input,init);
  const logical=logicalCalls.getStore(),attempt=logical?++logical.attempt:1,category=kind??scope.kind;
  const requestDigest=createHash('sha256').update(JSON.stringify([typeof input==='string'?input:input instanceof URL?input.href:input.url,init?.method??(input instanceof Request?input.method:'GET'),typeof init?.body==='string'?init.body:init?.body==null?'':'unavailable-stream'])).digest('hex');
  const witness:RequestWitness={requestDigest,version:1,attemptId:randomUUID(),logicalCallId:logical?.id??randomUUID(),kind:attempt>1&&['chat','routing','distill'].includes(category)?'retry':category,adapter,attempt,phase:'reserved'};
  // Persist admission before physical entry. Observer failure cannot enter transport.
  await scope.observe(Object.freeze({...witness}));
  try{
   const pending=physical.run(true,()=>transport(input,init));
   started(scope,category,adapter,logical);
   const response=await pending;
   await scope.observe(Object.freeze({...witness,phase:'responded',status:response.status}));
   return response;
  }
  catch(error){await scope.observe(Object.freeze({...witness,phase:'unknown'}));throw error;}
 };
}

export async function kteamRequestOperation<T>(adapter:string,kind:RequestKind,work:(entered:()=>void)=>Promise<T>):Promise<T>{const scope=scopes.getStore();if(!scope)return work(()=>{});const witness:RequestWitness={version:1,attemptId:randomUUID(),logicalCallId:randomUUID(),kind,adapter,attempt:1,phase:'reserved'};await scope.observe(witness);let observed=false;try{const result=await work(()=>{if(!observed){observed=true;started(scope,kind,adapter);}});await scope.observe({...witness,phase:'responded'});return result;}catch(error){await scope.observe({...witness,phase:'unknown'});throw error;}}
