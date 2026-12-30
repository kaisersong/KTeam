import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {MainMicrophone} from '../desktop/point-assist-access.js';
import {EventEmitter} from 'node:events';
import {writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {privateTempDir} from './helpers/private-temp.js';

const assistant={id:'k',name:'小K',binding:{kind:'xiaok-hosted'},isAssistant:true};
const room={roomId:'home',kind:'assistant',botId:assistant.id};

// Exercise the production IPC handlers with separate main and panel frame identities.
// Only the Electron window boundary is substituted, without creating a native window.
async function fixture(t:TestContext,
 call:(_:string,input:{action:string})=>Promise<unknown>=async()=>assert.fail('unexpected collaboration request')){
 const root=privateTempDir(join(process.cwd(),'node_modules/.kteam-floating-assist-'));
 const file=join(root,'panel.cjs');
 t.after(()=>rmSync(root,{force:true,recursive:true}));
 const output=await build({
  stdin:{resolveDir:process.cwd(),contents:"export {installPointAssistPanel} from './desktop/point-assist-panel';export {boundary} from 'electron';"},
  platform:'node',format:'cjs',bundle:true,packages:'external',write:false,define:{'import.meta.url':JSON.stringify(import.meta.url)},
  plugins:[{name:'test-electron',setup(builder){
   builder.onResolve({filter:/^electron$/},()=>({path:'electron',namespace:'test'}));
   builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export let app,BrowserWindow,clipboard,ipcMain,Menu,screen; export function boundary(value){({app,BrowserWindow,clipboard,ipcMain,Menu,screen}=value);}'}));
  }}],
 });
 writeFileSync(file,output.outputFiles[0]!.contents);
 const {installPointAssistPanel,boundary}=createRequire(import.meta.url)(file);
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
  visible=false;destroyed=false;focusable=false;
  options?:Bounds&{transparent?:boolean;hasShadow?:boolean};
  bounds={...display.workArea};
  getBounds(){return this.bounds;}
  setBounds(bounds:Bounds){this.bounds=bounds;}
  sent:{name:string;value:unknown}[]=[];
  messages(name:string){return this.sent.filter(item=>item.name===name).map(item=>item.value);}
  webContents=Object.assign(new EventEmitter(),{mainFrame:{},setWindowOpenHandler(){},isDestroyed:()=>this.destroyed,
   send:(name:string,value:unknown)=>this.sent.push({name,value})});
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
 const panel=installPointAssistPanel({root,microphone,state,api:()=>api,controller,call});
 t.after(()=>panel.close());
 const open=(roomId='home',valid=()=>true)=>panel.openVoiceAssist(roomId,valid);
 const invoke=(method:string,input?:unknown,event=floating.event)=>handlers.get('kteam:point-assist')!(event,method,input);
 const fit=(height:number,compact=false)=>invoke('fit',{height,compact});
 const move=(action:string,x:number,y:number)=>{Object.assign(cursor,{x,y});return invoke('move',action);};
 const context=()=>{menu=[];floating.webContents.emit('context-menu',{},{});return menu;};
 return {panel,main,api,open,invoke,microphone,state,fit,move,context,controller,get floating(){return floating;}};
}

test('小K头像按系统指针跨屏拖动，贴边展开并连续改变字幕高度后回到原位',async t=>{
 const f=await fixture(t);
 await f.open();
 await f.fit(64,true);
 const w=f.floating;
 await f.move('start',460,46);
 await f.move('drag',1212,279);
 await f.move('end',1212,279);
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

test('浮窗拒绝无效成员、过期窗口和锁屏前发起的请求，恢复后可重新打开',async t=>{
 const f=await fixture(t);
 assert.equal((await f.open('absent')).code,'assist_unsupported');
 assert.equal((await f.open('home',()=>false)).code,'desktop_sender_forbidden');
 const pending=f.open();
 f.panel.close();
 assert.equal((await pending).code,'desktop_sender_forbidden');
 assert.equal(Boolean(f.floating),false);
 assert.equal((await f.open()).ok,true);
 assert.equal((await f.invoke('target',undefined,f.main.event)).code,'desktop_sender_forbidden');
 assert.equal((await f.invoke('target')).target.roomId,'home');
 assert.equal((await f.open('other')).code,'assist_busy');
 f.panel.shortcut();
 assert.deepEqual(f.floating.messages('kteam:voice-toggle'),[undefined]);
 f.panel.close();
 assert.equal(f.floating.destroyed,true);
});

test('听写与浮窗互斥，折叠后释放麦克风，旧菜单不能关闭新浮窗',async t=>{
 const f=await fixture(t);
 const token=f.microphone.acquire(false);
 assert.equal((await f.open()).code,'voice_busy');
 f.microphone.release(token);
 f.state.visible=true;
 assert.equal((await f.open()).code,'assist_busy');
 f.state.visible=false;
 await f.open();
 assert.equal(f.microphone.acquire(f.panel.active),undefined);
 await f.fit(64,true);
 const quit=f.context().find(item=>item.label==='退出浮窗')!;
 const next=f.microphone.acquire(f.panel.active);
 assert.ok(next);
 assert.equal((await f.invoke('voiceBar',{action:'inspect'})).code,'voice_busy');
 f.microphone.release(next);
 assert.equal((await f.open()).ok,true);
 quit.click!();
 assert.equal(f.panel.active,true);
});
