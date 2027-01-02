import {phoneFrame,type PhoneFrame,type PhoneCommand,type VoiceEntry} from './voice-phone-contract.js';
import {VoicePerformance} from './voice-performance.js';
import {app,BrowserWindow,clipboard,ipcMain,Menu,screen,type Point,type Rectangle} from 'electron';
import {join} from 'node:path';
import {VoiceBar} from './voice-bar.js';
import type {AudioDuckingController} from './voice-audio-ducking.js';
import {voicePanelInput} from './voice-takeover.js';
import {VoiceWindowPreferences} from './voice-window-preferences.js';
import {ScreenAssist} from './screen-assist.js';
import {PhoneWindow,type CallAudio} from './phone-window.js';
import {phoneSpeech} from './phone-speech.js';
import {trustedFrame,type createDesktopAPI} from './semantic-api.js';
import {MainMicrophone,panelRequest,panelVoice,sameTarget,voiceAssistChoices,assistSettingsPage,type AssistSettingsPage,type PointAssistTarget} from './point-assist-access.js';

type Phone={screen?:PhoneWindow;id:string;owner:BrowserWindow;quick:boolean;started:boolean;stopping:boolean};
type Placement={compact:boolean;anchor?:Point;placed?:Point;grab?:Point};
type Panel=Placement&{entry:VoiceEntry;seen:Set<string>;openingPhone?:string;assistantRoom?:string;phone?:Phone;window:BrowserWindow;shown:Promise<void>;session:ScreenAssist;voice:VoiceBar;fromChat:boolean;target?:PointAssistTarget;choices?:PointAssistTarget[];result?:string};
type Dependencies={
 root:string;
 controller?:ScreenAssist;
 microphone?:MainMicrophone;
 state?:{visible:boolean;theme?:'light'|'dark'};
 callOnly?:boolean;
 call:(route:string,input:unknown)=>Promise<any>;
 main:()=>BrowserWindow|undefined;
 prepareOwner?:()=>Promise<void>;
 api:()=>Pick<ReturnType<typeof createDesktopAPI>,'openComputerPermissionSettings'|'integrationSettings'|'bots'|'teams'>;
 screenInChat:(roomId:string)=>void;
 settings:(page:AssistSettingsPage)=>void;
 audioDucking?:AudioDuckingController;
};

function assistantTarget(...[rooms,bots]:Parameters<typeof voiceAssistChoices>){
 return voiceAssistChoices(rooms.filter(room=>room.kind==='assistant'),bots.filter(bot=>bot.isAssistant===true))[0];
}

const avatarSize=64;
const clamp=(value:number,low:number,high:number)=>Math.max(low,Math.min(value,high));
const inside=(point:Point,box:Rectangle)=>point.x>=box.x&&point.x<box.x+box.width&&point.y>=box.y&&point.y<box.y+box.height;
function place(active:Panel,origin:Point,area:Rectangle,height:number,compact:boolean){
 const bounds=active.window.getBounds();
 const width=compact?avatarSize:Math.min(384,Math.max(1,area.width-24));
 const h=compact?avatarSize:clamp(height,54,Math.min(area.height-24,790));
 // When expanding near an edge, keep the avatar under the panel. Preserve
 // the unclamped anchor so later caption resizes and collapse never drift.
 const inset=compact?0:16;
 const x=clamp(origin.x,area.x,area.x+area.width-width-inset);
 const y=clamp(origin.y,area.y,area.y+area.height-h-inset);
 if(bounds.x!==x||bounds.y!==y||bounds.width!==width||bounds.height!==h)
  active.window.setBounds({x,y,width,height:h});
 if(!compact)active.grab=undefined;
 active.compact=compact;
 active.placed={x,y};
 active.anchor=compact?active.placed:origin;
}

function resize(active:Panel,height:number,compact:boolean){
 const bounds=active.window.getBounds(),area=screen.getDisplayMatching(bounds).workArea;
 // A native drag of the expanded header establishes a new anchor.
 const moved=bounds.x!==active.placed?.x||bounds.y!==active.placed?.y;
 const anchor=moved||!active.anchor?{x:bounds.x,y:bounds.y}:active.anchor;
 place(active,anchor,area,height,compact);
}

