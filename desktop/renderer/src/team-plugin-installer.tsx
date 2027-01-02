import {useEffect,useState} from 'react';
import {ArrowLeft,ChevronRight,ClipboardPaste,Cpu,FileUp,History,Package,Plus,Puzzle,Trash2} from 'lucide-react';
import type {TeamChange,TeamInstalled,TeamPreview,TeamRegistry,TeamReview} from '../../../src/protocol/team-plugins';
import {api,explain} from './api';
import {Modal} from './components';
import {BotMenuMark} from './bot-plugin-controls';
import {botPluginsChanged} from './bot-plugin-changes';
import {authoringGuides} from '../../plugin-authoring';

const verbs={install:'安装',remove:'移除',rollback:'回退',enable:'启用',disable:'停用'};
type Step='start'|'paste'|'manage';
type Props={start:Step;close:()=>void;update:(message:string)=>void};
function Review({review}:{review:TeamReview}){
 const {proposal:{action},candidate,current,retired}=review;
 const replacing=current&&(action==='install'||action==='rollback');
 return <div className="pc-scroll">
  <div className="pc-manifest"><Puzzle size={18}/><strong>{candidate.name}</strong>
   <small>{replacing?current.version+' → ':''}{candidate.version}</small>
  </div>
  <p className="pc-note">{candidate.id} · 本地安装，发布者身份未经验证</p>
  {candidate.description&&<p className="pc-caption">{candidate.description}</p>}
  <div className="pc-team-menus">
   {candidate.menus.map(item=><div key={item.title}><BotMenuMark icon={item.icon} size={17}/>
    <strong>{item.title}</strong><small>{item.page} · {item.presentation==='panel'?'侧栏':'弹窗'}</small>
   </div>)}
  </div>
  {action==='disable'||action==='remove'?<p className="pc-warning">
   将从所有 Bot 撤下这个插件的入口。{action==='remove'?'本机插件包和回退版本也会移除。':'再次启用后需要重新关联。'}
  </p>:<>
   {candidate.wasm?<div className="pc-compute">
    <strong><Cpu size={16}/>本机计算 · Wasm · {Math.ceil(candidate.wasm.bytes/1024)} KB</strong>
    <p>模块只接收当前页面的计算参数和随包数据，不能联网或访问本机文件。</p>
    <p>{candidate.wasm.onOpen.length?'打开「'+candidate.wasm.onOpen.join('」「')+'」时自动计算一次。':'点击页面内的计算按钮后运行。'}</p>
   </div>:candidate.contract?<div className="pc-warning">
    <strong>{!current?.contract?'申请联网查询':'联网查询'} · {candidate.contract}</strong>
    {candidate.reads.map(read=><p key={read.operation}>{read.operation} · {read.inputs.join('、')||'无参数'}</p>)}
    <p>仅在你选择已有 MCP 连接并确认时，使用该连接的身份提交填写的参数。</p>
   </div>:<p className="pc-caption">本地运行，不连接外部服务。</p>}
   {candidate.imports&&<p className="pc-note">页面可导入你手动选择的 JSON 数据，仅在本次打开期间使用。</p>}
   <p className="pc-note">插件不能读取聊天、调用模型或自动发送。只安装来自可信团队的文件。</p>
   {replacing&&<p className="pc-warning">
    {retired.length?'以下入口需要重新关联。'+retired.join('、')+'。':'兼容的入口会保留原关联。'}
    {current.enabled?'':'插件会保持停用。'}{action==='rollback'?'当前版本将移除。':'仅保留上一个版本供回退。'}
   </p>}
   {!replacing&&<p className="pc-note">完成后在「Bot 顶栏」选择 Bot 和入口，再保存更改。</p>}
  </>}
  <details className="pc-checksum"><summary>查看规范化内容摘要</summary>
   {replacing&&<code>当前 · {current.digest}</code>}<code>SHA-256 · {candidate.digest}</code>
   {candidate.wasm&&<code>Wasm SHA-256 · {candidate.wasm.sha256}</code>}
  </details>
  {candidate.wasm?.notices&&<details className="pc-checksum"><summary>插件许可和声明</summary>
   <code style={{whiteSpace:'pre-wrap'}}>{candidate.wasm.notices}</code>
  </details>}
 </div>;
}

