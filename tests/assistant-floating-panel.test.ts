import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {privateTempDir} from './helpers/private-temp.js';

const assistant={id:'k',name:'小K',binding:{kind:'xiaok-hosted'},isAssistant:true};
const room={roomId:'home',kind:'assistant',botId:assistant.id};
const command='kteam:phone-command',frame='kteam:phone-frame';
const live={stage:'live',phase:'speaking',turn:1,user:'告诉我进度',reply:'正在汇总',muted:false,level:0.35};

// Exercise the production IPC handlers with separate main and panel frame identities.
// Only the Electron window boundary is substituted, without creating a native window.
async function fixture(t:TestContext,callOnly=false,
 call:(_:string,input:{action:string})=>Promise<unknown>=async()=>assert.fail('unexpected collaboration request')){
 const root=privateTempDir(join(process.cwd(),'node_modules/.kteam-floating-phone-'));
 const file=join(root,'panel.cjs');
 t.after(()=>rmSync(root,{force:true,recursive:true}));
 const output=await build({
  stdin:{resolveDir:process.cwd(),contents:"export {installPointAssistPanel} from './desktop/point-assist-panel';export {installVoicePanelIpc} from './desktop/voice-panel-ipc';export {MainMicrophone} from './desktop/point-assist-access';export {boundary} from 'electron';"},
  platform:'node',format:'cjs',bundle:true,packages:'external',write:false,define:{'import.meta.url':JSON.stringify(import.meta.url)},
  plugins:[{name:'test-electron',setup(builder){
   builder.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'test'}));
   builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export let app,BrowserWindow,clipboard,ipcMain,Menu,screen; export function boundary(value){({app,BrowserWindow,clipboard,ipcMain,Menu,screen}=value);}'}));
  }}],
 });
 writeFileSync(file,output.outputFiles[0]!.contents);
 const {installPointAssistPanel,installVoicePanelIpc,MainMicrophone,boundary}=createRequire(import.meta.url)(file);
 const handlers=new Map<string,Function>();
 const ipcMain=Object.assign(new EventEmitter(),{handle:(name:string,handler:Function)=>handlers.set(name,handler)});
 const display={id:1,workArea:{x:0,y:24,width:1280,height:800}};
 const left={id:2,workArea:{x:-1440,y:-100,width:1440,height:900}};
 const cursor={x:620,y:40};
 const nearest=({x}:{x:number})=>x<0?left:display;
 type Bounds=typeof display.workArea;
 type Item={label?:string;enabled?:boolean;click?:()=>void};
 let menu:Item[]=[];
 class Window extends EventEmitter{
  visible=false;destroyed=false;focusable=false;throttle=true;
  options?:Bounds&{transparent?:boolean;hasShadow?:boolean};
  bounds={...display.workArea};
  getBounds(){return this.bounds;}
  setBounds(bounds:Bounds){this.bounds=bounds;}
  sent:{name:string;value:unknown}[]=[];
  messages(name:string){return this.sent.filter(item=>item.name===name).map(item=>item.value);}
  webContents=Object.assign(new EventEmitter(),{mainFrame:{},setWindowOpenHandler(){},isDestroyed:()=>this.destroyed,
   setBackgroundThrottling:(on:boolean)=>{this.throttle=on;},send:(name:string,value:unknown)=>this.sent.push({name,value})});
  get event(){return {senderFrame:this.webContents.mainFrame,sender:this.webContents};}
  isVisible(){return this.visible;}
  isFocusable(){return this.focusable;}
  setFocusable(on:boolean){this.focusable=on;}
  isDestroyed(){return this.destroyed;}
  destroy(){this.destroyed=true;this.visible=false;this.emit('closed');}
  showInactive(){this.visible=true;}
  setContentProtection(){}
  setVisibleOnAllWorkspaces(){}
  async loadFile(){this.emit('ready-to-show');}
 }
 const main=new Window();
 let floating:Window;
 boundary({
  BrowserWindow:class extends Window{
   constructor(opts:Bounds){
    super();floating=this;this.options=opts;
    const {x,y,width,height}=opts;
    this.bounds={x,y,width,height};
   }
  },
  app:{getAppPath:()=>root},ipcMain,
  Menu:{buildFromTemplate:(items:Item[])=>({popup:()=>{menu=items;}})},
  screen:{getCursorScreenPoint:()=>cursor,getDisplayNearestPoint:nearest,getDisplayMatching:nearest},
 });
 const api={
  teams:async()=>({rooms:[room,{...room,kind:'direct',roomId:'direct'},{...room,roomId:'other',botId:'other'}]}),
  bots:async()=>({bots:[assistant,{...assistant,id:'other',isAssistant:false}]}),
 };
 const controller={occupied:false};
 const microphone=new MainMicrophone(),state={visible:false};
 const panel=installPointAssistPanel({root,microphone,state,callOnly,main:()=>main,api:()=>api,controller:callOnly?undefined:controller,call});
 installVoicePanelIpc(()=>main,()=>panel,async()=>panel,microphone,state);
 t.after(()=>panel.close());
 const open=(roomId='home',event=main.event)=>handlers.get('kteam:open-voice-assist')!(event,roomId,'call');
 const invoke=(method:string,input?:unknown,event=floating.event)=>handlers.get('kteam:point-assist')!(event,method,input);
 const phone=(id:string,action:string)=>invoke('phone',{id,action});
 const mic=(id?:string,token?:string,event=main.event)=>handlers.get('kteam:main-microphone')!(event,token,id);
 const send=(data:unknown,event=main.event)=>ipcMain.emit(frame,event,data);
 const fit=(height:number,compact=false,phoneId?:string)=>invoke('fit',{height,compact,phoneId});
 const move=(action:string,x:number,y:number)=>{Object.assign(cursor,{x,y});return invoke('move',action);};
 const context=()=>{menu=[];floating.webContents.emit('context-menu',{},{});return menu;};
 return {panel,main,api,open,invoke,phone,mic,send,fit,move,context,controller,get floating(){return floating;}};
}

