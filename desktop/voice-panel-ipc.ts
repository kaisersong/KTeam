import {ipcMain,type BrowserWindow} from 'electron';
import type {MainMicrophone} from './point-assist-access.js';
import {trustedFrame} from './semantic-api.js';

type Panel=ReturnType<typeof import('./point-assist-panel.js').installPointAssistPanel>;

// Theme updates and ordinary dictation can arrive before the first panel opens.
export function installVoicePanelIpc(main:()=>BrowserWindow|undefined,current:()=>Panel|undefined,
 load:()=>Promise<Panel>,microphone:MainMicrophone,state:{visible:boolean;theme?:'light'|'dark'}){
 ipcMain.handle('kteam:open-voice-assist',async(event,roomId,entry)=>{
  if(!trustedFrame(event.senderFrame,main()?.webContents.mainFrame))return {ok:false,code:'desktop_sender_forbidden'};
  const panel=current()??await load();
  return panel.openVoiceAssist(event,roomId,entry);
 });
 ipcMain.handle('kteam:main-microphone',(event,token,phoneId)=>{
  if(!trustedFrame(event.senderFrame,main()?.webContents.mainFrame))return;
  if(token!==undefined)return microphone.release(token);
  if(phoneId!==undefined)return current()?.acceptsPhone(phoneId)?microphone.acquire(false):undefined;
  return microphone.acquire(!!current()?.active);
 });
 ipcMain.on('kteam:assist-visible',(event,visible)=>{
  if(trustedFrame(event.senderFrame,main()?.webContents.mainFrame)&&typeof visible==='boolean')state.visible=visible;
 });
 ipcMain.on('kteam:voice-theme',(event,theme)=>{
  if(!trustedFrame(event.senderFrame,main()?.webContents.mainFrame)||(theme!=='dark'&&theme!=='light'))return;
  state.theme=theme;
  current()?.updateTheme();
 });
}
