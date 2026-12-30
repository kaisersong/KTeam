import {useState} from 'react';
import {ChevronDown,ChevronUp,MessagesSquare,Mic,Network} from 'lucide-react';
import {cached,coverage,number,purposeNames,ratio,tokens,type View} from './format';

function pairs(rows:[string,number][]){
 return <dl>{rows.map(([label,count])=><div key={label}><dt>{label}</dt><dd>{number(count)}</dd></div>)}</dl>;
}
export function Collaboration({view}:{view:View}){
 const a=view.activities;
 const [open,show]=useState(false);
 return <section className="wi-panel wi-modes">
  <div className="wi-heading"><h2>协作方式</h2><small>各项独立计数，同一件事可以用到多种方式</small></div>
  <div className="wi-channels">
   <div><h3><MessagesSquare/>日常协作</h3>
    {pairs([['单聊',a.direct],['群聊',a.group],['成员委派',a.delegated],['随处问',a.point]])}
   </div>
   <div><h3><Mic/>语音协作<strong>起草与控制 {number(a.draft+a.control)} 轮</strong></h3>
    {pairs([['语音起草',a.draft],['语音控制',a.control],['输入框听写',a.dictation],...(a.phone>0?[['接通电话',a.phone] as [string,number]]:[]),['看屏问答',a.screen]])}
   </div>
   <div><h3><Network/>AIMP Network</h3>
    {pairs([['新收',a.received],['外发尝试',a.sent],['已受理',a.accepted],['已拒绝',a.rejected],['未确认',a.uncertain]])}
    <button className="wi-link" aria-expanded={open} onClick={()=>show(!open)}>
     往来 Agent 与联合交付{open?<ChevronUp/>:<ChevronDown/>}
    </button>
   </div>
  </div>
  {open&&<div className="wi-aimp">
   <h3>联合交付</h3>
   {pairs([['成功',a.jointSuccess],['部分完成',a.jointPartial],['失败',a.jointFailed],['待核实',a.jointUnverified],['取消',a.jointCancelled]])}
   {view.peers.length>0&&<table><thead><tr><th scope="col">往来 Agent</th><th>新收</th><th>外发</th><th>已受理</th><th>拒绝</th><th>未确认</th></tr></thead>
    <tbody>{view.peers.map(row=><tr key={row.name}><th scope="row">{row.name}</th>
     {[row.received,row.sent,row.accepted,row.rejected,row.uncertain].map((n,i)=><td key={i}>{number(n)}</td>)}</tr>)}</tbody></table>}
   <p className="wi-note">仅在近期已核验授权时显示往来名称。授权过期或变化后先隐藏，可刷新查看。外发受理只表示网络已接收，联合交付单独统计。</p>
  </div>}
 </section>;
}

export function Purposes({view}:{view:View}){
 const u=view.usage;
 return <section className="wi-panel wi-purpose">
  <div className="wi-heading"><h2>请求用在了哪里</h2><small>每次请求只归入一种用途</small></div>
  <div className="wi-cache">
   <div>缓存命中 Token<strong>{number(cached(u))}</strong><small>可核验输入 {number(u.reads?u.eligible:null)}</small></div>
   <div>可核验输入命中率<strong>{ratio(u)}</strong><small>缓存回报 {coverage(u.reads,u.requests)}</small></div>
   <div>有命中的请求<strong>{number(u.reads?u.hits:null)}</strong><small>有读数的请求 {number(u.reads)}</small></div>
   <div>缓存写入 Token<strong>{number(u.writes?u.written:null)}</strong><small>写入回报 {coverage(u.writes,u.requests)}</small></div>
  </div>
  <table className="wi-purpose-table">
   <thead><tr><th>用途</th><th className="wi-wide">请求</th><th className="wi-wide">重试</th><th className="wi-wide">用量回报</th>
    <th>输入<span className="wi-narrow"> / 输出</span></th><th className="wi-wide">输出</th>
    <th>缓存命中<span className="wi-wide"> Token</span></th><th className="wi-wide">命中率</th><th className="wi-wide">缓存回报</th></tr></thead>
   <tbody>{view.purposes.map(row=><tr key={row.purpose} data-idle={!row.requests}>
    <th scope="row">{purposeNames[row.purpose]}<small className="wi-narrow">{number(row.requests)} 次 · 重试 {number(row.retries)}</small></th>
    <td className="wi-wide">{number(row.requests)}</td>
    <td className="wi-wide">{number(row.retries)}</td>
    <td className="wi-wide">{coverage(row.reported,row.requests)}</td>
    <td>{number(row.reported?row.input:null)}
     <small className="wi-narrow">输出 {number(row.reported?row.output:null)}</small>
     <small className="wi-narrow">回报 {coverage(row.reported,row.requests)}</small></td>
    <td className="wi-wide">{number(row.reported?row.output:null)}</td>
    <td>{number(cached(row))}<small className="wi-narrow">{ratio(row)}</small><small className="wi-narrow">回报 {coverage(row.reads,row.requests)}</small></td>
    <td className="wi-wide">{ratio(row)}</td><td className="wi-wide">{coverage(row.reads,row.requests)}</td>
   </tr>)}</tbody>
  </table>
  <p className="wi-note">命中率按有缓存读数的输入量计算。回报显示有读数的请求数与总请求数。缺少报告的数值显示为「—」。</p>
 </section>;
}

function Dimension({view,agent}:{view:View;agent:boolean}){
 const values=agent?view.agents:view.models;
 const count=values.filter(row=>row.kind==='named').length;
 const title=agent?'Agent':'模型';
 return <div className="wi-dimension">
  <h3>{title}<small>可识别 {count} 个</small></h3>
  {values.length===0?<p className="wi-empty">所选时间内还没有{title}记录</p>:<table>
   <thead><tr><th>{agent?'名称 / 轮次':'名称 / 路由'}</th><th>请求<small>重试</small></th>
    <th>Token<small>用量回报</small></th><th>缓存命中<small>命中率 · 回报</small></th></tr></thead>
   <tbody>{values.map(row=><tr key={row.name}>
    <th scope="row">{row.name}
     {'turns' in row?<small>{number(Number(row.turns))} 轮</small>:row.route&&<small>{row.route==='local'?'本机':'远端'}请求</small>}</th>
    <td>{number(row.requests||null)}<small>{row.requests?number(row.retries):'—'}</small></td>
    <td>{number(tokens(row))}<small>{coverage(row.reported,row.requests)}</small></td>
    <td>{number(cached(row))}<small>{ratio(row)} · {coverage(row.reads,row.requests)}</small></td>
   </tr>)}</tbody>
  </table>}
 </div>;
}
export function Participants({view}:{view:View}){
 return <section className="wi-panel" id="wi-participants" tabIndex={-1}>
  <div className="wi-heading"><h2>用过的 Agent 和模型</h2></div>
  <div className="wi-dimensions"><Dimension view={view} agent/><Dimension view={view} agent={false}/></div>
  <p className="wi-note">分别按执行者和请求目标汇总，两个表的请求数不能相加。外接 Agent 仅统计可核验的执行轮次。模型显示实际请求的路由，网关背后的模型可能不同。</p>
 </section>;
}
