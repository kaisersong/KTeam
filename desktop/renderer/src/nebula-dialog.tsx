import {useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {FolderOpen,Orbit,ScanLine,X} from 'lucide-react';
import {ontologyGraph} from './ontology-map';
import type {OntologyMap} from '../../../src/ontology/home';
import {api,explain} from './api';
import {lostSource,Timeline} from './ontology-topic';
import {OntologyNebula} from './ontology-nebula';
import {useRelations,type Relations} from './ontology-relations';
import './nebula-dialog.css';

type Preview=Awaited<ReturnType<typeof api.previewOntology>>&{domain:string};
type Proof=Awaited<ReturnType<typeof api.ontologyTimeline>>;
type Props={preview?:Preview;source?:Relations;initialNode?:string;labels?:Map<string,string[]>;initialTag?:string;onScan:()=>void;onKnowledge:(term:string)=>void;onClose:()=>void;onExpired?:(e:unknown)=>void};

export function NebulaDialog({preview,source,initialNode,labels,initialTag,onScan,onKnowledge,onClose,onExpired}:Props){
 const dialog=useRef<HTMLDialogElement>(null);
 const [home,setHome]=useState<OntologyMap>(),[failed,setFailed]=useState(false),[attempt,retry]=useState(0);
 const [snapshot,setSnapshot]=useState<Awaited<ReturnType<typeof api.openOntologySnapshot>>>(null);
 const [proof,setProof]=useState<Proof>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const remote=useRelations(!source&&!!home&&!home.shared&&!preview);
 const library=source??remote;
 const saved=preview||!home||home.shared?undefined:library.graph;
 const graph=useMemo(()=>{
  if(snapshot)return ontologyGraph(undefined,snapshot);
  if(!home?.topics.length&&!preview?.nebula?.links.length&&!saved?.links.length)return;
  return ontologyGraph(home,preview?.nebula,labels,saved);
 },[home,preview?.nebula,snapshot,labels,saved]);
 useEffect(()=>{
  let valid=true;
  setFailed(false);
  void api.ontologyMap().then(data=>{if(valid)setHome(data);},e=>{
   if(!valid)return;
   if(preview&&lostSource(e))onExpired?.(e);
   else setFailed(true);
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
 async function inspect(term:string){
  if(!preview||snapshot||busy)return;
  setBusy(true);setError('');
  try{
   const data=await api.ontologyTimeline({domain:preview.domain,previewId:preview.previewId,term});
   if(dialog.current?.open)setProof(data);
  }catch(e){
   if(!dialog.current?.open)return;
   if(lostSource(e))onExpired?.(e);
   else setError(explain(e));
  }finally{setBusy(false);}
 }
 return createPortal(<dialog ref={dialog} className={'nebula-dialog'+(graph?' has-chart':'')} aria-label="探索本体星云"
  onCancel={e=>{e.preventDefault();onClose();}}
  onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape'&&proof){e.preventDefault();setProof(undefined);}}}>
  {graph?<OntologyNebula graph={graph} key={snapshot?'snapshot':'home'} initialTag={snapshot?'':initialTag} initialNode={snapshot?undefined:initialNode}
   onClose={onClose} onTopic={snapshot||!preview?undefined:inspect} onKnowledge={snapshot?undefined:onKnowledge} actions={
    snapshot?<button type="button" onClick={()=>setSnapshot(null)}>返回知识本体</button>:<>
     <button type="button" disabled={busy} title="打开本机快照" aria-label="打开本机快照" onClick={open}><FolderOpen size={16}/></button>
     <button type="button" disabled={busy} title="从云之家提取" aria-label="从云之家提取" onClick={onScan}><ScanLine size={16}/></button>
    </>
   }/>:<div className="nebula-start">
   <button className="nebula-close" onClick={onClose} aria-label="关闭星云"><X size={18}/></button>
   <Orbit size={40} strokeWidth={1.4}/>
   <h2>本体星云</h2>
   <p>{!home&&!failed||library.reading?'正在读取知识本体…':'从已有快照或授权的群聊和会议开始，小 K 会自动整理主题、来源和领域标签。'}</p>
   <button disabled={busy} onClick={onScan}><ScanLine size={18}/>从云之家提取</button>
   <button disabled={busy} onClick={open}><FolderOpen size={18}/>打开本机快照</button>
   <small>快照仅在本机查看，关闭后清除。实时预览可回查证据。</small>
  </div>}
  {graph&&!snapshot&&(preview?.partial||home?.limited||preview?.nebulaLimited)&&<div className="nebula-partial">仅覆盖部分来源</div>}
  {(failed||library.error)&&!snapshot&&<div className="nebula-info" role="alert">读取本体失败
    <button onClick={()=>{retry(n=>n+1);library.refresh();}}>重试</button></div>}
  {!snapshot&&!preview&&!library.error&&library.feeds.some(f=>f.issue==='account')&&<div className="nebula-info" role="status">部分来源账号不可用，已隐藏对应关系</div>}
  {(busy||error)&&<div role="status" className="nebula-info">{error||'正在读取…'}
   {error&&<button aria-label="关闭提示" onClick={()=>setError('')}><X size={14}/></button>}</div>}
  {proof&&<dialog className="nebula-proof" aria-label="主题证据" ref={el=>{if(el&&!el.open)el.showModal();}}
   onCancel={e=>{e.preventDefault();e.stopPropagation();setProof(undefined);}}>
   <button className="secondary" onClick={()=>setProof(undefined)}>返回星云</button>
   <h3>{proof.term}</h3><Timeline timeline={proof}/>
  </dialog>}
 </dialog>,document.body);
}
