import {OwnerControl,RuleControl,ownerError} from './aimp-owner-settings';
import {taskAccess} from '../../../src/protocol/aimp-task-access';
import {TaskRoute,PairDecision} from './aimp-bilateral';
import {PermissionRow} from './aimp-permission';
import {loadAimpDirectory} from './aimp-directory';
import {canAutoReply,permissionError,ruleLabels} from './aimp-feedback';
import {useEffect,useRef,useState} from 'react';
import {Bot,Check,Copy,ExternalLink,Link2,Network,RefreshCw,UserPlus} from 'lucide-react';
import type {NetworkAction,NetworkView,PairCode,RuleView,RuleConfig} from '../../../src/protocol/aimp-network';
import {api} from './api';
import './aimp-network.css';

function CopyButton({value}:{value:string}){
 const [result,setResult]=useState('');
 useEffect(()=>{const timer=setTimeout(()=>setResult(''),2200);return ()=>clearTimeout(timer);},[result]);
 return <button className="aimp-copy" aria-label={'复制'+(value.startsWith('https:')?'邀请链接':value)} onClick={async()=>{
  try{await navigator.clipboard.writeText(value);setResult('已复制');}catch{setResult('请手动复制');}
 }}>{result||<Copy size={14}/>}</button>;
}

function AutoReplyControl({address,enabled,allowed,busy,rule,configure,change}:{
 rule?:RuleView;configure:(config:RuleConfig)=>void;
 address:string;enabled:boolean;allowed:boolean;busy:boolean;change:(enabled:boolean)=>void;
}){
 const [confirm,setConfirm]=useState(false);
 return <div className="aimp-auto">
  <div className="aimp-row">
   <div className="aimp-grow"><strong>小K自动处理提案</strong>
    <span>{enabled?(rule?.blocked||!allowed?'已暂停 · 请核对双向权限或重新保存规则':'已开启 · 仅回传到原会话'):
     allowed?'已关闭':'需双方为这两个 Agent 分别授权 L2 或以上'}</span>
    {rule&&<span>处理方 · {ruleLabels[rule.target]} {rule.origin??''} · {rule.keyword?'正文包含“'+rule.keyword+'”':'所有纯文字提案'}</span>}
   </div>
   <button type="button" className="secondary" role="switch" aria-checked={enabled}
    aria-label={(enabled?'关闭':'开启')+'小K自动处理提案 · '+address} disabled={busy||(!enabled&&!allowed)}
    onClick={()=>{if(enabled)change(false);else if(allowed)setConfirm(true);}}>{enabled?'关闭':'开启'}</button>
  </div>
  {allowed&&!confirm&&<RuleControl address={address} rule={rule} busy={busy} apply={configure}/>}
  {confirm&&allowed&&!enabled&&<div className="aimp-auto-confirm" role="group" aria-label="核对自动处理授权">
   <div>允许本机小K今后自动处理 <bdi>{address}</bdi> 发来的纯文字任务提案，无需逐次确认。小K不使用工具，只将结果发回原会话。授权持续到你关闭，可随时关闭。</div>
   <div className="aimp-row">
    <button type="button" className="primary" disabled={busy} onClick={()=>{setConfirm(false);change(true);}}>确认开启</button>
    <button type="button" className="secondary" disabled={busy} onClick={()=>setConfirm(false)}>取消</button>
   </div>
  </div>}
 </div>;
}