function Installer({start,close,update}:Props){
 const [step,setStep]=useState(start),[registry,setRegistry]=useState<TeamRegistry>();
 const [source,edit]=useState(''),[review,setReview]=useState<TeamReview>();
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [reload,retry]=useState(0);
 useEffect(()=>{
  if(step!=='manage')return;
  let live=true;
  setError('');setRegistry(undefined);
  void api.teamPlugins().then(value=>{if(live)setRegistry({...value,plugins:value.plugins.filter(item=>!item.official)});}).catch(e=>{if(live)setError(explain(e));});
  return ()=>{live=false;};
 },[step,reload]);
 const next=(value:Step)=>{setError('');setStep(value);setReview(undefined);};
 const inspect=async(prepare:()=>Promise<TeamPreview|null>)=>{
  if(busy)return;
  setBusy(true);setError('');
  try{
   const result=await prepare();
   if(result?.valid)setReview(result);
   else if(result)setError(result.issues.map(issue=>issue.path+' · '+issue.reason).join('\n'));
  }catch(e){setError(explain(e));}
  finally{setBusy(false);}
 };
 const plan=(id:string,action:Exclude<TeamChange,'install'>)=>void inspect(()=>api.previewTeamPlugin({id,action,expectedRevision:registry!.revision}));
 const install=(value:string)=>void inspect(()=>api.previewTeamPlugin({action:'install',source:value}));
 const verb=review&&(review.proposal.action==='install'&&review.current?'更新':verbs[review.proposal.action]);
 const commit=async()=>{
  if(!review||busy)return;
  setBusy(true);setError('');
  const {proposal,candidate}=review;
  try{
   const result=await api.commitTeamPlugin(proposal);
   const saved=result.plugins.find(item=>item.id===candidate.id);
   if(proposal.action==='remove'?saved:!saved||saved.digest!==candidate.digest)throw Error('team_plugin_changed');
   window.dispatchEvent(new CustomEvent(botPluginsChanged,{detail:{}}));
   const hint=proposal.action==='install'&&!review.current||proposal.action==='enable'?'。选择 Bot，关联需要的入口后保存更改。':'';
   update('已'+verb+'「'+candidate.name+'」'+hint);
   close();
  }catch(e){setError(explain(e));}
  finally{setBusy(false);}
 };
 const actions=(plugin:TeamInstalled)=><div className="pc-actions">
  {plugin.previousVersion&&<button className="text-button" type="button" disabled={busy} onClick={()=>plan(plugin.id,'rollback')}>
   <History size={14}/>回退到 {plugin.previousVersion}</button>}
  <button className="secondary" type="button" disabled={busy} onClick={()=>plan(plugin.id,plugin.enabled?'disable':'enable')}>
   {plugin.enabled?'停用':'启用'}</button>
  <button className="icon-button" type="button" disabled={busy} title="移除插件" aria-label={'移除 '+plugin.name}
   onClick={()=>plan(plugin.id,'remove')}><Trash2 size={15}/></button>
 </div>;
 const back=()=>{if(!busy){if(review)next(step);else if(step==='paste')next('start');else close();}};
 return <Modal title={review?'确认'+verb+'插件':step==='manage'?'已安装的团队插件':'安装团队插件'} className="pc-dialog pc-team" onClose={()=>{if(!busy)close();}}>
  {review?<Review review={review}/>:step==='manage'?<div className="pc-scroll">
   <p className="pc-note">安装同 ID 的更高版本即可更新。停用和移除会影响所有 Bot。</p>
   {!registry&&!error&&<p role="status">正在读取…</p>}
   {registry&&!registry.plugins.length&&<p className="pc-caption">尚未安装团队插件。可以在开发指南中复制规范，交给你的 Agent 制作。</p>}
   {registry?.plugins.map(item=><article className="pc-installed" key={item.id}>
    <div className="pc-manifest"><Puzzle size={15}/><strong>{item.name}</strong><small>{item.version} · {item.enabled?'可关联':'已停用'}</small></div>
    <p className="pc-note">{item.id} · {item.wasm?'本机计算 · Wasm':item.contract?'只读查询 · '+item.contract:'本地运行'}</p>
    <p className="pc-note">{item.menus.map(menu=>menu.title).join('、')}</p>{actions(item)}
   </article>)}
  </div>:step==='paste'?<label className="pc-paste">插件 JSON
   <textarea rows={9} autoFocus value={source} placeholder="粘贴 Agent 返回的完整插件对象" spellCheck={false} onChange={e=>{edit(e.target.value);setError('');}}/>
  </label>:<div className="pc-options">
   <p className="pc-note">安装团队或 Agent 提供的插件包，为 Bot 添加交互页面。可以先预览，再确认安装。</p>
   <button type="button" disabled={busy} onClick={()=>void inspect(()=>api.previewTeamPluginFile())}>
    <FileUp/><span><strong>选择插件文件</strong><small>支持 .kteam 和 .json，更新也从这里安装</small></span><ChevronRight/>
   </button>
   <button type="button" disabled={busy} onClick={()=>next('paste')}>
    <ClipboardPaste/><span><strong>粘贴插件 JSON</strong><small>适合 Agent 直接返回的配置</small></span><ChevronRight/>
   </button>
  </div>}
  {error&&<p className="pc-error" role="alert">{error}</p>}
  <footer className="pc-dialog-footer">
   {review||step==='paste'?<button disabled={busy} type="button" className="text-button" onClick={back}><ArrowLeft size={15}/>返回</button>:
    step==='manage'?<button className="text-button" type="button" disabled={busy} onClick={()=>retry(n=>n+1)}>刷新列表</button>:
    <button className="text-button" type="button" disabled={busy} onClick={()=>install(JSON.stringify(authoringGuides.header.example))}>预览示例插件</button>}
   {review?<button type="button" disabled={busy} className={review.proposal.action==='remove'?'secondary pc-delete':'primary'}
    onClick={()=>void commit()}>确认{verb}</button>:
    step==='paste'?<button type="button" disabled={busy||!source.trim()} className="primary" onClick={()=>install(source)}>预览插件</button>:
    step==='manage'?<button type="button" className="primary" disabled={busy} onClick={()=>next('start')}>安装插件</button>:
    <button type="button" className="secondary" disabled={busy} onClick={close}>取消</button>}
  </footer>
 </Modal>;
}

export function TeamPluginActions({disabled,update}:{disabled:boolean;update:(notice:string)=>void}){
 const [start,open]=useState<Step>();
 return <div className="pc-actions" title={disabled?'请先保存或撤销顶栏更改':undefined}>
  <button className="text-button" type="button" disabled={disabled} onClick={()=>open('manage')}><Package size={15}/>已安装</button>
  <button className="primary" type="button" disabled={disabled} onClick={()=>open('start')}><Plus size={15}/>安装插件</button>
  {start&&<Installer start={start} close={()=>open(undefined)} update={update}/>}
 </div>;
}
