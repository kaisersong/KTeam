import {contextBridge,ipcRenderer} from 'electron';
import {DESKTOP_METHODS as methods} from './semantic-methods.js';
function listen(channel:string){
 return (listener:()=>void)=>{
  const handler=()=>listener();
  ipcRenderer.on(channel,handler);
  return ()=>ipcRenderer.removeListener(channel,handler);
 };
}
contextBridge.exposeInMainWorld('kteam',Object.freeze({
 ...(process.argv.includes('--kteam-point-assist')?{
  openVoiceAssist:(roomId?:string)=>ipcRenderer.invoke('kteam:open-voice-assist',roomId),
  assistVisible:(visible:boolean)=>ipcRenderer.send('kteam:assist-visible',visible),
  openAssistantPhone:(roomId:string)=>ipcRenderer.invoke('kteam:open-voice-assist',roomId,'call'),
  onPhoneCommand:(listener:(command:unknown)=>void)=>{
   const handle=(_event:unknown,command:unknown)=>listener(command);
   ipcRenderer.on('kteam:phone-command',handle);
   return ()=>ipcRenderer.removeListener('kteam:phone-command',handle);
  },
  sendPhoneFrame:(frame:unknown)=>ipcRenderer.send('kteam:phone-frame',frame),
  setVoiceTheme:(theme:string)=>ipcRenderer.send('kteam:voice-theme',theme),
  mainMicrophone:(token?:string,phoneId?:string)=>ipcRenderer.invoke('kteam:main-microphone',token,phoneId)}:{}),
 ...Object.fromEntries(methods.map(method=>[method,async(...args:unknown[])=>{
 const result=await ipcRenderer.invoke('kteam:semantic',method,args);
 if(result?.ok===false)throw new Error(typeof result.code==='string'?result.code:'desktop_request_failed');
 return result;
}])),
 onAimpChanged:listen('kteam:aimp-changed'),
 onNotificationOpen:listen('kteam:notification-open'),
 onPointAskSettingsChanged:listen('kteam:point-settings-changed'),
}));