test('小K浮窗通话仅接受当前主窗和已绑定的助理会话，打开过程中主窗更换也会拒绝',async t=>{
 const f=await fixture(t);
 const forged={...f.main.event,senderFrame:{}};
 assert.equal((await f.open('home',forged)).code,'desktop_sender_forbidden');
 for(const name of ['missing','other','direct'])assert.equal((await f.open(name)).ok,false);
 const bots=f.api.bots;
 f.api.bots=async()=>({bots:[{...assistant,binding:{kind:'local-native'}}]});
 assert.equal((await f.open()).ok,false);
 f.api.bots=bots;
 const opening=f.open();
 f.main.webContents.mainFrame={};
 assert.equal((await opening).ok,false);
 assert.equal(f.panel.active,false);
 const token=await f.mic();
 assert.ok(token);
 assert.equal((await f.open()).code,'voice_busy');
 await f.mic(undefined,token);
 assert.equal((await f.open()).ok,true);
 const id=randomUUID();
 assert.equal((await f.invoke('phone',{action:'start',id},f.main.event)).ok,false);
 assert.equal((await f.phone('malformed','start')).ok,false);
 assert.equal((await f.phone(id,'unknown')).ok,false);
 f.floating.visible=false;
 assert.equal((await f.phone(id,'start')).ok,false);
 assert.deepEqual(f.main.messages(command),[]);
});

