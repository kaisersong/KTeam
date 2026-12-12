import {useEffect,useState} from 'react';
import {api,explain} from './api';

type View=Awaited<ReturnType<typeof api.codexModelSettings>>;
const labels:Record<string,string>={none:'关闭',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'很高',max:'最大',ultra:'超高'};
const follow=(value:string|null)=>value?'跟随本机（'+value+'）':'跟随本机';
const levelsFor=(view:View,model:string|null)=>view.models.find(item=>item.id===(model??view.defaults.model))?.efforts??view.efforts;

export function CodexModelSettings({botId}:{botId:string}){
 const [view,setView]=useState<View>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [custom,setCustom]=useState<string>(),[saved,setSaved]=useState(false),[retry,setRetry]=useState(0);
 useEffect(()=>{
  let live=true;
  void api.codexModelSettings(botId).then(data=>{if(live)setView(data);}).catch(e=>{if(live)setError(explain(e));});
  return ()=>{live=false;};
 },[botId,retry]);
 async function save(model:string|null,effort:string|null){
  if(!view||busy)return;
  setBusy(true);setSaved(false);setError('');
  try{
   setView(await api.saveCodexModelSettings({botId,model,effort,bindingRevision:view.bindingRevision,expectedRevision:view.settings.revision}));
   setCustom(undefined);setSaved(true);
  }catch(e){setError(explain(e));}finally{setBusy(false);}
 }
 const {model,effort}=view?.settings??{model:null,effort:null};
 const levels=view?levelsFor(view,model):[];
 function changeModel(next:string|null){
  if(!view)return;
  void save(next,effort&&levelsFor(view,next).includes(effort)?effort:null);
 }
 return <section className="codex-model" aria-label="Codex 模型设置">
  {view&&<>
   <div className="codex-model-fields">
    <label>Codex 模型<select disabled={busy} value={custom!==undefined?'#custom':model??''} onChange={e=>{
     if(e.target.value==='#custom'){setSaved(false);setCustom('');}
     else changeModel(e.target.value||null);
    }}>
     <option value="">{follow(view.defaults.model)}</option>
     {model&&!view.models.some(item=>item.id===model)&&<option value={model}>{model}</option>}
     {view.models.map(item=><option key={item.id} value={item.id}>{item.id}</option>)}
     <option value="#custom">自定义模型…</option>
    </select></label>
    <label>推理强度<select disabled={busy||custom!==undefined} value={effort??''} onChange={e=>void save(model,e.target.value||null)}>
     <option value="">{follow(view.defaults.effort)}</option>
     {effort&&!levels.includes(effort)&&<option disabled value={effort}>{effort}（不可用）</option>}
     {levels.map(level=><option key={level} value={level}>{Object.hasOwn(labels,level)?labels[level]+' · ':''}{level}</option>)}
    </select></label>
   </div>
   {custom!==undefined&&<form className="workspace-inline" onSubmit={e=>{e.preventDefault();changeModel(custom.trim());}}>
    <input aria-label="自定义模型 ID" placeholder="输入模型 ID" required maxLength={160} value={custom} disabled={busy} onChange={e=>setCustom(e.target.value)}/>
    <button type="submit" className="secondary" disabled={busy||!custom.trim()}>应用</button>
    <button type="button" className="text-button" disabled={busy} onClick={()=>{setCustom(undefined);setError('');}}>取消</button>
   </form>}
   {!effort&&view.defaults.effort&&!levels.includes(view.defaults.effort)&&<p className="flow-error" role="alert">本机强度不在该模型的可选范围内，请单独选择推理强度。</p>}
   <p className="form-note" role="status">{busy?'正在保存…':saved?'已保存，仅对该成员的新请求生效。':'选择后自动保存，仅对该成员生效。'}</p>
  </>}
  {!view&&!error&&<p role="status">正在读取 Codex 设置…</p>}
  {error&&<p className="flow-error" role="alert">{error}<button type="button" className="text-button" disabled={busy} onClick={()=>{setError('');setView(undefined);setCustom(undefined);setRetry(n=>n+1);}}>重新读取</button></p>}
 </section>;
}
