import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {act,createElement,useCallback,useState} from 'react';
import {build} from 'esbuild';
import {privateTempDir} from './helpers/private-temp.js';
import {withClickDom} from './helpers/react-act-dom.js';
import type {PhoneFrame} from '../desktop/voice-phone-contract.js';

async function fixture(t:TestContext){
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-voice-dock-'));
 t.after(()=>rmSync(folder,{recursive:true,force:true}));
 const file=join(folder,'dock.mjs');
 const output=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),
   contents:"export * from './voice-dock';export {VoiceAvatar} from './voice-avatar';"},bundle:true,write:false,platform:'node',format:'esm',
  packages:'external',jsx:'automatic',loader:{'.css':'empty','.svg':'text'},
 });
 writeFileSync(file,output.outputFiles[0]!.contents);
 return import(pathToFileURL(file).href);
}

test('浮窗待机不录音，双向字幕原行修订、可折叠，换通话后隔离旧帧，收到停止回执才转协作',async t=>{
 await withClickDom(async dom=>{
  const {VoiceDock}=await fixture(t);
  const actions:string[]=[];
  let id='',receive!:(v:PhoneFrame)=>void;
  Object.assign(window,{pointAssist:{
   onToggle:()=>()=>{},onEntry:()=>()=>{},onPhoneFrame:(fn:typeof receive)=>{receive=fn;return ()=>{};},
   phone:async(action:string,value:string)=>{actions.push(action);id=value;},
   finish:()=>actions.push('close'),
  }});
  await dom.mount(createElement(VoiceDock,{name:'小K',assist:()=>actions.push('assist')}));
  assert.match(dom.markup(),/麦克风已关闭/);
  assert.deepEqual(actions,[]);
  await dom.click('通话');
  assert.match(dom.markup(),/正在接通/);assert.doesNotMatch(dom.markup(),/正在重连/);
  const initial=id;
  const next=async(v:Partial<PhoneFrame>)=>act(async()=>{
   receive({id,stage:'live',turn:1,phase:'hearing',muted:false,level:.4,user:'现在',reply:'',...v});
  });
  await next({user:'临时识别',realtime:true});
  assert.match(dom.markup(),/按需查看当前窗口.*打开日历/);
  assert.doesNotMatch(dom.markup(),/选择协作窗口|固定窗口|<select/);
  await next({phase:'connecting',user:'临时识别',realtime:true});
  assert.match(dom.markup(),/正在重连.*暂不接收语音/);
  assert.doesNotMatch(dom.markup(),/正在接通|打开日历/);
  await next({user:'现在几点了',reply:'上午'});
  assert.match(dom.markup(),/停顿后发送到小K会话/);
  assert.doesNotMatch(dom.markup(),/正在重连|打开日历/);
  await next({user:'现在几点了',reply:'上午十点',phase:'speaking'});
  assert.doesNotMatch(dom.markup(),/临时识别/);
  assert.equal(dom.markup().split('现在几点了').length,2);
  assert.equal(dom.markup().split('上午').length,2);
  await dom.click('静音');await next({turn:2,phase:'muted',muted:true,user:'下一句'});
  assert.match(dom.markup(),/麦克风已静音/);
  await dom.click('取消静音');await dom.click('收起字幕');
  assert.doesNotMatch(dom.markup(),/上午十点/);
  await dom.click('展开字幕');
  assert.match(dom.markup(),/上午十点.*下一句/);
  await dom.click('挂断并开始语音协作');
  assert.deepEqual(actions,['start','mute','unmute','stop']);
  await next({turn:2,stage:'failed',error:'音频流未关闭'});
  assert.match(dom.markup(),/音频流未关闭/);
  await dom.click('重拨');
  assert.notEqual(id,initial);
  await next({id:initial,stage:'ended',reply:'延迟旧回答'});
  await next({reply:'新回答'});
  assert.match(dom.markup(),/新回答/);
  assert.doesNotMatch(dom.markup(),/延迟旧回答|音频流未关闭|上午十点/);
  await dom.click('挂断并开始语音协作');
  assert.equal(actions.at(-1),'stop');
  await next({stage:'ended'});await next({stage:'ended'});
  assert.deepEqual(actions,['start','mute','unmute','stop','start','stop','assist']);
 });
});

