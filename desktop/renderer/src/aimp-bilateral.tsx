import {ArrowDownLeft,ArrowUpRight,Check,TriangleAlert} from 'lucide-react';
import {useState} from 'react';
import type {BilateralRequest,PermissionChange,Tier} from '../../../src/protocol/aimp-network';
import {outcome,type TaskAccess} from '../../../src/protocol/aimp-task-access';

export function TaskRoute({route,compact=false,files=false}:{route:TaskAccess;compact?:boolean;files?:boolean}){
 const {outbound,inbound}=route;
 return <div className={'aimp-route'+(compact?' compact':'')} aria-label={files?'文件收发权限':'任务往返预检'} data-ready={route.allowed}>
  <span title={'我 → '+route.peer}><ArrowUpRight size={14} aria-hidden/>{files?'发文件':'发任务'} <b>{outbound?.tier??'未共享'}</b></span>
  <span title={'对方 → '+route.own}><ArrowDownLeft size={14} aria-hidden/>{files?'收文件':'收结果'} <b>{inbound?.tier??'未共享'}</b></span>
  <span className="aimp-route-result" title={files?'仅核对权限，直传还需对方临时开启接收。':'仅核对当前权限。对方是否在线、是否自动接单需要另外确认。'}>
   {route.allowed?<Check size={14} aria-hidden/>:<TriangleAlert size={14} aria-hidden/>}{files?(route.allowed?'收发权限满足':'需双方授权') :outcome[route.code]}
  </span>
 </div>;
}

const effective=(current:Tier,tier:Tier)=>current>tier?current:tier;
const pairedLabels={accept_both:'同意双向授权',decline_both:'拒绝申请',withdraw_both:'撤回申请'};

export function PairScope({from,to,outbound,inbound,tier}:Pick<BilateralRequest,'from'|'to'|'outbound'|'inbound'|'tier'>){
 const owner=(address:string)=>address.split('@')[1]?.split('.')[0];
 return <div className="aimp-pair-scope">
  {([ [from,to,outbound],[to,from,inbound] ] as const).map(([source,address,level])=>
   <div key={address}><bdi>@{owner(source)} → {address}</bdi>
    <b>{level>=tier?level+' 保持':level+' → '+effective(level,tier)}</b></div>)}
  <small>每个方向适用于发起账号下的所有设备。双方确认后生效，任一方可降低自己授出的权限。
   {tier==='L3'?'执行请求仍需逐次审批。':''}自动处理需另行开启。</small>
 </div>;
}

export function PairDecision({pair:p,self,busy,change}:{pair:BilateralRequest;self:string;busy:boolean;change:(c:PermissionChange)=>void}){
 const [confirm,setConfirm]=useState<keyof typeof pairedLabels>();
 if(p.status!=='pending')return null;
 const mine=p.requester===self;
 return <div className="aimp-consent aimp-pair" role="group" aria-label="双向协作申请">
  <strong>双向协作 · 至少 {p.tier} · {mine?'等待对方确认':'待我确认'}</strong>
  <PairScope {...p}/>
  <div>申请用途 · <bdi>{p.reason}</bdi></div>
  <div className="aimp-grant-help">{new Date(p.expires).toLocaleString()} 到期</div>
  {confirm?<div className="aimp-row">
   <button className="primary" type="button" disabled={busy} onClick={()=>{
    change({action:confirm,id:p.id});setConfirm(undefined);
   }}>确认{pairedLabels[confirm]}</button>
   <button type="button" disabled={busy} onClick={()=>setConfirm(undefined)}>返回</button>
  </div>:<div className="aimp-row">
   {mine?<button type="button" disabled={busy} onClick={()=>setConfirm('withdraw_both')}>撤回双向申请</button>:<>
    <button className="primary" type="button" disabled={busy} onClick={()=>setConfirm('accept_both')}>同意双向授权</button>
    <button type="button" disabled={busy} onClick={()=>setConfirm('decline_both')}>拒绝</button>
   </>}
  </div>}
 </div>;
}
