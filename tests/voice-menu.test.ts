import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';
import {mainWindowEntry,openVoiceMenu} from '../desktop/voice-menu.js';

class Owner extends EventEmitter{
 destroyed=false;
 actions:string[]=[];
 isDestroyed(){return this.destroyed;}
 show(){this.actions.push('show');}
 focus(){this.actions.push('focus');}
}

function fixture(){
 let current:Owner|undefined,loaded=0;
 const windows:Owner[]=[],calls:string[]=[],errors:string[]=[];
 const presentation=mainWindowEntry(()=>current,()=>{
  current=new Owner();
  windows.push(current);
  return current;
 },async win=>{loaded++;win.emit('ready-to-show');});
 const menu={
  panel:async()=>({
   dock:async()=>{calls.push('dock');},
   open:()=>{calls.push('open');},
   shortcut:()=>{calls.push('shortcut');},
  }),
  prepareOwner:()=>presentation(false),
  notify:(message:string)=>{errors.push(message);},
 };
 return {menu,presentation,windows,calls,errors,get loaded(){return loaded;}};
}

test('已关闭主窗时菜单和快捷键只打开语音协作，头像可复用隐藏宿主，Dock 仍可显式唤起',async()=>{
 const f=fixture();
 await openVoiceMenu('assist',f.menu);
 await openVoiceMenu('shortcut',f.menu);
 assert.equal(f.loaded,0);
 await openVoiceMenu('dock',f.menu);
 await openVoiceMenu('dock',f.menu);
 assert.equal(f.loaded,1);
 const owner=f.windows[0]!;
 assert.deepEqual(owner.actions,[]);
 assert.deepEqual(f.calls,['open','shortcut','dock','dock']);
 await f.presentation(true);
 assert.deepEqual(owner.actions,['show','focus']);
 await openVoiceMenu('assist',f.menu);
 await openVoiceMenu('dock',f.menu);
 assert.deepEqual(owner.actions,['show','focus']);
 owner.destroyed=true;
 await openVoiceMenu('dock',f.menu);
 assert.equal(f.loaded,2);
 assert.deepEqual(f.windows[1]!.actions,[]);
 assert.deepEqual(f.errors,[]);
});

test('后台宿主加载完毕前重复请求合用一次加载，显式打开主窗不受影响，旧窗口就绪不唤起新窗口',async()=>{
 let current:Owner|undefined,finish!:()=>void;
 const waiting=new Promise<void>(resolve=>{finish=resolve;});
 let loads=0;
 const open=mainWindowEntry(()=>current,()=>current=new Owner(),async()=>{loads++;await waiting;});
 const first=open(false),second=open(false),hidden=current!;
 assert.equal(loads,1);
 assert.equal(hidden.listenerCount('ready-to-show'),0);
 let completed=false;
 void second.then(()=>{completed=true;});
 await Promise.resolve();
 assert.equal(completed,false);
 const explicit=open(true);
 assert.deepEqual(hidden.actions,['show','focus']);
 finish();await Promise.all([first,second,explicit]);
 assert.equal(completed,true);
 hidden.destroyed=true;
 await open(true);
 const closed=current!;
 closed.destroyed=true;
 await open(false);
 closed.emit('ready-to-show');
 assert.deepEqual(closed.actions,[]);
 assert.deepEqual(current!.actions,[]);
});

test('语音菜单的忙碌和不可用仅提示，不打开聊天；取消后不提示，失败后可以再次打开',async()=>{
 const f=fixture();
 for(const reason of ['voice_busy','assist_busy','assist_unavailable','assist_cancelled']){
  await openVoiceMenu('assist',{...f.menu,panel:async()=>{throw Error(reason);}});
 }
 assert.deepEqual(f.errors,['请先结束正在进行的录音或通话。','请先结束已有的窗口协作。','暂时无法打开语音浮窗，请重试。']);
 assert.equal(f.loaded,0);
 await openVoiceMenu('dock',{...f.menu,prepareOwner:async()=>{throw Error('assist_cancelled');}});
 assert.equal(f.errors.length,3);
 assert.deepEqual(f.calls,[]);
 await openVoiceMenu('dock',f.menu);
 assert.deepEqual(f.calls,['dock']);
 assert.deepEqual(f.windows[0]!.actions,[]);
});
