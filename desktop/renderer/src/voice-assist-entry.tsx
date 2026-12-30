import {useEffect,useState} from 'react';
import {ScreenAssist} from './screen-assist';
import {AudioLines} from 'lucide-react';
import {shortcutKeys,voiceShortcutLabel,type VoiceShortcut} from '../../voice-shortcut';
import {clientPlatform} from './platform';
import './voice-assist-entry.css';

type Props={roomId?:string;open?:()=>void;notice:(message:string)=>void};
export function VoiceAssistEntry({roomId,open,notice}:Props){
 const [shortcut,setShortcut]=useState<VoiceShortcut>('off');
 const [interested,setInterested]=useState(false);
 const desktop=window.kteam;
 const supported=clientPlatform()==='mac';
 useEffect(()=>{
  if(!supported||!desktop?.pointAskSettings)return;
  let generation=0;
  const refresh=async()=>{
   const request=++generation;
   try{
    const current=await desktop.pointAskSettings();
    if(request===generation)setShortcut(current.voice?.shortcut??'off');
   }catch{if(request===generation)setShortcut('off');}
  };
  const off=desktop.onPointAskSettingsChanged?.(refresh);
  if(interested)void refresh();
  return ()=>{generation++;off?.();};
 },[supported,desktop,interested]);
 if(!supported||(!open&&!desktop?.openVoiceAssist))return null;
 const label=voiceShortcutLabel(shortcut);
 const hotkey=shortcutKeys(shortcut).map(key=>key==='OptionTap'?'Alt':key.replace('Command+','Meta+')).join(' ')||undefined;
 async function choose(){
  if(open){open();return;}
  try{
   const result=await (roomId?desktop?.openVoiceAssist?.(roomId):desktop?.openVoiceAssist?.());
   if(result?.code==='assist_unsupported'){notice('请选择可用的内置成员。');return;}
   if(result?.ok)return;
   if(result?.code==='voice_busy'){notice('请先结束正在进行的录音。');return;}
   if(result?.code==='assist_busy'){notice('请先结束已有的窗口协作。');return;}
  }catch{/* The panel did not acknowledge this request. */}
  notice('暂时无法打开语音协作，请重试。');
 }
 const hint=open||roomId?'语音协作':'语音协作 · 唤起后直接说话，不带入此会话内容';
 return <button type="button" className="icon-button voice-assist-entry" aria-haspopup="dialog" aria-label="语音协作"
  onPointerEnter={()=>setInterested(true)} onFocus={()=>setInterested(true)} aria-keyshortcuts={hotkey} title={hint+(label?' · 全局快捷键 '+label:'')} onClick={()=>void choose()}>
  <AudioLines size={18} aria-hidden="true"/>
 </button>;
}

export function ConversationAssist(props:{
 roomId:string;botId:string;name:string;external:boolean;allowNotes:boolean;
 requestAssist?:string;consumeRequest:()=>void;notice:(message:string)=>void;
 openComputerSettings:()=>void;openVoiceSettings:()=>void;openModelSettings:()=>void;
}){
 const [assist,setAssist]=useState(false);
 const supported=clientPlatform()==='mac';
 useEffect(()=>{
  if(!props.requestAssist)return;
  props.consumeRequest();
  if(supported)setAssist(true);
  else props.notice('这台设备不支持屏幕协作。');
 },[props.requestAssist]);
 if(!supported)return null;
 return <>
  <VoiceAssistEntry notice={props.notice} roomId={props.external?undefined:props.roomId}
   open={!props.external&&!window.kteam?.openVoiceAssist?()=>setAssist(true):undefined}/>
  {assist&&<ScreenAssist roomId={props.roomId} botId={props.botId} name={props.name} fromCall={false}
   openComputerSettings={props.openComputerSettings} openVoiceSettings={props.openVoiceSettings}
   openModelSettings={props.openModelSettings} allowNotes={props.allowNotes}
   onClose={(_,message)=>{setAssist(false);if(message)props.notice(message);}}/>}
 </>;
}
