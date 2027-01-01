import {useState} from 'react';
import {Database} from 'lucide-react';
import type {TeamPage,TeamPageTarget,TeamRow,TeamSources} from '../../../../../src/protocol/team-plugins';
import {api,explain} from '../../api';
import {Inputs} from './widgets';
import {formData,type EditValues} from './model';

type Props={query:NonNullable<TeamPage['query']>;target:TeamPageTarget;result:(rows:TeamRow[],name:string)=>void;clear:()=>void};
export function QueryForm({query,target,result,clear}:Props){
 const [values,edit]=useState<EditValues>({}),[sources,offer]=useState<TeamSources>(),[source,select]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const {action,contract}=query;
 const params=formData(action.inputs,values);
 const selected=sources?.sources.find(s=>s.id===source);
 const submit=async()=>{
  if(busy||!params)return;
  setError('');setBusy(true);clear();
  try{
   if(!sources){
    select('');
    const options=await api.teamPageSources(target);
    if(!options.sources.length){setError('没有可用的 HTTP 连接。请先在 MCP 设置中核对团队服务。');return;}
    offer(options);
   }else if(selected){
    const reply=await api.queryTeamPage({target,sourceId:selected.id,expectedRevision:sources.revision,
     requestId:sources.requestId,values:params});
    result(reply.rows,selected.label);
    offer(undefined);
   }
  }catch(reason){setError(explain(reason));offer(undefined);}
  finally{setBusy(false);}
 };
 return <section className="tp-section tp-query">
  <h3><Database size={15}/>团队数据<small>{contract}</small></h3>
  {sources?<div className="tp-confirm">
   <label>使用已配置的 MCP 连接
    <select aria-label="选择 MCP 连接" value={source} disabled={busy} onChange={e=>select(e.target.value)}>
     <option value="">请选择可信服务</option>
     {sources.sources.map(s=><option key={s.id} value={s.id}>{s.label} · {s.origin}</option>)}
    </select>
   </label>
   <p>将使用该连接的身份调用只读操作 <strong>{action.operation}</strong>。只发送下方参数，服务由团队维护。</p>
   <pre>{JSON.stringify(params,null,2)}</pre>
   <button type="button" className="text-button" disabled={busy} onClick={()=>offer(undefined)}>返回修改</button>
  </div>:<>
   <p>确认查询后才会连接服务。请勿填写密钥或密码。</p>
   {!!action.inputs.length&&<Inputs fields={action.inputs} values={values} change={next=>{clear();setError('');edit(next);}}/>}
  </>}
  <button type="button" className="secondary" onClick={()=>void submit()} disabled={busy||!params||!!sources&&!selected}>
   {busy?'正在核对…':sources?'确认查询':'选择连接'}</button>
  {error&&<p role="alert" className="pc-error">{error}</p>}
 </section>;
}
