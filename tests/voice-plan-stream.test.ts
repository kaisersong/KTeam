import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import type {VoiceControl} from '../src/protocol/voice-control.js';
import {choiceSequence} from '../src/service/voice-plan-stream.js';

const command='先选择用于查找往来邮件的选项卡，然后切换到用于规划行程的标签页。';
const controls:VoiceControl[]=['收件箱','路线图','气象'].map((label,i)=>({
 id:6+i,label,value:'未选中',role:'AXRadioButton',actions:['click']
}));
const plan=()=>choiceSequence(command,controls)!;
const row1='{"step":1,"id":6}\n',row2='{"step":2,"id":7}\n';
const usage={inputTokens:41,outputTokens:9};

test('用途流不能扩展单步、枚举、位置指代、重复、否定、复述和有风险的指令',()=>{
 for(const speech of [
  command.split('，')[0]!,command.replace('切换到',''),command.replace('用于规划行程','用于左边'),
  command.replace('然后','然后不要'),command.replace('规划行程','发送消息'),'如果'+command,
  command.replace('规划行程','收件箱').replace('查找往来邮件','收件箱'),
  command.replace('然后','或者'),command.replace('然后','然后填写姓名，再')
 ])assert.equal(choiceSequence(speech,controls),undefined,speech);
 for(const changes of [{label:'路线图'},{label:'发送消息'},{id:7},{panelLauncher:true} as const,
  {actions:['click','setText'] as VoiceControl['actions'][number][]},{label:'安全设置'}])
  assert.equal(choiceSequence(command,[{...controls[0]!,...changes},...controls.slice(1)]),undefined);
});

test('完整名称直接绑定，保留逐步复核，混合描述不能借第一步抢占后一目标',async()=>{
 const fixed=command.replace('查找往来邮件','收件箱').replace('规划行程','路线图');
 const local=choiceSequence(fixed,controls)!;
 assert.equal(local.local,true);
 local.start(new AbortController().signal,async()=>assert.fail('无需模型'));
 assert.deepEqual((await local.next(1,controls)).plan,{action:'click',id:6});
 assert.deepEqual((await local.next(2,controls)).plan,{action:'click',id:7});
 assert.equal((await local.next(3,[])).plan.action,'answer');
 const mixed=choiceSequence(command.replace('规划行程','收件箱'),controls)!;
 mixed.start(new AbortController().signal,async(_signal,push)=>{push(row1);return {text:row1};});
 await assert.rejects(mixed.next(1,controls),/assist_control_protocol/);
});

test('半行和无终态的最后一行都不可交付，重排后按完整名称匹配，不接受重放',async()=>{
 const stream=plan(),controller=new AbortController();
 let push!:(data:string)=>void,release!:()=>void;
 const done=new Promise<void>(resolve=>{release=resolve;});
 stream.start(controller.signal,async(_signal,append)=>{
  push=append;await done;
  return {text:row1+row2,usage};
 });
 let received=0;
 const first=stream.next(1,controls).then(row=>{received++;return row;});
 push(row1.slice(0,-1));
 await setImmediate();
 assert.equal(received,0);
 await assert.rejects(stream.next(1,controls),/assist_stale/);
 push('\n'+row2);
 assert.deepEqual((await first).plan,{action:'click',id:6});
 await assert.rejects(stream.next(1,controls),/assist_stale/);
 const next=stream.next(2,[{...controls[1]!,id:39}]).then(row=>{received++;return row;});
 await setImmediate();
 assert.equal(received,1);
 release();
 assert.deepEqual(await next,{plan:{action:'click',id:39},terminal:true,usage});
 assert.equal(received,2);
 assert.throws(()=>stream.start(controller.signal,async()=>assert.fail()),/assist_stale/);
});

test('拒绝重复键、工具字段、越界、顺序错误、附加指令和终包不一致，弃选只给说明',async()=>{
 for(const text of [
  '{"step":1,"id":6,"id":7}\n','{"step":1,"id":6,"action":"click"}\n','{"step":1,"id":32}\n',
  row2,row1+row1,row1+row2+'继续\n',row1+row2.replace('7','6'),' '.repeat(129),
  '{"step":1,"id":0}\n'+row2
 ]){
  const stream=plan();
  stream.start(new AbortController().signal,async(_signal,push)=>{push(text);return {text};});
  await assert.rejects(stream.next(1,controls),/assist_control_protocol/);
 }
 for(const changed of [false,true]){
  const flow=plan(),text=row1+(changed?row2:'');
  flow.start(new AbortController().signal,async(_signal,push)=>{push(text);return {text:row1};});
  assert.deepEqual((await flow.next(1,controls)).plan,{action:'click',id:6});
  await assert.rejects(flow.next(2,controls),/assist_control_protocol/);
 }
 const flow=plan(),text='{"step":1,"id":0}';
 flow.start(new AbortController().signal,async(_signal,push)=>{push(text);return {text,usage};});
 assert.partialDeepStrictEqual(await flow.next(1,controls),{plan:{action:'answer'},usage,terminal:true});
});

test('取消中断等待，迟到尾行和更换角色、已选中或重名控件不能领到第二步',async()=>{
 const abort=new AbortController(),flow=plan();
 flow.start(abort.signal,async(signal,push)=>{
  push(row1);
  await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));
  push(row2);
  return {text:row1+row2};
 });
 await flow.next(1,controls);
 const next=flow.next(2,controls);
 abort.abort();
 await assert.rejects(next,/assist_control_provider/);
 for(const invalid of [[{...controls[1]!,role:'AXButton'}],[{...controls[1]!,value:'已选中'}],
  [controls[1]!,{...controls[1]!,id:4}],[{...controls[1]!,label:'路线图表'}],[]]){
  const stream=plan();
  stream.start(new AbortController().signal,async(_signal,push)=>{push(row1+row2);return {text:row1+row2};});
  await stream.next(1,controls);
  await assert.rejects(stream.next(2,invalid),/assist_changed/);
 }
});
