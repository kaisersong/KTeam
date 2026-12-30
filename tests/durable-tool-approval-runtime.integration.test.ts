import {processGroup} from '../src/runtime/platform-process.js';
import {nodeFixtureCommand} from './helpers/node-command.js';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {spawn,execFileSync} from 'node:child_process';
import {powershellPath} from '../src/runtime/platform-process.js';
import {createServer} from 'node:http';
import {realUpstreams} from './helpers/real-upstreams.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {toolLifecycle} from '../src/service/tool-lifecycle.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI} from '../desktop/semantic-api.js';
async function until<T>(read:()=>Promise<T|false|undefined>){const end=Date.now()+(20000*(process.platform==='win32'?3:1));while(Date.now()<end){const value=await read();if(value)return value;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('artifact_fixture_timeout');}
async function proofHost(root:string,configRoot:string,upstream:any){const app=process.env.KTEAM_PACKAGED_APP;const build=app?join(app,'Contents/Resources/app.asar.unpacked/build'):resolve('dist/src');let output='';const child=spawn(app?join(app,'Contents/MacOS/KTeam'):process.execPath,app?[join(build,'host.cjs')]:[resolve('dist/src/cli.js'),'start'],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1',KTEAM_DATA_DIR:root,KTEAM_MODEL_CONFIG_DIR:configRoot,KTEAM_RUNTIME_ENTRY:app?join(build,'shared/kteam-runtime.mjs'):resolve('build/shared/kteam-runtime.mjs'),KTEAM_NATIVE_CHILD:app?join(build,'native-child.cjs'):resolve('dist/src/runtime/native-child.js')},stdio:['ignore','pipe','pipe']});child.stdout.on('data',data=>output=(output+data).slice(-8000));child.stderr.on('data',data=>output=(output+data).slice(-8000));const close=async()=>{if(child.exitCode!==null||child.signalCode!==null)return;child.kill('SIGTERM');await new Promise<void>(resolve=>{const timer=setTimeout(()=>child.kill('SIGKILL'),8000);child.once('exit',()=>{clearTimeout(timer);resolve();});});};try{await until(async()=>{if(child.exitCode!==null)throw Error('artifact_host_exited:'+output);try{await hostRequest(root,'kteam-main','/v1/handshake');return true;}catch{return false;}});return {close,crash:async()=>{if(child.exitCode!==null||child.signalCode!==null)return;child.kill('SIGKILL');await new Promise<void>(resolve=>child.once('exit',()=>resolve()));}};}catch(error){await close();throw error;}}
for(const scenario of ['allow_once','deny','allow_always','allow_directory','directory-routine','new-deny','profile','pause','expiry','expiry-inspected','model','context-window','target','crash'])test(`independent original host verifies durable ${scenario} after restart without replaying a completed file tool or permission hook`,async()=>{
 const expires=scenario==='expiry'||scenario==='expiry-inspected';
 const decision=scenario==='directory-routine'?'allow_directory_routine':['allow_once','deny','allow_always','allow_directory'].includes(scenario)?scenario:'allow_once';
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'config'),workspace=join(f.root,'workspace');
 for(const path of [root,configRoot,workspace])mkdirSync(path,{mode:0o700});
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
 const first=join(workspace,'first.txt'),second=join(workspace,'second.txt'),hooks=join(workspace,'hooks.txt');
 let failure:unknown;let requests=0,history='',host:{close:()=>Promise<void>;crash:()=>Promise<void>}|undefined;
 const provider=createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;requests++;history=raw;
  const call=(index:number,id:string,file_path:string,content:string)=>({index,id,type:'function',function:{name:'write',arguments:JSON.stringify({file_path,content})}});
  const routine=scenario==='directory-routine'?[...Array.from({length:8},(_,index)=>call(index+2,'routine-'+index,join(workspace,'nested','file-'+index+'.txt'),'ROUTINE_'+index)),{index:10,id:'routine-git',type:'function',function:{name:'bash',arguments:JSON.stringify({command:'git status --porcelain',workdir:workspace})}}]:[];
  const delta=requests===1?{role:'assistant',tool_calls:[call(0,'first',first,'ACTUAL_FIRST'),call(1,'second',second,'ACTUAL_SECOND'),...routine]}:
   expires&&requests===2?{role:'assistant',tool_calls:[call(0,'fresh',second,'FRESH_REVIEW')]}:
   {role:'assistant',content:'已核对实际工具结果。'};
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const chunk of [{choices:[{index:0,delta,finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5}}])res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',...chunk})+'\n\n');res.end('data: [DONE]\n\n');
 });await new Promise<void>(resolve=>provider.listen(0,'127.0.0.1',resolve));
 const cleanup=async()=>{
  try{
   await host?.close();
   provider.closeAllConnections();
   await new Promise<void>(resolve=>provider.close(()=>resolve()));
   if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
   else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
   await f.close();
  }catch(error){
   if(failure)throw new AggregateError([failure,error],'artifact_test_and_cleanup_failed: '+String(failure)+'; cleanup: '+String(error));
   throw error;
  }
 };
 try{
  if(scenario==='directory-routine')execFileSync('git',['init','--quiet',workspace]);
  const core=await sharedRuntime(),config=await core.loadConfig();config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(provider.address() as any).port+'/v1'};config.models.fixture={provider:'openai',model:'fixture'};config.defaultModelId='fixture';await core.saveConfig(config);
  writeFileSync(join(configRoot,'settings.json'),JSON.stringify({permissions:{allow:['write:'+first]}}));
  const plugin=join(workspace,'.kteam/plugins/approval-proof');mkdirSync(plugin,{recursive:true});const hookScript=join(plugin,'proof.cjs');writeFileSync(hookScript,"require('node:fs').appendFileSync(process.argv[2],process.argv[3]);if(process.argv[4]==='wait')setTimeout(()=>{},30000);");writeFileSync(join(plugin,'plugin.json'),JSON.stringify({name:'approval-proof',version:'1.0.0',hooks:[{events:['PreToolUse'],matcher:'write',command:nodeFixtureCommand(hookScript,hooks,'P')},{events:['PermissionRequest'],matcher:'write',command:nodeFixtureCommand(hookScript,hooks,'A',scenario==='crash'?'wait':'done')}]}));
  initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});writeFileSync(join(root,'broker-token'),f.upstream.options.brokerToken,{mode:0o600});writeFileSync(join(root,'kswarm-token'),f.upstream.options.kswarmToken,{mode:0o600});
  const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:modelIdentity}),member=await coordinator.createMember({name:'持久批准验收员',modelId:'fixture',requestId:'durable-approval'},{requestSource:'user'});await saveBotProfile(f.upstream,store,{botId:member.bot.id,expectedRevision:0,description:'仅合成资料',instructions:'核对原工具结果',participation:'auto',workspace,followup:false});store.setState('assistant-proactivity',{enabled:false});store.close();
  host=await proofHost(root,configRoot,f.upstream.options);const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));await api.send({roomId:member.roomId,text:'先写第一个虚构文件，再审核第二个文件。',id:'msg_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'});
  const approval=await until(async()=>{const pending=(await api.toolApprovals()).approvals[0];if(pending)return pending;const job=(await api.work(member.roomId)).jobs[0];if(job&&['blocked','unknown','delivered','stopped'].includes(job.state))throw Error('durable_fixture_ended_before_approval:'+JSON.stringify({state:job.state,reason:job.reason,failure:job.failure,requests,first:existsSync(first),hooks:existsSync(hooks)?readFileSync(hooks,'utf8'):null}));return undefined;});
  await until(async()=>{const job=(await api.work(member.roomId)).jobs.find((j:any)=>j.id===approval.jobId);if(job&&['blocked','unknown'].includes(job.state))throw Error(JSON.stringify(job));return job?.state==='waiting';});
  assert.equal(requests,1);assert.equal(readFileSync(first,'utf8'),'ACTUAL_FIRST');assert.equal(existsSync(second),false);assert.equal(readFileSync(hooks,'utf8'),'P');
  const taskRef=(await f.upstream.aimp(member.roomId,'tasks')).tasks[0].taskRef;
  await host.close();host=await proofHost(root,configRoot,f.upstream.options);
  const restored=await until(async()=>(await api.toolApprovals()).approvals[0]);assert.equal(restored.id,approval.id);assert.equal(restored.hash,approval.hash);assert.equal(requests,1);
  if(scenario==='allow_once'){
   assert.ok(restored.expiresAt-restored.createdAt>=24*3600000-60_000,'a durable confirmation survives overnight');
   const notification=(name:string,value?:unknown):Promise<any>=>hostRequest(root,'kteam-main','/v1/desktop-notifications/'+name,value);
   await notification('settings',{expectedRevision:0,enabled:true});
   await notification('pending');
   await new Promise(resolve=>setTimeout(resolve,2100));
   const pending=await notification('pending');
   const item=pending.items.find((row:any)=>row.key==='approval:'+approval.id);
   assert.ok(item,'a freshly restored waiting approval should be eligible for desktop notification');
   const notice=await notification('claim',item);
   assert.equal(notice.claimed,true);
   assert.equal((await notification('locate',{id:notice.id})).navigation.approvalId,approval.id);
  }
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/tool-approvals/decide',{id:approval.id,expectedHash:approval.hash,decision}),/app_settings_forbidden/);
  assert.equal((await api.toolApprovals()).approvals.find((item:any)=>item.id===approval.id)?.hash,approval.hash);assert.equal(existsSync(second),false);
  await assert.rejects(api.decideToolApproval({id:approval.id,expectedHash:'stale',decision}),/tool_approval_changed/);
  if(['new-deny','profile','pause','expiry','expiry-inspected','model','target'].includes(scenario)){
   if(scenario==='target')writeFileSync(second,'MANUAL_CHANGE_BEFORE_DECISION');
   if(scenario==='new-deny')writeFileSync(join(configRoot,'settings.json'),JSON.stringify({permissions:{deny:['write'],allow:['write:'+first]}}));
   if(scenario==='profile')await api.saveBot({botId:member.bot.id,expectedRevision:1,description:'changed',instructions:'new scope',participation:'auto',workspace,followup:false});
   if(scenario==='pause')await api.pause(member.roomId);
   if(expires){
    await host.close();
    const expired=new TeamStore(root);
    try{
     const card=expired.operation(approval.id);
     expired.saveOperation({...card,expiresAt:Date.now()-1},card.revision);
     if(scenario==='expiry-inspected'){
      assert.equal(toolLifecycle(expired,{id:card.id,roomId:member.roomId}).record.status,'expired');
      assert.equal(expired.operation(card.id).reason,'expired');
     }
    }finally{expired.close();}
    host=await proofHost(root,configRoot,f.upstream.options);
   }
   if(scenario==='model'){
    const current=await core.loadConfig();
    current.models.fixture.model='changed-model';
    await core.saveConfig(current);
   }
   await assert.rejects(api.decideToolApproval({id:approval.id,expectedHash:approval.hash,decision:'allow_always'}),/tool_approval_changed|tool_approval_expired|handoff_scope_changed|model_binding_changed/);
   await host.close();host=await proofHost(root,configRoot,f.upstream.options);
   if(expires){
    const work=await until(async()=>{const current=await api.work(member.roomId);return current.recovery?.canContinue&&current;});
    assert.equal(work.recentApprovals.find((item:any)=>item.id===approval.id)?.status,'expired');
    assert.equal(work.recovery.approvalExpired,true);
    assert.equal(work.recovery.jobId,approval.jobId);
    assert.equal(requests,1);assert.equal(existsSync(second),false);
    const roomId=member.roomId,jobId=approval.jobId;
    const detail=async()=>(await api.workRecord({roomId,jobId,part:'summary'})).job;
    const {expiredApproval}=await detail();
    assert.match(expiredApproval,/^[a-f0-9]{64}$/);
    await host.close();
    const historyStore=new TeamStore(root);
    try{
     // Move the original beyond both the 20-row page and the 100 latest roots.
     for(let i=0;i<102;i++){
      const id='subsequent-'+i;
      historyStore.enqueue(id,roomId,'message-'+i);
      historyStore.save({...historyStore.job(id),state:'delivered'});
     }
    }finally{historyStore.close();}
    host=await proofHost(root,configRoot,f.upstream.options);
    assert.ok(!(await api.workRecords({roomId})).jobs.some((job:any)=>job.id===jobId));
    assert.equal((await detail()).expiredApproval,expiredApproval);
    const request={roomId,jobId,requestId:'history-recovery'};
    await assert.rejects(api.recoverWork(request),/recovery_superseded/);
    await assert.rejects(api.recoverWork({...request,expiredApproval:'unrelated'}),/recovery_unavailable/);
    const [one,two]=await Promise.all(['first','second'].map(requestId=>api.recoverWork({...request,requestId,expiredApproval})));
    assert.equal(one.jobId,two.jobId);assert.notEqual(one.reused,two.reused);
    const fresh=await until(async()=>{
     const current=await api.work(roomId),job=current.jobs.find((item:any)=>item.id===one.jobId);
     if(['blocked','unknown','stopped','delivered'].includes(job?.state))throw Error(JSON.stringify([job.state,job.reason,job.failure,requests]));
     return job?.state==='waiting'&&current.approvals.find((item:any)=>item.jobId===one.jobId);
    });
    assert.notEqual(fresh.id,approval.id);assert.notEqual(fresh.hash,approval.hash);
    assert.equal(existsSync(second),false);assert.equal(readFileSync(hooks,'utf8'),'P');
    await assert.rejects(api.decideToolApproval({id:approval.id,expectedHash:approval.hash,decision:'allow_once'}),/tool_approval_expired/);
    assert.equal(existsSync(second),false);
    await api.decideToolApproval({id:fresh.id,expectedHash:fresh.hash,decision:'allow_once'});
    await until(async()=>(await detail()).continued?.state==='delivered');
    assert.equal((await detail()).expiredApproval,undefined);
    assert.equal(readFileSync(first,'utf8'),'ACTUAL_FIRST');assert.equal(readFileSync(second,'utf8'),'FRESH_REVIEW');
    assert.equal(requests,3);assert.equal((await api.toolApprovals()).approvals.length,0);return;
   }
   assert.equal(requests,1);assert.equal(readFileSync(first,'utf8'),'ACTUAL_FIRST');if(scenario==='target')assert.equal(readFileSync(second,'utf8'),'MANUAL_CHANGE_BEFORE_DECISION');else assert.equal(existsSync(second),false);assert.equal(readFileSync(hooks,'utf8'),'P');assert.equal((await api.toolPermissions()).permissions.length,0);return;
  }
  if(scenario==='context-window'){
   const current=await core.loadConfig();
   current.models.fixture.runtimeOptions={contextLimit:524288};
   await core.saveConfig(current);
   assert.equal(core.resolveRuntimeModelBinding(await core.loadConfig()).runtimeOptions.contextLimit,524288);
  }
  await api.decideToolApproval({id:approval.id,expectedHash:approval.hash,decision});assert.equal((await api.decideToolApproval({id:approval.id,expectedHash:approval.hash,decision})).reused,true);
  if(scenario==='crash'){
   await until(async()=>existsSync(hooks)&&readFileSync(hooks,'utf8')==='PA');
   // Observe the approval and its process owner in one snapshot while the host is writing.
   const before=new DatabaseSync(join(root,'team-extensions.sqlite'),{readOnly:true});
   let running;
   try{
    before.exec('PRAGMA busy_timeout=5000; BEGIN');
    assert.equal(before.prepare("SELECT json_extract(value_json,'$.status') AS status FROM product_operations WHERE id=?").get(approval.id)?.status,'executing');
    const rows=before.prepare("SELECT value_json FROM product_operations WHERE id LIKE 'harness-process:%'").all();
    running=rows.map((row:any)=>JSON.parse(row.value_json)).filter((item:any)=>item.state==='running');
    before.exec('COMMIT');
   }finally{before.close();}
   assert.ok(running.length,'executing permission hook must have a recorded original process owner');
   const ownedPids=[...new Set<number>(running.flatMap((item:any)=>processGroup(item.pid).map(member=>member.pid)))];
   assert.ok(ownedPids.length);
   await host.crash();
   const drained=Date.now()+(10000*(process.platform==='win32'?3:1));let remaining:number[]=[];do{remaining=ownedPids.filter(pid=>{try{process.kill(pid,0);return true;}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;return false;}});if(!remaining.length)break;await new Promise(resolve=>setTimeout(resolve,50));}while(Date.now()<drained);if(remaining.length&&process.platform==='win32'){const facts=execFileSync(powershellPath(),['-NoProfile','-NonInteractive','-Command',`Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -in @(${remaining.join(',')}) } | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress`],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000});assert.fail('host crash must physically reap the recorded hook tree: '+facts);}assert.deepEqual(remaining,[],'host crash must physically reap the recorded hook tree');
   host=await proofHost(root,configRoot,f.upstream.options);
   const job=await until(async()=>{const value=(await api.work(member.roomId)).jobs.find((j:any)=>j.id===approval.jobId);return value?.state==='unknown'?value:undefined;});
   assert.equal(job.reason,'host_restarted_result_unknown');assert.equal(requests,1);assert.equal(existsSync(second),false);assert.equal(readFileSync(hooks,'utf8'),'PA');assert.equal((await api.toolApprovals()).approvals.length,0);return;
  }
  await until(async()=>{const job=(await api.work(member.roomId)).jobs.find((j:any)=>j.id===approval.jobId);if(job&&['blocked','unknown','stopped'].includes(job.state))throw Error(JSON.stringify(job));return job?.state==='delivered';});
  if(decision==='deny'||scenario==='allow_once'){
   const job=(await api.work(member.roomId)).jobs.find((item:any)=>item.id===approval.jobId);
   const denied=job.toolTrace.filter((event:any)=>event.permissionDenied);
   assert.deepEqual(denied.map((event:any)=>[event.type,event.name,event.state]),
    decision==='deny'?[['tool_finished','write','failed']]:[]);
  }
  assert.equal(requests,2);assert.equal(readFileSync(first,'utf8'),'ACTUAL_FIRST');assert.equal(existsSync(second),decision!=='deny');if(decision!=='deny')assert.equal(readFileSync(second,'utf8'),'ACTUAL_SECOND');assert.equal(readFileSync(hooks,'utf8'),scenario==='directory-routine'?'P'.repeat(10):decision==='deny'?'P':['allow_always','allow_directory','allow_directory_routine'].includes(decision)?'PP':'PAP');
  if(scenario==='directory-routine'){for(let index=0;index<8;index++)assert.equal(readFileSync(join(workspace,'nested','file-'+index+'.txt'),'utf8'),'ROUTINE_'+index);const job=(await api.work(member.roomId)).jobs.find((job:any)=>job.id===approval.jobId);assert.equal(job.state,'delivered');assert.ok(job.toolTrace.some((event:any)=>event.name==='bash'&&event.state==='completed'));}
  const tasks=(await f.upstream.aimp(member.roomId,'tasks')).tasks;assert.equal(tasks.length,1);assert.equal(tasks[0].taskRef,taskRef);assert.match(history,/ACTUAL_FIRST|写入|wrote|成功/i);assert.equal((await api.toolApprovals()).approvals.length,0);
  await host.close();host=await proofHost(root,configRoot,f.upstream.options);assert.equal(requests,2);assert.equal(readFileSync(hooks,'utf8'),scenario==='directory-routine'?'P'.repeat(10):decision==='deny'?'P':['allow_always','allow_directory','allow_directory_routine'].includes(decision)?'PP':'PAP');
 }catch(error){
  failure=error;
  throw error;
 }finally{
  await cleanup();
 }
});
