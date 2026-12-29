import React,{useEffect,useRef,useState} from 'react';
import {Check} from 'lucide-react';
import {budgetLabels,budgetScopes,unlimitedCallBudgets,type BudgetScope,type CallBudgets,type CallBudgetView} from '../../../src/protocol/call-budgets';
import {api,explain} from './api';
import {SettingsLoading,SettingsSection} from './settings-shared';
import './call-budget-settings.css';

const columns=['perTask','daily'] as const;
const labels={perTask:'单次上限',daily:'每日上限'};
const descriptions={background:'定时执行、主动提醒与跟进',group:'群内讨论、任务分工与汇总',delegation:'成员之间的交接与协助'};
type Column=typeof columns[number];
type Draft=Record<BudgetScope,Record<Column,string>>;
function draftFor(limits:CallBudgets):Draft{
 const row=(scope:BudgetScope)=>({perTask:String(limits[scope].perTask??''),daily:String(limits[scope].daily??'')});
 return {background:row('background'),group:row('group'),delegation:row('delegation')};
}
function parseDraft(draft:Draft){
 const limits=unlimitedCallBudgets();
 for(const scope of budgetScopes)for(const column of columns){
  const raw=draft[scope][column].trim();
  if(!raw)continue;
  const value=Number(raw);
  if(!/^\d+$/.test(raw)||!Number.isSafeInteger(value)||value<1)return {invalid:{scope,column}};
  limits[scope][column]=value;
 }
 return {limits};
}

export function CallBudgetSettings(){
 const [view,setView]=useState<CallBudgetView>(),[draft,setDraft]=useState<Draft>();
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[saved,setSaved]=useState(false);
 const [generation,reload]=useState(0);
 const saving=useRef(false);
 useEffect(()=>{
  let active=true;
  setBusy(true);
  void api.callBudgets().then(({budgets})=>{
   if(active){setView(budgets);setError('');setDraft(undefined);setSaved(false);}
  }).catch(e=>{if(active)setError(explain(e));}).finally(()=>{if(active)setBusy(false);});
  return ()=>{active=false;};
 },[generation]);
 // Keep today's counts current across midnight and when returning from a
 // conversation. Never pair an in-progress edit with a newer write revision.
 const ready=!!view&&!busy;
 const editing=!!draft;
 useEffect(()=>{
  if(!ready)return;
  let active=true,reading=false;
  async function refresh(){
   if(reading||document.hidden||saving.current)return;
   reading=true;
   try{
    const {budgets}=await api.callBudgets();
    if(!active||saving.current)return;
    setView(prior=>{
     if(!prior||budgets.revision<prior.revision)return prior;
     if(editing)return {...prior,day:budgets.day,used:budgets.used};
     return budgets;
    });
   }catch{/* A transient refresh error must not discard a valid form. */}
   finally{reading=false;}
  }
  const timer=setInterval(refresh,60_000);
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  return ()=>{
   active=false;clearInterval(timer);
   window.removeEventListener('focus',refresh);
   document.removeEventListener('visibilitychange',refresh);
  };
 },[ready,editing]);
 const retry=<button type="button" className="secondary" disabled={busy} onClick={()=>reload(n=>n+1)}>重新读取</button>;
 if(!view)return error?<div className="settings-error" role="alert"><p>{error}</p>{retry}</div>:<SettingsLoading/>;
 const fields=draft??draftFor(view.limits);
 const {invalid,limits}=parseDraft(fields);
 const dirty=!!invalid||budgetScopes.some(scope=>columns.some(key=>limits?.[scope][key]!==view.limits[scope][key]));
 const empty=budgetScopes.every(scope=>columns.every(key=>!fields[scope][key].trim()));
 function edit(value:Draft){setDraft(value);setSaved(false);}
 async function save(event:React.FormEvent){
  event.preventDefault();
  if(!view||busy||saving.current||!dirty||!limits)return;
  saving.current=true;setBusy(true);setError('');
  try{
   const result=await api.saveCallBudgets({expectedRevision:view.revision,limits});
   setView(result.budgets);setDraft(undefined);setSaved(true);
  }catch(e){setError(explain(e));}
  finally{saving.current=false;setBusy(false);}
 }
 return <SettingsSection title="调用预算" description="按模型请求次数设置上限。填写正整数，留空表示不限。">
  <form className="call-budgets" onSubmit={save} aria-label="调用预算">
   <div className="budget-grid budget-head" aria-hidden="true">
    <span>任务类型</span><span>单次上限</span><span>每日上限</span><span>今日已用</span>
   </div>
   {budgetScopes.map(scope=>{
    const row=fields[scope],used=view.used[scope],cap=view.limits[scope].daily;
    return <div className="budget-grid budget-row" key={scope} role="group" aria-label={budgetLabels[scope]}>
     <div className="budget-kind"><strong>{budgetLabels[scope]}</strong><small>{descriptions[scope]}</small></div>
     {columns.map(column=>{
      const failed=invalid?.scope===scope&&invalid.column===column;
      return <label key={column}><span>{labels[column]}</span>
       <input inputMode="numeric" autoComplete="off" disabled={busy} placeholder="不限" aria-label={budgetLabels[scope]+labels[column]}
        aria-invalid={failed} aria-describedby={failed?'call-budget-invalid':undefined}
        value={row[column]} onChange={e=>edit({...fields,[scope]:{...row,[column]:e.target.value}})}/>
      </label>;
     })}
     <div className="budget-used" data-full={cap!==null&&used>=cap} title={view.day}>
      <span>今日已用 </span>{used.toLocaleString('zh-CN')} 次{cap!==null&&used>=cap&&<small>已达上限</small>}
     </div>
    </div>;
   })}
   <div className="budget-notes">
    <p>同一项工作续接时继续累计。每日统计所有会话中的同类调用，按本机时间在零点重置。</p>
    <p>群协作或后台任务发起的委派同时计入两项预算。你直接和小K对话不受限制。</p>
   </div>
   {invalid&&<p id="call-budget-invalid" role="alert">{budgetLabels[invalid.scope]}的{labels[invalid.column]}请填写正整数，或留空。</p>}
   {error&&<div className="settings-error" role="alert"><p>{error}</p>{retry}</div>}
   <div className="budget-actions">
    <button type="button" className="secondary" disabled={busy||empty} onClick={()=>edit(draftFor(unlimitedCallBudgets()))}>全部设为不限</button>
    <span role="status">{saved?<><Check size={14}/>已保存</>:dirty&&!invalid?'下一次调用起生效':''}</span>
    <button type="submit" className="primary" disabled={busy||!!invalid||!dirty}>保存更改</button>
   </div>
  </form>
 </SettingsSection>;
}
