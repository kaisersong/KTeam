import {useEffect,useState} from 'react';
import {Check,Ellipsis,Pencil,Plus} from 'lucide-react';
import {botMenuIcons,botMenuLimit,visibleBotMenus,type BotPluginLayout,type BotPluginsView,type MenuPreference} from '../../../src/protocol/bot-plugins';
import {api,explain,type Bot} from './api';
import {BotMenuMark,PinControls,menuIcons} from './bot-plugin-controls';
import {saveBotPlugins} from './bot-plugin-changes';
import {TeamPluginActions} from './team-plugin-installer';
import {OfficialPluginList} from './official-plugin-list';

const botName=(bot:Bot)=>bot.name.replace(/ · KTeam .+$/,'');

export function PluginHeaderSettings({bots}:{bots:Bot[]}){
 const options=bots.filter(bot=>bot.isAssistant||bot.directoryMember).sort((a,b)=>Number(!!b.isAssistant)-Number(!!a.isAssistant));
 const [id,select]=useState('');
 const [status,notice]=useState(''),[version,refresh]=useState(0),[pending,setPending]=useState(false);
 const bot=options.find(item=>item.id===id)??options[0];
 return <>
 <OfficialPluginList disabled={pending} version={version} updated={()=>{notice('');refresh(n=>n+1);}}/>
 <section className="pc-official" aria-label="Bot 顶栏">
  <div className="pc-heading"><h2>Bot 顶栏</h2>
   {bot&&<label className="bp-target">关联到 Bot
   <select value={bot.id} disabled={pending} onChange={event=>select(event.target.value)}>
    {options.map(item=><option key={item.id} value={item.id}>{botName(item)}</option>)}
   </select>
   </label>}
  </div>
  {status&&<div className="pc-team-status" role="status"><Check size={15}/>{status}</div>}
  {bot?<BotPluginSettings key={bot.id+':'+version} bot={bot} compact onPending={setPending} onSaved={()=>notice('')}/>:<p className="settings-description">创建 Bot 后就能为它添加单聊入口。</p>}
 </section>
 <section className="op-local" aria-label="团队插件">
  <div className="pc-heading">
   <h2>团队插件</h2>
   <TeamPluginActions disabled={pending} update={message=>{notice(message);refresh(n=>n+1);}}/>
  </div>
  <p className="pc-note">选择本地插件包，或粘贴团队提供的插件清单。</p>
 </section></>;
}

