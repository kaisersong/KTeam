import {useState} from 'react';
import type {Grant,PermissionChange,Tier} from '../../../src/protocol/aimp-network';

const meaning={L1:'仅沟通',L2:'提案与交付',L3:'执行请求 · 逐次审批'};
const state={pending:'待确认',accepted:'已同意',declined:'已拒绝',withdrawn:'已撤回',expired:'已过期',lowered:'已降级'};

export function PermissionRow({grant:g,change,busy,need}:{grant:Grant;change:(input:PermissionChange)=>void;busy:boolean;need?:Tier}){
 const [reason,setReason]=useState(''),[ask,setAsk]=useState<'L2'|'L3'>(),[confirm,setConfirm]=useState<PermissionChange>();
 const {peer,agent,request:r}=g;
 const pending=r?.status==='pending';
 const direction=(g.mine?'@'+peer:'我')+' → '+g.address;
 const wanted=need&&need>g.tier?need:ask;
 const actions:Record<PermissionChange['action'],string>={accept:'同意',decline:'拒绝',withdraw:'撤回',lower:'降为 L1',request:'提交申请'};
 function apply(input:PermissionChange){
  change(input);setConfirm(undefined);setReason('');setAsk(undefined);
 }
 return <div className="aimp-consent">
  <div className="aimp-row"><strong>{direction}</strong><span>{g.tier} · {meaning[g.tier]}</span>
   {r&&!pending&&<span>上次{r.tier}申请 · {state[r.status]}</span>}
   {!g.mine&&!pending&&!wanted&&(['L2','L3'] as const).filter(t=>t>g.tier).map(t=>
    <button key={t} className="text-button" disabled={busy} onClick={()=>setAsk(t)}>申请 {t}</button>)}
   {g.mine&&g.tier!=='L1'&&<button className="text-button" disabled={busy} onClick={()=>setConfirm({action:'lower',peer,agent,tier:'L1'})}>降为 L1</button>}
  </div>
  {pending&&<div className="aimp-row">
   <span>{g.mine?'待我确认':'等待对方确认'} · {r.tier} {meaning[r.tier]} · {new Date(r.expires).toLocaleString()} 到期</span>
   <bdi>用途 · {r.reason}</bdi>
   {g.mine?<><button disabled={busy} onClick={()=>setConfirm({action:'accept',id:r.id})}>同意 {r.tier}</button>
    <button disabled={busy} onClick={()=>setConfirm({action:'decline',id:r.id})}>拒绝</button></>:
    <button disabled={busy} onClick={()=>setConfirm({action:'withdraw',id:r.id})}>撤回申请</button>}
  </div>}
  {!g.mine&&!pending&&wanted&&wanted!=='L1'&&wanted>g.tier&&<>
   <div>需要 {wanted} · {meaning[wanted]}。仅发送用途，不附带草稿。对方同意后请再次确认发送。</div>
   <div className="aimp-row"><input className="aimp-grow" aria-label="申请用途" placeholder="说明用途，申请 24 小时有效" maxLength={120} value={reason} onChange={e=>setReason(e.target.value)}/>
    <button disabled={busy||!reason.trim()} onClick={()=>apply({action:'request',peer,agent,tier:wanted,reason:reason.trim()})}>提交 {wanted} 申请</button>
    {!need&&<button disabled={busy} onClick={()=>setAsk(undefined)}>取消</button>}
   </div>
  </>}
  {confirm&&<div className="aimp-row" role="group" aria-label="核对权限变更">
   <span>仅改变上方方向的权限，适用于申请账号所有设备。授权持续至降级或撤销，执行仍需单独审批。</span>
   <button className="primary" disabled={busy} onClick={()=>apply(confirm)}>确认{actions[confirm.action]}</button>
   <button disabled={busy} onClick={()=>setConfirm(undefined)}>返回</button>
  </div>}
 </div>;
}
