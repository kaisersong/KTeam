import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHarness} from '../src/runtime/harness.js';
import {harnessLocation} from '../src/runtime/harness-storage.js';
import {nativeTurn,sharedRuntime} from '../src/runtime/native.js';
import {privateTempDir} from './helpers/private-temp.js';

for(const mode of ['slow','stopped','revoked','denied'] as const){
 test('reply and automatic memory extraction have separate cancellation boundaries: '+mode,async()=>{
  const root=privateTempDir(join(tmpdir(),'reply-memory-'));
  const workspace=join(root,'workspace');
  mkdirSync(workspace);
  const before=process.env.KTEAM_MODEL_CONFIG_DIR,entry=process.env.KTEAM_RUNTIME_ENTRY;
  process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'config');
  process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
  const scope={root:join(root,'host'),roomId:'room',botId:'member',profileRevision:1,bindingRevision:1,fingerprint:'fixture'};
  const events:string[]=[],admissions:string[]=[];
  const controller=new AbortController();
  let revoked=false,main=0,extra=0,closed=false,hold=true;
  const server=createServer(async(req,res)=>{
   let body='';
   for await(const part of req)body+=part;
   const memory=body.includes('从以下对话中提取关键记忆点');
   if(memory)extra++;else main++;
   res.writeHead(200,{'content-type':'text/event-stream'});
   const send=(delta:object,finish_reason:string|null)=>res.write('data: '+JSON.stringify({
    id:'fixture',choices:[{index:0,delta,finish_reason}],
   })+'\n\n');
   if(memory&&hold){
    res.on('close',()=>{closed=true;});
    send({role:'assistant',content:'{"summaries":['},null);
    if(mode==='stopped')controller.abort(Error('fixture_stopped'));
    if(mode==='revoked'){revoked=true;res.end('data: [DONE]\n\n');}
    return;
   }
   send({role:'assistant',content:memory?JSON.stringify({summaries:[{kind:'event',summary:'Synthetic event',tags:['test']}]})
    :'Synthetic reply '+main},null);
   send({},'stop');
   res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const counts=()=>{
   const db=new DatabaseSync(join(harnessLocation(scope,workspace).directory,'memory.sqlite'),{readOnly:true});
   try{
    const count=(sql:string)=>Number(db.prepare(sql).get()?.n);
    return {raw:count('SELECT count(*) AS n FROM memory_l0_raw WHERE compacted=0'),
     replies:count("SELECT count(*) AS n FROM memory_l0_raw WHERE role='assistant'"),
     summaries:count('SELECT count(*) AS n FROM memory_l1_extracted')};
   }finally{db.close();}
  };
  const run=async(i:number)=>{
   const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(process.platform==='win32'?60000:30000)]);
   const h=await createHarness({scope,workspace,signal,onTool:e=>events.push(e.type),
    assertCurrent:async()=>{if(revoked)throw Error('fixture_revoked');}});
   return nativeTurn({signal,prepareRuntime:h.prepare,modelId:'fixture',system:'Synthetic system',prompt:'Input '+i,
    maxIterations:1,onRequest:w=>{
     admissions.push(w.kind);
     if(mode==='denied'&&hold&&w.kind==='distill')throw Error('team_budget_exhausted');
    }});
  };
  try{
   const address=server.address();
   assert(address&&typeof address!=='string');
   const core=await sharedRuntime(),config=await core.loadConfig();
   config.providers.openai={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+address.port+'/v1'};
   config.models.fixture={provider:'openai',model:'fixture'};
   config.defaultModelId='fixture';
   await core.saveConfig(config);
   await run(1);await run(2);
   assert.equal(extra,0);
   if(mode==='stopped'||mode==='revoked'){
    await assert.rejects(run(3),mode==='stopped'?/fixture_stopped/:/fixture_revoked/);
    assert.equal(extra,1);
    assert.equal(events.includes('memory_distillation_deferred'),false);
    return;
   }
   assert.equal((await run(3)).text,'Synthetic reply 3');
   assert.equal(controller.signal.aborted,false);
   assert.equal(extra,mode==='denied'?0:1);
   assert.deepEqual(admissions,['chat','chat','chat','distill']);
   assert.equal(events.filter(x=>x==='memory_distillation_deferred').length,1);
   assert.deepEqual(counts(),{raw:6,replies:3,summaries:0});
   hold=false;
   assert.equal((await run(4)).text,'Synthetic reply 4');
   if(mode==='slow')assert.equal(closed,true);
   assert.deepEqual(counts(),{raw:0,replies:4,summaries:1});
   assert.equal(main,4);
   assert.equal(extra,mode==='denied'?1:2);
  }finally{
   server.closeAllConnections();
   await new Promise<void>(r=>server.close(()=>r()));
   if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;
   if(entry===undefined)delete process.env.KTEAM_RUNTIME_ENTRY;else process.env.KTEAM_RUNTIME_ENTRY=entry;
   rmSync(root,{recursive:true,force:true});
  }
 });
}
