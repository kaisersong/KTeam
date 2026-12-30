import {VoicePerformance} from './voice-performance.js';
import {app,BrowserWindow,clipboard,ipcMain,Menu,screen,type Point,type Rectangle} from 'electron';
import {join} from 'node:path';
import {VoiceBar} from './voice-bar.js';
import {voicePanelInput} from './voice-takeover.js';
import {VoiceWindowPreferences} from './voice-window-preferences.js';
import {ScreenAssist} from './screen-assist.js';
import {trustedFrame,type createDesktopAPI} from './semantic-api.js';
import {MainMicrophone,panelRequest,panelVoice,sameTarget,voiceAssistChoices,assistSettingsPage,type AssistSettingsPage,type PointAssistTarget} from './point-assist-access.js';

type Placement={compact:boolean;anchor?:Point;placed?:Point;grab?:Point};
type Panel=Placement&{assistantRoom?:string;window:BrowserWindow;shown:Promise<void>;session:ScreenAssist;voice:VoiceBar;fromChat:boolean;target?:PointAssistTarget;choices?:PointAssistTarget[];result?:string};
type Dependencies={
 root:string;
 controller?:ScreenAssist;
 microphone?:MainMicrophone;
 state?:{visible:boolean;theme?:'light'|'dark'};
 call:(route:string,input:unknown)=>Promise<any>;
 api:()=>Pick<ReturnType<typeof createDesktopAPI>,'openComputerPermissionSettings'|'integrationSettings'|'bots'|'teams'>;
 screenInChat:(roomId:string)=>void;
 settings:(page:AssistSettingsPage)=>void;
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
 const microphone=options.microphone??new MainMicrophone();
 const state=options.state??{visible:false};
 const passive=()=>panel&&panel.compact&&!panel.session.occupied&&!panel.voice.occupied;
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
  });
 };
 const deny={ok:false,code:'desktop_sender_forbidden'};
 const close=()=>{
  // Also invalidate a request waiting for membership during lock/suspend.
  generation++;
  const active=panel;
  if(!active)return;
  panel=undefined;
  active.voice.close();active.session.close();
  if(!active.window.isDestroyed())active.window.destroy();
 };
 ipcMain.handle('kteam:point-assist',async(event,method,input)=>{
  const active=panel;
  if(!active||!trustedFrame(event.senderFrame,active.window.webContents.mainFrame))return deny;
  const {window,target,session,voice}=active;
  try{
   if(method==='target'||method==='voiceBar'||method==='voice'||method==='copyVoiceResult'){
    await active.shown;
    if(active!==panel||voice!==active.voice||window.isDestroyed()||!window.isVisible())return deny;
   }
   switch(method){
    case 'target':{
     if(target)return {target,choices:active.choices,fromChat:active.fromChat,theme:state.theme,assistantRoom:active.assistantRoom};
     const api=options.api();
     const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
     if(panel!==active||active.target)return deny;
     const choices=voiceAssistChoices(rooms,bots);
     active.assistantRoom=assistantTarget(rooms,bots)?.roomId;
     active.choices=choices;
     active.target=choices[0];
     return {target:active.target,choices,theme:state.theme,assistantRoom:active.assistantRoom};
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
     const {height,compact}=typeof input==='number'?{height:input,compact:false}:input??{};
     if(!Number.isSafeInteger(height)||height<1||typeof compact!=='boolean'||window.isDestroyed()||!window.isVisible())return deny;
     if(compact&&(!target||target.roomId!==active.assistantRoom||session.occupied||voice.occupied))return deny;
     resize(active,height,compact);
     if(compact){
      voice.close();
      if(window.isFocusable())window.setFocusable(false);
     }
     return {ok:true};
    }
    case 'move':{
     if(!active.compact||!target||target.roomId!==active.assistantRoom||window.isDestroyed()||!window.isVisible())return deny;
     if(!passive())return deny;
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
 function open(target?:PointAssistTarget,fromChat=false,assistantRoom?:string){
  if(panel&&passive()){
   if(microphone.active)throw Error('voice_busy');
   if(state.visible||options.controller?.occupied)throw Error('assist_busy');
   // A passive avatar never pins the next chat or point selection to 小K.
   close();
  }
  if(panel){
   if(target&&(!panel.target||!sameTarget(panel.target,target)))throw Error('assist_busy');
   if(microphone.active)throw Error('voice_busy');
   showAndStart(panel);return;
  }
  if(microphone.active)throw Error('voice_busy');
  if(state.visible||options.controller?.occupied)throw Error('assist_busy');
  const area=currentDisplay().workArea;
  const width=Math.min(384,area.width-24);
  const window=new BrowserWindow({
   ...(assistantRoom||!target?{transparent:true,hasShadow:false,backgroundColor:'#00000000'}:{}),
   ...(process.platform==='darwin'?{type:'panel'}:{}),frame:false,show:false,focusable:false,acceptFirstMouse:true,alwaysOnTop:true,skipTaskbar:true,resizable:false,
   maximizable:false,minimizable:false,fullscreenable:false,title:'KTeam · 语音协作',
   width,height:avatarSize,
   x:area.x+Math.round((area.width-width)/2),
   y:area.y+12,
   webPreferences:{preload:join(app.getAppPath(),'build','point-assist-preload.cjs'),
    sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false},
  });
  let reveal!:()=>void;
  const shown=new Promise<void>(resolve=>{reveal=resolve;});
  const voice=newVoice(window);
  panel={window,shown,target,fromChat,compact:false,assistantRoom,voice,session:new ScreenAssist(options.call)};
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
    const allowed=()=>panel===active&&active.compact&&!window.isDestroyed()&&window.isVisible()&&passive();
    const ready=()=>allowed()&&!microphone.active&&!state.visible&&!options.controller?.occupied;
    Menu.buildFromTemplate([
     ...(process.platform==='darwin'?[{label:'语音协作',enabled:ready(),click:()=>{if(ready())contents.send('kteam:voice-toggle');}}]:[]),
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
 async function openVoiceAssist(roomId:unknown,valid:()=>boolean){
  if(!valid())return deny;
  const ticket=generation;
  try{
   if(roomId===undefined)open();
   else{
    if(typeof roomId!=='string'||!roomId||roomId.length>256)return deny;
    const api=options.api();
    const [{rooms},{bots}]=await Promise.all([api.teams(),api.bots()]);
    if(ticket!==generation||!valid())return deny;
    const choice=voiceAssistChoices(rooms.filter((room:{roomId:string})=>room.roomId===roomId),bots)[0];
    if(!choice)return {ok:false,code:'assist_unsupported'};
    open(choice,true,assistantTarget(rooms,bots)?.roomId===roomId?roomId:undefined);
   }
   return {ok:true};
  }catch(error){return {ok:false,code:error instanceof Error?error.message:'assist_unavailable'};}
 }
 function shortcut(){
  if(!panel){open();return;}
  const {window,session,voice}=panel;
  // A floating panel can stay visible while another app has keyboard focus.
  // Never turn an interrupt into a show-only operation.
  if(voice.occupied){window.webContents.send('kteam:voice-toggle');return;}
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
 return {open,shortcut,close,openVoiceAssist,
  updateTheme:()=>panel?.window.webContents.send('kteam:voice-theme',state.theme),
  get active(){return !!panel&&!passive();}
 };
}