export function installPointAssistPanel(options:Dependencies){
 let panel:Panel|undefined;
 let generation=0;
 const state=options.state??{visible:false};
 const microphone=options.microphone??new MainMicrophone();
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
  phone.screen?.close();
  active.phone=undefined;
  if(phone.quick&&active.compact)active.entry='dock';
  if(!phone.owner.isDestroyed()&&!phone.owner.webContents.isDestroyed())phone.owner.webContents.setBackgroundThrottling(true);
 };
 const stopPhone=(active:Panel,phone:Phone)=>{
  if(active.phone!==phone||phone.stopping)return;
  phone.stopping=true;
  phone.screen?.close();
  if(phone.started)sendCommand(phone,{id:phone.id,action:'stop'});
  else{
   endPhone(active);
   // A context-menu cancellation can precede the membership result. No
   // audio was opened, so the owner won't have a stop receipt to send.
   if(phone.quick&&active===panel&&!active.window.isDestroyed())
    active.window.webContents.send('kteam:phone-frame',{id:phone.id,stage:'ended',turn:0,user:'',reply:'',
     muted:false,level:0,phase:'listening'} satisfies PhoneFrame);
  }
 };
 const assistant=async()=>{
  const api=options.api();
  const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
  return assistantTarget(rooms,bots);
 };
 ipcMain.on('kteam:phone-frame',(event,value)=>{
  const active=panel,phone=active?.phone;
  if(!active||!phone?.started||phone.owner!==options.main()||!trustedFrame(event.senderFrame,phone.owner.webContents.mainFrame))return;
  const frame=phoneFrame(value,phone.id);
  if(!frame)return;
  if(frame.stage==='ended'||frame.stage==='failed')endPhone(active);
  else if(phone.stopping)return;
  const win=active.window;
  if(!win.isDestroyed()&&win.isVisible()){
   if(!active.compact&&(frame.user||frame.reply)&&!win.isFocusable())win.setFocusable(true);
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
 const deny={ok:false,code:'desktop_sender_forbidden'};
 const acceptsPhone=(id:unknown)=>{
  const phone=panel?.phone;
  return !!phone?.started&&phone.owner===options.main()&&!phone.stopping&&id===phone.id&&!!panel?.window.isVisible();
 };
 const close=()=>{
  // Also invalidate a menu or call waiting for membership during lock/suspend.
  generation++;
  const active=panel;
  if(!active)return;
  panel=undefined;
  const phone=active.phone;
  if(phone)stopPhone(active,phone);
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
   if((active.phone||options.callOnly)&&!['phone','finish','fit','move','target'].includes(method))return deny;
   switch(method){
    case 'phone':{
     const {action,id}=input??{};
     if(active.openingPhone){
      if(action!=='stop'||id!==active.openingPhone)return deny;
      active.openingPhone=undefined;active.seen.add(id);
      return {ok:true};
     }
     if((action==='start'||action==='listen')&&!options.main()&&target&&active.assistantRoom===target.roomId&&
        typeof id==='string'&&id.length===36&&!active.phone&&!active.seen.has(id)){
      active.openingPhone=id;
      try{
       await options.prepareOwner?.();
       if(active.openingPhone!==id||active!==panel||window.isDestroyed()||!window.isVisible())return deny;
      }finally{if(active.openingPhone===id)active.openingPhone=undefined;}
     }
     const owner=options.main();
     if(!owner||owner.isDestroyed()||!target||active.assistantRoom!==target.roomId||
       typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)||session.occupied||voice.occupied)return deny;
     if(action==='start'||action==='listen'){
      const quick=action==='listen';
      if(quick&&(!active.compact||!passive()))return deny;
      if(active.phone||active.seen.has(id)||microphone.active||state.visible||options.controller?.occupied)return deny;
      // Reserve the lane before the asynchronous membership check. The
      // panel cannot supply a room, a bot, any audio or text to send.
      const phone:Phone={id,owner,quick,started:false,stopping:false};
      active.phone=phone;
      if(quick)active.seen.add(id);
      try{
       const member=await assistant();
       if(!member||!sameTarget(member,target)||active!==panel||active.phone!==phone||
        owner!==options.main()||owner.isDestroyed()||!window.isVisible()||state.visible||options.controller?.occupied)
         throw Error('assist_changed');
       // A normal call must never run behind a collapsed launcher, even if
       // its first layout measurement hasn't arrived from the panel yet.
       if(!quick&&active.compact)resize(active,avatarSize,false);
       active.seen.add(id);voice.close();active.entry='call';
       owner.webContents.setBackgroundThrottling(false);
       phone.started=true;
       sendCommand(phone,{id,action:'start',roomId:target.roomId,botId:target.botId});
      }catch(error){if(active.phone===phone)endPhone(active);throw error;}
     }else{
      const phone=active.phone;
      if(!phone||phone.owner!==owner||phone.id!==id||phone.stopping||!['stop','mute','unmute'].includes(action))return deny;
      if(action==='stop')stopPhone(active,phone);
      else if(!phone.started)return deny;
      else{
       if(action==='mute')phone.screen?.cancel();
       sendCommand(phone,{id,action});
      }
     }
     return {ok:true};
    }
    case 'target':{
     const entry=active.entry;
     if(target)return {target,choices:active.choices,fromChat:active.fromChat,entry,theme:state.theme,assistantRoom:active.assistantRoom,callOnly:options.callOnly};
     const api=options.api();
     const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
     if(panel!==active||active.target)return deny;
     const choices=voiceAssistChoices(rooms,bots);
     active.assistantRoom=assistantTarget(rooms,bots)?.roomId;
     active.choices=choices;
     active.target=choices[0];
     return {target:active.target,choices,entry,theme:state.theme,assistantRoom:active.assistantRoom};
    }
    case 'choose':{
     const chosen=active.choices?.find(choice=>choice.roomId===input);
     if(!chosen||active.compact||session.occupied||voice.occupied)return deny;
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
      if(state.visible||options.controller?.occupied)return {ok:false,code:'assist_busy'};
      if(active.compact)resize(active,avatarSize,false);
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
     if(!session.occupied&&(state.visible||options.controller?.occupied))return {ok:false,code:'assist_busy'};
     if(active.compact)resize(active,avatarSize,false);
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
     const {height,compact,phoneId}=typeof input==='number'?{height:input,compact:false}:input??{};
     if(!Number.isSafeInteger(height)||height<1||typeof compact!=='boolean'||window.isDestroyed()||!window.isVisible())return deny;
     const phone=active.phone;
     if(phoneId!==undefined&&(!phone?.quick||phone.id!==phoneId||phone.owner!==options.main()||phone.stopping))return deny;
     if(compact&&(!target||target.roomId!==active.assistantRoom||session.occupied||voice.occupied||phone&&phoneId===undefined))return deny;
     resize(active,height,compact);
     if(compact){
      if(active.entry==='assist')voice.close();
      if(!phone)active.entry='dock';
      if(window.isFocusable())window.setFocusable(false);
     }
     return {ok:true};
    }
    case 'move':{
     if(!active.compact||!target||target.roomId!==active.assistantRoom||window.isDestroyed()||!window.isVisible())return deny;
     if(!passive()&&!active.phone?.quick)return deny;
     if(input==='end'){active.grab=undefined;return {ok:true};}
     if(input!=='start'&&input!=='drag')return deny;
     // Cursor coordinates and monitor bounds come only from Electron, in DIP.
     const cursor=screen.getCursorScreenPoint();
     if(input==='start'){
      const bounds=window.getBounds();
      if(!inside(cursor,bounds))return deny;
      active.grab={x:cursor.x-bounds.x,y:cursor.y-bounds.y};
     }else{
      if(!active.grab)return deny;
      place(active,{x:cursor.x-active.grab.x,y:cursor.y-active.grab.y},screen.getDisplayNearestPoint(cursor).workArea,avatarSize,true);
     }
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
  if(panel&&passive()&&entry==='assist'){
   if(microphone.active)throw Error('voice_busy');
   if(state.visible||options.controller?.occupied)throw Error('assist_busy');
   // A passive avatar never pins the next chat or point selection to 小K.
   close();
  }
  if(panel){
   if(target&&(!panel.target||!sameTarget(panel.target,target)))throw Error('assist_busy');
   if(panel.phone&&entry==='assist')throw Error('voice_busy');
   if(entry==='dock'||panel.phone){
    panel.window.showInactive();
    if(entry==='call'&&panel.phone?.quick&&!panel.phone.stopping)panel.window.webContents.send('kteam:voice-entry','call');
    return;
   }
   if(microphone.active)throw Error('voice_busy');
   if(entry==='call'){
    if(!panel.assistantRoom||panel.voice.occupied||panel.session.occupied)throw Error('assist_busy');
    panel.window.showInactive();
    panel.window.webContents.send('kteam:voice-entry',entry);return;
   }
   showAndStart(panel);return;
  }
  if(microphone.active)throw Error('voice_busy');
  if(state.visible||options.controller?.occupied)throw Error('assist_busy');
  const area=currentDisplay().workArea;
  const compact=entry==='dock';
  const width=compact?avatarSize:Math.min(384,area.width-24);
  const window=new BrowserWindow({
   ...(assistantRoom||!target?{transparent:true,hasShadow:false,backgroundColor:'#00000000'}:{}),
   ...(process.platform==='darwin'?{type:'panel'}:{}),frame:false,show:false,focusable:false,acceptFirstMouse:true,alwaysOnTop:true,skipTaskbar:true,resizable:false,
   maximizable:false,minimizable:false,fullscreenable:false,title:assistantRoom?'KTeam · 小K语音浮窗':'KTeam · 语音协作',
   width,height:avatarSize,
   x:area.x+(compact?Math.max(0,area.width-width-16):Math.round((area.width-width)/2)),
   y:area.y+(compact?Math.round((area.height-avatarSize)/3):12),
   webPreferences:{preload:join(app.getAppPath(),'build','point-assist-preload.cjs'),
    sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false},
  });
  let reveal!:()=>void;
  const shown=new Promise<void>(resolve=>{reveal=resolve;});
  const voice=newVoice(window);
  panel={window,shown,target,fromChat,entry,compact,seen:new Set(),assistantRoom,voice,session:new ScreenAssist(options.call)};
  const release=()=>{reveal();voice.close();if(panel?.window===window)close();};
  const contents=window.webContents;
  window.setContentProtection(true);
  window.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
  contents.setWindowOpenHandler(()=>({action:'deny'}));
  contents.on('will-navigate',event=>event.preventDefault());
  contents.on('will-frame-navigate',event=>event.preventDefault());
  contents.on('context-menu',(_event,params)=>{
   const active=panel;
   if(active?.window!==window||window.isDestroyed()||!window.isVisible())return;
   if(active.compact){
    active.grab=undefined;
    const phone=active.phone;
    const allowed=()=>panel===active&&active.compact&&active.target?.roomId===active.assistantRoom&&
     !window.isDestroyed()&&window.isVisible()&&active.phone===phone&&(phone?phone.quick:passive());
    const ready=()=>allowed()&&!phone&&!microphone.active&&!state.visible&&!options.controller?.occupied;
    Menu.buildFromTemplate([
     {label:'通话',enabled:ready(),click:()=>{if(ready())contents.send('kteam:voice-entry','call');}},
     ...(!options.callOnly&&process.platform==='darwin'?[{label:'语音协作',enabled:ready(),click:()=>{if(ready())contents.send('kteam:voice-toggle');}}]:[]),
     ...(phone?.quick?[{label:'停止收音',enabled:!phone.stopping,click:()=>{if(allowed())stopPhone(active,phone);}}]:[]),
     {type:'separator'},
     {label:'退出浮窗',click:()=>{if(allowed())close();}},
    ]).popup({window});
    return;
   }
   if(!params.selectionText||params.isEditable)return;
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
 async function openVoiceAssist(event:Electron.IpcMainInvokeEvent,roomId:unknown,entry:unknown){
  if(!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return deny;
  const ticket=generation;
  try{
   if(entry==='call'){
    const phone=panel?.phone;
    const target=await assistant();
    if(ticket!==generation||phone!==panel?.phone||!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return deny;
    if(!target||target.roomId!==roomId)return {ok:false,code:'assist_unsupported'};
    open(target,true,'call',target.roomId);
   }else if(entry!==undefined||options.callOnly)return deny;
   else if(roomId===undefined)open();
   else{
    if(typeof roomId!=='string'||!roomId||roomId.length>256)return deny;
    const api=options.api();
    const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
    if(ticket!==generation||!trustedFrame(event.senderFrame,options.main()?.webContents.mainFrame))return deny;
    const choice=voiceAssistChoices(rooms.filter((room:{roomId:string})=>room.roomId===roomId),bots)[0];
    if(!choice)return {ok:false,code:'assist_unsupported'};
    open(choice,true,'assist',assistantTarget(rooms,bots)?.roomId===roomId?roomId:undefined);
   }
   return {ok:true};
  }catch(error){return {ok:false,code:error instanceof Error?error.message:'assist_unavailable'};}
 }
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
  const ticket=generation;
  const target=await assistant();
  if(ticket!==generation)return;
  if(!target||!options.main())throw Error('assist_unavailable');
  open(target,false,'dock',target.roomId);
 }
 // Intercept only the authenticated assistant owner's existing duplex
 // route. The overlay cannot originate a transcript or request a capture.
 function revokeDuplex(id:unknown){
  const screen=panel?.phone?.screen;
  if(screen&&screen.id===id)screen.close();
 }
 function duplex(input:{action:string;id?:string;muted?:boolean;roomId?:string;botId?:string},response:unknown){
  if(!response||typeof response!=='object'||!('ok' in response)||response.ok!==true){
   revokeDuplex(input.id);return response;
  }
  const output=response as Partial<CallAudio>&{id?:string};
  const active=panel,phone=active?.phone,target=active?.target;
  if(options.callOnly||!active||!phone?.started||phone.stopping||!target||target.roomId!==active.assistantRoom||
     phone.owner!==options.main()||active.window.isDestroyed()||!active.window.isVisible())return output;
  if(input.action==='start'&&output.id&&input.roomId===target.roomId&&input.botId===target.botId){
   phone.screen?.close();
   phone.screen=new PhoneWindow(output.id,(id,turn,signal)=>{
    if(active!==panel||active.phone!==phone||phone.stopping||state.visible||options.controller?.occupied)
     return Promise.reject(Error('assist_busy'));
    const lane=new VoiceBar(options.call,undefined,undefined,{notify:()=>{},performance:new VoicePerformance(options.root),panelBounds:()=>active.window.getBounds()});
    return lane.phoneTurn(target,id,turn,signal);
   },phoneSpeech);
  }
  if(phone.screen&&input.id===phone.screen.id){
   if(input.action==='end')phone.screen.close();
   if(input.action==='audio'&&typeof output.interrupt==='number'&&typeof output.user==='string'&&
      typeof output.reply==='string'&&typeof output.audio==='string')return phone.screen.audio(output as CallAudio,!!input.muted);
  }
  return output;
 }
 return {open,shortcut,close,dock,openVoiceAssist,acceptsPhone,duplex,revokeDuplex,
  updateTheme:()=>panel?.window.webContents.send('kteam:voice-theme',state.theme),
  acceptsDuplex:(input:{roomId?:string;botId?:string})=>!!panel?.phone?.started&&!panel.phone.stopping&&
   input.roomId===panel.target?.roomId&&input.botId===panel.target?.botId,
  resetMain:()=>{if(panel?.phone)close();microphone.clear();state.visible=false;state.theme=undefined;},
  get active(){return !!panel&&!passive();}
 };
}
