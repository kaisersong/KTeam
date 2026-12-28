import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {AssistTreeText,readAssistTree} from '../desktop/assist-capture.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {quickNavigationTarget,voiceSurface} from '../desktop/voice-controls.js';

const frame={x:10,y:12,w:120,h:26};
const button={role:'AXButton',actions:['AXPress'],enabled:true,frame,label:'显示侧边栏',element_token:'snapshot:1'};
const view=(items:unknown[],png=Buffer.from('window'))=>
 voiceSurface('应用','窗口',{x:0,y:0,width:640,height:480},items,png).surface;
const click={action:'click',id:1} as const;
const windowId=randomUUID();
const picker=async()=>[{id:windowId,label:'应用',app:'应用',frontmost:true}];
const input={sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},localNavigation:true};

test('AX 只复用检查过的文本块，末尾变更重新检查，结构和权限始终重新判定',async()=>{
 const review=new AssistTreeText();
 const rows=Array.from({length:129},(_,i)=>({role:'AXStaticText',value:'第'+i+'行'}));
 assert.equal(review.check(rows),5);
 assert.equal(review.check(rows.map(n=>({...n,element_token:'fresh'}))),0);
 rows[128]!.value='今天';
 assert.equal(review.check(rows),1);
 const elements=[{role:'AXWindow',subrole:'AXStandardWindow'},...rows];
 const read=(patch:Record<string,unknown>={})=>readAssistTree({pid:7,window:3},async()=>({
  pid:7,window_id:3,elements,total_element_count:elements.length,truncated:false,...patch
 }),review);
 await read();
 await assert.rejects(read({degraded:true}),/assist_capture/);
 await assert.rejects(read({window_title:'安全码'}),{code:'assist_capture_sensitive',message:'assist_capture_sensitive'});
 await assert.rejects(read({observations:[{role:'AXStaticText',value:'支付'}]}),{code:'assist_capture_sensitive'});
 await assert.rejects(read({observations:[{role:'AXTextField',is_password:true}]}),/assist_capture/);
 await assert.rejects(read({observations:[{role:'AXDialog'}]}),/assist_capture/);
 for(const name of ['label','value_description','title','placeholder','value','description','help']){
  await assert.rejects(read({observations:[{role:'AXStaticText',[name]:'密\u200b 码'}]}),/assist_capture/);
  await read();
 }
 assert.doesNotMatch(JSON.stringify(review),/今天|第1行|fresh/);
});

test('仅明确、可逆的栏位切换能使用本次快速导航，敏感、歧义、设置和业务选项均排除',()=>{
 for(const label of ['显示侧边栏','隐藏边栏','收起工具栏','展开导航栏'])
  assert.ok(quickNavigationTarget(view([{...button,label}]),click));
 for(const other of [
  [{...button,role:'AXCheckBox'}],[{...button,role:'AXRadioButton',value:'0'}],
  [{...button,label:'显示更多收件人'}],[{...button,label:'显示密码'}],
  [{...button,help:'发送消息'}],[button,button],[button,{...button,label:'隐藏侧边栏'}],
  [button,{...button,label:'显示 侧边栏'}]
 ])assert.equal(quickNavigationTarget(view(other),click),false);
});

