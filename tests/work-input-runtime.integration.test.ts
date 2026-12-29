import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {readdirSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {realUpstreams} from './helpers/real-upstreams.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';

const gate=()=>{let release!:()=>void;return {promise:new Promise<void>(resolve=>release=resolve),release:()=>release()};};
async function bounded(value:Promise<void>){let timer:NodeJS.Timeout|undefined;try{await Promise.race([value,new Promise<void>((_,reject)=>{timer=setTimeout(()=>reject(Error('provider_gate_timeout')),20000);})]);}finally{clearTimeout(timer);}}
async function until<T>(read:()=>Promise<T|false|undefined>){const deadline=Date.now()+20000;while(Date.now()<deadline){const value=await read();if(value)return value;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('work_input_fixture_timeout');}
async function startProofHost(root:string,configRoot:string,upstream:any):Promise<{close:()=>Promise<void>}>{
 const app=process.env.KTEAM_PACKAGED_APP;if(!app)return startHost({root,upstream});
 const build=join(app,'Contents/Resources/app.asar.unpacked/build');let output='';
 const child=spawn(join(app,'Contents/MacOS/KTeam'),[join(build,'host.cjs')],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1',KTEAM_DATA_DIR:root,KTEAM_MODEL_CONFIG_DIR:configRoot,KTEAM_RUNTIME_ENTRY:join(build,'shared/kteam-runtime.mjs'),KTEAM_NATIVE_CHILD:join(build,'native-child.cjs')},stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',chunk=>output=(output+chunk).slice(-8000));child.stderr.on('data',chunk=>output=(output+chunk).slice(-8000));
 const close=async()=>{if(child.exitCode!==null||child.signalCode!==null)return;child.kill('SIGTERM');await new Promise<void>(resolve=>{const timer=setTimeout(()=>child.kill('SIGKILL'),8000);child.once('exit',()=>{clearTimeout(timer);resolve();});});};
 try{await until(async()=>{if(child.exitCode!==null)throw Error('packaged_host_exited:'+output);try{await hostRequest(root,'kteam-main','/v1/handshake');return true;}catch{return false;}});return {close};}catch(error){await close();throw error;}
}
for(const automatic of [false,true])test(automatic?'ordinary send is automatically understood and appended by the actual runtime without granting approval':'the actual AgentRuntime appends a streaming user correction at its original boundary, persists it and delivers one updated reply for the same task',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'config'),workspace=join(f.root,'workspace'),before=process.env.KTEAM_MODEL_CONFIG_DIR;mkdirSync(configRoot);mkdirSync(workspace);process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
 let host:{close:()=>Promise<void>}|undefined,requests=0,decisionRequests=0;const first=gate(),second=gate(),firstSeen=gate(),secondSeen=gate();let providerSawCorrection=false;
 const provider=createServer(async(req,res)=>{try{let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);if(raw.includes('message_handling_decision')){decisionRequests++;res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: '+JSON.stringify({id:'decision',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta:{role:'assistant',content:JSON.stringify({chosen:'append_0'})},finish_reason:null}]})+'\n\n');res.write('data: '+JSON.stringify({id:'decision',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');res.end('data: [DONE]\n\n');return;}requests++;res.writeHead(200,{'content-type':'text/event-stream'});const write=(content:string)=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta:{role:'assistant',content},finish_reason:null}]})+'\n\n');
 if(requests===1){write('OLD_STREAMING_DRAFT_41');firstSeen.release();await first.promise;}else if(requests===2){providerSawCorrection=JSON.stringify(body.messages).includes('CORRECTED_REQUIREMENT_72');secondSeen.release();await second.promise;res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'write-after-correction',type:'function',function:{name:'write',arguments:JSON.stringify({file_path:join(workspace,'must-not-exist'),content:'must require real approval'})}}]},finish_reason:null}]})+'\n\n');}else{write('UPDATED_FINAL_REPLY_83');}res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta:{},finish_reason:requests===2?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}})+'\n\n');res.end('data: [DONE]\n\n');}catch{res.end();}});
 await new Promise<void>(resolve=>provider.listen(0,'127.0.0.1',resolve));
 try{const core=await sharedRuntime(),config=await core.loadConfig();config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(provider.address() as any).port+'/v1'};config.models.fixture={provider:'openai',model:'fixture-model'};config.defaultModelId='fixture';writeFileSync(join(configRoot,'config.json'),JSON.stringify(config));initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});writeFileSync(join(root,'broker-token'),f.upstream.options.brokerToken,{mode:0o600});writeFileSync(join(root,'kswarm-token'),f.upstream.options.kswarmToken,{mode:0o600});const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:modelIdentity}),member=await coordinator.createMember({name:'补充验收员',modelId:'fixture',requestId:'work-input-runtime'},{requestSource:'user'});await saveBotProfile(f.upstream,store,{botId:member.bot.id,expectedRevision:0,description:'合成资料验证',instructions:'只使用虚构资料',participation:'auto',workspace,followup:false});store.setState('assistant-proactivity',{enabled:false});store.close();host=await startProofHost(root,configRoot,f.upstream.options);const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value)),roomId=member.roomId;
 await api.send({roomId,text:'请给出合成资料答复，稍后本人会补充要求。',id:'msg_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'});await bounded(firstSeen.promise);const work=()=>hostRequest(root,'kteam-main','/v1/teams/'+roomId+'/work'),initial=await until(async()=>{const value=await work();return (value.inputCapabilities as any[])?.[0]?.supported?value:undefined;}),cap=(initial.inputCapabilities as any[])[0],job=(initial.jobs as any[])[0],taskRef=job.task.taskRef;
 const input={roomId,jobId:job.id,id:'msg_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',text:'CORRECTED_REQUIREMENT_72：只提交修订后的最终答复。',token:cap.token,mode:'append'};
 if(automatic){const sent:any=await api.send({roomId,id:input.id,text:input.text});const accepted=await until(async()=>{const view:any=await work();return view.inputReceipts.find((receipt:any)=>receipt.messageId===sent.messageId&&receipt.status==='waiting_boundary');});assert.ok(accepted);assert.equal(((await work()).jobs as any[]).length,1);await api.send({roomId,id:input.id,text:input.text});assert.equal(decisionRequests,1);await assert.rejects(api.send({roomId,id:input.id,text:'different'}));}else{ const accepted:any=await dispatchDesktop(api,'appendWorkInput',[input]);assert.equal(accepted.receipt.status,'waiting_boundary');assert.equal(((await work()).jobs as any[]).length,1);assert.equal((await api.appendWorkInput(input)).reused,true);await assert.rejects(api.appendWorkInput({...input,text:'different'}),/work_input_id_conflict/);await assert.rejects(api.appendWorkInput({...input,id:'msg_cccccccccccccccccccccccccccccccc',token:'forged'}),/work_input_target_changed/);await assert.rejects(hostRequest(root,'kteam-companion','/v1/work-inputs',input),/work_input_forbidden/);}
 first.release();await bounded(secondSeen.promise);assert.equal(providerSawCorrection,true);const injected:any=await api.workInputs(roomId);assert.equal(injected.items[0].status,'injected');assert.ok(injected.items[0].checkpointAt);assert.equal(((await work()).jobs as any[])[0].task.taskRef,taskRef);assert.equal(existsSync(join(workspace,'must-not-exist')),false);
 second.release();const approval=await until(async()=>(await api.toolApprovals()).approvals[0]);let parkState:any,parkReadError:string|undefined;await until(async()=>{const inspect=new DatabaseSync(join(root,'team-extensions.sqlite'),{readOnly:true});try{inspect.exec('PRAGMA busy_timeout=2000');parkState=inspect.prepare("SELECT json_extract(j.value_json,'$.state') AS jobState,json_extract(j.value_json,'$.reason') AS reason,json_extract(j.value_json,'$.currentHandoffId') AS handoffId,json_extract(o.value_json,'$.status') AS status,json_extract(o.value_json,'$.lastError') AS lastError FROM team_jobs j LEFT JOIN product_operations o ON o.id=json_extract(j.value_json,'$.currentHandoffId') WHERE j.id=?").get(job.id);return parkState?.status==='parked';}catch(error){if((error as any)?.errcode===5){parkReadError='SQLITE_BUSY';return false;}throw error;}finally{inspect.close();}}).catch(error=>{throw new Error('work_input_park_failed:'+JSON.stringify({...parkState,parkReadError}),{cause:error});});await host.close();host=await startProofHost(root,configRoot,f.upstream.options);assert.equal(requests,2);assert.equal((await api.workInputs(roomId)).items[0].status,'injected');assert.equal((await api.toolApprovals()).approvals[0].id,approval.id);assert.equal(existsSync(join(workspace,'must-not-exist')),false);await api.decideToolApproval({id:approval.id,expectedHash:approval.hash,decision:'deny'});const delivered=await until(async()=>{const value=await work();return (value.jobs as any[])[0]?.state==='delivered'?value:undefined;});assert.equal((delivered.jobs as any[]).length,1);const messages=(await f.upstream.messages(roomId,0,100)).messages,reply=messages.filter((message:any)=>message.sender.kind==='agent'&&message.sourceRef?.kind==='aimp_reply');assert.equal(messages.filter((message:any)=>message.sourceRef?.act==='escalate').length,1);assert.equal(reply.length,1,JSON.stringify(reply));assert.equal(reply[0].text,'UPDATED_FINAL_REPLY_83');assert.equal(reply[0].sourceRef.taskRef,taskRef);assert.equal((delivered.tasks as any[]).find(task=>task.taskRef===taskRef).artifactVerification.verified,true);assert.equal((await api.workInputs(roomId)).items[0].status,'completed');assert.equal(requests,3);
 await host.close();
 const folder=join(root,'harness');
 const file=readdirSync(folder,{recursive:true,encoding:'utf8'}).find(name=>name.endsWith('memory.sqlite'));
 assert.ok(file);
 const memory=new DatabaseSync(join(folder,file),{readOnly:true});
 try{
  assert.equal(memory.prepare("SELECT count(*) n FROM memory_l0_raw WHERE role='user' AND source='human' AND content=?").get(input.text)!.n,1);
 }finally{memory.close();}
 host=await startProofHost(root,configRoot,f.upstream.options);assert.equal((await api.workInputs(roomId)).items[0].status,'completed');if(automatic){await api.send({roomId,id:input.id,text:input.text});assert.equal(decisionRequests,1);}else assert.equal((await api.appendWorkInput(input)).reused,true);assert.equal(((await work()).jobs as any[]).length,1);assert.equal(requests,3);
 }finally{first.release();second.release();await host?.close();provider.closeAllConnections();await new Promise<void>(resolve=>provider.close(()=>resolve()));if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;await f.close();}
});

