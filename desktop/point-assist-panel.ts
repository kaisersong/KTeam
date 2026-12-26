import {phoneFrame,type PhoneCommand,type VoiceEntry} from './voice-phone-contract.js';
import {VoicePerformance} from './voice-performance.js';
import {app,BrowserWindow,clipboard,ipcMain,Menu,screen} from 'electron';
import {join} from 'node:path';
import {VoiceBar} from './voice-bar.js';
import type {AudioDuckingController} from './voice-audio-ducking.js';
import {voicePanelInput} from './voice-takeover.js';
import {VoiceWindowPreferences} from './voice-window-preferences.js';
import {ScreenAssist} from './screen-assist.js';
import {trustedFrame,type createDesktopAPI} from './semantic-api.js';
import {MainMicrophone,panelRequest,panelVoice,sameTarget,voiceAssistChoices,assistSettingsPage,type AssistSettingsPage,type PointAssistTarget} from './point-assist-access.js';

type Phone={id:string;owner:BrowserWindow;started:boolean;stopping:boolean};
type Panel={entry:VoiceEntry;seen:Set<string>;assistantRoom?:string;phone?:Phone;window:BrowserWindow;shown:Promise<void>;session:ScreenAssist;voice:VoiceBar;fromChat:boolean;target?:PointAssistTarget;choices?:PointAssistTarget[];result?:string};
type Dependencies={
 root:string;
 controller?:ScreenAssist;
 callOnly?:boolean;
 call:(route:string,input:unknown)=>Promise<any>;
 main:()=>BrowserWindow|undefined;
 api:()=>Pick<ReturnType<typeof createDesktopAPI>,'openComputerPermissionSettings'|'integrationSettings'|'bots'|'teams'>;
 screenInChat:(roomId:string)=>void;
 settings:(page:AssistSettingsPage)=>void;
 audioDucking?:AudioDuckingController;
};

