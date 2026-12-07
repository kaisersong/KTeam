import {useEffect,useId,useRef,useState} from 'react';
import {ArrowRight,RefreshCw} from 'lucide-react';
import {fileOperationLabel} from '../../../src/protocol/tool-approval-summary';
import {api,explain,type Bot} from './api';
import {SettingsLoading,SettingsSection,SettingsTabs} from './settings-shared';

type AuthorizationTab='policy'|'details';
const tabs:{id:AuthorizationTab;label:string}[]=[
 {id:'policy',label:'审批设置'},
 {id:'details',label:'授权明细'},
];

export function AuthorizationSettings({bots,onComputerSettings}:{bots:Bot[];onComputerSettings:()=>void}){
 const [tab,setTab]=useState<AuthorizationTab>('policy');
 const group=useId();
 return <>
  <section className="settings-block settings-tabs-heading">
   <h2>授权管理</h2>
   <SettingsTabs label="授权分类" value={tab} onChange={setTab} tabs={tabs} panelGroup={group}/>
  </section>
  <div key={tab} role="tabpanel" id={group+'-panel'} aria-labelledby={group+'-tab-'+tab} tabIndex={0}>
   {tab==='policy'?<ApprovalPolicy onComputerSettings={onComputerSettings}/>:<PermissionDetails bots={bots}/>}
  </div>
 </>;
}

function ApprovalPolicy({onComputerSettings}:{onComputerSettings:()=>void}){
 return <section className="settings-block approval-policy" aria-label="审批规则">
  <div className="approval-policy-card">
   <div><h3>审批方式</h3><p>内置 Agent 会按操作风险和已保存的授权决定是否需要你确认。</p></div>
   <span className="settings-badge ready">自动审核</span>
  </div>
  <div className="approval-policy-rule">
   <h3>需要确认</h3>
   <p>删除文件、发出消息或操作尚未授权的应用等情况，可能会在会话里请求你确认。</p>
  </div>
  <div className="approval-policy-rule">
   <h3>可自动继续</h3>
   <p>符合安全规则的只读查询、成员工作目录里的常规操作，以及已获授权的操作。</p>
  </div>
  <div className="approval-policy-card">
   <div><h3>电脑操作权限</h3><p>查看电脑操作开关和系统权限的检测状态。</p></div>
   <button type="button" className="secondary" onClick={onComputerSettings}>打开电脑操作<ArrowRight size={15}/></button>
  </div>
 </section>;
}

function PermissionDetails({bots}:{bots:Bot[]}){
 const [grants,setGrants]=useState<any[]>();
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[generation,setGeneration]=useState(0);
 const revoking=useRef(false),mounted=useRef(false);
 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;};
 },[]);
 useEffect(()=>{
  let current=true;
  void api.toolPermissions().then(result=>{if(current)setGrants(result.permissions);})
   .catch(error=>{if(current)setError(explain(error));});
  return()=>{current=false;};
 },[generation]);

 function reload(){
  setGrants(undefined);
  setError('');
  setGeneration(value=>value+1);
 }

 async function revoke(id:string){
  if(revoking.current)return;
  revoking.current=true;
  setBusy(true);
  setError('');
  try{
   const result=await api.revokeToolPermission({id});
   if(mounted.current)setGrants(result.permissions);
  }catch(error){if(mounted.current)setError(explain(error));}
  finally{
   revoking.current=false;
   if(mounted.current)setBusy(false);
  }
 }

 return <SettingsSection title="已保存的授权" description="查看和撤销成员的长期授权。">
  {error&&<div className="settings-error" role="alert">
   <p>{error}</p>
   <button type="button" className="secondary" disabled={busy} onClick={reload}><RefreshCw size={14}/>重新读取</button>
  </div>}
  {!grants&&!error&&<SettingsLoading/>}
  {grants?.length===0&&<p className="settings-description">暂无已保存的授权。</p>}
  {!!grants?.length&&<div className="settings-list authorization-grants">{grants.map(grant=>{
   const name=bots.find(bot=>bot.id===grant.botId)?.name??'已移除的成员';
   const label=grant.kind==='directory'?(grant.operations==='routine'?'目录常规操作':'目录读写')
    :grant.kind==='command'?'指定命令'
    :grant.kind==='application'?'电脑操作'
    :grant.kind==='file'?fileOperationLabel(grant.operation):grant.toolName;
   const target=grant.kind==='application'?(grant.appName??grant.bundleId):grant.kind==='file'?grant.path:grant.directory??grant.cwd;
   return <div className="settings-row" key={grant.id}>
    <div><strong>{name} · {label}</strong><p className="settings-description">{target}</p>
     {grant.kind==='command'&&grant.display&&<details><summary>查看命令</summary><pre>{grant.display}</pre></details>}
    </div>
    <button type="button" className="secondary" disabled={busy} onClick={()=>void revoke(grant.id)}>撤销授权</button>
   </div>;
  })}</div>}
 </SettingsSection>;
}
