import {ProductLogo,ProductSelect,DiscoveredModels} from './product-logo';
import {DefaultModelSummary,ProviderModelSettings} from './model-manager';
import './model-manager.css';
import{useEffect,useState,useRef}from'react';import{Plus,Check}from'lucide-react';import{api,explain}from'./api';
import{ensureBuiltinAgent}from'./local-agents';
import type {LocalDiscoveryCatalog} from '../../../src/service/local-discovery.js';
const providerPresets=[['kimi','Kimi Code','https://api.kimi.com/coding/v1','openai_legacy','kimi-for-coding'],['moonshot','Kimi / Moonshot API','https://api.moonshot.cn/v1','openai_legacy',''],['zai','ZCode / Z.ai Coding','https://api.z.ai/api/coding/paas/v4','openai_legacy',''],['bigmodel','智谱 BigModel Coding','https://open.bigmodel.cn/api/coding/paas/v4','openai_legacy',''],['deepseek','DeepSeek','https://api.deepseek.com/v1','openai_legacy',''],['openai','OpenAI','https://api.openai.com/v1','openai_responses',''],['anthropic','Anthropic','https://api.anthropic.com','anthropic',''],['openrouter','OpenRouter','https://openrouter.ai/api/v1','openai_legacy',''],['ollama','Ollama · 本机','http://localhost:11434/v1','openai_legacy',''],['custom','其他兼容服务','','openai_legacy','']];
function OnboardingModelSettingsPanel({onSaved,onboarding=false,onFinished,discoveredModelSources=[]}:{onSaved?:(result?:any)=>void|Promise<void>;onboarding?:boolean;onFinished?:(roomId:string)=>void|Promise<void>;discoveredModelSources?:LocalDiscoveryCatalog['modelSources']}){
 const[data,setData]=useState<any>(),[editing,setEditing]=useState<any>(),[label,setLabel]=useState(''),[model,setModel]=useState(''),[baseUrl,setBaseUrl]=useState(''),[protocol,setProtocol]=useState('openai_legacy'),[apiKey,setKey]=useState(''),[makeDefault,setDefault]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{void api.modelSettings().then(setData).catch(e=>setError(explain(e)));},[]);
 const[testId,setTestId]=useState(''),[testResult,setTestResult]=useState('');const testAbort=useRef<AbortController|undefined>(undefined);useEffect(()=>()=>testAbort.current?.abort(),[]);
 const test=async(id:string)=>{testAbort.current?.abort();const controller=new AbortController();testAbort.current=controller;setTestId(id);setError('');setTestResult('');try{await ensureBuiltinAgent(id,controller.signal);if(!controller.signal.aborted)setTestResult('模型连接验证通过');}catch(e){if(!controller.signal.aborted)setError(explain(e));}finally{if(!controller.signal.aborted)setTestId('');}};
 const edit=(m?:any)=>{setEditing(m??{});setLabel(m?.label??'');setModel(m?.model??'');setBaseUrl(m?.baseUrl??'https://api.openai.com/v1');setProtocol(m?.protocol??'openai_legacy');setKey('');setDefault(!data?.models.length||m?.id===data?.defaultModelId);setError('');};
 const importFile=useRef<HTMLInputElement>(null);
 const run=async(fn:()=>Promise<any>)=>{setBusy(true);setError('');try{const saved=await fn();setData(saved);setKey('');if(saved.assistantSetup?.state==='needs_attention')setError('模型已保存，小K助理尚未就绪：'+explain(Error(saved.assistantSetup.code)));await onSaved?.(saved);}catch(e){setError(explain(e));}finally{setBusy(false);}};
 const finish=async()=>{setBusy(true);setError('');try{const result=await api.ensureAssistant();if(result.state!=='ready')throw Error('model_binding_not_found');await onSaved?.();await onFinished?.(result.roomId);setTestResult('模型设置已完成，小K助理已就绪');}catch(e){setError(explain(e));}finally{setBusy(false);}};
 const importXiaokButton=<InstalledModelImport busy={busy} testId={testId} editing={editing} data={data} run={run}/>;
 const importConfiguration=(e:import('react').ChangeEvent<HTMLInputElement>)=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;if(file.size>1024*1024){setError('模型配置文件不能超过 1 MB');return;}void run(async()=>api.importProviderModels({expectedRevision:data.revision,source:'file',content:await file.text()}));};
 const sourceLabel=(id:string)=>id==='kimi'?'Kimi':id==='zcode'?'ZCode':'DeepSeek 桌面端';
 const availableSources=(data?.importSources??[]).filter((source:{id:string;available:boolean})=>source.available) as {id:string}[];
 const discoveredBySource=new Map<string,string[]>(discoveredModelSources.map(source=>[source.id,source.models]));
 const localModels=<section className="onboarding-actions">
  <h3>获取本地模型</h3>
  {availableSources.filter(({id})=>discoveredBySource.has(id)).map(({id})=><div className="settings-row onboarding-discovery-row" key={id}>
   <div><strong><ProductLogo product={id}/>{sourceLabel(id)}</strong><details className="model-discovery-details"><summary>可导入模型</summary><p className="form-note"><DiscoveredModels models={discoveredBySource.get(id)??[]}/></p></details></div>
   <button type="button" className="secondary" aria-label={`导入 ${sourceLabel(id)} 模型`} disabled={busy||!!testId} onClick={()=>void run(()=>api.importProviderModels({expectedRevision:data.revision,source:id}))}>导入</button>
  </div>)}
  <div className="integration-buttons">
   {importXiaokButton}
   {availableSources.filter(({id})=>!discoveredBySource.has(id)).map(({id})=><button key={id} type="button" className="secondary" disabled={busy||!!testId} onClick={()=>void run(()=>api.importProviderModels({expectedRevision:data.revision,source:id}))}><ProductLogo product={id} size={16}/>{sourceLabel(id)}</button>)}
   <button type="button" className="secondary" disabled={busy||!!testId} onClick={()=>importFile.current?.click()}>选择 API 配置文件</button>
  </div>
  <h3>或添加一个模型</h3>
 </section>;
 return <div className="model-settings-panel">{error&&<div className="settings-error" role="alert"><p>{error}</p><button type="button" className="secondary" disabled={busy||!!testId} onClick={()=>{setEditing(undefined);setKey('');setError('');void api.modelSettings().then(setData).catch(e=>setError(explain(e)));}}>重新读取</button></div>}{testResult&&<p className="settings-success" role="status"><Check size={15}/>{testResult}</p>}{!data&&!error&&<p className="settings-loading">正在读取模型配置…</p>}{data&&!editing&&<DefaultModelSummary data={data}/>}{onboarding&&data&&!editing&&localModels}{!editing&&!!data?.models.length&&<label>默认模型<ProductSelect aria-label="默认模型" value={data.defaultModelId} disabled={busy||!!testId} onChange={e=>{const selected=data.models.find((model:any)=>model.id===e.target.value);if(selected)void run(()=>api.saveModel({expectedRevision:data.revision,id:selected.id,label:selected.label,model:selected.model,protocol:selected.protocol,baseUrl:selected.baseUrl,makeDefault:true}));}}>{!data.models.some((model:any)=>model.id===data.defaultModelId)&&<option value="">请选择模型</option>}{data.models.map((model:any)=><option key={model.id} value={model.id}><ProductLogo product={model}/>{(model.providerLabel||model.providerId||'服务商')+' · '+model.label+(model.model&&model.model!==model.label?' · '+model.model:'')}</option>)}</ProductSelect></label>}{!editing&&!!data?.models.length&&<><button type="button" className="primary full" disabled={busy||!!testId||!data.defaultModelId} onClick={()=>void finish()}>{busy?'正在准备小K助理…':'使用默认模型并开始'}</button><p className="form-note">默认模型用于新建 Bot。已有 Bot 的模型可在该 Bot 的 Agent 设置中调整。</p></>}{data?.models.map((m:any)=><div className={'settings-model'+(m.id===data.defaultModelId?' is-default':'')} key={m.id}><div><strong><ProductLogo product={m}/>{m.label}</strong><small>{m.model} · {m.protocol}</small><small>{m.baseUrl}</small></div><span className="settings-badge">{m.hasKey?'凭证已配置':'未保存 Key'}</span>{m.id===data.defaultModelId?<span className="settings-badge ready">当前默认</span>:<button className="text-link" disabled={busy||!!testId||!!editing} onClick={()=>void run(()=>api.saveModel({expectedRevision:data.revision,id:m.id,label:m.label,model:m.model,protocol:m.protocol,baseUrl:m.baseUrl,makeDefault:true}))}>设为默认</button>}<button type="button" className="text-link" disabled={busy||!!testId||!!editing} onClick={()=>void test(m.id)}>{testId===m.id?'检测中…':'测试连接'}</button><button type="button" className="text-link" disabled={busy||!!testId} onClick={()=>{setTestResult('');edit(m);}}>编辑</button></div>)}{!editing?<button type="button" className="secondary full" disabled={busy||!!testId||!data} onClick={()=>edit()}><Plus size={16}/>{data?.models.length?'添加模型':'配置第一个模型'}</button>:<form className="model-config-form" onSubmit={event=>{event.preventDefault();void run(async()=>{const result=await api.saveModel({expectedRevision:data.revision,...(editing.id?{id:editing.id}:{}),label,model,protocol,baseUrl,...(apiKey?{apiKey}:{}),makeDefault});setEditing(undefined);return result;});}}>{!editing.id&&<label>服务商预设<ProductSelect aria-label="模型服务商" defaultValue="custom" onChange={e=>{const p=providerPresets.find(v=>v[0]===e.target.value)!;setLabel(p[1]);setBaseUrl(p[2]);setProtocol(p[3]);setModel(p[4]);setKey('');}}>{providerPresets.map(p=><option key={p[0]} value={p[0]}><ProductLogo product={p[0]} kind={p[0]==='local'?'local':'provider'}/>{p[1]}</option>)}</ProductSelect></label>}<label>名称<input aria-label="模型名称" value={label} onChange={e=>setLabel(e.target.value)} placeholder="例如 我的模型" required maxLength={100}/></label><label>接口类型<ProductSelect value={protocol} onChange={e=>setProtocol(e.target.value)}><option value="openai_legacy"><ProductLogo product="openai"/>OpenAI 兼容 Chat</option><option value="openai_responses"><ProductLogo product="openai"/>OpenAI Responses</option><option value="anthropic"><ProductLogo product="anthropic"/>Anthropic</option></ProductSelect></label><label>接口地址<input aria-label="模型接口地址" value={baseUrl} onChange={e=>setBaseUrl(e.target.value)} required type="url" placeholder="https://…/v1"/></label><label>模型名称 / ID<input aria-label="模型 ID" value={model} onChange={e=>setModel(e.target.value)} required placeholder="服务商提供的模型名称" maxLength={256}/></label><label>API Key<input aria-label="模型 API Key" type="password" autoComplete="off" value={apiKey} onChange={e=>setKey(e.target.value)} placeholder={editing.hasKey?'已配置，留空保持不变':'本地免密服务可留空'}/></label><label className="model-default"><input type="checkbox" checked={makeDefault} onChange={e=>setDefault(e.target.checked)}/>作为默认模型</label><div className="model-form-actions"><button type="button" className="text-button" disabled={busy} onClick={()=>{setEditing(undefined);setKey('');}}>取消</button><button className="primary" disabled={busy||!label.trim()||!model.trim()||!baseUrl.trim()}><Check size={15}/>{busy?'正在保存…':'保存模型'}</button></div></form>}

 {onboarding?<details className="advanced"><summary>密钥存储设置</summary><label className="credential-storage">密钥存储<select aria-label="密钥存储" value={data?.credentialStore??'file'} disabled={busy||!!testId||!data} onChange={e=>void run(()=>api.setCredentialStorage({expectedRevision:data.revision,kind:e.target.value}))}><option value="file">本地文件（默认）</option><option value="keychain">系统凭据（Mac 钥匙串 / Windows 凭据管理器）</option></select></label><p className="form-note">模型和密钥保存在 KTeam 自己的目录。只有选择系统凭据（Mac 钥匙串 / Windows 凭据管理器）后才会访问 KTeam 自己的系统凭据条目。</p></details>:<><label className="credential-storage">密钥存储<select aria-label="密钥存储" value={data?.credentialStore??'file'} disabled={busy||!!testId||!data} onChange={e=>void run(()=>api.setCredentialStorage({expectedRevision:data.revision,kind:e.target.value}))}><option value="file">本地文件（默认）</option><option value="keychain">系统凭据（Mac 钥匙串 / Windows 凭据管理器）</option></select></label><p className="form-note">模型和密钥保存在 KTeam 自己的目录。只有选择系统凭据（Mac 钥匙串 / Windows 凭据管理器）后才会访问 KTeam 自己的系统凭据条目。</p></>}
 {!onboarding&&<> <details className="advanced" open><summary>获取本地模型 · Kimi、ZCode、DeepSeek 或配置文件</summary><p className="form-note">读取本机 API 配置，或选择 JSON / TOML 导出文件。已有同模型同地址的配置保留；不复制 OAuth 登录。使用 Kimi / ZCode 账号套餐登录时，请在“连接器”接入原 CLI。</p><div className="integration-buttons">{data?.importSources?.map((source:any)=><button key={source.id} type="button" className="secondary" disabled={busy||!!editing||!source.available} onClick={()=>void run(()=>api.importProviderModels({expectedRevision:data.revision,source:source.id}))}><ProductLogo product={source.id} size={16}/>{source.id==='kimi'?'Kimi':source.id==='zcode'?'ZCode':'DeepSeek 桌面端'}{!source.available?' · 未发现配置':''}</button>)}</div><button type="button" className="secondary" disabled={busy||!!editing} onClick={()=>importFile.current?.click()}>选择 API 配置文件</button><input type="file" ref={importFile} hidden accept=".json,.toml,application/json" aria-label="导入模型配置文件" onChange={importConfiguration}/>{data?.importReport&&<p role="status" className="form-note">新增 {data.importReport.added} 个，保留重复 {data.importReport.duplicates} 个；跳过需原平台登录的配置 {data.importReport.skippedOAuth} 个。</p>}</details>
 <details className="advanced" open><summary>从已安装的小K导入模型</summary><p className="form-note">只在你点击「从小K导入」时读取一次小K的模型配置，复制到 KTeam 自己的配置和密钥存储，之后不再访问小K。小K的文件不会被修改，已有同名模型保留。若小K使用系统凭据（Mac 钥匙串 / Windows 凭据管理器），系统可能请求授权这一次读取。</p>{importXiaokButton}</details></>}
 {onboarding&&data?.importReport&&<p role="status" className="form-note">新增 {data.importReport.added} 个，保留重复 {data.importReport.duplicates} 个；跳过需原平台登录的配置 {data.importReport.skippedOAuth} 个。</p>}
 {onboarding&&<input type="file" ref={importFile} hidden accept=".json,.toml,application/json" aria-label="导入模型配置文件" onChange={importConfiguration}/>}
 </div>;
}
export function DecisionModelSettings({onSaved}:{onSaved?:()=>void|Promise<void>}){
 const [data,setData]=useState<any>(),[enabled,setEnabled]=useState(false),[model,setModel]=useState(''),[baseUrl,setBaseUrl]=useState('');
 const [apiKey,setKey]=useState(''),[kim,setKim]=useState(false),[kimUrl,setKimUrl]=useState('http://127.0.0.1:8765');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState<any>(),[checking,setChecking]=useState(false);
 const generation=useRef(0);
 function load(d:any){
  setData(d);setEnabled(d.systemOne.enabled??!!d.systemOne.model);
  setModel(d.systemOne.model||'jev-latest');setBaseUrl(d.systemOne.baseUrl||'https://api.typesafe.ai');
  setKim(d.kim.enabled);setKimUrl(d.kim.baseUrl);
 }
 async function check(){
  const gen=++generation.current;
  setChecking(true);
  try{const result=await api.decisionModels();if(gen===generation.current)setStatus(result);}
  catch{if(gen===generation.current)setStatus(undefined);}
  finally{if(gen===generation.current)setChecking(false);}
 }
 useEffect(()=>{
  let active=true;
  void api.modelSettings().then(d=>{if(active){load(d);void check();}}).catch(e=>{if(active)setError(explain(e));});
  return ()=>{active=false;generation.current++;};
 },[]);
 const health=status?.kim?.health;
 const changed=kim!==data?.kim?.enabled||kim&&kimUrl!==data?.kim?.baseUrl||enabled!==data?.systemOne?.enabled||
  enabled&&(!!apiKey||model!==(data?.systemOne?.model||'jev-latest')||baseUrl!==(data?.systemOne?.baseUrl||'https://api.typesafe.ai'));
 const description=changed?'保存后检测新配置。':checking?'正在检查已保存的配置…':!status?'暂时无法读取决策模型状态。':
  kim?health?.available?'已连接本机 K-IM'+(health.variant==='v4'?' V4':'')+'，健康检查 '+health.latencyMs+' 毫秒。':
   '本机服务未通过 K-IM 检查，请确认服务已启动，且端口未被其他应用占用。当前使用本地判断。':
  status.systemOne?.configured?'已配置 JEV，云之家会使用它辅助判断。':enabled?'JEV 缺少可用密钥，当前使用本地判断。':'当前使用本地判断。';
 return <form className="model-config-form" onSubmit={e=>{
  e.preventDefault();if(!data||busy)return;setBusy(true);setError('');
  void api.saveDecisionModels({expectedRevision:data.revision,systemOne:{enabled,model,baseUrl,...(apiKey?{apiKey}:{})},kim:{enabled:kim,baseUrl:kimUrl}})
   .then(async d=>{load(d);setKey('');await check();await onSaved?.();})
   .catch(e=>setError(String(e).includes('kim_loopback_required')?'请填写本机 HTTP 地址，例如 http://127.0.0.1:8765。':
    String(e).includes('model_credential_endpoint_changed')?'更换 JEV 服务地址时，请填写该地址对应的新密钥。':explain(e)))
   .finally(()=>setBusy(false));
 }}>
  {error&&<p className="flow-error" role="alert">{error}</p>}
  <label className="model-default"><input type="checkbox" checked={kim} disabled={!data||busy} onChange={e=>setKim(e.target.checked)}/>使用本机 <ProductLogo product="k-im" kind="decision" size={16}/>K-IM 批量判断</label>
  {kim&&<label>本机服务地址<input type="url" value={kimUrl} disabled={busy} required onChange={e=>setKimUrl(e.target.value)}/></label>}
  <label className="model-default"><input type="checkbox" checked={enabled} disabled={!data||busy} onChange={e=>setEnabled(e.target.checked)}/>使用 <ProductLogo product="jev" kind="decision" size={16}/>JEV（System One）</label>
  {enabled&&<>
   <label>模型 ID<input value={model} disabled={busy} required onChange={e=>setModel(e.target.value)}/></label>
   <label>接口地址<input type="url" value={baseUrl} disabled={busy} required onChange={e=>setBaseUrl(e.target.value)}/></label>
   <label>API Key<input type="password" autoComplete="off" value={apiKey} disabled={busy} onChange={e=>setKey(e.target.value)} placeholder={data?.systemOne.hasKey?'已配置，留空保持不变':'API Key'}/></label>
  </>}
  <p className="form-note">云之家优先使用本机 K-IM。只有关闭 K-IM 并启用 JEV 时，才会把请求类型、时限和协作特征交给 JEV 判断，不传原文。服务异常时在本机处理。</p>
  {data&&<div className="decision-health"><span role="status">{description}</span>
   {!changed&&<button type="button" className="text-link" disabled={busy||checking} onClick={()=>void check()}>重新检测</button>}</div>}
  <button className="secondary full" disabled={busy||!data}>{busy?'正在保存…':'保存决策配置'}</button>
 </form>;
}