test('浮窗字幕最多保留五十轮，新句同文不去重，重复快照不渲染，空帧不擦除末句',async t=>{
 await withClickDom(async()=>{
  const {withPhoneCaption}=await fixture(t);
  const line=(turn:number)=>({turn,user:'再说一次',reply:'可以'});
  let rows=[] as ReturnType<typeof line>[];
  for(let i=1;i<=54;i++)rows=withPhoneCaption(rows,line(i));
  assert.equal(rows.length,50);
  assert.equal(rows[0]?.turn,5);
  assert.equal(withPhoneCaption(rows,line(54)),rows);
  assert.equal(withPhoneCaption(rows,{...line(54),user:'',reply:''}),rows);
  assert.equal(withPhoneCaption(rows,{...line(53),reply:'旧句'}),rows);
 });
});


test('只有头像时点击仅展开，通话在确认音频关闭后收回头像，重新展开可回看字幕',async t=>{
 await withClickDom(async dom=>{
  const {VoiceAvatar,VoiceDock}=await fixture(t);
  let receive!:(value:PhoneFrame)=>void,id='';
  const events:string[]=[];
  const fold=(value:boolean)=>events.push(value?'fold':'show');
  Object.assign(window,{pointAssist:{
   onPhoneFrame:(fn:typeof receive)=>{receive=fn;return ()=>{};},
   onEntry:()=>()=>{},onToggle:()=>()=>{},
   phone:async(action:string,value:string)=>{events.push(action);id=value;},
  }});
  await dom.mount(createElement(VoiceAvatar,{expand:()=>fold(false)}));
  assert.doesNotMatch(dom.markup(),/麦克风|字幕|协作|通话|关闭浮窗/);
  assert.deepEqual(events,[]);
  await dom.click('展开小K语音浮窗');
  assert.deepEqual(events,['show']);
  await dom.mount(createElement(VoiceDock,{name:'小K',fold}));
  await dom.click('收为头像');
  assert.equal(events.at(-1),'fold');
  await dom.click('通话');
  const frame:PhoneFrame={id,stage:'live',turn:1,user:'你好',reply:'我在',muted:false,phase:'speaking',level:.4};
  await act(async()=>receive(frame));
  assert.doesNotMatch(dom.markup(),/收为头像/);
  await dom.click('挂断');
  assert.deepEqual(events.slice(-3),['show','start','stop']);
  await act(async()=>receive({...frame,stage:'ended',id:'old'}));
  assert.equal(events.at(-1),'stop');
  await act(async()=>receive({...frame,stage:'ended'}));
  assert.equal(events.at(-1),'fold');
  assert.match(dom.markup(),/你好.*我在/);
 });
});

test('头像麦克风需显式打开，接通前可取消，字幕展开后按同一通话收回，关闭只发送一次',async t=>{
 await withClickDom(async dom=>{
  const {VoiceDock}=await fixture(t);
  const calls:string[]=[];
  let receive!:(v:PhoneFrame)=>void,id='',compactId:string|undefined;
  let entry!:(mode:string)=>void;
  Object.assign(window,{pointAssist:{
   onPhoneFrame:(fn:typeof receive)=>{receive=fn;return ()=>{};},
   onEntry:(fn:typeof entry)=>{entry=fn;return ()=>{};},onToggle:()=>()=>{},
   phone:async(action:string,value:string)=>{calls.push(action);id=value;},
  }});
  function Panel(){
   const [folded,setFolded]=useState(true);
   const fold=useCallback((small:boolean,phoneId?:string)=>{compactId=phoneId;setFolded(small);},[]);
   return createElement(VoiceDock,{name:'小K',fold,folded});
  }
  const frame=async(changes:Partial<PhoneFrame>)=>act(async()=>receive({
   id,stage:'live',turn:0,user:'',reply:'',phase:'listening',level:.2,muted:false,...changes,
  }));
  await dom.mount(createElement(Panel));
  assert.match(dom.markup(),/开启语音接收/);
  assert.deepEqual(calls,[]);
  await dom.click('开启语音接收');
  const first=id;
  assert.match(dom.markup(),/取消语音接收/);
  assert.doesNotMatch(dom.markup(),/data-listen="on"/);
  await dom.click('取消语音接收');
  await frame({stage:'live'});
  assert.match(dom.markup(),/正在关闭语音接收/);
  await frame({stage:'ended'});
  await dom.click('开启语音接收');
  assert.notEqual(first,id);
  await frame({});await frame({id:first,stage:'ended'});
  assert.match(dom.markup(),/data-listen="on"/);
  assert.doesNotMatch(dom.markup(),/phone-captions|正在听/);
  await frame({turn:1,user:'读一下',phase:'hearing'});
  await frame({turn:1,user:'读一下',reply:'早上好',phase:'speaking'});
  assert.match(dom.markup(),/读一下.*早上好/);
  await frame({turn:1,user:'读一下',reply:'早上好'});
  await dom.click('收为头像');
  assert.equal(compactId,id);
  assert.match(dom.markup(),/data-listen="on"/);
  await act(async()=>entry('call'));
  assert.match(dom.markup(),/早上好/);
  await dom.click('收为头像');
  await dom.click('关闭语音接收');await dom.click('正在关闭语音接收');
  await frame({stage:'ended'});
  assert.match(dom.markup(),/data-listen="off"/);
  assert.deepEqual(calls,['listen','stop','listen','stop']);
 });
});

