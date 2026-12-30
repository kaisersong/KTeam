import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createDesktopAPI,dispatchDesktop,pointSubmissions} from '../desktop/semantic-api.js';
import {hostRequest} from '../src/service/client.js';
import {initProofHost,proofHost} from './helpers/proof-host.js';
import {AssistantDaily} from '../src/service/assistant-daily.js';
import {defaultDaily} from '../src/protocol/assistant-daily.js';
import {dailyBriefPublisher} from '../src/service/assistant-daily-delivery.js';
import {TeamStore} from '../src/service/team-store.js';
import {integrationDefaults} from '../src/service/integration-settings.js';
import {encodeMonoWav} from '../desktop/renderer/src/voice-audio.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {modelIdentity,sharedRuntime} from '../src/runtime/native.js';
import type {InsightStamp,WorkInsightsSnapshot} from '../src/protocol/work-insights.js';
import {realUpstreams} from './helpers/real-upstreams.js';

function version({instanceId,ownerEpoch,generation,version}:InsightStamp){return {instanceId,ownerEpoch,generation,version};}
async function until(read:()=>Promise<WorkInsightsSnapshot>,n:number){
 const end=Date.now()+(process.platform==='win32'?60000:20000);
 let view=await read();
 while(Date.now()<end&&view.state==='running'&&view.work.reduce((s,r)=>s+r.success,0)<n){
  await new Promise(resolve=>setTimeout(resolve,75));
  view=await read();
 }
 return view;
}
test('private host reports actual model transport, actor, results, originals and replay bounds without changing unread',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'config');
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR,runtime=process.env.KTEAM_RUNTIME_ENTRY;
 for(const dir of [root,configRoot])mkdirSync(dir,{mode:0o700});
 process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 let host:Awaited<ReturnType<typeof proofHost>>|undefined;
 let calls=0,transcriptions=0;
 const provider=createServer(async(req,res)=>{
  for await(const _ of req){/* consume the isolated fixture request */}
  if(req.url==='/flash'){
   transcriptions++;
   res.writeHead(200,{'Content-Type':'application/json','X-Api-Status-Code':'20000000'});
   res.end(JSON.stringify({result:{text:'仅供隔离听写测试'}}));
   return;
  }
  calls++;
  const frame={id:'fixture-'+calls,object:'chat.completion.chunk',model:'fixture-wire'};
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const delta of [
   {choices:[{index:0,delta:{role:'assistant',content:'校验完成。'},finish_reason:null}]},
   {choices:[{index:0,delta:{},finish_reason:'stop'}]},
   {choices:[],usage:{prompt_tokens:56,completion_tokens:7,total_tokens:63,prompt_tokens_details:{cached_tokens:40}}},
  ])res.write('data: '+JSON.stringify({...frame,...delta})+'\n\n');
  res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
 try{
  const core=await sharedRuntime(),config=await core.loadConfig();
  config.providers.fixture={protocol:'openai_legacy',apiKey:'fixture-private',baseUrl:'http://127.0.0.1:'+(provider.address() as any).port+'/v1'};
  config.models.fixture={model:'fixture-wire',label:'用量测试',provider:'fixture',capabilities:['tools']};
  config.defaultModelId='fixture';
  writeFileSync(join(configRoot,'config.json'),JSON.stringify(config),{mode:0o600});
  initProofHost(root,f.upstream.options);
  const store=new TeamStore(root);
  const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:modelIdentity});
  const {bot:{id:botId},roomId}=await coordinator.createMember({name:'计量验收员',modelId:'fixture',requestId:'insights-member'},{requestSource:'user'});
  assert.ok(typeof botId==='string'&&botId.length>0);
  store.setState('assistant-proactivity',{enabled:false});
  store.close();
  host=await proofHost(root,configRoot);
  const call=(route:string,value?:unknown)=>hostRequest(root,'kteam-main',route,value);
  const desktop=createDesktopAPI(call);
  const read=()=>dispatchDesktop(desktop,'workInsights',['week']) as Promise<WorkInsightsSnapshot>;
  const first=await read();
  const stamp=version(first);
  assert.equal(first.state,'off');
  const auth={ownerEpoch:stamp.ownerEpoch,instanceId:stamp.instanceId};
  for(const route of ['read','lookup','change'])await assert.rejects(
   hostRequest(root,'kteam-companion','/v1/work-insights/'+route,{...auth,range:'today'}),/insight_forbidden/);
  await assert.rejects(call('/v1/work-insights/read',{range:'week'}),/insight_host_changed/);
  await assert.rejects(call('/v1/work-insights/read',{...auth,range:'week',requestSource:'user'}),/unknown_field/);
  await assert.rejects(desktop.workInsights('unbounded'),/insight_range_invalid/);
  await assert.rejects(desktop.changeWorkInsights({...stamp,action:'enable'}),/insight_confirmation_required/);
  await assert.rejects(desktop.changeWorkInsights({...stamp,action:'enable',confirmed:true,requests:9}),/unknown_field/);
  const enable={...stamp,action:'enable',confirmed:true};
  await desktop.changeWorkInsights(enable);
  await assert.rejects(desktop.changeWorkInsights(enable),/insight_revision_changed/);
  assert.equal((await read()).usage.requests,0);
  assert.equal(calls,0);
  const text='只供本次原工作检索使用的合成文本';
  const input={roomId,id:'msg_'+'4a'.repeat(16),text};
  await desktop.send(input);
  const view=await until(read,1);
  assert.equal(view.state,'running');
  assert.equal(view.activities.direct,1);
  assert.equal(view.activities.point,0);
  assert.equal(view.usage.requests,calls);
  assert.equal(view.usage.requests,1);
  assert.equal(view.usage.reported,1);
  assert.equal(view.usage.input,56);
  assert.equal(view.usage.cached,40);
  assert.equal(view.usage.output,7);
  assert.equal(view.purposes.find(r=>r.purpose==='dialog')?.cached,40);
  assert.equal(view.models[0]?.route,'local');
  assert.equal(view.models[0]?.name,'用量测试');
  assert.equal(view.agents[0]?.name,'计量验收员');
  assert.equal(view.agents[0]?.turns,1);
  assert.equal(view.agents[0]?.requests,1);
  assert.equal(view.work.length,1);
  assert.equal(view.work[0]?.success,1);
  assert.equal(view.work[0]?.origin,'personal');
  assert.equal(view.work[0]?.subject,'unknown');
  for(const secret of [roomId,botId,input.id,text,'fixture-private','fixture-wire','127.0.0.1'])assert.ok(!JSON.stringify(view).includes(secret));
  const query={...version(view),range:'week',subject:'unknown',origin:'personal',outcome:'success'};
  const unseen=async()=>((await desktop.teams()).rooms as any[]).find(r=>r.roomId===roomId)?.unread;
  const before=await unseen();
  assert.equal(before,true);
  const page=await desktop.lookupWorkInsights(query);
  assert.equal(page.items.length,1);
  const focus=page.items[0].position;
  assert.equal((await desktop.lookupWorkInsights({...query,focus})).items[0].title,text);
  assert.deepEqual((await desktop.lookupWorkInsights({...query,focus,outcome:'failed'})).items,[]);
  await assert.rejects(desktop.lookupWorkInsights({...query,focus,cursor:9}),/insight_filter_invalid/);
  assert.equal(await unseen(),before);
  await desktop.send(input);
  const replay=await read();
  assert.equal(replay.activities.direct,1);
  assert.equal(replay.work[0]?.success,1);
  assert.equal(calls,1);

  const settings=await desktop.integrationSettings();
  const {revision}=await desktop.saveIntegrationSettings({expectedRevision:settings.revision,section:'voice',value:{
   ...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'fixture',profiles:{
    fixture:{name:'听写验收',provider:'volcengine',authMode:'api-key',apiKey:'fixture-asr',
     baseUrl:new URL('/flash',config.providers.fixture.baseUrl).href,model:'bigmodel',resourceId:'volc.bigasr.auc_turbo'},
   },
  }});
  const voice=(input:object)=>dispatchDesktop(desktop,'voiceDictation',[input]);
  const {id}=await voice({action:'open'}) as {id:string};
  assert.ok(id);
  const audioBase64=Buffer.from(encodeMonoWav(new Float32Array(1600))).toString('base64');
  const done={action:'finish',id,recording:{audioBase64,mimeType:'audio/wav',expectedRevision:revision}};
  assert.equal((await voice(done) as {text:string}).text,'仅供隔离听写测试');
  await assert.rejects(voice(done),/voice_stream_closed/);
  assert.equal(transcriptions,1);
  await host.close();
  host=await proofHost(root,configRoot);
  await assert.rejects(desktop.lookupWorkInsights(query),/insight_host_changed/);
  const restarted=await read();
  assert.equal(restarted.state,'running');
  assert.equal(restarted.usage.requests,1);
  assert.equal(restarted.activities.dictation,1);
  await assert.rejects(voice(done),/voice_stream_closed/);
  assert.equal(transcriptions,1);
  assert.equal(restarted.work[0]?.success,1);
  const point=pointSubmissions(call);
  await point.send({roomId,id:'msg_'+'bc'.repeat(16),text:'随处问的第二个独立请求'});
  const after=await until(read,2);
  assert.equal(after.activities.direct,1);
  assert.equal(after.activities.point,1);
  assert.equal(after.work[0]?.success,2);
  assert.equal(after.usage.cached,80);
  const db=new DatabaseSync(join(root,'team-extensions.sqlite'),{readOnly:true});
  try{
   const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE '%_totals' OR name LIKE 'summary_%')").all();
   assert.equal(tables.length,8);
   for(const table of tables){
    const data=JSON.stringify(db.prepare('SELECT * FROM '+table.name).all());
    for(const secret of [text,'仅供隔离听写测试',audioBase64,roomId,botId,input.id,'用量测试','127.0.0.1','计量验收员','fixture-'])assert.ok(!data.includes(secret));
   }
  }finally{db.close();}
  const board=JSON.stringify(await desktop.statusBoard());
  for(const field of ['workInsights','cacheCovered','eligibleInput','cached','proactiveCount'])assert.ok(!board.includes('"'+field+'":'));
  const revoked=new TeamStore(root);
  try{revoked.setState('deleted-conversation:'+roomId,true);}finally{revoked.close();}
  assert.deepEqual((await desktop.lookupWorkInsights({...query,...version(after),focus})).items,[]);
  assert.equal((await read()).work[0]?.success,2);
  await desktop.changeWorkInsights({...version(after),action:'clear',confirmed:true});
  assert.equal((await read()).usage.requests,0);
  await assert.rejects(desktop.lookupWorkInsights({...query,...version(after)}),/insight_revision_changed/);
  assert.equal(calls,2);
 }finally{
  await host?.close();
  provider.closeAllConnections();
  await new Promise<void>(resolve=>provider.close(()=>resolve()));
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  if(runtime===undefined)delete process.env.KTEAM_RUNTIME_ENTRY;else process.env.KTEAM_RUNTIME_ENTRY=runtime;
  await f.close();
 }
});

