import {useEffect,useRef,useState} from 'react';
import {ChevronDown,ChevronRight,NotebookPen,Plus,RefreshCw,SquareSlash,Trash2} from 'lucide-react';
import {api,type Bot} from './api';
import {Modal} from './components';
import {OfficialPluginSettings} from './bot-plugin-settings';
import {PluginGuide} from './plugin-guide';
import {CommandTexts,PluginInstaller,pluginMessage,reviewCommand,type InstallerStart} from './plugin-installer';
import type {InstalledPlugin,PluginRegistryView} from '../../../src/protocol/plugins';
import './plugin-settings.css';

export function PluginSettings({bots}:{bots:Bot[]}){
 const [registry,setRegistry]=useState<PluginRegistryView>();
 const [add,setAdd]=useState<InstallerStart>();
 const [remove,askRemove]=useState<InstalledPlugin>();
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const generation=useRef(0);
 const update=(result:PluginRegistryView)=>{
  generation.current++;
  setError('');setBusy(false);setRegistry(result);
 };
 const refresh=async()=>{
  const id=++generation.current;
  setBusy(true);setError('');
  try{
   const result=await api.plugins();
   if(id===generation.current)update(result);
  }catch(e){if(id===generation.current){setError(pluginMessage(e));setBusy(false);}}
 };
 useEffect(()=>{void refresh();return()=>{generation.current++;};},[]);
 const example=async()=>{
  if(busy)return;
  setBusy(true);setError('');
  try{
   const result=await reviewCommand('example',update);
   if(result)setAdd(result);
  }catch(e){setError(pluginMessage(e));}
  finally{setBusy(false);}
 };
 const change=async(item:InstalledPlugin,action:'enable'|'disable'|'remove')=>{
  if(!registry||busy)return;
  setBusy(true);setError('');
  try{
   update(await api.changePlugin({id:item.manifest.id,action,expectedRevision:registry.revision}));
   askRemove(undefined);
  }catch(e){setError(pluginMessage(e));}
  finally{setBusy(false);}
 };
 return <div className="pc-settings">
  <PluginGuide example={()=>void example()}/>
  <OfficialPluginSettings bots={bots}/>
  <section className="pc-shortcuts" aria-label="快捷指令">
   <div className="pc-heading">
    <h2>快捷指令</h2>
    <div className="pc-actions">
     {(!!registry?.plugins.length||error)&&<button className="icon-button" type="button" aria-label="刷新快捷指令"
      title="刷新快捷指令" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={15}/></button>}
     <button type="button" className="secondary" disabled={busy} onClick={()=>setAdd({kind:'input',from:'choose'})}><Plus size={15}/>添加指令</button>
    </div>
   </div>
   <p className="pc-note">在聊天框输入 <code>/plugin</code>，选择指令填入常用文字。你可以编辑后再发送。</p>
   {!registry&&!error&&<p className="pc-note" role="status">正在读取快捷指令…</p>}
   {registry?.plugins.length===0&&<button type="button" className="pc-try" disabled={busy} onClick={()=>void example()}>
    <NotebookPen size={20}/><span><strong>试试「整理会议纪要」</strong><small>用一条指令让 Bot 整理决定、负责人和截止日期</small></span>
    <span>查看示例<ChevronRight size={15}/></span>
   </button>}
   {registry?.plugins.map(item=><article className="pc-installed" key={item.manifest.id}>
    <div className="pc-heading">
     <div className="pc-manifest">
      <SquareSlash size={17}/><strong>{item.manifest.name}</strong>
      <small className={item.enabled?'pc-on':''}>{item.enabled?'已启用':'未启用'}</small>
     </div>
     <div className="pc-actions">
      <button type="button" className={item.enabled?'secondary':'primary'} disabled={busy} aria-label={(item.enabled?'停用 ':'启用 ')+item.manifest.name}
       onClick={()=>void change(item,item.enabled?'disable':'enable')}>{item.enabled?'停用':'启用'}</button>
      <button className="icon-button" type="button" title="移除" disabled={busy} aria-label={'移除 '+item.manifest.name}
       onClick={()=>{setError('');askRemove(item);}}><Trash2 size={15}/></button>
     </div>
    </div>
    {item.manifest.description&&<p className="pc-note">{item.manifest.description}</p>}
    <details>
     <summary>查看 {item.manifest.contributes.commands.length} 条指令<ChevronDown size={14}/></summary>
     <small>{item.manifest.id} · {item.manifest.version}</small>
     <CommandTexts manifest={item.manifest} showShortcut/>
    </details>
   </article>)}
   {error&&!remove&&<p className="pc-error" role="alert">{error}</p>}
  </section>
  {add&&<PluginInstaller initial={add} close={()=>setAdd(undefined)} update={update}/>}
  {remove&&<Modal title="移除快捷指令" className="pc-dialog" onClose={()=>{if(!busy)askRemove(undefined);}}>
   <p className="pc-note">移除「{remove.manifest.name}」中的 {remove.manifest.contributes.commands.length} 条指令？已有的聊天内容会保留。</p>
   {error&&<p className="pc-error" role="alert">{error}</p>}
   <footer className="pc-dialog-footer">
    <button className="text-button" type="button" disabled={busy} onClick={()=>askRemove(undefined)}>取消</button>
    <button className="secondary pc-delete" type="button" disabled={busy} onClick={()=>void change(remove,'remove')}>确认移除</button>
   </footer>
  </Modal>}
 </div>;
}
