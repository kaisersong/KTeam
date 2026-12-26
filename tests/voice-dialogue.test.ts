import {VoiceFollowup,pickOffer,ordinal} from '../desktop/voice-followup.js';
import {correctDraft,explicitSend} from '../desktop/voice-delivery.js';
import {actionStep,numberedClick,verifyAction,voiceSurface} from '../desktop/voice-controls.js';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {VoiceDialogue,describeOffer} from '../desktop/voice-dialogue.js';
import {VoiceControlSession} from '../src/service/voice-control.js';
import {spokenMessage} from '../src/service/spoken-message.js';
import {matchPrewarmWhitelist} from '../desktop/voice-partial-prewarm.js';
import {dangerousVoiceControl} from '../src/protocol/voice-control.js';

const denied=():never=>assert.fail('unexpected dispatch or model');
const offer={status:'choose' as const,key:'ordered',options:['同事','外部好友'].map((group,i)=>
 ({group,number:i+1,box:{x:0.1,y:0.1+i/10,w:0.2,h:0.07}}))};

test('跨应用先启动或激活，再用语音选择同名会话和补充正文，每份回执只消费一次',async()=>{
 for(const mode of ['running','installed','wrong','expired','ambiguous','interrupt','read'] as const){
  const host=new VoiceControlSession();
  const events:string[]=[];
  let app=mode==='ambiguous'||mode==='read'?'星海':'笔记',key='original';
  const computer=new VoiceComputer({
   async frontControl(){return {id:randomUUID(),app,label:app,identity:app,windowKey:key};},
   startControl(){},releaseControl(){},watchInput(){return {async check(){},close(){}};},
   async applicationSource(){return {pid:1,window:1,stamp:'source'};},
   async openConversation(_,name,signal,watch,check,dispatch,_report,choice,preview){
    assert.equal(name,'乐闻');signal.throwIfAborted();
    if(!choice){assert.equal(!!preview,mode!=='read');return offer;}
    assert.deepEqual(choice,{key:'ordered',number:mode==='read'?2:1});
    await check();await watch.check();dispatch();events.push('open');return 'opened';
   },
   async writeConversation(_,name,text,signal,watch,check,dispatch,_report,choice){
    assert.equal(name,'乐闻');assert.equal(text,'明天下午四点开会。');signal.throwIfAborted();
    assert.deepEqual(choice,{key:'ordered',number:1});
    await check();await watch.check();dispatch();events.push('write');return {name,send:undefined};
   },
   guide(_,hint){if(hint?.kind==='numbers'){assert.equal(hint.boxes.length,2);events.push('show');}},
   controlList:denied,perform:denied,observe:denied,close(){}
  },{
   async check(name){
    assert.equal(name,'星海');
    if(mode==='ambiguous')return {status:'ambiguous'};
    return {status:app===name?'already':mode==='installed'?'installed':'running',binding:'b'.repeat(64)};
   },
   async perform(name){
    events.push('switch');app=mode==='wrong'?'其他':name;key='target';
    return mode==='installed'?'launched':'activated';
   }
  });
  async function say(question:string,sequence:number){
   await computer.followFront();
   const controlId=host.audio({action:'transcribe',id:randomUUID(),audioBase64:''},sequence-1,sequence).finish({text:question})!;
   const args=[controlId,sequence,sequence-1] as const;
   const result=await computer.run({question,sequence,controlId,guard(){},localNavigation:true,directEntry:true,request:denied,
    async claimMessage(){return host.claimMessage(...args);},
    async claimReply(){return host.claimReply(...args);},
    async claimConversation(){return host.claimConversation(...args);},async revalidate(){}});
   assert.throws(()=>host.claimReply(...args),/assist_stale/);
   computer.acceptGuide(sequence);
   assert.ok('suggestion' in result);
   return result.suggestion;
  }
  try{
   const result=await say(mode==='read'?'打开乐闻发给我的消息':'在星海给乐闻发消息',1);
   if(mode==='wrong'||mode==='ambiguous'){
    assert.match(result,/未写入/);assert.deepEqual(events,mode==='wrong'?['switch']:[]);continue;
   }
   assert.match(result,/编号/);
   if(mode==='expired'||mode==='interrupt'){
    if(mode==='expired'){
     key='other';await computer.followFront();computer.releaseFront();key='target';
    }else computer.cancelReply();
    assert.match(await say('第二个',2),/失效|变化/);assert.deepEqual(events,['switch','show']);continue;
   }
   if(mode==='read'){
    assert.match(await say('第二个',2),/已打开/);assert.deepEqual(events,['show','open']);continue;
   }
   assert.match(await say('同事那个',2),/发什么/);
   assert.match(await say('明天下午三点开会，不对，改成四点。',3),/尚未发送/);
   assert.deepEqual(events,['switch','show','open','write']);
  }finally{computer.close();}
 }
});

