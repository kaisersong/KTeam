import {useEffect,useRef,useState} from 'react';
import {BadgeCheck,Check,ChevronDown,Download,Ellipsis,History,LoaderCircle,RefreshCw,Trash2} from 'lucide-react';
import {comparePluginVersions,type OfficialPlugin,type OfficialRegistry} from '../../../src/protocol/official-plugins';
import type {TeamChange,TeamReview} from '../../../src/protocol/team-plugins';
import {api,explain} from './api';
import {BotMenuMark} from './bot-plugin-controls';
import {botPluginsChanged} from './bot-plugin-changes';
import {Modal} from './components';
import './official-plugin-list.css';

const labels={install:'安装',rollback:'回退',remove:'移除',disable:'停用',enable:'启用'};
const capabilities={
 'kteam.brief':'在本机显示已授权的简报和团队事项。回复和转任务仍需你确认。',
 'kteam.nebula':'在本机展示已授权的知识关系。只有你主动打开时才会读取快照。',
 'delivery.changes':'打开页面时在本机运行 Wasm，分析随包的公开文件统计。无需连接外部服务。'
};
type Selection={plugin:OfficialPlugin;action:TeamChange};
const operation=({plugin,action}:Selection)=>action==='install'&&plugin.installed?'更新':labels[action];

function Confirmation({selection,review,busy,error,close,confirm}:{
 selection:Selection;review?:TeamReview;busy:boolean;error:string;close:()=>void;confirm:()=>void;
}){
 const {plugin,action}=selection;
 const verb=operation(selection),current=review?.current,candidate=review?.candidate;
 const replacing=!!current&&(action==='install'||action==='rollback');
 const leaving=action==='remove'||action==='disable';
 return <Modal title={verb+'「'+plugin.name+'」'} className="pc-dialog pc-team op-dialog" onClose={()=>{if(!busy)close();}}>
  {!review&&!error&&<div role="status" className="op-progress"><LoaderCircle className="op-loading" size={17}/>
   {action==='install'?'正在下载并验证安装包…':'正在检查本机版本…'}</div>}
  {review&&candidate&&<div className="pc-scroll">
   <div className="op-summary">
    <span className="bp-mark"><BotMenuMark icon={plugin.icon} size={21}/></span>
    <div><strong>{plugin.name}</strong><small>{replacing?current.version+' → ':''}{candidate.version}
     {candidate.official==='verified'?' · 官方签名已验证':candidate.official==='bundled'?' · 随客户端安装':' · 本地安装，来源未验证'}</small></div>
   </div>
   {leaving?<p className="pc-warning">所有 Bot 的这个入口都会撤下。{action==='remove'?'本机安装包和回退版本会一起移除。':'再次启用后需要重新关联。'}
    {plugin.id==='kteam.brief'?'简报调度和已授权来源保持不变。':plugin.id==='kteam.nebula'?'已有知识和同步设置保持不变。':''}</p>:<>
    {action==='install'&&<p className="op-changes">{plugin.release?.changes}</p>}
    {current&&!current.official&&action==='install'&&<p className="pc-warning">此操作会将本机已有的同 ID 团队插件替换为官方版本。</p>}
    {candidate.official?<p className="pc-note">{capabilities[plugin.id]}</p>:
     <p className="pc-warning">回退后将恢复之前的团队插件，由「已安装」管理。{candidate.wasm?'包含本机计算模块。':candidate.contract?'可申请连接 '+candidate.contract+'。':'仅在本地运行。'}</p>}
    <p className="pc-note">{replacing?
     (review.retired.length?'以下入口需要重新关联。'+review.retired.join('、')+'。':'保留原来的 Bot 关联、图标和位置。')+
      (current.enabled?'':'插件仍为停用状态。')+(action==='rollback'?'当前版本会移除。':'仅保留上一版供回退。'):
     '之后可在「Bot 顶栏」选择 Bot、关联入口并保存。'}</p>
    {candidate.official==='verified'&&<details className="pc-checksum"><summary>查看校验信息</summary>
     <code>{candidate.id}</code><code>{action==='install'?'安装包':'本机记录'} SHA-256 · {action==='install'?plugin.release?.sha256:candidate.digest}</code>
     {candidate.wasm&&<code>Wasm SHA-256 · {candidate.wasm.sha256}</code>}
    </details>}
   </>}
  </div>}
  {error&&<p className="pc-error" role="alert">{error}</p>}
  <footer className="pc-dialog-footer">
   <button type="button" className="secondary" disabled={busy} onClick={close}>{error?'关闭':'取消'}</button>
   {review&&!error&&<button type="button" className={action==='remove'?'secondary pc-delete':'primary'} disabled={busy} onClick={confirm}>
    {busy?'正在'+verb+'…':'确认'+verb}
   </button>}
  </footer>
 </Modal>;
}

