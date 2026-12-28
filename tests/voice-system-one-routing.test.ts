import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {describeAction,voiceSurface} from '../desktop/voice-controls.js';
import {KTeamError} from '../src/errors.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {VoiceControlSession} from '../src/service/voice-control.js';
import {voiceSystemOneChoice} from '../src/service/voice-system-one.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

const question='请切换到用于按年汇总的选项卡。';
function observe(labels=['季度趋势','年度统计']){
 const bounds={x:0,y:0,width:720,height:540};
 const rows=labels.map((label,i)=>({label,role:'AXRadioButton',selected:false,identifier:'item'+i,
  element_index:i+1,parent_index:0,enabled:true,element_token:'item:'+i,actions:['AXPress'],
  frame:{x:100+i*200,y:150,w:128,h:54}}));
 return voiceSurface('应用','报告',bounds,[{role:'AXWindow',subrole:'AXStandardWindow',depth:0,element_index:0},...rows],Buffer.from('frame')).surface;
}
function offer(speech=question,surface=observe()){
 const session=new VoiceControlSession();
 const controlId=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,1).finish({text:speech})!;
 const step={app:'报告',step:1,results:[],sequence:1,controlId,controls:surface.controls};
 return session.claimNavigation(step,0)??session.claim(step,0);
}

async function fixture(t:TestContext){
 isolateRuntimeProfile(t);
 for(const key of ['KTEAM_TYPESAFE_API_KEY','TYPESAFE_API_KEY']){
  const previous=process.env[key];
  delete process.env[key];
  t.after(()=>{if(previous!==undefined)process.env[key]=previous;});
 }
 const root=process.env.KTEAM_MODEL_CONFIG_DIR!;
 mkdirSync(root,{mode:0o700});
 const config=await (await sharedRuntime()).loadConfig();
 const requests:string[]=[];
 const state={chosen:'control_2',status:200,stall:false,beforeReply:()=>{},reserved:0,main:0};
 const server=createServer(async(req,res)=>{
  let raw='';
  for await(const chunk of req)raw+=chunk;
  requests.push(raw);
  state.beforeReply();
  if(state.stall)return;
  res.writeHead(state.status,{'content-type':'application/json'});
  res.end(JSON.stringify({answers:{next:{type:'choice',choice:state.chosen}},usage:{input_tokens:8,output_tokens:1}}));
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const address=server.address();
 assert.ok(address&&typeof address==='object');
 const binding={apiKey:'fixture',baseUrl:'http://127.0.0.1:'+address.port,model:'voice-test'};
 const write=(systemOne?:object)=>writeFileSync(join(root,'config.json'),JSON.stringify({...config,systemOne}));
 write(binding);
 const controller=new AbortController();
 const admission={signal:controller.signal,guard:async()=>{},reserve:()=>{state.reserved++;}};
 const plan=(step=offer(),timeout=2000)=>step.generate(async()=>{
  const result=step.textChoice&&await voiceSystemOneChoice(step.textChoice,admission,timeout);
  if(result?.id)return JSON.stringify({action:'click',id:result.id});
  state.main++;
  return '{"action":"answer","text":"无法确定目标"}';
 });
 return {state,requests,admission,controller,write,binding,plan};
}

test('候选单选只发送脱敏后的文本，返回的点击仍须确认，同一步不可重放',async t=>{
 const f=await fixture(t);
 const surface=observe(['季度趋势','年度统计']);
 const step=offer(question,surface);
 assert.ok(step.textChoice);
 const plan=await f.plan(step);
 assert.deepEqual(plan,{action:'click',id:2});
 assert.ok(plan.action==='click');
 assert.equal(describeAction(surface,plan).confirm,true);
 assert.equal(f.state.main,0);
 await assert.rejects(f.plan(step),/assist_stale/);
 assert.equal(f.state.reserved,1);
 assert.equal(f.requests.length,1);
 const payload=JSON.parse(f.requests[0]!);
 assert.deepEqual(Object.keys(payload.questions.next.criteria),['control_1','control_2','none']);
 assert.deepEqual(JSON.parse(payload.state).controls,step.textChoice.controls);
 const controls=[{id:2,label:'年度统计 sk-secretvalue',value:'私有正文'}];
 const result=await voiceSystemOneChoice({question:'按年汇总 Bearer secretword',controls},f.admission);
 assert.equal(result?.id,2);
 const raw=f.requests[1]!;
 assert.doesNotMatch(raw,/secretvalue|secretword|私有正文|image|base64/);
 const facts=JSON.parse(JSON.parse(raw).state);
 assert.equal(facts.question,'按年汇总 Bearer [REDACTED]');
 assert.deepEqual(facts.controls,[{id:2,label:'年度统计 [REDACTED]'}]);
});

test('缺少密钥、关闭、无匹配、越界、服务失败及超时均只回退一次',async t=>{
 const f=await fixture(t);
 const fallback=async(timeout?:number)=>{
  const before=f.state.main;
  assert.equal((await f.plan(offer(),timeout)).action,'answer');
  assert.equal(f.state.main,before+1);
 };
 f.write({baseUrl:f.binding.baseUrl});
 await fallback();
 f.write({...f.binding,enabled:false});
 await fallback();
 f.write();
 await fallback();
 assert.equal(f.state.reserved,0);
 f.write(f.binding);
 for(const chosen of ['none','control_999','']){
  f.state.chosen=chosen;
  await fallback();
 }
 f.state.status=503;
 await fallback();
 f.state.stall=true;
 await fallback(150);
 assert.equal(f.requests.length,5);
 assert.equal(f.state.reserved,5);
});

test('在途配置变更返回 409，不使用旧选择或重试主模型',async t=>{
 const f=await fixture(t);
 f.state.beforeReply=()=>f.write({...f.binding,model:'new-model'});
 await assert.rejects(f.plan(),{code:'decision_config_changed',status:409});
 assert.equal(f.state.main,0);
 assert.equal(f.requests.length,1);
});

test('预算拒绝和用户中断不能降级为另一条执行路径',async t=>{
 const f=await fixture(t);
 const reserve=f.admission.reserve;
 f.admission.reserve=()=>{throw new KTeamError('team_budget_exhausted',409);};
 await assert.rejects(f.plan(),/team_budget_exhausted/);
 assert.equal(f.requests.length,0);
 f.admission.reserve=reserve;
 f.state.beforeReply=()=>f.controller.abort(new Error('cancelled'));
 await assert.rejects(f.plan(),/cancelled/);
 assert.equal(f.state.main,0);
});

test('短指令优先，危险、无名和需要画面的目标不能取得文本选择',async t=>{
 const f=await fixture(t);
 assert.deepEqual(await f.plan(offer('请点击年度统计选项卡。')),{action:'click',id:2});
 assert.equal(f.state.main,0);
 assert.equal(offer('请切换到表示红色图标的选项卡。').textChoice,undefined);
 for(const label of ['发送','删除','发布','付款','Ｐａｙ','']){
  const surface=observe([label]);
  assert.equal(surface.controls.length,0);
  assert.equal(await voiceSystemOneChoice({question,controls:[{id:2,label}]},f.admission),undefined);
 }
 for(const text of ['好的，发吧','请付款','请删除','确认发布'])assert.equal(offer(text).textChoice,undefined);
 assert.equal(f.requests.length,0);
});