export function BotPluginSettings({bot,roomId,compact=false,onPending,onSaved}:{bot:Bot;roomId?:string;compact?:boolean;
 onPending?:(pending:boolean)=>void;onSaved?:()=>void}){
 const [view,setView]=useState<BotPluginsView>(),[layout,setLayout]=useState<BotPluginLayout>();
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[version,refresh]=useState(0);
 const [editing,edit]=useState(''),[saved,setSaved]=useState(false);
 useEffect(()=>{
  let live=true;
  setError('');setView(undefined);setLayout(undefined);setSaved(false);edit('');
  void api.getBotPlugins({botId:bot.id,roomId}).then(value=>{
   if(live){setView(value);setLayout(value.layout);}
  }).catch(reason=>{if(live)setError(explain(reason));});
  return ()=>{live=false;};
 },[bot.id,roomId,version]);
 const pending=!!layout&&!!view&&JSON.stringify(layout)!==JSON.stringify(view.layout);
 useEffect(()=>{onPending?.(pending||busy);},[pending,busy,onPending]);
 const retry=<button type="button" className="text-button" onClick={()=>refresh(x=>x+1)}>重新加载</button>;
 if(!view||!layout)return error?<p role="alert" className="flow-error">{error} {retry}</p>:<p role="status">正在读取插件…</p>;
 const change=(next:BotPluginLayout)=>{setLayout(next);setSaved(false);setError('');};
 const configure=(entry:MenuPreference)=>change({...layout,entries:layout.entries.map(item=>item.key===entry.key?entry:item)});
 const toggle=(entry:MenuPreference,linked:boolean)=>{
  edit('');
  const entries=linked?layout.entries.filter(item=>item.key!==entry.key):[...layout.entries,entry];
  const pinned=linked?layout.pinned.filter(key=>key!==entry.key):
   layout.pinned.length<botMenuLimit?[...layout.pinned,entry.key]:layout.pinned;
  change({entries,pinned});
 };
 const save=async()=>{
  if(!pending||busy)return;
  setBusy(true);setError('');
  try{
   const result=await saveBotPlugins(view,layout);
   setView(result);setLayout(result.layout);setSaved(true);edit('');onSaved?.();
  }catch(reason){setError(explain(reason));}
  finally{setBusy(false);}
 };
 const visible=visibleBotMenus(layout,botMenuLimit);
 const removed=view.layout.entries.filter(item=>!layout.entries.some(entry=>entry.key===item.key));
 return <div className="bp-settings">
  <p className="settings-description">从「{botName(bot)}」的单聊顶栏打开个人页面。只有你能看到，Bot 无法通过关联读取内容。</p>
  <div className="bp-preview" aria-label="顶栏预览">
   <span>顶栏预览</span>
   {visible.map(entry=><span key={entry.key} title={entry.title} aria-label={entry.title}><BotMenuMark icon={entry.icon}/></span>)}
   {layout.entries.length?<span title="更多插件"><Ellipsis size={18}/></span>:<small>未关联插件</small>}
  </div>
  <div className="bp-list">
   {!view.catalog.length&&<p className="settings-description">暂无可关联的插件。请先安装或启用上方的官方插件，也可以安装团队插件。</p>}
   {view.catalog.map(plugin=>plugin.menus.map(item=>{
    const entry=layout.entries.find(menu=>menu.key===item.key);
    const fixed=layout.pinned.includes(item.key),shown=visible.some(menu=>menu.key===item.key);
    const title=entry?.title??item.title;
    return <div className="bp-item" key={item.key}>
     <div className="bp-line">
      <span className="bp-mark"><BotMenuMark icon={entry?.icon??item.icon} size={20}/></span>
      <div className="bp-name"><strong>{title||item.title}</strong>
       <small>{title!==plugin.name&&plugin.name+' · '}{plugin.source==='team'?'团队插件':'官方插件'} {plugin.version}{entry&&(shown?' · 已固定':fixed?' · 同图标，收进更多':' · 更多')}</small>
      </div>
      {entry&&<>
       <PinControls layout={layout} entry={entry} busy={busy} onChange={change}/>
       <button type="button" title="自定义入口" className="icon-button" aria-label={'自定义入口 · '+item.title}
        aria-expanded={editing===item.key} disabled={busy} onClick={()=>edit(editing===item.key?'':item.key)}><Pencil size={15}/></button>
      </>}
      <button type="button" className={entry?'bp-unlink':'secondary bp-link'} disabled={busy}
       aria-label={(entry?'解除关联':'关联')+' · '+item.title} onClick={()=>toggle(item,!!entry)}>
       {entry?'解除关联':<><Plus size={14}/>关联</>}
      </button>
     </div>
     {entry&&editing===item.key&&<fieldset className="bp-editor" disabled={busy}>
      <label>入口名称<input maxLength={16} value={entry.title} placeholder={item.title}
       onChange={event=>configure({...entry,title:event.target.value})}/></label>
      <div className="bp-icons" role="group" aria-label="入口图标">
       {botMenuIcons.map(icon=><button key={icon} type="button" className="icon-button" title={menuIcons[icon].name} aria-label={menuIcons[icon].name}
        aria-pressed={entry.icon===icon} onClick={()=>configure({...entry,icon})}><BotMenuMark icon={icon} size={16}/></button>)}
      </div>
      <button type="button" className="text-button" onClick={()=>configure(item)}>恢复原名称和图标</button>
     </fieldset>}
    </div>;
   }))}
  </div>
  {removed.length>0&&<p className="settings-description">保存后将从此 Bot 移除「{removed.map(item=>item.title).join('」「')}」入口。其他 Bot 和个人数据不受影响。</p>}
  {error&&<p className="flow-error" role="alert">{error} {retry}</p>}
  <div className="bp-footer" hidden={compact&&!pending&&!saved}>
   {saved&&<span role="status"><Check size={15}/>已保存</span>}
   {pending&&<button type="button" className="text-button" disabled={busy} onClick={()=>{change(view.layout);edit('');}}>撤销更改</button>}
   <button type="button" className="primary" disabled={!pending||busy||layout.entries.some(entry=>!entry.title.trim())} onClick={()=>void save()}>
    {busy?'正在保存…':'保存更改'}
   </button>
  </div>
 </div>;
}
