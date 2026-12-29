import {useEffect,useEffectEvent,useRef} from 'react';
import {mentionResults,type ExternalMentions} from './aimp-mentions';

// Reuse the assistant's reads, including its periodic updates. The lookup key
// stays fixed while typing a name. Never issue a request per keystroke.
export function useAimpMentions(lookup:string|undefined,query:string,source?:ExternalMentions){
 const directory=source?.directory,checking=!!source?.checking;
 const transient=directory?.status==='offline'||directory?.status==='recent';
 const retried=useRef(false);
 const refresh=useEffectEvent(()=>{if(!source?.checking)source?.refresh();});
 useEffect(()=>{
  if(!lookup)return;
  retried.current=false;
  refresh();
  const resume=()=>{if(document.visibilityState!=='hidden')refresh();};
  window.addEventListener('online',resume);
  window.addEventListener('focus',resume);
  document.addEventListener('visibilitychange',resume);
  return ()=>{
   window.removeEventListener('online',resume);
   window.removeEventListener('focus',resume);
   document.removeEventListener('visibilitychange',resume);
  };
 },[lookup]);
 useEffect(()=>{
  if(directory?.status==='ready')retried.current=false;
  if(!lookup||checking||!transient||retried.current)return;
  const timer=setTimeout(()=>{
   if(document.visibilityState==='hidden')return;
   retried.current=true;
   refresh();
  },1200);
  return ()=>clearTimeout(timer);
 },[lookup,transient,checking,directory?.status]);
 return lookup?mentionResults(directory,query,checking,Date.now()):undefined;
}