export function AimpNetworkSettings(){
 const [view,setView]=useState<NetworkView>();
 const [pair,setPair]=useState<PairCode>();
 const [busy,setBusy]=useState(false),lock=useRef(false);
 const [error,setError]=useState(''),[agent,setAgent]=useState('kteam');
 const [paste,setPaste]=useState(''),[link,setLink]=useState(''),[query,setQuery]=useState('');
 const [adding,setAdding]=useState(false),[share,setShare]=useState(false);
 const open=(path:string)=>api.openWebLink({url:'https://aimp.space'+path}).catch(()=>setError('无法打开浏览器，请检查系统默认浏览器。'));
 async function run(action?:NetworkAction){
  if(lock.current)return;
  lock.current=true;
  setBusy(true);
  setError('');
  try{
   const next=action&&view?await api.changeAimpNetwork({...action,revision:view.revision}):await loadAimpDirectory();
   setView(next);
   setPair(current=>{
    if(next.status!=='connected')return;
    if(next.pairCode)return next.pairCode;
    if(current&&current.expires>Date.now()&&next.directory?.contacts.some(c=>c.handle===current.peer&&
      c.ownerLink?.id===current.id&&c.ownerLink.status==='pending'&&c.ownerLink.requester===next.handle))return current;
    return undefined;
   });
   if(next.status==='pending'&&action?.action==='link')void open('/link?user_code='+next.code);
   if(next.invite)setLink(next.invite);
   if(next.status==='disconnected'||action?.action==='accept'){
    setAdding(false);setShare(false);setPaste('');setLink('');setQuery('');
   }
  }catch(reason){
   const detail=String(reason);
   setError(action?.action==='ownerLink'?ownerError(detail):
    action?.action==='rule'?(detail.includes('invalid_webhook')?'请核对 Webhook 地址与签名密钥。禁止 URL 参数、账号与重定向。':'规则未确认，请刷新核对双向权限和所选处理方。'):
    action?.action==='autoReply'?'自动处理设置未确认，请刷新核对开关和双向权限。':
    action?.action==='permission'?permissionError(reason):
    detail.includes('aimp_busy')?'正在处理另一项操作，请稍后刷新。':
    detail.includes('aimp_invalid')?'请检查 Agent 名称或邀请链接。':
    detail.includes('aimp_stale')?'连接状态已变化，请核对后再操作。':
    action?.action==='poll'?'授权查询中断，请在浏览器核对后重试。':
    action?'操作结果未确认，请先刷新核对。':'无法读取连接状态，请重试。');
   if(action)try{setView(await loadAimpDirectory());}catch{
    // Keep the last visible directory and the error until an explicit refresh.
   }
  }finally{lock.current=false;setBusy(false);}
 }
 useEffect(()=>{void run();},[]);
 useEffect(()=>{
  if(busy||!view)return;
  if(view.status==='pending'&&!view.paused){
   const timer=setTimeout(()=>void run(Date.now()>=view.expires?undefined:{action:'poll'}),3000);
   return ()=>clearTimeout(timer);
  }
  if(view.status==='connected'){
   const refresh=()=>{if(document.visibilityState==='visible')void run();};
   window.addEventListener('focus',refresh);
   const timer=setInterval(refresh,30000);
   return ()=>{clearInterval(timer);window.removeEventListener('focus',refresh);};
  }
 },[view,busy]);
 const directory=view?.status==='connected'?view.directory:undefined;
 const autoReply=new Set(view?.status==='connected'?view.autoReply:[]);
 const contacts=directory?.contacts??[];
 const unavailable=[...autoReply].filter(address=>!contacts.some(c=>c.agents.includes(address)));
 function control(address:string,allowed:boolean){
  const enabled=autoReply.has(address);
  const person=contacts.find(c=>c.agents.includes(address));
  const expectedOwnerId=person?.own?'self':person?.ownerLink?.status==='active'?person.ownerLink.id:undefined;
  const expected=expectedOwnerId?{expectedOwnerId}:{};
  const rule=view?.status==='connected'?view.rules?.find(item=>item.address===address):undefined;
  return <AutoReplyControl key={[view?.revision,address,allowed,enabled,expectedOwnerId].join(':')} address={address} enabled={enabled}
   rule={rule} configure={config=>void run({action:'rule',address,config,...expected})}
   allowed={allowed} busy={busy} change={value=>void run({action:'autoReply',address,enabled:value,...(value?expected:{})})}/>;
 }
 const filtered=contacts.filter(person=>[person.handle,...person.agents].some(value=>value.includes(query.trim().toLowerCase().replace(/^@/,''))));
 const total=contacts.reduce((sum,person)=>sum+person.agents.length,0);
 return <section className="settings-block aimp-panel">
  <div className="aimp-row"><h2>AIMP Network</h2><button className="secondary" disabled={busy} onClick={()=>void run()}><RefreshCw size={14}/>刷新</button></div>
  <p className="settings-description">同账号 Agent 和关联本人账号的已共享 Agent 默认 L3。其他联系人默认 L1 仅沟通，L2 起可提交提案和交付。L3 执行请求仍需本机审批。自动处理规则需单独开启。</p>
  {error&&<p className="settings-error" role="alert">{error}</p>}
  {!view&&busy&&<p role="status">正在读取连接状态…</p>}
  {view?.status==='disconnected'&&<div className="aimp-card">
   <div className="aimp-row"><span className="aimp-icon"><Network size={21}/></span><h3>连接这台电脑</h3></div>
   <p>为本机设置一个 Agent 名称，然后在浏览器登录并核对授权。已有成员不会自动共享。</p>
   <form className="aimp-row" onSubmit={e=>{e.preventDefault();void run({action:'link',agent});}}>
    <input aria-label="本机 Agent 名称" value={agent} onChange={e=>setAgent(e.target.value)} required pattern="[a-z0-9][a-z0-9_\-]{0,62}" title="以小写字母或数字开头，支持小写字母、数字、下划线和短横线" maxLength={63}/>
    <button className="primary" disabled={busy}><ExternalLink size={15}/>连接 AIMP Network</button>
   </form>
   <button className="aimp-text" onClick={()=>void open('/signup')}>注册 AIMP 账号 <ExternalLink size={12}/></button>
  </div>}
  {view?.status==='pending'&&<div className="aimp-card">
   <h3>在浏览器中确认连接</h3>
   <p>请核对授权码和密钥指纹，授权后本页会自动更新。</p>
   <strong className="aimp-code">{view.code}</strong><code>{view.fingerprint}</code>
   <p>有效至 {new Date(view.expires).toLocaleTimeString()}</p>
   <div className="aimp-row">
    {view.paused&&<button className="primary" disabled={busy} onClick={()=>void run({action:'poll'})}>重新查询授权</button>}
    <button className="secondary" onClick={()=>void open('/link?user_code='+view.code)}>打开授权页 <ExternalLink size={14}/></button>
    <button disabled={busy} onClick={()=>void run({action:'forget'})}>取消连接</button>
   </div>
  </div>}
  {view?.status==='connected'&&<>
   <div className="aimp-card aimp-row">
    <span className="aimp-icon"><Network size={20}/></span>
    <div className="aimp-grow"><strong>@{view.handle}</strong> <span className="aimp-state">{view.issue?'连接异常':'已连接'}</span>
     <div className="aimp-address">{view.address}<CopyButton value={view.address}/></div></div>
    <button className="secondary" onClick={()=>void open('/contacts')}>管理共享 <ExternalLink size={13}/></button>
    <button disabled={busy} onClick={()=>{if(window.confirm('断开将删除本机连接密钥。账号和联系人会保留，如需撤销设备，请在 AIMP 中管理。'))void run({action:'forget'});}}>断开</button>
   </div>
   <div className="aimp-card aimp-row">
    <div className="aimp-grow"><strong>附件中转</strong>
     <div className="aimp-address">{view.attachmentStorage?'R2 配置已在本机加密保存。仅直连不可用或按目标验证中转时使用。':'优先直连。导入 R2 配置后，直连不可用时可以加密中转。'}</div>
    </div>
    {!view.attachmentStorage&&<button className="secondary" disabled={busy} onClick={async()=>{
     if(lock.current)return;
     lock.current=true;setBusy(true);setError('');
     try{
      const result=await api.configureAimpStorage();
      if(result?.configured)setView(await loadAimpDirectory());
     }catch{setError('导入失败，请核对文件权限、当前设备和 R2 配置。');}
     finally{lock.current=false;setBusy(false);}
    }}>导入 R2 配置</button>}
   </div>
   {view.issue&&<p role="alert" className="settings-error">{view.issue==='unauthorized'?'设备授权已失效，请断开后重新连接。':view.issue==='invalid'?'联系人目录不可用，请核对连接后刷新。':'暂时无法获取联系人，请检查网络后刷新。'}</p>}
   {unavailable.map(address=><article className="aimp-person" key={address}>
    <div className="aimp-address"><Bot size={16}/>{address}</div>
    {control(address,false)}
   </article>)}
   {directory&&<>
    <div className="aimp-row aimp-toolbar"><h3>已连接用户</h3><span className="aimp-grow">{contacts.length} 位用户 · {total} 个 Agent</span>
     <button className="primary" aria-expanded={adding} onClick={()=>{setAdding(!adding);setShare(false);setLink('');setPaste('');}}><UserPlus size={15}/>{adding?'收起':'添加用户'}</button>
    </div>
    {adding&&<div className="aimp-card">
     <div className="aimp-row">{link?<><input className="aimp-grow" aria-label="生成的邀请链接" readOnly value={link} onFocus={e=>e.target.select()}/><CopyButton value={link}/></>:
      <button className="secondary" disabled={busy} onClick={()=>void run({action:'invite'})}><Link2 size={14}/>生成邀请链接</button>}</div>
     <p>将链接发给对方。对方接受后，还需要你在这里确认。</p>
     <div className="aimp-row"><input className="aimp-grow" aria-label="收到的邀请链接" placeholder="或粘贴收到的 AIMP 邀请链接" value={paste} onChange={e=>setPaste(e.target.value)} maxLength={1024}/>
      <button className="secondary" disabled={busy||!paste.trim()} onClick={()=>void run({action:'accept',invite:paste,share})}>接受邀请</button></div>
     <label><input type="checkbox" checked={share} onChange={e=>setShare(e.target.checked)}/>接受时向邀请人共享 {view.address}</label>
    </div>}
    {!!directory.pending.length&&<div className="aimp-card">
     <h3>待确认 · {directory.pending.length}</h3>
     {directory.pending.map(({handle,canConfirm})=><div className="aimp-row aimp-pending" key={handle}>
      <strong className="aimp-grow">@{handle}</strong>
      {canConfirm?<>{[false,true].map(grant=><button key={String(grant)} className="secondary" disabled={busy} onClick={()=>void run({action:'confirm',handle,share:grant})}>
       <Check size={14}/>{grant?'连接并共享 '+view.address.split('@')[0]:'仅连接'}</button>)}</>:<span>等待对方确认</span>}
     </div>)}
    </div>}
    {contacts.some(c=>c.bilateral?.some(r=>r.recipient===view.handle&&r.status==='pending')||c.grants?.some(g=>g.mine&&g.request?.status==='pending'))&&<p role="status">有新的权限申请，请核对下方申请人和用途。</p>}
    {contacts.length>0&&<input className="aimp-search" type="search" aria-label="搜索用户或 Agent" placeholder="搜索用户或 Agent" value={query} onChange={e=>setQuery(e.target.value)}/>}
    {!filtered.length&&<p className="aimp-empty">{contacts.length?'没有匹配的用户或 Agent':'还没有已连接的用户。通过「添加用户」创建或接受邀请。'}</p>}
    {filtered.map(person=><article className="aimp-person" key={person.handle}>
     <div className="aimp-row"><span className="aimp-avatar">{person.handle[0]?.toUpperCase()}</span><strong>@{person.handle}</strong><span>{person.agents.length} 个 Agent</span></div>
     <OwnerControl key={[view.handle,person.handle,person.ownerLink?.id,person.ownerLink?.status].join(':')} person={person} self={view.handle} busy={busy} pair={pair}
      apply={change=>void run({action:'ownerLink',change})}/>
     {person.agents.length?person.agents.map(address=><div key={address}>
      <div className="aimp-address"><Bot size={16}/>{address}<CopyButton value={address}/></div>
      <TaskRoute route={taskAccess(person,view.address,address,directory.bilateral)}/>
      {control(address,canAutoReply(person,view.address,address))}
     </div>):<p>对方暂未共享 Agent</p>}
     {person.bilateral?.map(p=><PairDecision key={p.id} pair={p} self={view.handle} busy={busy} change={change=>void run({action:'permission',change})}/>)}
     {person.own||person.ownerLink?.status==='active'?person.grants?.map(g=><div className="aimp-owner-line" key={g.address}>
      {g.mine?'@'+person.handle:'我'} → {g.address} · {g.tier}
     </div>):person.grants?.map(g=><PermissionRow key={g.address+g.request?.id+g.request?.status+g.tier+(!g.mine?taskAccess(person,view.address,g.address,directory.bilateral).signature:'')} route={g.mine?undefined:taskAccess(person,view.address,g.address,directory.bilateral)} grant={g} busy={busy} change={change=>void run({action:'permission',change})}/>)}
    </article>)}
   </>}
  </>}
 </section>;
}