test('one authenticated briefing with multiple items produces exactly one proactive delivery across refresh and reopen',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host');
 mkdirSync(root,{mode:0o700});
 let store=new TeamStore(root),daily:AssistantDaily|undefined;
 try{
  const stats=store.startInsights();
  stats.change({...stats.read('today'),action:'enable',confirmed:true});
  const coordinator=new TeamCoordinator(f.upstream,store,1,{
   catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'}),
  });
  const agent=await coordinator.bootstrap({requestSource:'user'});
  const source={kind:'mail' as const,id:'synthetic',account:'synthetic',label:'fixture@example.test',revision:'1'};
  const now=Date.now(),slot=new Date(now).toISOString().slice(11,16);
  store.setState('assistant-daily-plan',{revision:1,skips:[],changedAt:now-65000,config:{
   ...defaultDaily('UTC'),sources:[source],schedule:{morning:slot,midday:null,evening:null},
  }});
  const publish=dailyBriefPublisher(f.upstream,store,coordinator,()=>agent,1);
  const items=[1,2,3].map(i=>({source,id:'synthetic-'+i,title:'Synthetic title '+i,
    detail:'Private fixture details',observedAt:now,urgent:true}));
  daily=new AssistantDaily(store,{
   catalog:async()=>({sources:[source],yzjAvailable:false}),current:async()=>true,
   scan:async()=>({items,partial:false}),newsSource:async()=>assert.fail('not a news plan'),original:async()=>({url:undefined}),
  },()=>agent.roomId,()=>now,async()=>{},publish);
  await daily.refresh();
  const second=await daily.refresh();
  assert.equal(second.briefs[0]?.delivery,'sent');
  assert.equal(second.briefs[0]?.items.length,3);
  const view=stats.read('all');
  assert.equal(view.work.length,1);
  assert.equal(view.work[0]?.origin,'proactive');
  assert.equal(view.work[0]?.subject,'writing');
  assert.equal(view.work[0]?.success,1);
  assert.equal(view.activities.direct,0);
  assert.equal(view.usage.requests,0);
  assert.doesNotMatch(JSON.stringify(view),/Synthetic|Private|fixture|example/);
  await daily.close();daily=undefined;
  store.close();store=new TeamStore(root);
  assert.deepEqual(store.startInsights().read('all').work,view.work);
 }finally{await daily?.close();store.close();await f.close();}
});