export function ModelSettingsPanel(props:Parameters<typeof OnboardingModelSettingsPanel>[0]&{needsAssistant?:boolean}){return props.onboarding?<OnboardingModelSettingsPanel {...props}/>:<ProviderModelSettings needsAssistant={props.needsAssistant} renderImport={(data,busy,editing,run)=><InstalledModelImport data={data} busy={busy} editing={editing} run={run}/>} onSaved={props.onSaved} onFinished={props.onFinished}/>;}

function InstalledModelImport({busy,testId,editing,data,run}:{busy:boolean;testId?:string;editing?:any;data:any;run:(work:()=>Promise<any>)=>any}){
 const importXiaokButton=<button type="button" className="secondary" disabled={busy||!!testId||!!editing||!data} onClick={()=>void run(()=>api.importXiaokModels({expectedRevision:data.revision}))}><ProductLogo product="xiaok" size={16}/>{busy?'正在导入…':'从小K导入'}</button>;
 return importXiaokButton;
}

export function ReplyStyleSettings(){
 const [data,setData]=useState<Awaited<ReturnType<typeof api.dailyReplyStyle>>>();
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{
  let live=true;
  void api.dailyReplyStyle().then(value=>{if(live)setData(value);},()=>{if(live)setError('小 K 尚未就绪，暂时无法读取起草设置。');});
  return()=>{live=false;};
 },[]);
 async function update(enabled:boolean){
  if(busy||!data)return;
  setBusy(true);setError('');
  try{setData(await api.dailyReplyStyle({enabled,expectedRevision:data.revision}));}
  catch{
   setError('起草设置已变化，请核对账号和模型后重新选择。');
   setData(await api.dailyReplyStyle().catch(()=>undefined));
  }finally{setBusy(false);}
 }
 return <div className="reply-style-settings">
  <label className="model-default"><input type="checkbox" checked={!!data?.enabled} disabled={!data?.available||busy}
   onChange={event=>void update(event.target.checked)}/>自动按我的风格起草</label>
  <p className="form-note">{data?.model?<>复杂的待回复消息会交给小 K 绑定的 <ProductLogo product={data.model} size={15}/>{data.model}。
   仅提供当前消息和措辞偏好。简单确认在本机处理。更换云之家账号或绑定模型后需重新开启。</>:
   '请先给小 K 绑定模型，并在简报中开启云之家消息来源。'}</p>
  {error&&<p role="alert">{error}</p>}
 </div>;
}
