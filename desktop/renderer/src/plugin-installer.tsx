import {ArrowRight,CheckCircle2,ChevronRight,ClipboardPaste,FileJson,NotebookPen} from 'lucide-react';
import {useState} from 'react';
import {meetingExample} from '../../plugin-authoring';
import {parsePluginSource} from '../../plugin-source';
import type {InstalledPlugin,PluginManifest,PluginPreview,PluginRegistryView} from '../../../src/protocol/plugins';
import {api,explain} from './api';
import {Modal} from './components';

export function CommandTexts({manifest,showShortcut=false}:{manifest:PluginManifest;showShortcut?:boolean}){
 return <div className="pc-texts">
  {manifest.contributes.commands.map(item=><article key={item.id}>
   <strong>{item.title}</strong>
   {showShortcut&&<code>/plugin {manifest.id}/{item.id}</code>}
   <p dir="auto">{item.draft}</p>
  </article>)}
 </div>;
}

export function pluginMessage(error:unknown){
 const code=error instanceof Error?error.message:String(error);
 if(code==='unknown_field')return '文件含有不支持的字段。请让 Agent 按「开发指南」中的快捷指令格式生成。';
 if(code==='object_required')return '请检查 contributes 和 commands 的格式，每条指令都要有 id、title 和 draft。';
 return explain(error);
}

type Source='choose'|'paste';
type Preview={kind:'preview';from:Source;preview:PluginPreview;existing?:InstalledPlugin};
export type InstallerStart={kind:'input';from:Source}|Preview;
type Step=InstallerStart|{kind:'installed';plugin:InstalledPlugin;revision:number};

export async function reviewCommand(source:Source|'example',update:(next:PluginRegistryView)=>void,text=''):Promise<Preview|null>{
 const preview=source==='choose'?await api.previewPluginFile():await api.previewPlugin({
  manifest:source==='example'?meetingExample:parsePluginSource(text,'paste'),
 });
 if(!preview)return null;
 const latest=await api.plugins();
 update(latest);
 if(latest.revision!==preview.revision)throw Error('plugin_changed');
 return {kind:'preview',from:source==='paste'?'paste':'choose',preview,
  existing:latest.plugins.find(item=>item.manifest.id===preview.manifest.id)};
}

export function PluginInstaller({initial,close,update}:{initial:InstallerStart;close:()=>void;update:(next:PluginRegistryView)=>void}){
 const [step,setStep]=useState<Step>(initial);
 const [text,edit]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const input=(from:Source)=>{setStep({kind:'input',from});setError('');};
 const act=async(run:()=>Promise<void>)=>{
  if(busy)return;
  setBusy(true);setError('');
  try{await run();}catch(e){setError(pluginMessage(e));}finally{setBusy(false);}
 };
 const review=(from:Source|'example')=>void act(async()=>{
  const result=await reviewCommand(from,update,text);
  if(result)setStep(result);
 });
 const install=(preview:PluginPreview)=>void act(async()=>{
  const result=await api.installPlugin({manifest:preview.manifest,expectedRevision:preview.revision,expectedDigest:preview.digest});
  update(result);
  const plugin=result.plugins.find(item=>item.manifest.id===preview.manifest.id&&item.digest===preview.digest);
  if(!plugin)throw Error('plugin_changed');
  setStep({kind:'installed',plugin,revision:result.revision});
 });
 const enable=(id:string,expectedRevision:number)=>void act(async()=>{
  update(await api.changePlugin({id,action:'enable',expectedRevision}));close();
 });
 const existing=step.kind==='preview'?step.existing:undefined;
 const same=step.kind==='preview'&&existing?.digest===step.preview.digest;
 const manifest=step.kind==='preview'?step.preview.manifest:undefined;
 const title=step.kind==='installed'?'添加完成':step.kind==='preview'?'确认指令内容':'添加快捷指令';
 return <Modal title={title} className="pc-dialog pc-installer" onClose={()=>{if(!busy)close();}}>
  {step.kind==='input'&&step.from==='choose'&&<div className="pc-options">
   <p className="pc-note">拿到 Agent 或同事做好的快捷指令后，先查看它会填入什么文字。</p>
   <button type="button" disabled={busy} onClick={()=>review('choose')}>
    <FileJson/><span><strong>选择 JSON 文件</strong><small>打开本机的 .json 文件</small></span><ChevronRight/>
   </button>
   <button type="button" disabled={busy} onClick={()=>input('paste')}>
    <ClipboardPaste/><span><strong>粘贴 JSON</strong><small>直接粘贴 Agent 回复里的代码块</small></span><ChevronRight/>
   </button>
   <button type="button" disabled={busy} onClick={()=>review('example')}>
    <NotebookPen/><span><strong>试用会议纪要示例</strong><small>预览指令文字，再决定是否添加</small></span><ChevronRight/>
   </button>
  </div>}
  {step.kind==='input'&&step.from==='paste'&&<label className="pc-paste">粘贴 Agent 生成的 JSON
   <textarea value={text} disabled={busy} spellCheck={false} placeholder="粘贴完整的 JSON 对象或代码块"
    rows={5} onChange={e=>{edit(e.target.value);setError('');}}/>
  </label>}
  {manifest&&<div className="pc-scroll">
   <div className="pc-manifest"><strong>{manifest.name}</strong><small>{manifest.id} · {manifest.version}</small></div>
   {manifest.description&&<p className="pc-note">{manifest.description}</p>}
   {existing&&!same&&<p className="pc-warning">将替换「{existing.manifest.name}」{existing.manifest.version}，更新后需要重新启用。</p>}
   <p className="pc-caption">在聊天中输入 <code>/plugin</code> 并选择指令，输入框会填入以下文字。</p>
   <CommandTexts manifest={manifest}/>
   <p className="pc-note">{same?'已添加相同版本，无需重复安装。':'指令只填入文字，编辑后由你发送。'}</p>
  </div>}
  {step.kind==='installed'&&<div className="pc-done">
   <CheckCircle2 size={26}/><div><strong>已添加「{step.plugin.manifest.name}」</strong>
    <p className="pc-note">启用后，在聊天框输入 <code>/plugin</code> 即可选择。也可以稍后在这里启用。</p></div>
  </div>}
  {error&&<p className="pc-error" role="alert">{error}</p>}
  {busy&&<span className="pc-note" role="status">正在处理…</span>}
  {step.kind==='input'&&step.from!=='choose'&&<footer className="pc-dialog-footer">
   <button className="text-button" type="button" disabled={busy} onClick={()=>input('choose')}>返回</button>
   <button className="primary" type="button" disabled={busy||!text.trim()} onClick={()=>review(step.from)}>
    预览指令<ArrowRight size={15}/>
   </button>
  </footer>}
  {step.kind==='preview'&&<footer className="pc-dialog-footer">
   <button type="button" className="text-button" disabled={busy} onClick={()=>input(step.from)}>返回</button>
   {same?<button type="button" className="primary" onClick={close}>完成</button>:
    <button type="button" className="primary" disabled={busy} onClick={()=>install(step.preview)}>{existing?'确认更新':'确认添加'}</button>}
  </footer>}
  {step.kind==='installed'&&<footer className="pc-dialog-footer">
   <button type="button" className="text-button" disabled={busy} onClick={close}>稍后启用</button>
   <button type="button" className="primary" disabled={busy} onClick={()=>enable(step.plugin.manifest.id,step.revision)}>启用指令</button>
  </footer>}
 </Modal>;
}