test('会话授权与本步主机匹配同时生效，末步优先只读核验，失败不重放也不误报成功',async()=>{
 for(const mode of ['off','model','local','readMore','failed'] as const){
  let approvals=0,sent=0,receipts=0,checks=0,reads=0;
  const computer=new VoiceComputer({
   controlList:picker,startControl(){},async checkControl(){return true;},
   async observe(){
    const png=Buffer.from('frame'+reads++);
    return {native:true,capturedAt:performance.now(),revision:String(reads),app:'应用',frame:{png,width:32,height:16},
     surface:view([{...button,label:sent?'隐藏侧边栏':'显示侧边栏'}],png)};
   },
   async localReceipt(){
    receipts++;
    if(mode==='failed')throw Error('assist_capture');
    return mode!=='readMore';
   },
   async perform(_id,_b,_a,_s,dispatch){
    assert.equal(checks,1);
    dispatch!();sent++;
   },close(){}
  });
  try{
   await computer.preview();
   computer.startControl();
   const run=computer.run({...input,quickNavigation:mode!=='off',
    async revalidate(){checks++;},
    notify(p){if(p.approval){approvals++;computer.decide(1,p.approval.id,true);}},
    async request(payload,local,claim){
     if(payload.step===1){
      if(mode==='model')await claim!();
      else local!(true);
      return click;
     }
     if(mode!=='model'){
      assert.equal(receipts,1);
      assert.equal(reads,mode==='readMore'?3:2);
      assert.deepEqual(payload.controls,[]);
      assert.equal(payload.png,undefined);
     }
     return {action:'answer',text:'已核对'};
    }});
   if(mode==='failed')await assert.rejects(run,/assist_effect_unknown/);
   else await run;
   assert.equal(sent,1);
   assert.equal(approvals,mode==='off'||mode==='model'?1:0);
  }finally{computer.close();}
 }
});

test('视频采样不顶掉已核验热帧，未开启、正在采样或已经进入规划时不追加预读',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 const frames:Buffer[]=[];
 let finish!:()=>void;
 const computer=new VoiceComputer({
  controlList:picker,async checkControl(){return true;},setVideoSink(){},
  async observe(){
   const png=Buffer.from('frame'+frames.length);
   frames.push(png);
   if(frames.length===3)await new Promise<void>(resolve=>{finish=resolve;});
   return {native:true,revision:'1',app:'应用',capturedAt:now,frame:{png,width:32,height:16},surface:view([button],png)};
  },
  async perform(){assert.fail('不应操作');},close(){}
 });
 t.after(()=>computer.close());
 await computer.preview();
 computer.prefetch(undefined,false,true);
 assert.equal(frames.length,1);
 computer.setVideoSink(()=>{});
 computer.prefetch();
 await tick();
 now+=149;
 computer.prefetch(undefined,false,true);
 assert.equal(frames.length,2);
 now++;
 computer.prefetch(undefined,false,true);
 now+=500;
 computer.prefetch(undefined,false,true);
 assert.equal(frames.length,3);
 await computer.run({...input,localNavigation:false,async request(payload){
  assert.equal(Buffer.from(String(payload.png),'base64').toString(),'frame1');
  finish();
  await tick();
  computer.prefetch(undefined,false,true);
  return {action:'answer',text:'已查看'};
 }});
 assert.equal(frames.length,3);
 assert.ok(frames.every(png=>png.every(v=>v===0)));
});

test('版本复核失效时只复用本次排队期间已完成且重新核验过的视频帧，拒绝过期和权限丢失',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 for(const mode of ['current','changed','denied','expired','unbound','wrongTitle','reselected','unconfirmed','recovered']){
  let finish!:()=>void;
  const checked:string[]=[],frames:Buffer[]=[];
  const computer=new VoiceComputer({
   controlList:picker,async checkControl(_id,_signal,revision){
    checked.push(revision!);
    if(revision==='1'){
     finish();
     await tick();
     if(mode==='expired')now+=1351;
     return false;
    }
    if(mode==='denied')throw Error('assist_permission');
    if(mode==='reselected')await computer.preview(windowId);
    if(mode==='unconfirmed')return undefined as unknown as boolean;
    return mode!=='changed';
   },setVideoSink(){},
   async observe(){
    const index=frames.length;
    const png=Buffer.from('view'+index);
    frames.push(png);
    if(index===2)await new Promise<void>(resolve=>{finish=resolve;});
    const surface=view([button],png);
    if(index===2&&mode==='wrongTitle')surface.identity='其他窗口';
    return {native:true,revision:index===2&&mode==='unbound'?undefined:String(index),app:'应用',
     capturedAt:now,frame:{png,width:32,height:16},surface};
   },
   async perform(){assert.fail('不应操作');},close(){}
  });
  try{
   await computer.preview();
   computer.setVideoSink(()=>{});
   computer.prefetch();
   await tick();
   now+=300;
   computer.prefetch(undefined,false,true);
   const rejected=mode==='wrongTitle'||mode==='reselected'||mode==='denied';
   const result=computer.run({...input,localNavigation:false,async request(payload){
    assert.equal(rejected,false);
    assert.equal(Buffer.from(String(payload.png),'base64').toString(),['current','recovered'].includes(mode)?'view2':'view3');
    return {action:'answer',text:'已查看'};
   }});
   if(rejected)await assert.rejects(result,mode==='denied'?/assist_permission/:/assist_changed/);
   else await result;
   assert.deepEqual(checked,mode==='unbound'||mode==='wrongTitle'?['1']:['1','2']);
   await tick();
   assert.ok(frames.every(frame=>frame.every(v=>v===0)));
  }finally{computer.close();}
 }
});