test('仅有文字标签的重名结果只显示编号，不将选择或后续口述当作写入授权',()=>{
 const dialog=new VoiceDialogue();
 const panel={...offer,key:'panel:result'};
 assert.match(describeOffer(panel),/点选。1 同事，2 外部好友/);
 assert.match(describeOffer(offer),/请说编号或分组/);
 try{
  for(const text of ['第二个','同事那个','正文是明天见','确认发送','取消']){
   dialog.stage({name:'乐闻',text:'下午见',offer:panel},'w',1);dialog.accept(1);
   const reply=dialog.take(text,'w',2);
   assert.ok(reply&&'hint' in reply);
   assert.match(reply.hint,text==='取消'?/已取消/:/手动点选/);
   assert.equal(dialog.take('同事那个','w',3),undefined);
  }
 }finally{dialog.clear();}
});

test('换窗、过期、疑问编号、同组重名、取消和另一个意图都不能接续成正文',()=>{
 let time=0;
 const dialog=new VoiceDialogue(()=>time);
 try{
  for(const text of ['暂时别写','请问现在几点？','看看乐闻的会话','调出日历','停止','说错了，撤销','第二个？','好','发送','谢谢','明天几点？','验证码是123456']){
   dialog.stage({name:'乐闻'},'w',1);dialog.accept(1);
   const result=dialog.take(text,'w',2);
   assert.ok(!result||!('goal' in result),text);
  }
  for(const text of ['第二个？','第三个','取消','同事那个','确认']){
   dialog.stage({name:'乐闻',offer:{...offer,options:offer.options.map(o=>({...o,group:'同事'}))}},'w',1);
   dialog.accept(1);assert.ok(!('goal' in dialog.take(text,'w',2)!));
  }
  dialog.stage({name:'乐闻',offer},'w',1);dialog.accept(1);
  time+=20_001;assert.ok(!('goal' in dialog.take('第一个','w',2)!));
  assert.equal(dialog.take('第一个','w',2),undefined);
 }finally{dialog.clear();}
});

test('改口只替换唯一的时间，危险按钮不能成为预读捷径',()=>{
 assert.deepEqual(spokenMessage('给乐闻发消息说明天三点开会，不对，改成四点。'),{name:'乐闻',text:'明天四点开会。'});
 for(const text of ['三点到五点，不对，改成六点','下午见，不对，改成上午','三点，不对，改成删除','三点，不对，改成四点，然后回车']){
  assert.equal(spokenMessage('给乐闻发消息说'+text),undefined);
 }
 assert.equal(matchPrewarmWhitelist('点击日程')?.kind,'inspect');
 for(const name of ['Check out','Merge pull request','Move to Bin','Cancel subscription','部署','结账']){
  assert.equal(dangerousVoiceControl.test(name),true);assert.equal(matchPrewarmWhitelist('点击'+name),undefined);
 }
});

