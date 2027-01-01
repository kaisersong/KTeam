import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,type ChildProcess} from 'node:child_process';
import {join,resolve} from 'node:path';
import {mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {realUpstreams} from './helpers/real-upstreams.js';
import {privateTempDir} from './helpers/private-temp.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';

async function until(check:()=>Promise<boolean>){
 const deadline=Date.now()+60000;
 do{if(await check())return;await delay(50);}while(Date.now()<deadline);
 throw Error('routine host did not reach expected state');
}

test('an admitted routine survives a host crash as unknown without another model request or reply',async t=>{
 const f=await realUpstreams(),cfg=join(f.root,'config');
 // The agent's TMPDIR can be longer than a Unix socket path before host.sock is appended.
 const root=privateTempDir(join(process.platform==='win32'?f.root:'/tmp','kt-run-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const previous={...process.env};
 process.env.KTEAM_MODEL_CONFIG_DIR=cfg;
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 process.env.KTEAM_DISABLE_GLOBAL_PLUGINS='1';
 let calls=0,child:ChildProcess|undefined;
 const model=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  if(raw.includes('ROUTINE_CRASH_TEST')){calls++;return;} // No reply before the process is terminated.
  res.writeHead(400).end();
 });
 const main=(path:string,body?:unknown):Promise<any>=>hostRequest(root,'kteam-main',path,body);
 const start=async()=>{
  const proc=spawn(process.execPath,[resolve('dist/src/cli.js'),'start'],{
   env:{...process.env,KTEAM_DATA_DIR:root,HOME:f.root},stdio:'ignore',
  });
  child=proc;
  await until(async()=>{
   if(proc.exitCode!==null||proc.signalCode)throw Error('host exited');
   try{return (await main('/v1/handshake')).clientId==='kteam-main';}catch{return false;}
  });
  const owner=(await main('/v1/handshake')).ownerEpoch;
  assert.equal((await hostRequest(root,'kteam-companion','/v1/handshake')).ownerEpoch,owner);
  return owner;
 };
 const stop=async(signal:NodeJS.Signals)=>{
  const proc=child;if(!proc||proc.exitCode!==null||proc.signalCode)return;
  await new Promise<void>(done=>{
   const timer=setTimeout(()=>proc.kill('SIGKILL'),8000);
   proc.once('exit',()=>{clearTimeout(timer);done();});
   proc.kill(signal);
  });
 };
 try{
  mkdirSync(cfg,{mode:0o700});
  await new Promise<void>(done=>model.listen(0,'127.0.0.1',done));
  const address=model.address();assert.ok(address&&typeof address!=='string');
  const config=await (await sharedRuntime()).loadConfig();
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+address.port+'/v1'};
  config.models.fixture={provider:'openai',model:'fixture',capabilities:['tools']};config.defaultModelId='fixture';
  writeFileSync(join(cfg,'config.json'),JSON.stringify(config));
  const opts=f.upstream.options;
  initConfig(root,{version:1,brokerUrl:opts.brokerUrl,kswarmUrl:opts.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});
  writeFileSync(join(root,'broker-token'),opts.brokerToken,{mode:0o600});writeFileSync(join(root,'kswarm-token'),opts.kswarmToken,{mode:0o600});
  const data=new TeamStore(root);
  const member=await (async()=>{
   try{
    data.setState('assistant-proactivity',{enabled:false});
    const service=new TeamCoordinator(f.upstream,data,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:modelIdentity});
    return await service.createMember({name:'运行核验员',modelId:'fixture',requestId:'restart-member'},{requestSource:'user'});
   }finally{data.close();}
  })();
  const owner=await start(),{roomId}=member;
  const {routine}=await main('/v1/routines',{roomId,botId:member.bot.id,name:'核验重启',prompt:'ROUTINE_CRASH_TEST',
   schedule:{kind:'once',at:Date.now()+600000},timeZone:'Asia/Shanghai',maxRuns:1,endAt:null,enabled:false,
   expectedRevision:0,requestId:'crash-definition',overlap:'skip'});
  const input={roomId,id:routine.id,expectedRevision:routine.revision,requestId:'crash-occurrence'},trial='/v1/routines/trial';
  await assert.rejects(hostRequest(root,'kteam-companion',trial,input));
  const {jobId}=await main(trial,input);
  await until(async()=>calls>0);
  await stop('SIGKILL');
  assert.ok((await start())>owner);
  const duplicate=await Promise.all([main(trial,input),main(trial,input)]);
  assert.ok(duplicate.every(r=>r.reused&&r.jobId===jobId));
  const view=await main('/v1/routines?roomId='+encodeURIComponent(roomId));
  const row=view.items.find((r:any)=>r.id===routine.id);
  assert.ok(row.needsReview);assert.equal(row.runs.length,1);
  assert.equal(row.runs[0].state,'unknown');assert.equal(row.runs[0].jobId,jobId);
  await stop('SIGTERM');
  const reopened=new TeamStore(root);
  try{
   const run=reopened.operation(reopened.job(jobId).originId);
   assert.equal(run.state,'unknown');assert.equal(run.jobId,jobId);
   assert.equal(run.retryCount,0);
  }finally{reopened.close();}
  assert.equal(calls,1);
  const history=await f.upstream.messages(roomId,0,100);
  assert.equal((history.messages as any[]).filter(m=>m.sourceRef?.kind==='aimp_reply').length,0);
 }finally{
  await stop('SIGKILL');
  model.closeAllConnections();model.close();
  for(const key of ['KTEAM_MODEL_CONFIG_DIR','KTEAM_RUNTIME_ENTRY','KTEAM_DISABLE_GLOBAL_PLUGINS']){
   if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];
  }
  await f.close();
 }
});
