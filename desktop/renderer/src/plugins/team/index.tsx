import {useEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,BadgeCheck,Copy,FileUp,Puzzle,RotateCcw} from 'lucide-react';
import type {BotPluginSurface} from '../../../../../src/protocol/bot-plugins';
import type {TeamRow} from '../../../../../src/protocol/team-plugins';
import {api,explain} from '../../api';
import {Modal} from '../../components';
import {formData,metricText,pageSummary,projectedRows,type EditValues,type Selection} from './model';
import {Chart,Filters,Inputs,Table} from './widgets';
import {QueryForm} from './query';
import {ComputeForm,LocalMark} from './compute';
import './page.css';

type Page=Extract<BotPluginSurface,{operation:'team_page'}>;
export function TeamPageDialog({surface,close,draft}:{surface:Page;close:()=>void;draft:(text:string)=>void}){
 const {botId,roomId,revision,scope,page,handle}=surface;
 const official=page.official==='verified';
 const {key,view}=page,target={botId,roomId,revision,scope,key,handle};
 const columns=view.columns??[],table=view.sections.find(item=>item.kind==='table');
 const initial:Selection={text:'',sort:table?.sortBy?{key:table.sortBy,descending:!!table.descending}:undefined};
 const [selection,setSelection]=useState(initial),[selected,select]=useState<TeamRow>();
 const [rows,setRows]=useState(view.rows??[]),[origin,setOrigin]=useState(view.rows?'插件内置数据':'');
 const [values,edit]=useState<EditValues>({}),[checked,check]=useState(new Set<string>());
 const [busy,setBusy]=useState(false),[status,notice]=useState(''),[error,setError]=useState('');
 const [review,setReview]=useState(false);
 const [computed,setComputed]=useState<{params:TeamRow;message?:string}>();
 const [stale,setStale]=useState(false);
 const mounted=useRef(true);
 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;void api.closeTeamPage({botId,roomId,revision,scope,key,handle}).catch(()=>{});};
 },[botId,roomId,revision,scope,key,handle]);
 const visible=useMemo(()=>projectedRows(rows,selection),[rows,selection]);
 const filter=(next:Selection)=>{setSelection(next);select(undefined);};
 const replace=(data:TeamRow[],label:string)=>{
  setRows(data);setOrigin(label);filter(initial);check(new Set());edit({});setError('');notice('');
 };
 const valid=view.sections.every(item=>item.kind!=='form'||!!formData(item.fields,values));
 const summary=review&&!stale?pageSummary(view,visible,selection,values,checked,selected,computed):'';
 const changeStep=(next:boolean)=>{notice('');setError('');setReview(next);};
 const perform=async(action:'file'|'copy'|'draft')=>{
  if(busy)return;
  setBusy(true);setError('');notice('');
  try{
   if(action==='file'){
    const result=await api.importTeamData(target);
    if(result&&mounted.current)replace(result.rows,'本次导入');
    return;
   }
   await api.verifyTeamPage(target);
   if(!mounted.current)return;
   if(action==='draft'){draft(summary);return;}
   await navigator.clipboard.writeText(summary);
   notice('已复制');
  }catch(reason){setError(action==='copy'&&reason instanceof DOMException?'请选中上方文字手动复制。':explain(reason));}
  finally{setBusy(false);}
 };
 const available=view.compute?!!computed&&!stale:!columns.length||!!origin;
 const filtered=!!selection.group||!!selection.text.trim();
 const full=view.compute&&table&&view.sections.length>=4;
 return <Modal title={review?'预览汇总':view.title} className={'tp-page tp-'+page.presentation+(full?' tp-sheet':'')} onClose={()=>review?changeStep(false):close()}>
  <div className="tp-origin">
   {official?<BadgeCheck size={14} aria-hidden="true"/>:<Puzzle size={14} aria-hidden="true"/>}
   <span title={page.id}>{official?'官方插件':'团队插件'} · {page.name} {page.version}</span>
   {view.compute&&<LocalMark/>}
   {!!origin&&<span>{origin} · {rows.length} 条</span>}
   {computed&&!stale&&!!columns.length&&<span>{filtered?visible.length+' / ':''}{rows.length} 条</span>}
   {!review&&view.allowImport&&<button type="button" className="text-button" disabled={busy} onClick={()=>void perform('file')}>
    <FileUp size={14}/>导入数据</button>}
  </div>
  {review&&<div className="tp-scroll tp-output">
   <p>只包含当前筛选的统计、勾选情况、手填内容和展开的记录。请核对后再使用。</p>
   <pre>{summary}</pre>
   <p>填入时会追加到当前草稿，发送前可以继续修改。</p>
   {summary.length>12000&&<p>汇总较长，请复制需要的部分。</p>}
  </div>}
  <div className="tp-scroll" hidden={review}>
   {view.compute&&<ComputeForm target={target} spec={view.compute}
    clear={()=>{if(computed)setStale(true);setError('');notice('');}}
    result={({rows,message},params)=>{
     setRows(rows);setComputed({message,params});setStale(false);filter(initial);
     if(JSON.stringify(computed?.params)!==JSON.stringify(params))check(new Set());
    }}/>}
   {stale?<p className="tp-result" role="status">下方是上次结果，重新计算后可继续操作。</p>:
    computed?.message&&!filtered&&<p className="tp-result" role="status">{computed.message}</p>}
   {page.query&&<QueryForm query={page.query} target={target} result={replace} clear={()=>replace([],'')}/>}
   {view.allowImport&&<details className="tp-import">
    <summary>如何更新数据</summary>
    <p>选择一个 JSON 数组，每行包含下方所有列。最多 1000 行、512 KB。仅在当前页面使用，重新导入会清空本页填写内容。</p>
    <pre>{JSON.stringify([Object.fromEntries(columns.map(c=>[c.id,c.kind==='number'?1:c.label]))],null,2)}</pre>
   </details>}
   {(available||stale)&&<div className="tp-content" inert={stale}>
    {!!columns.length&&<Filters rows={rows} columns={columns} selection={selection} change={filter} filterBy={table?.filterBy}/>}
    <div className="tp-grid">
     {view.sections.map((item,i)=>{
      switch(item.kind){
       case 'note':return <p key={i} className="tp-note">{item.text}</p>;
       case 'metric':case 'calculation':return <div key={i} className="tp-metric">
        <span>{item.label}</span><strong>{metricText(item,visible,values)}</strong>
       </div>;
       case 'chart':return <Chart key={i} item={item}
        rows={selection.group?.key===item.groupBy?projectedRows(rows,{text:selection.text}):visible} selection={selection} change={filter}/>;
       case 'table':return <Table key={i+JSON.stringify(selection)} item={item} rows={visible} columns={columns} selection={selection}
        change={filter} select={select} selected={selected}/>;
       case 'form':return <section key={i} className="tp-section">
        <h3>{item.label}</h3><Inputs fields={item.fields} values={values} change={edit}/>
       </section>;
       case 'checklist':return <section key={i} className="tp-section tp-checks">
        <h3>{item.label}<small>{item.items.filter((_,j)=>checked.has(i+'-'+j)).length} / {item.items.length}</small></h3>
        {item.items.map((label,j)=>{
         const id=i+'-'+j;
         return <label key={id}><input type="checkbox" checked={checked.has(id)} onChange={e=>{
          const next=new Set(checked);
          if(e.target.checked)next.add(id);else next.delete(id);
          check(next);
         }}/><span>{label}</span></label>;
        })}
       </section>;
      }
     })}
    </div>
   </div>}
  </div>
  {error&&<p className="pc-error" role="alert">{error}</p>}
  <footer>
   {review?<><button type="button" className="text-button" onClick={()=>changeStep(false)} disabled={busy}><ArrowLeft size={14}/>返回</button>
    <button type="button" className="secondary" onClick={()=>void perform('copy')} disabled={busy}><Copy size={14}/>{status||'复制汇总'}</button>
    <button type="button" className="primary" disabled={busy||summary.length>12000} onClick={()=>void perform('draft')}>填入聊天框</button></>:
   <>
    {(selection.group||selection.text)&&<button type="button" className="text-button" onClick={()=>filter(initial)}><RotateCcw size={14}/>重置筛选</button>}
   <small>{!available?view.compute?'只使用本页参数和随包数据':view.allowImport?'请先导入数据':'请先查询数据':!valid?'请核对必填项':'关闭后不保留本页输入'}</small>
    <button type="button" className="primary" disabled={!available||!valid||busy} onClick={()=>changeStep(true)}>预览汇总<ArrowRight size={14}/></button>
   </>}
  </footer>
 </Modal>;
}
