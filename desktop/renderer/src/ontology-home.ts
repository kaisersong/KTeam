import {useEffect,useRef,useState} from 'react';
import type {HomePage,HomeView} from '../../../src/ontology/home';
import {api,explain} from './api';
import {lostSource} from './ontology-topic';

export function useOntologyHome(view:HomeView,query:string,tag:string){
 const [data,setData]=useState<HomePage>(),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 const [empty,setEmpty]=useState(false);
 const [lostAccess,setLostAccess]=useState(false),[appending,setAppending]=useState(false);
 const [revision,setRevision]=useState(0);
 const generation=useRef(0);
 const previousQuery=useRef(query);

 function fail(e:unknown){
  setData(undefined);
  setLostAccess(lostSource(e));
  setError(explain(e));
 }
 useEffect(()=>{
  const id=++generation.current;
  setLoading(true);
  setAppending(false);
  setLostAccess(false);
  setError('');
  const delay=previousQuery.current===query?0:180;
  previousQuery.current=query;
  const timer=window.setTimeout(()=>{
   void api.ontologyHome({view,query,tag}).then(next=>{
    if(generation.current!==id)return;
    setData(next);
    if(!query&&!tag)setEmpty(!next.counts.all&&!next.counts.history);
   },e=>{
    if(generation.current!==id)return;
    fail(e);
   }).finally(()=>{if(generation.current===id)setLoading(false);});
  },delay);
  return ()=>{generation.current++;window.clearTimeout(timer);};
 },[view,query,tag,revision]);

 async function more(){
  if(loading||data?.next===undefined)return;
  const id=++generation.current;
  setLoading(true);setAppending(true);setError('');
  try{
   const next=await api.ontologyHome({view,query,tag,offset:data.next});
   if(id!==generation.current)return;
   if(next.domain!==data.domain||next.shared!==data.shared||next.counts[view]!==data.counts[view]){
    refresh();
    return;
   }
   setData({...next,entries:[...data.entries,...next.entries]});
  }catch(e){
   if(id===generation.current)fail(e);
  }finally{if(id===generation.current){setLoading(false);setAppending(false);}}
 }
 function refresh(){setRevision(value=>value+1);}
 return {data,empty,loading,appending,lostAccess,error,more,refresh};
}
