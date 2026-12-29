import {Check,Copy} from 'lucide-react';
import {useEffect,useRef,useState} from 'react';

export function AimpCopy({text,label='复制消息'}:{text:string;label?:string}){
 const [feedback,update]=useState<{text:string;status:string}>();
 const status=feedback?.text===text?feedback.status:'';
 const setStatus=(status:string)=>update(status?{text,status}:undefined);
 const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 async function copy(){
  clearTimeout(timer.current);
  try{
   await navigator.clipboard.writeText(text);
   setStatus('已复制');
  }catch{
   setStatus('复制失败，请选中文字复制');
  }
  timer.current=setTimeout(()=>setStatus(''),2200);
 }
 if(!text)return null;
 return <button type="button" className="text-button aimp-copy-action" aria-label={label} title={label}
  onMouseDown={e=>e.preventDefault()} onClick={()=>void copy()}>
  {status==='已复制'?<Check size={14} aria-hidden="true"/>:<Copy size={14} aria-hidden="true"/>}
  <span aria-live="polite">{status||'复制'}</span>
 </button>;
}