test('已接收首帧的导航用原生版本探测静止画面，采样不延长图龄且规划仍独立检查',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 for(const mode of ['stable','repeat','repeatMiss','repeatDenied','changed','expired','late','denied','newClip','unbound'] as const){
  const frames:Buffer[]=[],checked:string[]=[];
  const computer=new VoiceComputer({
   controlList:picker,setVideoSink(){},
   async observe(){
    const index=frames.length,png=Buffer.from(String(index));
    frames.push(png);
    return {app:'应用',native:true,revision:mode==='unbound'&&index===1?undefined:String(index),
     capturedAt:now,frame:{png,width:32,height:16},surface:view([button],png)};
   },
   async checkControl(_id,_signal,revision){
    checked.push(revision!);
    if(mode==='denied'||mode==='repeatDenied'&&checked.length===2)throw Error('assist_permission');
    return !(mode==='changed'&&checked.length===1||(mode==='late'||mode==='repeatMiss')&&checked.length===2);
   },
   async perform(){assert.fail('不允许派发');},close(){}
  });
  try{
   await computer.preview();
   computer.setVideoSink(()=>{});
   computer.prefetch(undefined,false,true);
   await tick();
   if(mode==='newClip')computer.setVideoSink(()=>{});
   now+=420;
   computer.prefetch(undefined,false,'probe');
   computer.prefetch(undefined,false,'probe');
   await tick();
   assert.equal(frames.length,['newClip','unbound','changed'].includes(mode)?3:2);
   if(mode.startsWith('repeat')){
    now+=240;
    computer.prefetch(undefined,false,'probe');await tick();
    assert.equal(frames.length,mode==='repeatMiss'?3:2);
    assert.deepEqual(checked,['1','1']);
   }
   if(mode==='expired')now+=931;
   if(mode==='denied'){
    now+=450;computer.prefetch(undefined,false,'probe');await tick();
    assert.equal(frames.length,2);
   }
   computer.setVideoSink();
   const operation=computer.run({...input,localNavigation:false,async request(payload){
    assert.equal(Buffer.from(String(payload.png),'base64').toString(),mode==='stable'||mode==='repeat'?'1':'2');
    return {action:'answer',text:'已查看'};
   }});
   if(mode==='denied'||mode==='repeatDenied')await assert.rejects(operation,/assist_permission/);
   else await operation;
   assert.deepEqual(checked,mode==='denied'?['1']:mode==='newClip'||mode==='unbound'?['2']:
    mode==='changed'?['1','2']:mode==='repeat'?['1','1','1']:mode==='repeatMiss'?['1','1','2']:['1','1']);
   assert.ok(frames.every(png=>png.every(v=>v===0)));
  }finally{computer.close();}
 }
});