test('浮窗通话独占麦克风和协作入口，双向字幕仅传给当前浮窗且过滤非显示数据',async t=>{
 const f=await fixture(t);
 f.panel.shortcut();
 const selection=await f.invoke('target');
 assert.deepEqual(selection.choices.map((c:{roomId:string})=>c.roomId),['home','other']);
 assert.equal((await f.open()).ok,true);
 const id=randomUUID(),stale=randomUUID();
 const start={action:'start',id,roomId:'home',botId:'k'};
 assert.equal(f.panel.acceptsDuplex(start),false);
 const results=await Promise.all([f.phone(id,'start'),f.phone(id,'start')]);
 assert.equal(results.filter(r=>r.ok).length,1);
 assert.equal((await f.phone(stale,'start')).ok,false);
 assert.equal((await f.phone(stale,'stop')).ok,false);
 assert.deepEqual(f.main.messages(command),[start]);
 assert.equal(f.main.throttle,false);
 assert.equal(f.panel.acceptsDuplex(start),true);
 assert.equal(f.panel.acceptsDuplex({...start,roomId:'other'}),false);
 assert.equal(f.panel.acceptsDuplex({...start,botId:'other'}),false);
 for(const method of ['voiceBar','screenAssist','choose','screenInChat']){
  assert.equal((await f.invoke(method,method==='choose'?'other':{action:'inspect'})).code,'desktop_sender_forbidden');
 }
 assert.equal(await f.mic(),undefined);
 assert.equal(await f.mic(stale),undefined);
 assert.equal(await f.mic(id,undefined,f.floating.event),undefined);
 const token=await f.mic(id);
 assert.ok(token);
 await f.mic(id,token,f.floating.event);
 assert.equal(await f.mic(id),undefined);
 f.send({...live,id},f.floating.event);
 f.send({...live,id:stale});
 f.send({...live,id,level:NaN});
 f.send({...live,id,turn:-1});
 f.send({...live,id,phase:'send'});
 assert.deepEqual(f.floating.messages(frame),[]);
 f.send({...live,id,level:2,history:['不属于字幕'],audio:new Uint8Array(32)});
 assert.deepEqual(f.floating.messages(frame),[{...live,id,level:1,realtime:false,error:undefined}]);
 for(const action of ['mute','unmute','stop'])assert.equal((await f.phone(id,action)).ok,true);
 assert.deepEqual(f.main.messages(command),[start,{id,action:'mute'},{id,action:'unmute'},{id,action:'stop'}]);
 assert.equal(f.panel.acceptsDuplex(start),false);
 assert.equal((await f.phone(id,'stop')).ok,false);
 await f.mic(id,token);
 f.send({...live,id,stage:'ended'});
 assert.equal(f.main.throttle,true);
 assert.equal(await f.mic(id),undefined);
 assert.equal((await f.phone(id,'start')).ok,false);
 assert.equal((await f.invoke('choose','other')).botId,'other');
 assert.equal((await f.phone(randomUUID(),'start')).ok,false);
});

test('接通失败后可重拨，旧帧不能结束新通话，渲染进程退出时只挂断一次',async t=>{
 const f=await fixture(t);
 assert.equal((await f.open()).ok,true);
 const first=randomUUID(),next=randomUUID();
 assert.equal((await f.phone(first,'start')).ok,true);
 f.send({...live,id:first,stage:'failed',phase:'error',error:'麦克风不可用'});
 assert.equal(f.floating.messages(frame).length,1);
 assert.equal((await f.phone(next,'start')).ok,true);
 const before=f.floating.messages(frame);
 f.send({...live,id:first,stage:'ended'});
 assert.deepEqual(f.floating.messages(frame),before);
 const previous=f.floating.event;
 f.floating.webContents.emit('render-process-gone');
 f.panel.close();
 assert.equal(f.panel.active,false);
 assert.deepEqual(f.main.messages(command),[
  {id:first,action:'start',roomId:'home',botId:'k'},{id:next,action:'start',roomId:'home',botId:'k'},{id:next,action:'stop'},
 ]);
 assert.equal((await f.open()).ok,true);
 assert.equal((await f.invoke('phone',{id:randomUUID(),action:'start'},previous)).ok,false);
 f.send({...live,id:next});
 assert.deepEqual(f.floating.messages(frame),[]);
 assert.equal((await f.phone(randomUUID(),'start')).ok,true);
});

