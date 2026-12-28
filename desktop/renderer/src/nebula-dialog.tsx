import {useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {FolderOpen,Orbit,ScanLine,X} from 'lucide-react';
import {expandNebula} from '../../../src/ontology/nebula';
import {api,explain} from './api';
import {lostSource,Timeline} from './ontology-topic';
import {OntologyNebula} from './ontology-nebula';
import './nebula-dialog.css';

type Preview=Awaited<ReturnType<typeof api.previewOntology>>&{domain:string};
type Proof=Awaited<ReturnType<typeof api.ontologyTimeline>>;
type Props={preview?:Preview;onScan:()=>void;onClose:()=>void;onExpired?:(e:unknown)=>void};

export function NebulaDialog({preview,onScan,onClose,onExpired}:Props){
 const dialog=useRef<HTMLDialogElement>(null);
 const [snapshot,setSnapshot]=useState<Awaited<ReturnType<typeof api.openOntologySnapshot>>>(null);
 const [proof,setProof]=useState<Proof>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const active=preview?.nebula?.links.length?preview.nebula:snapshot;
 const graph=useMemo(()=>active&&expandNebula(active),[active]);
 useEffect(()=>{
  const element=dialog.current!;
  element.showModal();
  return ()=>element.close();
 },[]);
 async function open(){
  setError('');setBusy(true);
  try{setSnapshot(await api.openOntologySnapshot());}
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
  {graph?<OntologyNebula graph={graph} onClose={onClose} onTopic={snapshot?undefined:inspect}/>:<div className="nebula-start">
   <button className="nebula-close" onClick={onClose} aria-label="关闭星云"><X size={18}/></button>
   <Orbit size={40} strokeWidth={1.4}/>
   <h2>本体星云</h2>
   <p>探索小K从群聊和会议中提取的主题。点选一颗星，查看它关联的消息和日程。</p>
   <button disabled={busy} onClick={open}><FolderOpen size={18}/>打开本机快照</button>
   <button disabled={busy} onClick={onScan}><ScanLine size={18}/>从云之家提取</button>
   <small>快照只在本机查看，关闭后清除。实时预览可回查证据。</small>
  </div>}
  {graph&&preview?.partial&&!snapshot&&<div className="nebula-partial">仅覆盖部分来源</div>}
  {(busy||error)&&<div role="status" className="nebula-info">{error||'正在读取…'}
   {error&&<button aria-label="关闭提示" onClick={()=>setError('')}><X size={14}/></button>}</div>}
  {proof&&<dialog className="nebula-proof" aria-label="主题证据" ref={el=>{if(el&&!el.open)el.showModal();}}
   onCancel={e=>{e.preventDefault();e.stopPropagation();setProof(undefined);}}>
   <button className="secondary" onClick={()=>setProof(undefined)}>返回星云</button>
   <h3>{proof.term}</h3><Timeline timeline={proof}/>
  </dialog>}
 </dialog>,document.body);
}
