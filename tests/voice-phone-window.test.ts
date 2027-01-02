import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {PhoneWindow} from '../desktop/phone-window.js';
import {phoneWindowIntent} from '../src/service/voice-phone-intent.js';

test('实时通话仅接受明确的本机应用口令和关于眼前画面的问句',()=>{
 for(const s of ['我现在打开的是什么界面？在干嘛？','我当前在做什么？','这个窗口里写了什么？','帮我看看当前界面。'])assert.equal(phoneWindowIntent(s),'screen',s);
 for(const s of ['打开云之家。','嗯，切换到日历','把计算器打开'])assert.equal(phoneWindowIntent(s),'application',s);
 for(const s of ['别看一下我的屏幕','屏幕是什么材料做的','我不需要你描述当前窗口','如果打开云之家','请点击这个窗口里的什么按钮',
  '比如打开日历','请打开云之家然后发消息','他刚才说打开日历','“打开云之家”','打开日历，不对，取消','今天天气怎么样？'])assert.equal(phoneWindowIntent(s),undefined,s);
});

const packet={interrupt:1,user:'打开云之家。',audio:'AAAA',reply:'通用回答',final:true};
test('预览不派发，同一终稿只领取一次，异步核验期间过滤通用回复和迟到音频',async()=>{
 const turns:number[]=[];
 const lane=new PhoneWindow('phone',async(id,turn)=>{assert.equal(id,'phone');turns.push(turn);return '已打开';});
 assert.equal(lane.audio({...packet,final:false},false).audio,'');assert.deepEqual(turns,[]);
 assert.equal(lane.audio(packet,false).reply,'');
 await setImmediate();
 const finished=lane.audio(packet,false);
 assert.equal(finished.windowAnswer,true);assert.equal(finished.reply,'已打开');assert.equal(finished.audio,'');
 const ordinary={...packet,user:'你叫什么名字？',interrupt:3,final:false};
 assert.deepEqual(lane.audio(ordinary,false),ordinary);
 assert.equal(lane.audio({...packet,interrupt:2},false).reply,'');
 assert.deepEqual(turns,[1]);
});

test('静音、换轮和挂断撤销在途任务，重连或解除静音均不重放',async()=>{
 for(const mode of ['mute','new','close']){
  let count=0,signal:AbortSignal|undefined;
  const lane=new PhoneWindow('phone',async(_id,_turn,s)=>{count++;signal=s;return '过期';});
  lane.audio(packet,false);
  if(mode==='mute')lane.audio(packet,true);
  if(mode==='new')lane.audio({...packet,interrupt:2,user:'你好'},false);
  if(mode==='close')lane.close();
  await setImmediate();
  assert.equal(signal?.aborted,true);
  assert.equal(lane.audio(packet,false).reply,'');assert.equal(count,1);
 }
});

test('看屏权限不足时说明原因，下一轮仍能正常交谈',async()=>{
 const lane=new PhoneWindow('phone',async()=>{throw Error('assist_permission');});
 lane.audio({...packet,user:'现在是什么界面？'},false);
 await setImmediate();
 assert.match(lane.audio(packet,false).reply,/权限/);
 const next={...packet,interrupt:2,user:'你好'};
 assert.deepEqual(lane.audio(next,false),next);
});

test('先显示看屏全文，稍后只派发一次本地短播报，通话中的通用回答始终被丢弃',async()=>{
 const answer='当前窗口是文本编辑，你正在编辑一份文档。文档中提到今年上半年的业务情况，光标在文末。';
 let resolve!:(samples:Buffer)=>void;
 const voice=new Promise<Buffer>(done=>{resolve=done;});
 const spoken:string[]=[];
 const lane=new PhoneWindow('phone',async()=>answer,async text=>{spoken.push(text);return voice;});
 const query={...packet,user:'我现在打开的是什么界面？在干嘛？'};
 lane.audio(query,false);await setImmediate();
 assert.deepEqual(spoken,['当前窗口是文本编辑，你正在编辑一份文档。']);
 const pending=lane.audio(query,false);
 assert.equal(pending.reply,answer);assert.equal(pending.audio,'');
 const pcm=Buffer.from([1,2,3,4]);
 resolve(pcm);await setImmediate();
 assert.equal(lane.audio(query,false).audio,'AQIDBA==');assert.ok(!pcm.some(Boolean));
 assert.equal(lane.audio({...query,user:query.user+'。'},false).audio,'');
 assert.equal(spoken.length,1);
 lane.close();
});

test('合成期间静音、换轮、挂断或者本机语音失败都不能播放过期内容或阻断下一轮',async()=>{
 for(const mode of ['mute','new','close','fail','odd']){
  let resolve!:(samples:Buffer)=>void;
  const voice=new Promise<Buffer>(done=>{resolve=done;});
  let signal:AbortSignal|undefined;
  const lane=new PhoneWindow('phone',async()=>'已打开',async(_text,s)=>{
   signal=s;
   if(mode==='fail')throw Error('failed');
   return voice;
  });
  const next={...packet,interrupt:2,user:'你好'};
  lane.audio(packet,false);await setImmediate();
  assert.equal(lane.audio(packet,false).reply,'已打开');
  if(mode==='mute')lane.audio(packet,true);
  if(mode==='new')lane.audio(next,false);
  if(mode==='close')lane.close();
  const broken=mode==='odd'||mode==='fail';
  assert.equal(signal?.aborted,!broken);
  resolve(Buffer.alloc(mode==='odd'?3:4,9));await setImmediate();
  assert.equal(lane.audio(packet,false).audio,'');
  if(mode!=='close')assert.deepEqual(lane.audio(next,false),next);
 }
});