test('从菜单打开浮窗不自动收音，复核期间取消或成员撤权不会启动通话，主窗重置释放占用',async t=>{
 const f=await fixture(t,true);
 await f.panel.dock();
 const initial=await f.invoke('target');
 assert.equal(initial.entry,'dock');
 assert.equal(initial.callOnly,true);
 assert.equal((await f.invoke('voiceBar',{action:'inspect'})).code,'desktop_sender_forbidden');
 assert.equal((await f.invoke('screenAssist',{action:'list'})).code,'desktop_sender_forbidden');
 assert.deepEqual(f.main.messages(command),[]);
 const regularBeforeCall=await f.mic();
 assert.ok(regularBeforeCall);
 assert.equal((await f.phone(randomUUID(),'start')).ok,false);
 await f.mic(undefined,regularBeforeCall);
 const id=randomUUID(),bots=f.api.bots;
 f.api.bots=async()=>({bots:[]});
 assert.equal((await f.phone(id,'start')).code,'assist_changed');
 let unblock!:()=>void,entered!:()=>void;
 const hold=new Promise<void>(resolve=>{unblock=resolve;});
 const checking=new Promise<void>(resolve=>{entered=resolve;});
 f.api.bots=async()=>{entered();await hold;return bots();};
 const pending=f.phone(id,'start');
 await checking;
 assert.equal(await f.mic(id),undefined);
 assert.equal((await f.phone(id,'stop')).ok,true);
 unblock();
 assert.equal((await pending).code,'assist_changed');
 assert.deepEqual(f.main.messages(command),[]);
 f.api.bots=bots;
 const next=randomUUID();
 assert.equal((await f.phone(next,'start')).ok,true);
 const token=await f.mic(next);
 assert.ok(token);
 f.panel.resetMain();
 assert.equal(f.panel.active,false);
 assert.equal(f.main.throttle,true);
 assert.equal(await f.mic(next),undefined);
 const regular=await f.mic();
 assert.ok(regular);
 await f.mic(undefined,token);
 assert.equal(await f.mic(),undefined);
 await f.mic(undefined,regular);
});

test('小K头像按系统指针跨屏拖动，贴边展开并连续改变字幕高度后回到原位',async t=>{
 const f=await fixture(t,true);
 await f.panel.dock();
 const w=f.floating;
 assert.equal(f.context().some(item=>item.label==='语音协作'),false);
 const initial={x:1200,y:269,width:64,height:64};
 assert.deepEqual(w.bounds,initial);
 assert.equal(w.options?.transparent,true);
 assert.equal(w.options?.hasShadow,false);
 assert.equal((await f.invoke('move','start',f.main.event)).ok,false);
 assert.equal((await f.invoke('move',{action:'drag',x:42,y:42})).ok,false);
 assert.equal((await f.move('start',15,30)).ok,false);
 assert.equal((await f.move('drag',400,200)).ok,false);
 assert.equal((await f.invoke('fit',{height:0,compact:true})).ok,false);
 assert.equal((await f.invoke('fit',{height:90,compact:1})).ok,false);
 assert.deepEqual(w.bounds,initial);
 await f.fit(200);
 assert.deepEqual(w.bounds,{x:880,y:269,width:384,height:200});
 assert.equal((await f.move('start',885,270)).ok,false);
 await f.fit(64,true);
 assert.deepEqual(w.bounds,initial);
 assert.equal((await f.move('start',1220,299)).ok,true);
 await f.move('drag',500,490);
 assert.deepEqual(w.bounds,{x:480,y:460,width:64,height:64});
 await f.move('drag',-1439,-99);
 assert.deepEqual(w.bounds,{x:-1440,y:-100,width:64,height:64});
 await f.move('drag',-1,799);
 await f.move('end',-1,799);
 assert.equal((await f.move('drag',600,600)).ok,false);
 const corner={x:-64,y:736,width:64,height:64};
 assert.deepEqual(w.bounds,corner);
 await f.fit(200);
 assert.deepEqual(w.bounds,{x:-400,y:584,width:384,height:200});
 await f.fit(980);
 assert.deepEqual(w.bounds,{x:-400,y:-6,width:384,height:790});
 await f.fit(64,true);
 await f.fit(64,true);
 assert.deepEqual(w.bounds,corner);
 await f.fit(120);
 w.bounds={x:240,y:48,width:384,height:120};
 await f.fit(64,true);
 assert.deepEqual(w.bounds,{x:240,y:48,width:64,height:64});
});