export function installPointAssistPanel(options:Dependencies){
 let panel:Panel|undefined;
 let theme:'light'|'dark'|undefined;
 const microphone=new MainMicrophone();
 // An idle phone is only a launcher. It must not reserve the microphone
 // or prevent another conversation from using dictation.
 const passive=()=>panel&&panel.entry!=='assist'&&!panel.phone&&!panel.session.occupied&&!panel.voice.occupied;
 const sendCommand=(phone:Phone,command:PhoneCommand)=>{
  const {owner}=phone;
  if(owner.isDestroyed()||owner.webContents.isDestroyed())return;
  owner.webContents.send('kteam:phone-command',command);
 };
 const endPhone=(active:Panel)=>{
  const phone=active.phone;
  if(!phone)return;
  active.phone=undefined;
  if(!phone.owner.isDestroyed()&&!phone.owner.webContents.isDestroyed())phone.owner.webContents.setBackgroundThrottling(true);
 };
 const assistant=async()=>{
  const api=options.api();
  const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
  return voiceAssistChoices(rooms.filter((r:{kind:string})=>r.kind==='assistant'),
   bots.filter((b:{isAssistant?:boolean})=>b.isAssistant===true))[0];
 };
 ipcMain.on('kteam:voice-theme',(event,value)=>{
  if(!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame)||(value!=='dark'&&value!=='light'))return;
  theme=value;
  panel?.window.webContents.send('kteam:voice-theme',theme);
 });
 ipcMain.on('kteam:phone-frame',(event,value)=>{
  const active=panel,phone=active?.phone;
  if(!active||!phone?.started||phone.owner!==options.main()||!trustedFrame(event.senderFrame,phone.owner.webContents.mainFrame))return;
  const frame=phoneFrame(value,phone.id);
  if(!frame)return;
  if(frame.stage==='ended'||frame.stage==='failed')endPhone(active);
  else if(phone.stopping)return;
  const win=active.window;
  if(!win.isDestroyed()&&win.isVisible()){
   if((frame.user||frame.reply)&&!win.isFocusable())win.setFocusable(true);
   win.webContents.send('kteam:phone-frame',frame);
  }
 });
 const preferences=new VoiceWindowPreferences(options.root);
 const newVoice=(window:BrowserWindow)=>{
  const input=voicePanelInput(window,()=>panel?.window===window?panel.voice.pendingApproval:undefined,()=>screen.getCursorScreenPoint());
  return new VoiceBar(options.call,undefined,undefined,{
   preferences,
   panelBounds:input.panelBounds,
   notify:(id,progress)=>{
    if(panel?.window!==window||window.isDestroyed()||window.webContents.isDestroyed())return;
    if(progress.approval){
     // A transcript can be selectable, but clicking the approval must not
     // take key-window status away from the application being controlled.
     if(process.platform==='darwin'&&window.isFocusable())window.setFocusable(false);
     input.approval(progress.approval.id);
    }
    window.webContents.send('kteam:voice-progress',{id,progress});
   },
   performance:new VoicePerformance(options.root),
   audioDucking:options.audioDucking
  });
 };
 let mainVisible=false;
 ipcMain.on('kteam:assist-visible',(event,visible)=>{
  if(trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame)&&typeof visible==='boolean')mainVisible=visible;
 });
 const deny={ok:false,code:'desktop_sender_forbidden'};
 ipcMain.handle('kteam:main-microphone',(event,token,phoneId)=>{
  if(!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return;
  if(token===undefined){
   if(phoneId!==undefined){
    const phone=panel?.phone;
    if(!phone?.started||phone.owner!==options.main()||phone.stopping||phoneId!==phone.id||!panel?.window.isVisible())return;
    return microphone.acquire(false);
   }
   return microphone.acquire(!!panel&&!passive());
  }
  microphone.release(token);
 });
 const close=()=>{
  const active=panel;
  if(!active)return;
  panel=undefined;
  const phone=active.phone;
  if(phone?.started&&!phone.stopping)sendCommand(phone,{id:phone.id,action:'stop'});
  endPhone(active);
  active.voice.close();active.session.close();
  if(!active.window.isDestroyed())active.window.destroy();
 };
 ipcMain.handle('kteam:point-assist',async(event,method,input)=>{
  const active=panel;
  if(!active||!trustedFrame(event.senderFrame,active.window.webContents.mainFrame))return deny;
  const {window,target,session,voice}=active;
  try{
   if(method==='target'||method==='phone'||method==='voiceBar'||method==='voice'||method==='copyVoiceResult'){
    await active.shown;
    if(active!==panel||voice!==active.voice||window.isDestroyed()||!window.isVisible())return deny;
   }
   if((active.phone||options.callOnly)&&!['phone','finish','fit','target'].includes(method))return deny;
   switch(method){
    case 'phone':{
     const {action,id}=input??{};
     const owner=options.main();
     if(!owner||owner.isDestroyed()||!target||active.assistantRoom!==target.roomId||
       typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)||session.occupied||voice.occupied)return deny;
     if(action==='start'){
      if(active.phone||active.seen.has(id)||microphone.active||mainVisible||options.controller?.occupied)return deny;
      // Reserve the lane before the asynchronous membership check. The
      // panel cannot supply a room, a bot, any audio or text to send.
      const phone:Phone={id,owner,started:false,stopping:false};
      active.phone=phone;
      try{
       const member=await assistant();
       if(!member||!sameTarget(member,target)||active!==panel||active.phone!==phone||
        owner!==options.main()||owner.isDestroyed()||!window.isVisible()||mainVisible||options.controller?.occupied)
         throw Error('assist_changed');
       active.seen.add(id);voice.close();active.entry='call';
       owner.webContents.setBackgroundThrottling(false);
       phone.started=true;
       sendCommand(phone,{id,action,roomId:target.roomId,botId:target.botId});
      }catch(error){if(active.phone===phone)endPhone(active);throw error;}
     }else{
      const phone=active.phone;
      if(!phone||phone.owner!==owner||phone.id!==id||phone.stopping||!['stop','mute','unmute'].includes(action))return deny;
      if(action==='stop')phone.stopping=true;
      if(!phone.started){
       if(action!=='stop')return deny;
       endPhone(active);
      }else sendCommand(phone,{id,action});
     }
     return {ok:true};
    }
    case 'target':{
     const entry=active.entry;
     if(target)return {target,choices:active.choices,fromChat:active.fromChat,entry,theme,assistantRoom:active.assistantRoom,callOnly:options.callOnly};
     const api=options.api();
     const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
     if(panel!==active||active.target)return deny;
     const choices=voiceAssistChoices(rooms,bots);
     active.assistantRoom=choices.find(c=>rooms.some((r:{roomId:string;kind:string})=>r.roomId===c.roomId&&r.kind==='assistant'))?.roomId;
     active.choices=choices;
     active.target=choices[0];
     return {target:active.target,choices,entry,theme,assistantRoom:active.assistantRoom};
    }
    case 'choose':{
     const chosen=active.choices?.find(choice=>choice.roomId===input);
     if(!chosen||session.occupied||voice.occupied)return deny;
     if(chosen!==target){
      voice.close();active.voice=newVoice(window);active.result=undefined;
      session.close();
      active.session=new ScreenAssist(options.call);
      active.target=chosen;
     }
     return chosen;
    }
    case 'voice':return panelVoice(await options.api().integrationSettings());
    case 'copyVoiceResult':{
     // Only the last accepted result can be copied, even after the mic stops.
     if(!active.result||active.result!==input||session.occupied)return deny;
     clipboard.writeText(active.result);
     return {ok:true};
    }
    case 'voiceBar':{
     if(!target||session.occupied)return deny;
     if(input?.action==='inspect'||input?.action==='begin'){
      if(microphone.active)return {ok:false,code:'voice_busy'};
      active.entry='assist';
     }
     const reply=await voice.invoke(target,input);
     if(active===panel&&voice===active.voice&&!window.isDestroyed()){
      if(input.action==='accept')active.result=voice.acceptedText;
      // Allow selection of interim transcripts as well as accepted results.
      // Never explicitly focus the panel or reset keyboard handling on heartbeat.
      if(process.platform==='darwin'&&!voice.pendingApproval&&(active.result||input.action==='audio'&&'text' in reply&&reply.text)&&
         !window.isFocusable())window.setFocusable(true);
     }
     return reply;
    }
    case 'screenInChat':
     if(!target||!active.fromChat||voice.occupied||session.occupied)return deny;
     close();options.screenInChat(target.roomId);
     return {ok:true};
    case 'screenAssist':
     if(!target||voice.occupied||microphone.active)return deny;
     active.entry='assist';
     active.result=undefined;
     // The separate, manual screen editor has text fields and needs keyboard focus.
     if(!window.isFocusable())window.setFocusable(true);
     return await session.invoke(panelRequest(target,input));
    case 'permission':
     if(input?.permission!=='screen-recording'&&input?.permission!=='accessibility')return deny;
     return await options.api().openComputerPermissionSettings({permission:input.permission});
    case 'finish':{
     const page=assistSettingsPage(input);
     if(input!==false&&!page)return deny;
     close();
     if(page)options.settings(page);
     return {ok:true};
    }
    case 'fit':{
     if(!Number.isSafeInteger(input)||input<1)return deny;
     const bounds=window.getBounds(),area=screen.getDisplayMatching(bounds).workArea;
     const height=Math.min(Math.max(input,54),area.height-24,790);
     const y=Math.max(area.y,Math.min(bounds.y,area.y+area.height-height-8));
     if(bounds.height!==height||bounds.y!==y)window.setBounds({...bounds,height,y});
     return {ok:true};
    }
    default:return deny;
   }
  }catch(error){
   const code=(error as {code?:unknown}|null)?.code;
   if(typeof code==='string'&&/^[a-z][a-z0-9_]{1,79}$/.test(code))return {ok:false,code};
   const message=error instanceof Error?error.message:'';
   return {ok:false,code:/^(?:assist_|voice_|team_)[a-z0-9_]{1,64}$/.test(message)?message:'assist_unavailable'};
  }
 });
 function currentDisplay(){
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
 }
 function showAndStart(active:Panel){
  const {window,session,voice,target}=active;
  const wasVisible=window.isVisible();
  window.showInactive();
  // A new strip starts itself when the renderer receives its initial target.
  if(wasVisible&&target&&!session.occupied&&!voice.occupied)window.webContents.send('kteam:voice-toggle');
 }
 function open(target?:PointAssistTarget,fromChat=false,entry:VoiceEntry='assist',assistantRoom?:string){
  if(panel){
   if(target&&(!panel.target||!sameTarget(panel.target,target)))throw Error('assist_busy');
   if(panel.phone&&entry==='assist')throw Error('voice_busy');
   if(entry==='dock'||panel.phone){panel.window.showInactive();return;}
   if(microphone.active)throw Error('voice_busy');
   if(entry==='call'){
    if(!panel.assistantRoom||panel.voice.occupied||panel.session.occupied)throw Error('assist_busy');
    panel.window.showInactive();
    panel.window.webContents.send('kteam:voice-entry',entry);return;
   }
   showAndStart(panel);return;
  }
  if(microphone.active)throw Error('voice_busy');
  if(mainVisible||options.controller?.occupied)throw Error('assist_busy');
  const area=currentDisplay().workArea;
  const width=Math.min(384,area.width-24);
  const window=new BrowserWindow({
   ...(process.platform==='darwin'?{type:'panel'}:{}),frame:false,show:false,focusable:false,acceptFirstMouse:true,alwaysOnTop:true,skipTaskbar:true,resizable:false,
   maximizable:false,minimizable:false,fullscreenable:false,title:assistantRoom?'KTeam · 小K语音浮窗':'KTeam · 语音协作',
   width,height:64,x:area.x+Math.round((area.width-width)/2),y:area.y+12,
   webPreferences:{preload:join(app.getAppPath(),'build','point-assist-preload.cjs'),
    sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false},
  });
  let reveal!:()=>void;
  const shown=new Promise<void>(resolve=>{reveal=resolve;});
  const voice=newVoice(window);
  panel={window,shown,target,fromChat,entry,seen:new Set(),assistantRoom,voice,session:new ScreenAssist(options.call)};
  const release=()=>{reveal();voice.close();if(panel?.window===window)close();};
  const contents=window.webContents;
  window.setContentProtection(true);
  window.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
  contents.setWindowOpenHandler(()=>({action:'deny'}));
  contents.on('will-navigate',event=>event.preventDefault());
  contents.on('will-frame-navigate',event=>event.preventDefault());
  contents.on('context-menu',(_event,params)=>{
   if(!params.selectionText||params.isEditable||panel?.window!==window)return;
   Menu.buildFromTemplate([{label:'复制',click:()=>{
    if(panel?.window===window&&window.isVisible())contents.copy();
   }}]).popup({window});
  });
  contents.on('before-input-event',(event,input)=>{
   if(input.type==='keyDown'&&!input.isComposing&&input.key.toLowerCase()==='c'&&
      (process.platform==='darwin'?input.meta:input.control)&&!input.alt&&!input.shift){
    event.preventDefault();contents.copy();return;
   }
   if(input.type!=='keyDown'||input.key!=='Escape'||input.isComposing)return;
   event.preventDefault();
   if(input.isAutoRepeat)return;
   if(panel?.window===window&&panel.voice.occupied)contents.send('kteam:voice-toggle');
   else release();
  });
  contents.once('render-process-gone',release);
  contents.once('did-finish-load',()=>contents.once('did-start-navigation',release));
  window.once('closed',release);
  window.once('hide',release);
  window.once('unresponsive',release);
  // Keep the user's working app in front when Option opens the floating panel.
  window.once('ready-to-show',()=>{if(panel?.window===window)window.showInactive();reveal();});
  void window.loadFile(join(app.getAppPath(),'build','renderer','point-assist.html')).catch(release);
 }
 ipcMain.handle('kteam:open-voice-assist',async(event,roomId,entry:unknown)=>{
  if(!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return deny;
  try{
   if(entry==='call'){
    const target=await assistant();
    if(!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return deny;
    if(!target||target.roomId!==roomId)return {ok:false,code:'assist_unsupported'};
    open(target,true,'call',target.roomId);
   }else if(entry!==undefined||options.callOnly)return deny;
   else if(roomId===undefined)open();
   else{
    if(typeof roomId!=='string'||!roomId||roomId.length>256)return deny;
    const api=options.api();
    const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
    if(!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return deny;
    const choice=voiceAssistChoices(rooms.filter((room:{roomId:string})=>room.roomId===roomId),bots)[0];
    if(!choice)return {ok:false,code:'assist_unsupported'};
    open(choice,true,'assist',rooms.some((r:{roomId:string;kind:string})=>r.roomId===roomId&&r.kind==='assistant')?roomId:undefined);
   }
   return {ok:true};
  }catch(error){return {ok:false,code:error instanceof Error?error.message:'assist_unavailable'};}
 });
 function shortcut(){
  if(!panel){open();return;}
  const {window,session,voice}=panel;
  // A floating panel can stay visible while another app has keyboard focus.
  // Never turn an interrupt into a show-only operation.
  if(voice.occupied||panel.phone){window.webContents.send('kteam:voice-toggle');return;}
  const display=currentDisplay(),bounds=window.getBounds();
  if(screen.getDisplayMatching(bounds).id!==display.id){
   const area=display.workArea;
   window.setBounds({...bounds,x:area.x+Math.round((area.width-bounds.width)/2),y:area.y+12});
   showAndStart(panel);
   return;
  }
  if(window.isVisible()&&!session.occupied){
   window.webContents.send('kteam:voice-toggle');
   return;
  }
  open();
 }
 async function dock(){
  if(panel){panel.window.showInactive();return;}
  const target=await assistant();
  if(!target||!options.main())throw Error('assist_unavailable');
  open(target,false,'dock',target.roomId);
 }
 return {open,shortcut,close,dock,
  acceptsDuplex:(input:{roomId?:string;botId?:string})=>!!panel?.phone?.started&&!panel.phone.stopping&&
   input.roomId===panel.target?.roomId&&input.botId===panel.target?.botId,
  resetMain:()=>{if(panel?.phone)close();microphone.clear();mainVisible=false;theme=undefined;},
  get active(){return !!panel&&!passive();}
 };
}
