import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {privateTempDir} from './helpers/private-temp.js';
import {modelIdentity,sharedRuntime} from '../src/runtime/native.js';
import {AimpCollaboration} from '../src/service/aimp-collaboration.js';
import {AimpAnswerError,createAimpAssistantTurn,isAssistantAvailable} from '../src/service/aimp-assistant-turn.js';
import type {LocalAgents} from '../src/service/local-agents.js';
import {TeamStore} from '../src/service/team-store.js';

const botId='private-assistant-1',roomId='private-room-1';
async function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-aimp-turn-'));
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=root;
 const store=new TeamStore(root);
 const calls:any[]=[];
 const response={text:'任务 A1 合计 26',reasoning:'',status:200,finish:'stop',before:()=>{}};
 const server=createServer(async(req,res)=>{
  let bytes='';
  for await(const chunk of req)bytes+=chunk;
  calls.push(JSON.parse(bytes));
  response.before();
  if(!response.status){res.destroy();return;}
  if(response.status!==200){res.writeHead(response.status);res.end('private diagnostic');return;}
  res.writeHead(200,{'content-type':'text/event-stream'});
  const piece=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({id:'turn',object:'chat.completion.chunk',model:'fixture-chat',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  res.end(piece({role:'assistant',content:response.text,...(response.reasoning?{reasoning_content:response.reasoning}:{})},null)+piece({},response.finish)+'data: [DONE]\n\n');
 });
 t.after(async()=>{
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  store.close();
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
  else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  rmSync(root,{recursive:true,force:true});
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const core=await sharedRuntime(),config=await core.loadConfig();
 config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1'};
 config.models.fixture={provider:'openai',model:'fixture-chat'};
 config.defaultModelId='fixture';
 writeFileSync(join(root,'config.json'),JSON.stringify(config),{mode:0o600});
 const {fingerprint}=await modelIdentity('fixture');
 store.saveOperation({id:'assistant:'+store.installationId(),status:'complete',receipt:{botId,roomId}},0);
 const binding=store.bind({botId,modelId:'fixture',model:'fixture-chat',fingerprint,revision:1,kind:'xiaok-hosted'});
 const settings=store.configure({roomId,goal:'私有房间目标',kind:'assistant',revision:0,maxRuns:3,dailyCalls:12,quiet:false,paused:false,mode:'auto'},0);
 const guard={valid:true,checks:0};
 const localAgents={turn:()=>assert.fail('must never run a CLI session')} as unknown as LocalAgents;
 const run=createAimpAssistantTurn(store,localAgents,{async verifyDailyScope(){guard.checks++;if(!guard.valid)throw Error('private scope');}});
 const ask=(body='请计算任务 A1 的 11 加 15',signal=AbortSignal.timeout(10_000))=>run(body,signal);
 return {store,calls,response,binding,settings,guard,ask,run,root};
}

test('isolates AIMP text from private context, host clock, other turns and tools',async t=>{
 const {store,calls,ask,response,guard}=await fixture(t);
 assert.ok(isAssistantAvailable(store));
 assert.equal(await ask(),'任务 A1 合计 26');
 response.text='任务 B2 合计 13';
 assert.equal(await ask('请计算任务 B2 的 6 加 7'),response.text);
 assert.equal(calls.length,2);
 for(const call of calls){
  assert.equal(call.model,'fixture-chat');
  assert.equal(call.tools?.length??0,0);
  assert.deepEqual(call.messages.map((m:any)=>m.role),['system','user']);
  assert.doesNotMatch(JSON.stringify(call),/私有房间目标|private-assistant|private-room|当前主机时间|用户时区/);
 }
 assert.match(JSON.stringify(calls[0]),/请计算任务 A1/);
 assert.doesNotMatch(JSON.stringify(calls[1]),/A1|合计 26/);
 assert.equal(store.operationsWithPrefix('request-attempt:').filter(v=>v.counted).length,2);
 assert.ok(guard.checks>=6);
});

test('rejects disabled, unverified, changed, paused, unsafe and unsupported turns before dispatch',async t=>{
 const {store,calls,ask,binding,settings,guard}=await fixture(t);
 for(const [key,value] of [['assistant-proactivity',{enabled:false}],['all-work-paused',true],
    ['source-changing:'+botId,true],['deleted-conversation:'+roomId,true],['harness-fence:'+botId,true]] as const){
  store.setState(key,value);
  assert.equal(isAssistantAvailable(store),false);
  await assert.rejects(ask(),/aimp_assistant_unavailable/);
  store.setState(key,null);
 }
 let revision=settings.revision;
 for(const changed of [{paused:true},{quiet:true},{kind:'group' as const},{delivery:'external-agent' as const}]){
  revision=store.configure({...settings,...changed},revision).revision;
  await assert.rejects(ask());
 }
 store.configure(settings,revision);
 store.bind({...binding,kind:'local-native',modelId:'local-agent:codex'});
 assert.equal(isAssistantAvailable(store),false);
 await assert.rejects(ask());
 store.bind({...binding,fingerprint:'changed'});
 await assert.rejects(ask());
 store.bind(binding);
 guard.valid=false;await assert.rejects(ask());guard.valid=true;
 await assert.rejects(ask('',AbortSignal.abort()));
 for(const text of [' ','x'.repeat(4001),'password=fixture','aimp_own_example'])await assert.rejects(ask(text));
 assert.equal(calls.length,0);
});

test('keeps unknown model transport and safe input rejection distinct without exposing details or replay',async t=>{
 const {calls,ask,response}=await fixture(t);
 await assert.rejects(ask('Review this empty field label “password: ”'),(error:unknown)=>
  error instanceof AimpAnswerError&&error.reason==='input_rejected');
 assert.equal(calls.length,0);
 response.status=0;
 await assert.rejects(ask(),(error:unknown)=>error instanceof AimpAnswerError&&error.reason==='request_unknown');
 assert.equal(calls.length,1);
});

test('suppresses unsafe, incomplete, stale and cancelled results without replay',async t=>{
 const {store,calls,ask,response,binding}=await fixture(t);
 for(const text of ['','<tool_call>execute</tool_call>','<think>hidden</think>','<kteam-proposal>test','Bearer fixture-secret','x'.repeat(4001)]){
  response.text=text;
  await assert.rejects(ask(),/aimp_assistant_unavailable/);
 }
 response.text='partial';response.finish='length';
 await assert.rejects(ask());
 response.finish='stop';
 const stop=new AbortController();
 response.before=()=>stop.abort();
 await assert.rejects(ask('A1',stop.signal));
 response.before=()=>store.bind({...binding,revision:2});
 await assert.rejects(ask());
 assert.equal(calls.length,9);
});

test('distinguishes reasoning without an answer, truncation and empty completion without exposing a partial response',async t=>{
 const {ask,calls,response}=await fixture(t);
 const expected=(reason:string)=>(error:unknown)=>{
  assert.ok(error instanceof AimpAnswerError);
  assert.equal(error.reason,reason);
  assert.doesNotMatch(JSON.stringify(error),/private/);
  return true;
 };
 response.reasoning='private reasoning';response.text='';response.finish='length';
 await assert.rejects(ask(),expected('reasoning_only'));
 response.text='private fragment';
 await assert.rejects(ask(),expected('incomplete'));
 response.reasoning='';response.text='';response.finish='stop';
 await assert.rejects(ask(),expected('empty'));
 response.reasoning='private reasoning';response.text='公开答复';
 assert.equal(await ask(),'公开答复');
 assert.equal(calls.length,4);
 for(const wire of calls){
  assert.equal(wire.max_tokens,2048);
  assert.equal(wire.reasoning_effort,undefined);
  assert.equal(wire.maxOutputTokensWithReasoning,undefined);
 }
});

test('a bounded reasoning allowance is opt-in and only applies on a supported official GLM text route',async()=>{
 const core=await sharedRuntime();
 const official='https://open.bigmodel.cn/api/paas/v4';
 const preview=(url=official,model='glm-x-preview',overrides={},tools:unknown[]=[])=>{
  const adapter=core.createAdapter({schemaVersion:2,defaultProvider:'fixture',defaultModelId:'fixture',
   providers:{fixture:{type:'custom',protocol:'openai_legacy',baseUrl:url,apiKey:'SYNTHETIC_TEST_KEY'}},models:{fixture:{provider:'fixture',model}}});
  const options={requireCompleteResponse:true,reasoningMode:'disabled',maxOutputTokens:2048,maxOutputTokensWithReasoning:8192,...overrides};
  const wire=JSON.parse(adapter.getObservationRequestPreview([{role:'user',content:[{type:'text',text:'fixture'}]}],tools,'text',options).serializedBody);
  return [wire.reasoning_effort,wire.max_tokens,wire.thinking,wire.maxOutputTokensWithReasoning];
 };
 const reduced=['low',8192,undefined,undefined],normal=[undefined,2048,undefined,undefined];
 assert.deepEqual(preview(),reduced);
 assert.deepEqual(preview(official+'/','glm-x-preview-0101'),reduced);
 assert.deepEqual(preview(official,'GLM-5.3'),reduced);
 for(const url of ['https://open.bigmodel.cn.example.org/api/paas/v4','http://open.bigmodel.cn/api/paas/v4',
  'https://open.bigmodel.cn:8443/api/paas/v4',official+'/other','https://fixture.example/v1'])assert.deepEqual(preview(url),normal);
 for(const model of ['glm-5.2','some-glm-x-preview','glm-x-preview-fake','other'])assert.deepEqual(preview(official,model),normal);
 for(const options of [{requireCompleteResponse:false},{reasoningMode:undefined},{maxOutputTokensWithReasoning:undefined},
  {maxOutputTokensWithReasoning:100},{maxOutputTokensWithReasoning:Infinity}])assert.deepEqual(preview(official,undefined,options),normal);
 assert.deepEqual(preview(official,undefined,{},[{name:'list',description:'fixture',inputSchema:{type:'object',properties:{}}}]),normal);
});

test('one provider attempt per proposal, with the assistant room budget enforced at the transport',async t=>{
 const {store,settings,ask,calls,response}=await fixture(t);
 store.configure({...settings,dailyCalls:2},settings.revision);
 response.status=503;
 await assert.rejects(ask(),{message:'aimp_assistant_unavailable'});
 assert.equal(calls.length,1);
 response.status=200;
 assert.equal(await ask(),response.text);
 await assert.rejects(ask(),{message:'aimp_assistant_unavailable'});
 assert.equal(calls.length,2);
});

test('only a completed blank planning response is eligible for the empty-plan repair path',async t=>{
 const {run,response,calls}=await fixture(t);
 const input=JSON.stringify({goal:'评审 AIMP 回程权限预检能否用于自动发单',participants:['a','b']});
 const signal=AbortSignal.timeout(10000);
 response.text=' ';
 await assert.rejects(run(input,signal,'plan'),/aimp_plan_empty/);
 response.text='<tool_call>not allowed</tool_call>';
 await assert.rejects(run(input,signal,'plan'),/aimp_plan_unsafe/);
 response.text='{"a":"first","b":"second"}';
 assert.equal(await run(input,signal,'plan'),response.text);
 assert.match(calls[2].messages[0].content,/回程检查发起方/);
 response.text='{}';
 await run(input,signal,'summary');
 assert.match(calls[3].messages[0].content,/manual.*admission/);
 assert.equal(calls.length,4);
});

for(const failure of ['format','reference'])test('a completed 200 stream with invalid '+failure+' repairs once before either task leaves',async t=>{
 const {run,response,calls,root,store}=await fixture(t);
 const goal='评审 AIMP 双向权限预检与回程条件'+(failure==='reference'?'\nA. 协议\nB. 回程\nC. 测试':'');
 const invalid=failure==='reference'?'{"a":"检查协议","b":"评审C与材料A/B/E"}':'incomplete marker, not a plan';
 const peers=['one@one.example','two@two.example'];
 const sent:Array<{address:string;id:string;task:string;goal:string}>=[];
 const host=new AimpCollaboration(root,{
  noticeScope:()=>'active',
  async collaborationAuthority(){return {scope:'active',grants:['g1','g2']};},
  async verifiedCollaboration(){return undefined;},
  async sendCollaboration(_scope,addresses,_grants,index,_thread,body,claim){
   assert.ok(claim());
   const data=JSON.parse(body.slice(body.indexOf('\n')+1));
   sent.push({address:addresses[index]!,id:data.id,task:data.task,goal:data.goal});
   return true;
  }
 },run,()=>true,()=>{});
 try{
  response.before=()=>{response.text=calls.length===1?invalid:'{"a":"评审去程门槛","b":"核对回程条件"}';};
  const job=(await host.action({action:'start',goal,revision:'1',peers})).jobs[0]!;
  await Promise.all([host.drain(),host.drain()]);
  assert.equal((await host.action({action:'list'})).jobs[0]?.phase,'waiting');
  assert.equal(calls.length,2);
  assert.equal(store.operationsWithPrefix('request-attempt:').filter(v=>v.counted).length,2);
  assert.match(calls[1].messages[0].content,/格式修复/);
  assert.doesNotMatch(JSON.stringify(calls[1]),/incomplete marker|评审C与材料/u);
  for(const call of calls){
   assert.equal(call.messages[0].content.includes('sourceLabels'),failure==='reference');
   if(failure==='reference')assert.deepEqual(JSON.parse(JSON.parse(call.messages[1].content).proposal).sourceLabels,['A','B','C']);
  }
  assert.deepEqual(sent,peers.map((address,i)=>({address,id:job.id,goal,task:i?'核对回程条件':'评审去程门槛'})));
 }finally{await host.close();}
});