test('an upgraded assistant keeps the verified binding and releases a timed-out send through the original main-client receipt only',async()=>{
 const {createHash}=await import('node:crypto');
 const {CollaborationService,LOCAL_HUMAN}=await import('../src/service/collaboration.js');
 const {intentHash}=await import('../src/protocol/aimp.js');
 const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'profile'),before=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(configRoot,{mode:0o700});process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
 let host:{close:()=>Promise<void>}|undefined;
 const calls:string[]=[];
 const provider=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  calls.push(raw.includes('message_handling_decision')?'decision':'answer');
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const choice of [{index:0,delta:{role:'assistant',content:'核验完成。'},finish_reason:null},{index:0,delta:{},finish_reason:'stop'}]){
   res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[choice]})+'\n\n');
  }
  res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
 try{
  const core=await sharedRuntime(),config=await core.loadConfig(),file=join(configRoot,'config.json');
  config.providers.fixture={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(provider.address() as any).port+'/v1'};
  config.models.fixture={provider:'fixture',model:'fixture',runtimeOptions:{contextLimit:131072}};
  config.defaultModelId='fixture';writeFileSync(file,JSON.stringify(config),{mode:0o600});
  const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const {modelId,providerId,protocol,baseUrl,wireModel,runtimeOptions}=core.resolveRuntimeModelBinding(config);
  const fingerprint=hash({modelId,providerId,protocol,baseUrl,wireModel,runtimeOptions});
  const upstream=f.upstream.options;
  initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});
  writeFileSync(join(root,'broker-token'),upstream.brokerToken,{mode:0o600});writeFileSync(join(root,'kswarm-token'),upstream.kswarmToken,{mode:0o600});
  const store=new TeamStore(root);
  const seed=async()=>{
   const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:modelId}),identity:async()=>({model:wireModel,fingerprint})});
   const {botId,roomId}=await coordinator.bootstrap({requestSource:'user'});
   store.setState('assistant-proactivity',{enabled:false});
   const send=(id:string,body:string)=>new CollaborationService(f.upstream).send({aimp:'1.0',id,room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body},
    e=>store.prepareSubmission(e.id,roomId,intentHash(e),e));
   const prior=await send('msg_'+'a'.repeat(32),'先处理上一项。');
   store.completeSubmission('msg_'+'a'.repeat(32),String(prior.messageId));
   const job=store.claim();job.state='blocked';job.reason='handoff_scope_changed';job.activeBotId=botId;store.save(job);
   const envelopeId='msg_'+'b'.repeat(32),body='只核对当前结果。',sent=await send(envelopeId,body);
   const id='message-handling:'+envelopeId,binding=store.binding(botId)!;
   const revision=await coordinator.guardConversation(roomId);
   store.completeSubmission(envelopeId,String(sent.messageId),false,{id,roomId,envelopeId,messageId:sent.messageId,sequence:sent.roomSequence,
    bodyHash:hash(body),roomRevision:revision,settingsRevision:store.settings(roomId)!.revision,bindings:[{botId,revision:binding.revision,fingerprint}],
    targets:[{jobId:job.id,originId:job.originId,botId,state:job.state}],status:'needs_review',reason:'message_handling_failed',createdAt:Date.now()});
   return {roomId,id,binding,messageId:sent.messageId,jobId:job.id};
  };
  const {roomId,id,binding,messageId,jobId}=await seed().finally(()=>store.close());
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  host=await startProofHost(root,configRoot,upstream);
  config.models.fixture.runtimeOptions.contextLimit=524288;writeFileSync(file,JSON.stringify(config));
  assert.equal((await modelIdentity(modelId)).adapter.getCapabilities().contextLimit,524288);
  assert.ok((await api.workInputs(roomId)).ok);
  await host.close();host=await startProofHost(root,configRoot,upstream);
  const view=await api.conversationUpdates({roomId,tail:true,force:true});
  const receipt=view.work.inputReceipts.find((r:any)=>r.id===id);
  assert.ok(receipt?.canRelease);assert.equal(receipt.messageId,messageId);
  const action={id,roomId,expectedRevision:receipt.revision};
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/work-inputs/release',action),/work_input_forbidden/);
  await assert.rejects(api.releaseWorkInput({...action,expectedRevision:0}),/work_input_changed/);
  assert.equal(calls.length,0);
  await dispatchDesktop(api,'releaseWorkInput',[action]);
  await until(async()=>{
   const jobs=(await api.work(roomId)).jobs;
   assert.equal(jobs.find((j:any)=>j.id===jobId).state,'blocked');
   const next=jobs.find((j:any)=>j.originId===messageId);
   if(next?.state==='blocked'||next?.state==='unknown')throw Error(next.reason);
   return next?.state==='delivered';
  });
  await host.close();host=await startProofHost(root,configRoot,upstream);
  assert.equal((await api.releaseWorkInput(action)).reused,true);
  assert.deepEqual(calls,['answer']);
  const messages=(await f.upstream.messages(roomId,0,100)).messages;
  assert.equal(messages.filter((m:any)=>m.sender.kind==='user').length,2);
  assert.equal(messages.filter((m:any)=>m.sender.kind==='agent'&&m.text==='核验完成。').length,1);
  await host.close();host=undefined;
  const saved=new TeamStore(root);
  try{assert.deepEqual(saved.binding(binding.botId),binding);}finally{saved.close();}
 }finally{
  await host?.close();provider.closeAllConnections();await new Promise<void>(done=>provider.close(()=>done()));
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  await f.close();
 }
});