test('刷新没有稳定版本时保留本段原图，合并静音预查并在规划前重新核对',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 for(const mode of ['current','expired','changed','denied','cancel','newClip']){
  const frames:Buffer[]=[],checks:string[]=[];
  let release!:()=>void;
  const computer=new VoiceComputer({
   controlList:picker,setVideoSink(){},
   async observe(){
    const index=frames.length,png=Buffer.from(String(index));
    frames.push(png);
    if(index===2)await new Promise<void>(resume=>{release=resume;});
    return {app:'应用',native:true,revision:index===2?undefined:String(index),capturedAt:now,
     frame:{png,width:32,height:16},surface:view([button],png)};
   },
   async checkControl(_id,_signal,revision){
    checks.push(revision!);
    if(mode==='denied')throw Error('assist_permission');
    return mode!=='changed'||checks.length>1;
   },
   async perform(){assert.fail('不允许派发');},close(){}
  });
  try{
   await computer.preview();
   computer.setVideoSink(()=>{});
   computer.prefetch(undefined,false,true);await tick();
   now+=250;
   computer.prefetch(undefined,false,true);
   computer.prepareTurn(()=>true);
   computer.prepareTurn(()=>true);
   if(mode==='cancel')computer.interrupt();
   if(mode==='newClip')computer.setVideoSink(()=>{});
   release();await tick();
   assert.ok(frames[2]!.every(v=>!v));
   if(mode==='cancel'||mode==='newClip'){
    assert.deepEqual(checks,[]);
    continue;
   }
   assert.deepEqual(checks,['1']);
   if(mode==='expired')now+=1100;
   computer.setVideoSink();
   const operation=computer.run({...input,localNavigation:false,async request(payload){
    assert.equal(Buffer.from(String(payload.png),'base64').toString(),mode==='current'?'1':'3');
    return {action:'answer',text:'已查看'};
   }});
   if(mode==='denied')await assert.rejects(operation,/assist_permission/);
   else await operation;
   assert.deepEqual(checks,mode==='denied'?['1']:['1',mode==='changed'?'3':'1']);
   assert.ok(frames.every(png=>png.every(v=>v===0)));
  }finally{computer.close();}
 }
});

test('长停顿期间只增加一次同段版本检查，过期、接管、换段和权限错误不得复用或重试',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 t.mock.timers.enable({apis:['setTimeout']});
 for(const mode of ['stable','changed','cancel','newClip','inactive','denied']){
  const frames:Buffer[]=[],checks:string[]=[];
  let active=true;
  const computer=new VoiceComputer({
   controlList:picker,setVideoSink(){},
   async observe(){
    const index=frames.length,png=Buffer.from(String(index));
    frames.push(png);
    return {app:'应用',native:true,revision:String(index),capturedAt:now,
     frame:{png,width:32,height:16},surface:view([button],png)};
   },
   async checkControl(_id,_signal,revision){
    checks.push(revision!);
    if(mode==='denied'&&checks.length===2)throw Error('assist_permission');
    return mode!=='changed'||checks.length!==2;
   },
   async perform(){assert.fail('只允许检查');},close(){}
  });
  try{
   await computer.preview();
   computer.setVideoSink(()=>{});
   computer.prefetch(undefined,false,true);await tick();
   computer.prepareTurn(()=>active);await tick();
   if(mode==='newClip')computer.setVideoSink(()=>{});
   if(mode==='cancel')computer.interrupt();
   if(mode==='inactive')active=false;
   now+=420;t.mock.timers.tick(420);await tick();
   if(['newClip','cancel','inactive'].includes(mode)){
    assert.deepEqual(checks,['1']);assert.equal(frames.length,2);
    continue;
   }
   assert.deepEqual(checks,['1','1']);
   assert.equal(frames.length,mode==='changed'?3:2);
   now+=500;t.mock.timers.tick(500);await tick();
   assert.equal(checks.length,2);
   computer.setVideoSink();
   const operation=computer.run({...input,localNavigation:false,async request(payload){
    assert.equal(Buffer.from(String(payload.png),'base64').toString(),mode==='changed'?'2':'1');
    return {action:'answer',text:'已查看'};
   }});
   if(mode==='denied')await assert.rejects(operation,/assist_permission/);
   else await operation;
   assert.deepEqual(checks,mode==='denied'?['1','1']:['1','1',mode==='changed'?'2':'1']);
   assert.ok(frames.every(png=>png.every(v=>v===0)));
  }finally{computer.close();}
 }
});
