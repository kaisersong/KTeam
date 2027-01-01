import {useEffect,useRef,useState} from 'react';
import {Cpu,LoaderCircle,Play} from 'lucide-react';
import type {TeamCompute,TeamComputeResult,TeamPageTarget,TeamRow} from '../../../../../src/protocol/team-plugins';
import {validTeamNumber} from '../../../../../src/protocol/team-plugins';
import {api,explain} from '../../api';
import {formData,type EditValues} from './model';
import {Inputs} from './widgets';

type Props={
 target:TeamPageTarget;
 spec:TeamCompute;
 clear:()=>void;
 result:(data:TeamComputeResult,params:TeamRow)=>void;
};

function numericError(spec:TeamCompute,values:EditValues){
 for(const f of spec.inputs){
  if(f.kind!=='number'||!values[f.id]?.trim())continue;
  const n=Number(values[f.id]);
  if(validTeamNumber(f,n))continue;
  if(n<(f.min??-1e12))return f.label+'不能小于 '+(f.min??-1e12);
  if(n>(f.max??1e12))return f.label+'不能大于 '+(f.max??1e12);
  return f.label+(f.integer?'需要填写整数':'需要填写有效数字');
 }
 return '';
}

export function ComputeForm({target,spec,clear,result}:Props){
 const [values,edit]=useState<EditValues>(()=>Object.fromEntries(
  Object.entries(spec.defaults??{}).map(([key,value])=>[key,String(value)])));
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const current=useRef(true),running=useRef(false);
 const issue=numericError(spec,values);
 const params=issue?undefined:formData(spec.inputs,values);
 const run=async()=>{
  if(!params||running.current||!current.current)return;
  running.current=true;
  setError('');setBusy(true);clear();
  try{
   const reply=await api.computeTeamPage({target,values:params});
   if(current.current)result(reply,params);
  }catch(e){if(current.current)setError(explain(e));}
  finally{running.current=false;if(current.current)setBusy(false);}
 };
 // The parent keys this form to the short-lived open handle. Only that opening may auto-run.
 useEffect(()=>{
  current.current=true;
  if(spec.onOpen)void run();
  return()=>{current.current=false;};
 },[target.handle]);
 return <form className="tp-compute" onSubmit={e=>{e.preventDefault();void run();}}>
  <fieldset disabled={busy} aria-busy={busy}>
   {spec.inputs.length>0&&<Inputs fields={spec.inputs} values={values} change={next=>{
    edit(next);clear();setError('');
   }}/>}
   <button type="submit" className="primary" disabled={busy||!params}>
    {busy?<LoaderCircle size={14} className="tp-turn"/>:<Play size={14}/>}
    {busy?'计算中…':spec.label}
   </button>
  </fieldset>
  {(issue||error)&&<p role="alert" className="pc-error">{issue||error}</p>}
 </form>;
}

export function LocalMark(){
 return <span className="tp-local" title="Wasm 只处理随包数据和本页计算参数，无法连接外部服务。">
  <Cpu size={13}/>本机计算
 </span>;
}
