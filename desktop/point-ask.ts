import {readFileSync,writeFileSync} from 'node:fs';
import {app,globalShortcut,dialog,Menu,type MenuItemConstructorOptions} from 'electron';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {PointSession} from './point-session.js';
import type {createDesktopAPI} from './semantic-api.js';

export function installPointAsk(api:ReturnType<typeof createDesktopAPI>,navigate:(room?:string)=>void):MenuItemConstructorOptions[]{
 if(process.platform!=='darwin'||!app.isPackaged)return [];
 const program=join(process.resourcesPath,'..','Helpers','KTeamPoint');
 let current:ChildProcessWithoutNullStreams|undefined;
 let stopping=false;
 function toggle(){
  if(current){current.stdin.write('{"type":"dismiss"}\n');return;}
  const child=spawn(program,[],{stdio:'pipe',env:{HOME:app.getPath('home'),LANG:'zh_CN.UTF-8',PATH:'/usr/bin:/bin'}});
  current=child;
  const session=new PointSession(api,event=>{
   if(current===child&&child.stdin.writable)child.stdin.write(JSON.stringify(event)+'\n');
  },room=>navigate(room));
  const reader=createInterface({input:child.stdout});
  reader.on('line',line=>{
   if(current!==child||line.length>12*1024*1024)return;
   try{
    const value=JSON.parse(line);
    if(value&&typeof value.type==='string')void session.receive(value);
   }catch{/* Incomplete frame when the panel closes. */}
  });
  child.stderr.resume();
  child.stdin.on('error',()=>session.close());
  function finish(failed:boolean){
   session.close();
   reader.close();
   if(current!==child)return;
   current=undefined;
   if(failed&&!stopping)dialog.showErrorBox('随处问暂不可用','请重新打开 KTeam 后再试。已发送的问题可以在会话中查看。');
  }
  child.once('error',()=>finish(true));
  child.once('close',code=>finish(code!==0));
 }
 // A system utility can intercept a chord even after a successful registration.
 const preference=join(app.getPath('userData'),'point-shortcut');
 const options=new Map([['Command+Shift+Space','⇧⌘ 空格'],['Alt+Space','⌥ 空格'],['off','关闭全局快捷键']]);
 let preferred='Command+Shift+Space';
 try{const saved=readFileSync(preference,'utf8');if(options.has(saved))preferred=saved;}catch{}
 let shortcut='off';
 function bind(next:string){
  if(next===shortcut)return true;
  if(next!=='off'&&!globalShortcut.register(next,toggle))return false;
  if(shortcut!=='off')globalShortcut.unregister(shortcut);
  shortcut=next;
  return true;
 }
 if(!bind(preferred))bind(preferred==='Alt+Space'?'Command+Shift+Space':'Alt+Space');
 app.once('before-quit',()=>{
  stopping=true;
  bind('off');
  current?.kill();
 });
 const label=()=>shortcut==='off'?'随处问…':'随处问    '+options.get(shortcut);
 const submenu:MenuItemConstructorOptions[]=Array.from(options,([key,title])=>({
  id:'point-'+key,label:title,type:'radio',checked:key===shortcut,click:()=>{
   const menu=Menu.getApplicationMenu();
   if(!bind(key)){
    const old=menu?.getMenuItemById('point-'+shortcut);
    if(old)old.checked=true;
    dialog.showErrorBox('快捷键已占用','请换一个组合，或直接从 KTeam 菜单打开随处问。');
    return;
   }
   const item=menu?.getMenuItemById('point-open');
   if(item)item.label=label();
   try{writeFileSync(preference,key,{mode:0o600});}
   catch{dialog.showErrorBox('快捷键仅本次生效','无法保存快捷键偏好。');}
  }
 }));
 return [{id:'point-open',label:label(),click:toggle},{label:'随处问快捷键',submenu},{type:'separator'}];
}