test('头像菜单只在当前窗口待机时可拨号或协作，停止后收起恢复听写，切换成员后旧菜单失效',async t=>{
 const f=await fixture(t,false,async(_,input)=>input.action==='inspectVoice'
  ?{ok:true,stamp:'host',asr:'https://audio.test',provider:'https://model.test',model:'fixture',streaming:true}:{ok:true});
 await f.panel.dock();
 const w=f.floating,menu=f.context();
 const call=menu.find(item=>item.label==='通话')!;
 const voice=menu.find(item=>item.label==='语音协作');
 const exit=menu.find(item=>item.label==='退出浮窗')!;
 assert.equal(!!voice,process.platform==='darwin');
 f.controller.occupied=true;
 call.click!();
 assert.deepEqual(w.messages('kteam:voice-entry'),[]);
 assert.equal((await f.invoke('voiceBar',{action:'inspect'})).code,'assist_busy');
 f.controller.occupied=false;
 call.click!();
 assert.deepEqual(w.messages('kteam:voice-entry'),['call']);
 await f.fit(116);
 const id=randomUUID();
 assert.equal((await f.phone(id,'start')).ok,true);
 exit.click!();
 assert.equal(w.isDestroyed(),false);
 assert.equal((await f.fit(64,true)).ok,false);
 assert.equal((await f.fit(64,true,id)).ok,false);
 f.send({...live,id,stage:'ended'});
 assert.equal(w.isFocusable(),true);
 await f.fit(64,true);
 assert.equal(w.isFocusable(),false);
 if(voice){
  voice.click!();
  assert.equal(w.messages('kteam:voice-toggle').length,1);
 }
 await f.fit(110);
 const {stamp}=await f.invoke('voiceBar',{action:'inspect'});
 const active=await f.invoke('voiceBar',{action:'begin',stamp,confirmed:true});
 assert.ok(active.id);
 assert.equal((await f.fit(64,true)).ok,false);
 assert.equal((await f.fit(64,true,active.id)).ok,false);
 assert.equal(await f.mic(),undefined);
 await f.invoke('voiceBar',{action:'stop',id:active.id});
 assert.equal((await f.fit(64,true)).ok,true);
 assert.equal((await f.invoke('target')).entry,'dock');
 const lease=await f.mic();
 assert.ok(lease);
 assert.equal(f.context().find(item=>item.label==='通话')?.enabled,false);
 await f.mic(undefined,lease);
 const other={roomId:'direct-other',botId:'other',name:'同事'};
 f.panel.open(other);
 assert.equal(w.isDestroyed(),true);
 assert.deepEqual((await f.invoke('target')).target,other);
 assert.equal((await f.fit(64,true)).ok,false);
 assert.equal(f.floating.bounds.width,384);
 exit.click!();
 assert.equal(f.floating.isDestroyed(),false);
 f.panel.close();
 await f.panel.dock();
 f.context().find(item=>item.label==='退出浮窗')!.click!();
 assert.equal(f.floating.isDestroyed(),true);
});

