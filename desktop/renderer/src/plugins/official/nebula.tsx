import {useEffect,useMemo,useRef,useState} from 'react';
import type {PluginNavigation} from './index';
import type {GraphWorkspace} from '../../../../../src/protocol/official-plugins';
import {createPortal} from 'react-dom';
import {CloudDownload,FolderOpen,Orbit,X} from 'lucide-react';
import {ontologyGraph} from '../../ontology-map';
import type {OntologyMap} from '../../../../../src/ontology/home';
import {api} from '../../api';
import type {GraphView} from '../../ontology-network';
import {OntologyNebula} from '../../ontology-nebula';
import {useRelations,type Relations} from '../../ontology-relations';
import './nebula.css';

type Props={source?:Relations;workspace?:GraphWorkspace;initialNode?:string;initialTag?:string;initialView?:GraphView;onSources:()=>void;onKnowledge:(term:string)=>void;onClose:()=>void};

export function NebulaDialog({source,workspace,initialNode,initialTag,initialView,onSources,onKnowledge,onClose}:Props){
 const dialog=useRef<HTMLDialogElement>(null);
 const [home,setHome]=useState<OntologyMap>(),[failed,setFailed]=useState(false),[attempt,retry]=useState(0);
 const [snapshot,setSnapshot]=useState<Awaited<ReturnType<typeof api.openOntologySnapshot>>>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const remote=useRelations(!source&&!!home&&!home.shared);
 const library=source??remote;
 const saved=!home||home.shared?undefined:library.graph;
 const graph=useMemo(()=>{
  if(snapshot)return ontologyGraph(undefined,snapshot);
  if(!home?.topics.length&&!saved?.links.length&&!saved?.network?.ties.length)return;
  return ontologyGraph(home,undefined,undefined,saved);
 },[home,snapshot,saved]);
 useEffect(()=>{
  let valid=true;
  setFailed(false);
  void api.ontologyMap().then(data=>{if(valid)setHome(data);},()=>{
   if(valid)setFailed(true);
  });
  return ()=>{valid=false;};
 },[attempt]);
 useEffect(()=>{
  const element=dialog.current!;
  element.showModal();
  return ()=>element.close();
 },[]);
 async function open(){
  setError('');setBusy(true);
  try{const selected=await api.openOntologySnapshot();if(selected)setSnapshot(selected);}
  catch{setError('无法打开快照，请选择有效的本体星云 JSON 文件。');}
  finally{setBusy(false);}
 }
 const actions=(compact:boolean)=>(workspace?.actions??(compact?['snapshot','sources']:['sources','snapshot'])).map(id=>
  id==='snapshot'?<button key={id} type="button" disabled={busy} title="打开本机快照" aria-label="打开本机快照" onClick={open}>
   <FolderOpen size={compact?16:18}/>{!compact&&'打开本机快照'}</button>:
   <button key={id} type="button" disabled={busy} title="管理数据源" aria-label="管理数据源" onClick={onSources}>
    <CloudDownload size={compact?16:18}/>{!compact&&'管理数据源'}</button>);
 return createPortal(<dialog ref={dialog} className={'nebula-dialog'+(graph?' has-chart':'')} aria-label="探索本体星云"
  onCancel={e=>{e.preventDefault();onClose();}}
  onKeyDown={e=>e.stopPropagation()}>
  {graph?<OntologyNebula graph={graph} key={snapshot?'snapshot':'home'} initialTag={snapshot?'':initialTag} initialNode={snapshot?undefined:initialNode}
   onClose={onClose} presets={workspace?.scenes} initialView={snapshot?undefined:initialView} onKnowledge={snapshot?undefined:onKnowledge} actions={
    snapshot?<button type="button" onClick={()=>setSnapshot(null)}>返回知识本体</button>:actions(true)
   }/>:<div className="nebula-start">
   <button className="nebula-close" onClick={onClose} aria-label="关闭星云"><X size={18}/></button>
   <Orbit size={40} strokeWidth={1.4}/>
   <h2>本体星云</h2>
   <p>{!home&&!failed||library.reading?'正在读取知识本体…':workspace?.empty??'从已有快照或授权的群聊和会议开始，小 K 会自动整理主题、来源和领域标签。'}</p>
   {actions(false)}
   <small>快照仅在本机查看，关闭后清除。</small>
  </div>}
  {graph&&!snapshot&&home?.limited&&<div className="nebula-partial">仅覆盖部分来源</div>}
  {(failed||library.error)&&!snapshot&&<div className="nebula-info" role="alert">读取本体失败
    <button onClick={()=>{retry(n=>n+1);library.refresh();}}>重试</button></div>}
  {!snapshot&&!library.error&&library.feeds.some(f=>f.issue==='account')&&<div className="nebula-info" role="status">部分来源账号不可用，已隐藏对应关系</div>}
  {(busy||error)&&<div role="status" className="nebula-info">{error||'正在读取…'}
   {error&&<button aria-label="关闭提示" onClick={()=>setError('')}><X size={14}/></button>}</div>}

 </dialog>,document.body);
}

export function NebulaPlugin({onClose,onKnowledge,workspace}:Pick<PluginNavigation,'onClose'|'onKnowledge'>&{workspace?:GraphWorkspace}){
 return <NebulaDialog workspace={workspace} onClose={onClose} onSources={()=>onKnowledge()} onKnowledge={onKnowledge}/>;
}