test('newer summary data is gated for the whole desktop API while the normal host stays available',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'config');
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 let host:Awaited<ReturnType<typeof proofHost>>|undefined;
 try{
  for(const dir of [root,configRoot])mkdirSync(dir,{mode:0o700});
  process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
  initProofHost(root,f.upstream.options);
  const store=new TeamStore(root);
  store.setState('assistant-proactivity',{enabled:false});
  const stats=store.startInsights();
  stats.change({...stats.read('all'),action:'enable',confirmed:true});
  stats.begin({purpose:'dialog',retry:false,agent:'fixture'})!({input:12,output:3,cached:7});
  const view=stats.read('today');
  store.close();
  const db=new DatabaseSync(join(root,'team-extensions.sqlite'));
  try{db.exec('UPDATE summary_control SET version=version+1');}finally{db.close();}
  host=await proofHost(root,configRoot);
  const api=createDesktopAPI((p,v)=>hostRequest(root,'kteam-main',p,v));
  const {instanceId,ownerEpoch}=await hostRequest(root,'kteam-main','/v1/handshake');
  const stamp={instanceId,ownerEpoch,generation:view.generation,version:view.version+1};
  await assert.rejects(api.workInsights('today'),/client_upgrade_required/);
  await assert.rejects(api.lookupWorkInsights({...stamp,range:'today',subject:'unknown',outcome:'success'}),/client_upgrade_required/);
  await assert.rejects(api.changeWorkInsights({...stamp,action:'pause',confirmed:true}),/client_upgrade_required/);
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/work-insights/read',{...stamp,range:'week'}),/insight_forbidden/);
  assert.ok(await api.inbox());
  await host.close();host=undefined;
  const restored=new DatabaseSync(join(root,'team-extensions.sqlite'));
  try{restored.exec('UPDATE summary_control SET version=version-1');}finally{restored.close();}
  host=await proofHost(root,configRoot);
  const recovered=await api.workInsights('all') as WorkInsightsSnapshot;
  assert.equal(recovered.state,'running');
  assert.deepEqual(recovered.usage,view.usage);
 }finally{
  await host?.close();
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  await f.close();
 }
});