function PluginRow({plugin,expanded,disabled,toggle,select}:{
 plugin:OfficialPlugin;expanded:boolean;disabled:boolean;toggle:()=>void;select:(action:TeamChange)=>void;
}){
 const {installed,release,name,icon}=plugin;
 const local=installed?.source==='local',compatible=release?.api===1;
 const difference=release&&installed?comparePluginVersions(release.version,installed.version):0;
 const upgrade=!!release&&(!installed||difference>0||difference===0&&local);
 const verb=!installed?'安装':local&&difference===0?'验证来源':'更新';
 return <article className="op-row" aria-label={name}>
  <div className="op-line">
   <span className="bp-mark" aria-hidden="true"><BotMenuMark icon={icon} size={20}/></span>
   <div className="op-body">
    <div className="op-title"><strong>{name}</strong>
     <small>{installed?(local?'本地版 ':'')+installed.version+(!installed.enabled?' · 已停用':''):release?.version}</small>
    </div>
    <p>{plugin.summary}</p>
   </div>
   <div className="op-actions">
    {upgrade?compatible?<button type="button" className="secondary op-get" disabled={disabled}
     aria-label={verb+' · '+name} onClick={()=>select('install')}>
      {!installed&&<Download size={14}/>}{verb}{installed&&difference>0?' '+release.version:''}
    </button>:<small>需升级 KTeam</small>:
     installed&&!installed.enabled&&!local?<button type="button" className="secondary" disabled={disabled} onClick={()=>select('enable')}>启用</button>:
     <small>{local?'本地管理':installed?release&&difference===0?'已是最新':'已安装':'待检查'}</small>}
    <button type="button" className="icon-button" title="版本与管理" aria-label={'管理 · '+name} aria-expanded={expanded} onClick={toggle}>
     {expanded?<ChevronDown size={17}/>:<Ellipsis size={17}/>}
    </button>
   </div>
  </div>
  {expanded&&<div className="op-detail">
   {release&&<p><strong>{release.version}</strong> · {release.changes}</p>}
   {local?<p>同 ID 的本地包由「已安装」管理。确认替换后才会转为官方版本。</p>:<p>{capabilities[plugin.id]}</p>}
   {installed&&!local&&<div className="pc-actions">
    {installed.previousVersion&&<button className="text-button" type="button" disabled={disabled} onClick={()=>select('rollback')}>
     <History size={14}/>回退到 {installed.previousVersion}</button>}
    <button type="button" className="text-button" disabled={disabled}
     onClick={()=>select(installed.enabled?'disable':'enable')}>{installed.enabled?'停用':'启用'}</button>
    <button type="button" className="text-button op-remove" disabled={disabled} onClick={()=>select('remove')}><Trash2 size={14}/>移除</button>
   </div>}
  </div>}
 </article>;
}

export function OfficialPluginList({disabled,version,updated}:{disabled:boolean;version:number;updated:()=>void}){
 const [registry,show]=useState<OfficialRegistry>(),[expanded,expand]=useState('');
 const [checking,check]=useState(true),[failure,fail]=useState(''),[status,notice]=useState('');
 const [selection,pick]=useState<Selection>(),[review,preview]=useState<TeamReview>();
 const [busy,lock]=useState(false),[error,report]=useState('');
 const reads=useRef(0),plans=useRef(0),applying=useRef(false);
 const load=async(remote:boolean)=>{
  const n=++reads.current;
  check(true);
  if(remote)fail('');
  try{
   const local=await api.officialPlugins('local');
   if(n!==reads.current)return;
   show(local);
   if(remote){
    const latest=await api.officialPlugins('refresh');
    if(n===reads.current)show(latest);
   }
  }catch(e){if(n===reads.current)fail(explain(e));}
  finally{if(n===reads.current)check(false);}
 };
 useEffect(()=>{void load(version===0);return()=>{reads.current++;plans.current++;};},[version]);
 useEffect(()=>{if(disabled)notice('');},[disabled]);
 const close=()=>{plans.current++;pick(undefined);preview(undefined);report('');};
 const plan=async(plugin:OfficialPlugin,action:TeamChange)=>{
  if(!registry||disabled||selection)return;
  const n=++plans.current;
  notice('');pick({plugin,action});preview(undefined);report('');
  try{
   const result=await api.previewOfficialPlugin({action,id:plugin.id,expectedRevision:registry.revision,catalogRevision:registry.catalogRevision});
   if(n===plans.current)preview(result);
  }catch(e){if(n===plans.current)report(explain(e));}
 };
 const commit=async()=>{
  if(applying.current||!selection||!review||disabled)return;
  applying.current=true;lock(true);
  try{
   await api.commitTeamPlugin(review.proposal);
   const help=selection.action==='enable'||selection.action==='install'&&!review.current||review.retired.length&&selection.action==='install';
   notice('已'+operation(selection)+'「'+selection.plugin.name+'」'+(help?'。请在下方关联 Bot 并保存。':''));
   close();expand('');updated();
   window.dispatchEvent(new CustomEvent(botPluginsChanged,{detail:{}}));
  }catch(e){report(explain(e));}
  finally{applying.current=false;lock(false);}
 };
 return <section className="op-list" aria-label="官方插件">
  <div className="pc-heading">
   <h2><BadgeCheck size={18} aria-hidden="true"/>官方插件</h2>
   <div className="pc-actions"><button className="text-button" type="button" disabled={checking||!!selection}
    onClick={()=>{notice('');void load(true);}}><RefreshCw size={14} className={checking?'op-loading':''}/>{checking?'正在检查…':'检查更新'}</button></div>
  </div>
  {status&&<div className="pc-team-status" role="status"><Check size={15}/>{status}</div>}
  {failure&&<p className="pc-error" role="alert">{failure}</p>}
  {disabled&&<p className="pc-note">请先保存或撤销下方的顶栏更改。</p>}
  {registry?.plugins.map(plugin=><PluginRow key={plugin.id} plugin={plugin} expanded={expanded===plugin.id}
   disabled={disabled||busy||!!selection||checking&&!registry.catalogRevision}
   toggle={()=>expand(expanded===plugin.id?'':plugin.id)} select={action=>void plan(plugin,action)}/>)}
  {selection&&<Confirmation selection={selection} review={review} busy={busy} error={error}
   close={()=>{close();if(error)void load(false);}} confirm={()=>void commit()}/>}
 </section>;
}