test('改口只修改上次独立回读的草稿，显式发送只消费一次，结果不明不再点',async()=>{
 for(const mode of ['success','change','lost','unaccepted'] as const){
  const host=new VoiceControlSession();
  const lines:string[]=[];
  const stamp={recipient:'r',history:'h',copies:0,button:'b'};
  let windowKey='a';
  const computer=new VoiceComputer({
   async frontControl(){return {id:randomUUID(),app:'会话',identity:'a',windowKey,label:'会话'};},
   startControl(){},releaseControl(){},watchInput(){return {async check(){},close(){}};},
   async writeConversation(_,name,text,signal,watch,check,dispatch,_report,_choice,prior,send){
    signal.throwIfAborted();await watch.check();await check();
    assert.equal(name,'乐闻');
    if(prior)assert.deepEqual(prior.stamp,stamp);
    dispatch();
    if(send){
     assert.equal(text,'明天下午四点开会。');assert.equal(text,prior?.text);
     lines.push('send');
     if(mode==='lost')throw Error('lost');
     return {name,delivered:true};
    }
    assert.equal(prior?.text,lines.at(-1));
    lines.push(text);
    return {name,stamp,send:{x:0.5,y:0.5,w:0.1,h:0.1}};
   },
   perform:denied,observe:denied,controlList:denied,close(){}
  });
  let seq=0;
  async function say(question:string){
   const sequence=++seq;
   await computer.followFront();
   const controlId=host.audio({action:'transcribe',id:randomUUID(),audioBase64:''},sequence-1,sequence).finish({text:question})!;
   const args=[controlId,sequence,sequence-1] as const;
   const result=await computer.run({question,sequence,controlId,guard(){},localNavigation:true,directEntry:true,request:denied,
    async claimMessage(){return host.claimMessage(...args);},async claimReply(){return host.claimReply(...args);},async revalidate(){}});
   if(mode!=='unaccepted'||seq!==2)computer.acceptGuide(sequence);
   assert.ok('suggestion' in result);
   return result.suggestion;
  }
  try{
   await say('给乐闻发消息说明天下午三点开会。');
   assert.ok(computer.awaitingReply);
   await say('不对，改成四点。');
   assert.deepEqual(lines,['明天下午三点开会。','明天下午四点开会。']);
   if(mode==='change')windowKey='b';
   if(mode==='lost')await assert.rejects(say('发送'),/assist_effect_unknown/);
   else await say('发送');
   assert.match(await say('发送'),/未发送/);
   assert.match(await say('第二个。'),/没有可用的编号/);
   assert.equal(lines.filter(s=>s==='send').length,mode==='success'||mode==='lost'?1:0);
  }finally{computer.close();}
 }
 assert.equal(correctDraft('明天去学校','把学校改成公园'),'明天去公园');
 assert.equal(correctDraft('来来','把来改成走'),undefined);
 for(const forbidden of ['是否发送','发送吗','发送？','不要发送','发送并关闭','发送给别人'])assert.equal(explicitSend(forbidden),false);
});

test('控件编号只绑定原窗口、次序和状态，执行时必须使用新快照的令牌',()=>{
 const root={role:'AXWindow',subrole:'AXStandardWindow',depth:0,element_index:0};
 const pair=(prefix:string,checked=false,flip=false)=>voiceSurface('编辑器','窗口',{x:0,y:0,width:600,height:400},[root,...[1,2].map(i=>({
  role:'AXCheckBox',label:'预览',element_index:i,parent_index:0,enabled:true,actions:['AXPress'],
  frame:{x:10,y:(flip?3-i:i)*60,w:100,h:40},element_token:prefix+':'+i,value:checked&&i===2
 }))],Buffer.from(prefix));
 const {surface,tokens}=pair('a');
 const offer=pickOffer(surface,'预览')!;
 assert.equal(offer.rows.length,2);
 assert.equal(ordinal('第二个。'),2);
 assert.equal(ordinal('第二个？'),undefined);
 assert.throws(()=>actionStep(surface,tokens,{action:'click',id:2}));
 const action=numberedClick(surface,2);
 const live=pair('b'),other=pair('c',false,true);
 assert.equal(offer.key,pickOffer(live.surface,'预览')?.key);
 assert.notEqual(offer.key,pickOffer(other.surface,'预览')?.key);
 assert.throws(()=>actionStep(other.surface,other.tokens,action));
 assert.equal(actionStep(live.surface,live.tokens,action).args.element_token,'b:2');
 assert.equal(verifyAction(surface,action,live.surface),false);
 assert.equal(verifyAction(surface,action,pair('d',true).surface),true);
});

test('只允许同窗接续独立核验过的导航，未知派发、到期、换窗无效',()=>{
 let time=0;
 const follow=new VoiceFollowup(()=>time);
 const start=voiceSurface('编辑器','报告',{x:0,y:0,width:600,height:400},[
  {role:'AXWindow',subrole:'AXStandardWindow',depth:0,element_index:0},
  {role:'AXButton',label:'展开工具栏',element_index:1,parent_index:0,enabled:true,actions:['AXPress'],
   frame:{x:12,y:64,w:104,h:44},element_token:'snap:1'}],Buffer.from('first')).surface;
 for(const key of ['next','expired','changed']){
  follow.begin('app','请先展开工具栏然后再收起工具栏',start);
  const confirm=follow.dispatch(start,1);
  follow.pause();
  confirm!();
  assert.equal(follow.resume('app'),undefined);
  follow.begin('app','请先展开工具栏然后再收起工具栏',start);
  const receipt=follow.dispatch(start,1);
  receipt!();follow.pause();
  if(key==='expired')time+=91000;
  if(key==='changed')follow.bind('other');
  assert.equal(follow.resume('app')?.done,key==='next'?1:undefined);
 }
});
