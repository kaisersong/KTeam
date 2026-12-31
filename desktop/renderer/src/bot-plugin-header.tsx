import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Ellipsis,RefreshCw,Settings2} from 'lucide-react';
import {visibleBotMenus,type BotPluginLayout,type BotPluginsView,type BotPluginSurface} from '../../../src/protocol/bot-plugins';
import {api,explain} from './api';
import {BotMenuButtons,BotMenuMark,PinControls,sortedMenus} from './bot-plugin-controls';
import {botPluginsChanged,saveBotPlugins} from './bot-plugin-changes';

interface Props {
 botId:string;
 roomId:string;
 disabled:boolean;
 active?:BotPluginSurface;
 open:(surface:BotPluginSurface)=>void;
 close:()=>void;
 manage:()=>void;
 notice:(message:string)=>void;
}

export function BotPluginHeader(props:Props){
 const {botId,roomId,disabled}=props;
 const menuVersion=useRef<string|undefined>(undefined);
 const root=useRef<HTMLDivElement>(null),toggle=useRef<HTMLButtonElement>(null);
 const latest=useRef(props),generation=useRef(0),pending=useRef(false);
 const [view,setView]=useState<BotPluginsView>(),[error,setError]=useState('');
 const [menu,setMenu]=useState(false),[capacity,setCapacity]=useState(0),[busy,setBusy]=useState(false);
 useLayoutEffect(()=>{latest.current=props;if(disabled)setMenu(false);},[props,disabled]);

 const refresh=useCallback(async()=>{
  const request=++generation.current;
  const current=()=>request===generation.current;
  try{
   const next=await api.listBotHeader({botId,roomId});
   if(!current()||!next)return;
   const active=latest.current.active;
   if(active&&(active.revision!==next.revision||active.scope!==next.scope))latest.current.close();
   menuVersion.current=next.menuVersion;
   setView(next);setError('');
   if(!next.layout.entries.length)setMenu(false);
   return next;
  }catch(reason){
   if(!current())return;
   setView(undefined);setError(explain(reason));setMenu(false);
   if(latest.current.active)latest.current.close();
  }
 },[botId,roomId]);

 useEffect(()=>{
  void refresh();
  const changed=(event:Event)=>{
   const {botId:target,version}=(event as CustomEvent).detail??{};
   if(version&&version===menuVersion.current)return;
   if(!target||target===botId)void refresh();
  };
  const focus=()=>{if(!pending.current&&latest.current.active?.operation!=='team_page')void refresh();};
  window.addEventListener(botPluginsChanged,changed);
  window.addEventListener('focus',focus);
  return ()=>{
   generation.current++;
   window.removeEventListener(botPluginsChanged,changed);
   window.removeEventListener('focus',focus);
   void api.listBotHeader(null).catch(()=>{});
  };
 },[botId,refresh]);

 const present=!!view?.layout.entries.length;
 useLayoutEffect(()=>{
  const header=root.current?.closest<HTMLElement>('.conversation-header');
  if(!header)return;
  const measure=()=>{
   // Leave enough room for the conversation title, voice controls, model and details.
   const width=header.clientWidth;
   setCapacity(width<355?-1:width<500?0:width<550?1:width<605?2:3);
  };
  measure();
  const observer=new ResizeObserver(measure);
  observer.observe(header);
  return ()=>observer.disconnect();
 },[present,error]);

 useEffect(()=>{
  if(!menu)return;
  const dismiss=(e:Event)=>{if(!root.current?.contains(e.target as Node))setMenu(false);};
  const escape=(e:KeyboardEvent)=>{
   if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setMenu(false);toggle.current?.focus();}
  };
  document.addEventListener('pointerdown',dismiss);
  document.addEventListener('focusin',dismiss);
  document.addEventListener('keydown',escape,true);
  return ()=>{
   document.removeEventListener('pointerdown',dismiss);
   document.removeEventListener('focusin',dismiss);
   document.removeEventListener('keydown',escape,true);
  };
 },[menu]);

 if(error)return <div ref={root} className="bp-header"><button className="icon-button" title={error} aria-label="重新加载插件"
  onClick={()=>void refresh()}><RefreshCw size={16}/></button></div>;
 if(!view||!present)return null;
 const current=view;
 const show=async(key:string)=>{
  if(pending.current||disabled)return;
  pending.current=true;
  if(menu){setMenu(false);toggle.current?.focus();}
  const request=(state:BotPluginsView)=>api.openBotHeader({
   botId,roomId,ownerEpoch:state.ownerEpoch,instanceId:state.instanceId,reference:state.references[key]!
  });
  let start=generation.current;
  try{
   let result:BotPluginSurface;
   try{result=await request(current);}
   catch(reason){
    if(!(reason instanceof Error)||reason.message!=='bot_plugin_expired'||start!==generation.current)throw reason;
    // An idle tab may outlive its ticket. Renew only an explicitly expired, otherwise unchanged read.
    const next=await refresh();
    if(!next||latest.current.disabled)return;
    start=generation.current;
    if(next.scope!==current.scope||next.revision!==current.revision||!next.references[key])throw Error('bot_plugin_changed');
    result=await request(next);
   }
   if(start===generation.current&&!latest.current.disabled&&result.roomId===roomId&&result.botId===botId)latest.current.open(result);
  }catch(reason){
   if(start!==generation.current)return;
   latest.current.notice(explain(reason));
   void refresh();
  }finally{pending.current=false;}
 };
 const change=async(layout:BotPluginLayout)=>{
  if(pending.current)return;
  pending.current=true;setBusy(true);
  const start=generation.current;
  try{await saveBotPlugins(current,layout);}
  catch(reason){
   if(start===generation.current){latest.current.notice(explain(reason));void refresh();}
  }finally{pending.current=false;setBusy(false);}
 };
 const names=new Map(current.catalog.flatMap(plugin=>plugin.menus.map(item=>[item.key,plugin] as const)));
 const origin=(key:string,title:string)=>{
  const plugin=names.get(key);
  if(!plugin)return '';
  return (plugin.name===title?'':plugin.name+' · ')+(plugin.source==='team'?'团队插件':'官方插件');
 };
 return <div ref={root} className="bp-header" hidden={capacity<0}>
  <BotMenuButtons menus={visibleBotMenus(current.layout,capacity)} source={origin} open={key=>void show(key)}/>
  <button type="button" ref={toggle} className="icon-button" title="更多插件" aria-label="更多插件" aria-haspopup="dialog"
   aria-expanded={menu} onClick={()=>setMenu(value=>!value)}><Ellipsis size={18}/></button>
  {menu&&<div className="bp-popover" role="dialog" aria-label="当前 Bot 的插件">
   {sortedMenus(current.layout).map(entry=><div key={entry.key} className="bp-popover-item">
    <button type="button" className="bp-open" aria-haspopup="dialog" disabled={busy} onClick={()=>void show(entry.key)}>
     <BotMenuMark icon={entry.icon}/>
     <span>{entry.title}<small>{origin(entry.key,entry.title)}</small></span>
    </button>
    <PinControls layout={current.layout} entry={entry} busy={busy} onChange={layout=>void change(layout)}/>
   </div>)}
   <button type="button" className="bp-manage" onClick={()=>{setMenu(false);toggle.current?.focus();props.manage();}}>
    <Settings2 size={16}/>管理插件
   </button>
  </div>}
 </div>;
}
