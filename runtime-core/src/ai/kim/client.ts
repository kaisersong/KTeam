import {kteamRequestOperation} from '../runtime/kteam-request-accounting.js';
import {request} from 'node:http';
import {z} from 'zod/v3';
import {KIM_MODEL,type KimScores,type KimWindow} from './contracts.js';
import {KIM_SIGNALS,kimBatchResponse,type KimSignals} from './score.js';
import {canonicalKimOrigin} from './config.js';
import {renderKimWindow} from './window.js';
const LIMIT=256000;
/** Native direct HTTP to literal loopback: no proxy env, redirects or remote fallback. */
export class KimDecisionClient {
 private busy=false;
 constructor(private readonly options:{timeoutMs?:number}={}){}
 private async call(origin:string,path:string,body:unknown,signal:AbortSignal,current?:()=>Promise<boolean>):Promise<unknown>{
  signal.throwIfAborted();const timeout=AbortSignal.timeout(this.options.timeoutMs??10000),combined=AbortSignal.any([signal,timeout]);
  try{return await kteamRequestOperation('kim-local',body===undefined?'observation':'routing',async entered=>{
   if(current&&!await current())throw Error('kim_config_changed');
   combined.throwIfAborted();
   return new Promise<unknown>((resolve,reject)=>{
   const data=body===undefined?undefined:JSON.stringify(body);if(data!==undefined&&Buffer.byteLength(data)>512000){reject(Error('kim_request_limit'));return;}
   const req=request(new URL(path,canonicalKimOrigin(origin)),{method:data===undefined?'GET':'POST',agent:false,signal:combined,headers:data===undefined?{}:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}},res=>{
    if(res.statusCode!==200){res.destroy();reject(Error(`kim_http_${res.statusCode}`));return;}
    const parts:Buffer[]=[];let size=0;
    if(Number(res.headers['content-length'])>LIMIT){res.destroy();reject(Error('kim_response_limit'));return;}
    res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>LIMIT){res.destroy();reject(Error('kim_response_limit'));}else parts.push(chunk);});
    res.on('error',()=>reject(Error('kim_unavailable')));res.on('aborted',()=>reject(Error('kim_unavailable')));
    res.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));}catch{reject(Error('kim_invalid_response'));}});
   });
   req.on('error',()=>reject(Error(timeout.aborted&&!signal.aborted?'kim_timeout':signal.aborted?'kim_cancelled':'kim_unavailable')));entered();if(data)req.write(data);req.end();
  });
  });}catch(e){if(timeout.aborted&&!signal.aborted)throw Error('kim_timeout');if(signal.aborted)signal.throwIfAborted();throw e;}
 }
 async health(origin:string,signal:AbortSignal){
  const start=Date.now();
  const raw=z.object({status:z.literal('ok'),model:z.literal(KIM_MODEL),engine:z.string().max(30).optional(),
   variant:z.enum(['v2','v4']).optional()}).safeParse(await this.call(origin,'/health',undefined,signal));
  if(!raw.success)throw Error('kim_service_mismatch');
  return {available:true,model:KIM_MODEL,engine:raw.data.engine,variant:raw.data.variant,latencyMs:Date.now()-start} as const;
 }
 async judge(windows:KimWindow[],origin:string,signal:AbortSignal,signals?:KimSignals[],current?:()=>Promise<boolean>):Promise<(KimScores|null)[]>{
  if(this.busy)throw Error('kim_busy');
  if(windows.length>100||signals&&signals.length!==windows.length)throw Error('kim_input_limit');
  signal.throwIfAborted();this.busy=true;
  try{
   const results:(KimScores|null)[]=[];
   for(let i=0;i<windows.length;i+=8){
    signal.throwIfAborted();
    const texts=windows.slice(i,i+8).map(renderKimWindow);
    // A configured loopback port can be reused by an unrelated application.
    // Send no conversation data until a fresh, body-free probe matches.
    const {variant}=await this.health(origin,signal);
    if(current&&!await current())throw Error('kim_config_changed');
    const sigs=variant==='v4'&&signals?signals.slice(i,i+8).map(s=>KIM_SIGNALS.parse(s)):undefined;
    const response=await this.call(origin,'/decide_batch',{texts,sigs},signal,current);
    const parsed=kimBatchResponse(variant).safeParse(response);
    if(!parsed.success||parsed.data.results.length!==texts.length)throw Error('kim_invalid_response');
    if(!signals&&parsed.data.results.includes(null))throw Error('kim_category_uncertain');
    results.push(...parsed.data.results);
   }
   return results;
  }finally{this.busy=false;}
 }
}
