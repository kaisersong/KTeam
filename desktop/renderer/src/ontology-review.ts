import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {SummaryRow} from './ontology-summary';
import type {Review} from './ontology-automatic';
import {api,explain} from './api';

function release(p:Review){
 void api.clearOntologyPreview({domain:p.domain,previewId:p.previewId}).catch(()=>{});
}

export function useReview(domain:string|undefined,version:string|undefined,items:SummaryRow[],readable:Set<string>,initialTerm:string){
 const [term,setTerm]=useState(initialTerm),[refresh,setRefresh]=useState(0);
 const [preview,setPreview]=useState<Review>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const current=useRef<Review|undefined>(undefined),previous=useRef(Promise.resolve());
 const row=items.find(r=>r.term===term);
 const canRead=!!row?.proof.some(p=>readable.has(p.provider));
 function expire(e:unknown){
  if(current.current)release(current.current);
  current.current=undefined;setPreview(undefined);setError(explain(e));
 }
 function read(next:string){setTerm(next);if(next===term)setRefresh(n=>n+1);}
 useLayoutEffect(()=>{
  setError('');setPreview(undefined);
  if(!canRead||!domain||!version||!term){setBusy(false);return;}
  let active=true;
  setBusy(true);
  // Only one preview lease can be live. A quick second selection replaces
  // the pending one without showing the first topic's data under a new name.
  previous.current=previous.current.then(async()=>{
   if(!active)return;
   try{
    const response=await api.reviewOntology({term,domain,since:version});
    const p={...response,term,domain,version};
    if(!active){release(p);return;}
    if(!p.candidates.length){release(p);throw Error('ontology_source_changed');}
    current.current=p;setPreview(p);
   }catch(e){if(active)setError(explain(e));}
   finally{if(active)setBusy(false);}
  });
  return ()=>{
   active=false;
   if(current.current)release(current.current);
   current.current=undefined;
  };
 },[term,version,domain,canRead,refresh]);
 useEffect(()=>{
  if(!preview)return;
  const id=window.setTimeout(()=>expire(Error('ontology_source_changed')),30*60*1000);
  return ()=>window.clearTimeout(id);
 },[preview]);
 return {term,preview:preview?.version===version&&preview?.domain===domain?preview:undefined,read,busy,error,expire};
}
