import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {clickLabel,verifiedControlResult,type VoiceControl} from '../src/protocol/voice-control.js';
import {spokenNavigation} from '../src/service/spoken-navigation.js';
import {VoiceControlSession} from '../src/service/voice-control.js';
import {literalVoiceChoice,spokenChoiceSequence,visualSelection} from '../src/service/voice-focus.js';

const option=(id:number,label:string,value='未选中'):VoiceControl=>({id,label,value,role:'AXRadioButton',actions:['click']});
const visible=[option(7,'世界时钟','已选中'),option(9,'闹钟'),option(12,'秒表'),option(14,'计时器')];
function start(text:string,controls=visible){
 const session=new VoiceControlSession();
 const controlId=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,1).finish({text})!;
 const step={app:'工具箱',step:1,results:[],sequence:1,controlId,controls,streamChoices:true as const};
 return {session,step};
}

test('用途型单选在动词、用途与角色之间短暂停顿时仍取当前画面，原句不变，只能提议一次未选项',()=>{
 for(const text of ['请切换到，用来倒数时间的选项卡。','请切换到用来，倒数时间的选项卡。',
  '请切换到。用来倒数时间的选项卡。','选中。用于按月统计的选项卡。',
  '请切换到用来倒数，时间的选项卡。','切换到用来倒数时间，的选项卡','切换到用来倒数时间的，选项卡',
  '帮我选择, 用于比较, 走势的标签页。','点按关于本季度，销量的选项']){
  const {session,step}=start(text);
  assert.equal(spokenNavigation(text,visible)?.targets.length,0,text);
  assert.equal(session.claimNavigation(step,0),undefined,text);
  assert.deepEqual(session.requestedFocus,{ids:[9,12,14]},text);
  const offer=session.claim(step,0);
  assert.equal(offer.local,false);
  assert.equal(offer.stream,undefined);
  assert.equal(offer.selection?.voiceVision,'selection');
  assert.equal(offer.textChoice?.question,text);
  assert.deepEqual(offer.textChoice?.controls,visible.slice(1).map(({id,label})=>({id,label})));
  assert.equal(literalVoiceChoice(offer.textChoice!,visible),undefined);
  assert.deepEqual(offer.finish('{"action":"click","id":14}'),{action:'click',id:14});
  const next={...step,step:2,results:[verifiedControlResult(clickLabel('计时器'))],controls:[]};
  assert.equal(session.claimNavigation(next,1)?.finish().action,'answer');
  assert.throws(()=>session.claimNavigation(next,1),/assist_stale/);
 }
});

test('停顿不拼接目标、否定、改口或其他操作，不把用途修复扩展到多步和普通指令',()=>{
 for(const text of ['请切换到，计时器','请切换到计，时器选项卡','请切换，到用来倒数时间的选项卡',
  '请切换到用，来倒数时间的选项卡','请切换到用来倒数时间的选项，卡','请切换到用于倒数时间的，按钮',
  '请切换到用于，倒数时间','切换到用来，秒表的选项卡','切换到用来秒表，倒数的选项卡',
  '请切换到用于，妙表的选项卡','切换到用来，秒表计时器的选项卡','切换到用来，改选时长的选项卡',
  '切换到用来计，时器的选项卡','切换到用来，世界时钟的选项卡','切换到，显示预览的标签页',
  '切换到用来，切到资料的选项卡','切换到用来，打开资料的选项卡','切换到用来，点击报表的选项卡',
  '切换到用来，倒数时间的选项卡，然后点击闹钟','切换到用来倒数，改成读秒的选项卡',
  '切换到用来，停止读秒的选项卡','切换到用来，不要倒数的选项卡','切换到用来倒数，还是读秒的选项卡',
  '切换到用来倒数，左边的选项卡','切换到用来删，除记录的选项卡','切换到用来，确认付款的选项卡',
  '切换到用来，，倒数时间的选项卡','切换到用来。倒数时间的选项卡',
  '切换到。用于取消订单的选项卡。','切换到。用于发送消息的选项卡。','选择。用于记录的标签页。再点击确认',
  '切换到。不要用来倒数时间的选项卡','切换到。用来倒数。时间的选项卡','切换到。用来倒数时间的按钮','切换到用来，倒数时间的选项卡吗？']){
  assert.equal(visualSelection(text,visible),undefined,text);
  const {session,step}=start(text);
  const local=session.claimNavigation(step,0);
  assert.equal(session.requestedFocus,undefined,text);
  if(!local)assert.ok(session.claim(step,0).readOnly,text);
  else assert.equal(local.finish().action,'answer',text);
 }
 const dual='请切换到用来，倒数时间的选项卡，然后选择用来记录时长的标签页';
 assert.equal(spokenChoiceSequence(dual,visible),undefined);
 const {session,step}=start('请切换到，计时器选项卡');
 assert.deepEqual(session.claimNavigation(step,0)?.finish(),{action:'click',id:14});
 for(const text of ['请切换到用于，查找资料的选项卡','请切换到用于，搜索资料的选项卡']){
  const {session,step}=start(text);
  assert.equal(session.claimNavigation(step,0)?.finish().action,'answer',text);
 }
});

test('带停顿的用途选择仍受唯一性、同帧、动作范围与中止保护',()=>{
 const text='请切换到，用来倒数时间的选项卡。';
 for(const controls of [[...visible,option(12,'记录')],[...visible,option(20,'闹钟')],[...visible,option(17,'直接支付')],
  [option(2,'倒数')],[option(1,'甲'),option(2,'')],[option(1,'甲'),{...option(2,'乙'),actions:[]}],
  [{...option(1,'甲'),role:'AXTab'},option(2,'乙')]] satisfies VoiceControl[][]){
  assert.equal(visualSelection(text,controls),undefined);
  const {session,step}=start(text,controls);
  assert.equal(session.claimNavigation(step,0)?.finish().action,'answer');
 }
 for(const raw of ['{"action":"click","id":7}','{"action":"setText","id":14,"text":"草稿"}']){
  const {session,step}=start(text);
  session.claimNavigation(step,0);
  assert.throws(()=>session.claim({...step,controls:visible.slice().reverse()},0),/assist_stale/);
  const offer=session.claim(step,0);
  assert.throws(()=>offer.finish(raw),/assist_control_protocol/);
  assert.throws(()=>offer.finish('{"action":"click","id":14}'),/assist_stale/);
 }
 const {session,step}=start(text);
 session.claimNavigation(step,0);
 session.interrupt(1);
 assert.throws(()=>session.claim(step,0),/assist_stale/);
});
