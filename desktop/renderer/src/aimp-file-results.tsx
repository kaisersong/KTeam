import {useState} from 'react';
import type {CollaborationJob} from '../../../src/protocol/aimp-network';
import {api} from './api';
import {attachmentDirections} from './aimp-collab-model';

export const fileStages={negotiating:'正在核对三台设备',preparing:'正在准备附件',exchanging:'收发并校验文件',
 analyzing:'正在分析实收内容',confirming:'核验回执和分析',summarizing:'小K正在汇总',completed:'附件协作完成',failed:'附件协作未完成',cancelled:'已取消'};
const routes={lan:'局域网',tailscale:'Tailscale',r2:'加密 R2'};
const names={k:'小K',a:'A',b:'B'};

export function AttachmentResults({job}:{job:CollaborationJob}){
 const [save,setSave]=useState('');
 const files=job.attachments!;
 const received=files.rows.filter(r=>r.status==='received').length;
 const expectedAnalyses=files.expectedAnalyses;
 const pending=files.phase==='failed'||files.phase==='cancelled'?'未开始传输':'自动选路';
 return <section className="ac-files">
  <div className="ac-hint">{job.members.map((member,index)=><div key={member.address}>{index?'B':'A'} · <bdi>{member.address}</bdi></div>)}</div>
  <div className="ac-row ac-file-counts" aria-live="polite">
   <strong>{files.expected?'回执 '+received+' / '+files.expected:pending}</strong><strong>分析 {files.analyses.length} / {expectedAnalyses}</strong>
   {files.routes.includes('r2')&&<strong>云端核验 {files.cloudChecks} / {files.counts.r2}</strong>}
  </div>
  {!!files.uncovered?.length&&<p className="ac-hint ac-partial" role="status">
   未覆盖 {files.uncovered.map(e=>routes[e.route]+' '+names[e.from]+' → '+names[e.to]).join('、')}。回执仅统计已协商的传输。
  </p>}
  {files.routes.map(r=>{
   const list=files.rows.filter(row=>row.route===r);
   const n=files.counts[r];
   const coverage=attachmentDirections(list,n??0);
   return <details key={r}>
    <summary>{routes[r]} · {list.filter(x=>x.status==='received').length} / {n}{coverage?' · '+coverage:''}</summary>
    {!list.length&&<div className="ac-hint">尚未收到文件记录</div>}
    {list.map(row=><div className="ac-file" key={row.id}>
     <div className="ac-row">
      <strong>{names[row.from]} → {names[row.to]} · {row.name}</strong>
      <span>{row.size} B {row.path?' · '+row.path:''} · {{sent:'等待回执',stored:'已保存',received:'已签收'}[row.status]}</span>
      {(row.from==='k'||row.to==='k')&&<button className="ac-link" type="button" onClick={async()=>{
       setSave('');
       try{const saved=await api.saveAimpAttachment({job:job.id,id:row.id});if(saved.saved)setSave('已保存 '+row.name);}
       catch{setSave('保存未完成，请选择未使用的文件名并检查文件是否可用。');}
      }}>另存为</button>}
     </div>
     <div className="ac-hint">传输编号 {row.id}{row.saved?' · '+new Date(row.saved).toLocaleString('zh-CN'):''}</div>
     <code>SHA-256 {row.sha256}</code>
    </div>)}
   </details>;
  })}
  {save&&<p role="status">{save}</p>}
  {files.analyses.length>0&&<details>
   <summary>查看各方分析原文</summary>
   {files.analyses.map(a=><article key={a.from+a.by} className="ac-file">
    <strong>{names[a.by]} 分析 {names[a.from]} 的资料 · {a.ids.length} 份</strong>
    <div className="ac-text" dir="auto">{a.analysis}</div>
   </article>)}
  </details>}
  {files.verified&&<details><summary>三方回执与分析已核对</summary><code>SHA-256 {files.verified}</code></details>}
 </section>;
}
