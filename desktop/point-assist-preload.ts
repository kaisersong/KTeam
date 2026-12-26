import {contextBridge,ipcRenderer} from 'electron';

async function invoke(method:string,value?:unknown){
 const result=await ipcRenderer.invoke('kteam:point-assist',method,value);
 if(result?.ok===false)throw Error(result.code);
 return result;
}
contextBridge.exposeInMainWorld('kteam',Object.freeze({
 screenAssist:(input:unknown)=>invoke('screenAssist',input),
 integrationSettings:()=>invoke('voice'),
 openComputerPermissionSettings:(input:unknown)=>invoke('permission',input),
}));
function receive(channel:string){
 return (callback:(value:unknown)=>void)=>{
  const handle=(_event:unknown,value:unknown)=>callback(value);
  ipcRenderer.on(channel,handle);
  return ()=>ipcRenderer.removeListener(channel,handle);
 };
}
contextBridge.exposeInMainWorld('pointAssist',Object.freeze({
 phone:(action:string,id:string)=>invoke('phone',{action,id}),
 onPhoneFrame:receive('kteam:phone-frame'),
 onEntry:receive('kteam:voice-entry'),
 onTheme:receive('kteam:voice-theme'),
 target:()=>invoke('target'),
 voiceBar:(input:unknown)=>invoke('voiceBar',input),
 copyVoiceResult:(result:string)=>invoke('copyVoiceResult',result),
 screenInChat:()=>invoke('screenInChat'),
 onVoiceProgress:(callback:(value:unknown)=>void)=>{
  const accept=(_event:unknown,value:unknown)=>callback(value);
  ipcRenderer.on('kteam:voice-progress',accept);
  return ()=>{ipcRenderer.removeListener('kteam:voice-progress',accept);};
 },
 onToggle:(callback:()=>void)=>{
  const trigger=()=>callback();
  ipcRenderer.on('kteam:voice-toggle',trigger);
  return ()=>{ipcRenderer.removeListener('kteam:voice-toggle',trigger);};
 },
 choose:(roomId:string)=>invoke('choose',roomId),
 fit:(height:number,compact=false,phoneId?:string)=>invoke('fit',{height,compact,phoneId}),
 move:(action:'start'|'drag'|'end')=>invoke('move',action),
 finish:(settings:unknown)=>invoke('finish',settings),
}));