test('快捷收听被拒绝或麦克风启动失败时展开提示，重试前不继续接收语音',async t=>{
 await withClickDom(async dom=>{
  const {VoiceDock}=await fixture(t);
  let receive!:(v:PhoneFrame)=>void,id='',starts=0;
  Object.assign(window,{pointAssist:{
   onPhoneFrame:(fn:typeof receive)=>{receive=fn;return ()=>{};},
   onEntry:()=>()=>{},onToggle:()=>()=>{},
   phone:async(_action:string,value:string)=>{id=value;if(++starts===1)throw Error('voice_busy');},
  }});
  function Panel(){
   const [folded,fold]=useState(true);
   return createElement(VoiceDock,{name:'小K',fold,folded});
  }
  await dom.mount(createElement(Panel));
  await dom.click('开启语音接收');
  assert.match(dom.markup(),/暂时无法接通/);
  await dom.click('收为头像');
  assert.match(dom.markup(),/data-listen="off"/);
  await dom.click('开启语音接收');
  await act(async()=>receive({id,stage:'failed',turn:0,user:'',reply:'',phase:'error',level:0,muted:false,error:'请允许 KTeam 使用麦克风。'}));
  assert.match(dom.markup(),/请允许 KTeam 使用麦克风/);
  assert.equal(starts,2);
 });
});

test('接通超时仅请求停止一次，迟到的结束回执保留原因；重新开启后取消字幕选区恢复自动收回',async t=>{
 await withClickDom(async dom=>{
  const {VoiceDock}=await fixture(t);
  t.mock.timers.enable({apis:['setTimeout']});
  const actions:string[]=[];
  let receive!:(v:PhoneFrame)=>void,id='',selected=false;
  const events=new EventTarget();
  Object.assign(document,{addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events)});
  Object.assign(window,{getSelection:()=>({isCollapsed:!selected}),pointAssist:{
   onPhoneFrame:(fn:typeof receive)=>{receive=fn;return ()=>{};},
   onEntry:()=>()=>{},onToggle:()=>()=>{},
   phone:async(action:string,value:string)=>{actions.push(action);id=value;},
  }});
  function Panel(){
   const [folded,setFolded]=useState(true);
   const fold=useCallback((small:boolean)=>setFolded(small),[]);
   return createElement(VoiceDock,{name:'小K',fold,folded});
  }
  const tick=async(ms:number)=>act(async()=>{t.mock.timers.tick(ms);});
  const frame=async(changes:Partial<PhoneFrame>)=>act(async()=>receive({
   id,stage:'live',turn:1,user:'你好',reply:'在呢',phase:'listening',level:0,muted:false,...changes,
  }));
  await dom.mount(createElement(Panel));
  await dom.click('开启语音接收');
  await tick(20000);
  assert.match(dom.markup(),/接通超时/);
  await frame({phase:'hearing'});
  await frame({stage:'ended'});
  assert.match(dom.markup(),/接通超时，语音已关闭/);
  assert.deepEqual(actions,['listen','stop']);
  await dom.click('收为头像');
  await dom.click('开启语音接收');
  await frame({phase:'speaking'});
  await frame({});
  selected=true;events.dispatchEvent(new Event('selectionchange'));
  await tick(5000);
  assert.match(dom.markup(),/在呢/);
  selected=false;events.dispatchEvent(new Event('selectionchange'));
  await tick(4499);
  assert.match(dom.markup(),/在呢/);
  await tick(1);
  assert.match(dom.markup(),/data-listen="on"/);
  await dom.click('关闭语音接收');
  await tick(5500);
  assert.match(dom.markup(),/还未确认音频已停止/);
  await frame({stage:'ended'});
  assert.match(dom.markup(),/data-listen="off"/);
  await dom.click('展开小K语音浮窗');
  assert.doesNotMatch(dom.markup(),/还未确认|接通超时/);
  assert.deepEqual(actions,['listen','stop','listen','stop']);
 });
});