test('快捷收听只有小K头像可开启，展开和按原通话标识收起不重拨且持续占用麦克风',async t=>{
 const f=await fixture(t,true);
 await f.panel.dock();
 const w=f.floating,id=randomUUID(),other=randomUUID();
 await f.fit(120);
 assert.equal((await f.phone(id,'listen')).ok,false);
 await f.fit(64,true);
 assert.equal((await f.invoke('phone',{action:'listen',id},f.main.event)).ok,false);
 const attempts=await Promise.all([f.phone(id,'listen'),f.phone(id,'listen'),f.phone(other,'start')]);
 assert.equal(attempts.filter(a=>a.ok).length,1);
 const start={id,action:'start',roomId:'home',botId:'k'};
 assert.deepEqual(f.main.messages(command),[start]);
 assert.equal(f.panel.active,true);
 assert.equal(await f.mic(),undefined);
 const token=await f.mic(id);
 assert.ok(token);
 f.send({...live,id,phase:'listening'});
 assert.equal(w.isFocusable(),false);
 assert.equal((await f.move('start',1220,299)).ok,true);
 await f.move('drag',300,210);
 await f.move('end',300,210);
 const avatar={x:280,y:180,width:64,height:64};
 assert.deepEqual(w.bounds,avatar);
 assert.equal((await f.open()).ok,true);
 assert.deepEqual(w.messages('kteam:voice-entry'),['call']);
 assert.deepEqual(f.main.messages(command),[start]);
 await f.fit(180);
 assert.equal((await f.fit(64,true)).ok,false);
 assert.equal((await f.fit(64,true,other)).ok,false);
 assert.equal(w.bounds.width,384);
 assert.equal((await f.fit(64,true,id)).ok,true);
 assert.deepEqual(w.bounds,avatar);
 assert.equal(f.panel.active,true);
 assert.equal(f.panel.acceptsDuplex(start),true);
 const menu=f.context();
 assert.equal(menu.find(item=>item.label==='通话')?.enabled,false);
 const stop=menu.find(item=>item.label==='停止收音')!;
 stop.click!();
 stop.click!();
 assert.deepEqual(f.main.messages(command),[start,{id,action:'stop'}]);
 assert.equal(f.panel.active,true);
 assert.equal(f.panel.acceptsDuplex(start),false);
 assert.equal((await f.fit(64,true,id)).ok,false);
 await f.mic(id,token);
 f.send({...live,id,stage:'ended'});
 assert.equal(f.panel.active,false);
 assert.equal((await f.invoke('target')).entry,'dock');
 assert.equal((await f.fit(64,true,id)).ok,false);
 assert.equal((await f.phone(id,'listen')).ok,false);
 assert.equal((await f.phone(other,'listen')).ok,true);
 menu.find(item=>item.label==='退出浮窗')!.click!();
 assert.equal(w.isDestroyed(),false);
 f.context().find(item=>item.label==='退出浮窗')!.click!();
 assert.equal(w.isDestroyed(),true);
 assert.deepEqual(f.main.messages(command).slice(2),[{...start,id:other},{id:other,action:'stop'}]);
});

test('锁屏关闭使延迟打开与收听请求失效，成员撤销后不会启动录音',async t=>{
 const f=await fixture(t);
 const dock=f.panel.dock(),opening=f.open();
 f.panel.close();
 await dock;
 assert.equal((await opening).ok,false);
 const lockedWindow=f.floating;
 assert.equal(lockedWindow,undefined);
 await f.panel.dock();
 const bots=f.api.bots;
 f.api.bots=async()=>({bots:[{...assistant,isAssistant:false}]});
 assert.equal((await f.phone(randomUUID(),'listen')).code,'assist_changed');
 assert.equal(f.panel.active,false);
 f.api.bots=bots;
 const early=randomUUID(),attempt=f.phone(early,'listen');
 await Promise.resolve();
 f.context().find(item=>item.label==='停止收音')!.click!();
 assert.equal((await attempt).ok,false);
 assert.deepEqual(f.floating.messages('kteam:phone-frame'),[{id:early,stage:'ended',turn:0,user:'',reply:'',
  muted:false,level:0,phase:'listening'}]);
 assert.equal(f.panel.active,false);
 const id=randomUUID();
 const listening=f.phone(id,'listen');
 // Let the handler reserve the call, then close before membership resolves.
 await Promise.resolve();
 assert.equal(f.panel.active,true);
 f.panel.close();
 assert.equal((await listening).ok,false);
 assert.equal(await f.mic(id),undefined);
 assert.deepEqual(f.main.messages(command),[]);
 await f.panel.dock();
 assert.equal((await f.phone(randomUUID(),'listen')).ok,true);
 f.panel.close();
 f.panel.close();
 assert.equal(f.main.messages(command).length,2);
});
