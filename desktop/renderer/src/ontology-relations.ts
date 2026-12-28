import {useCallback,useEffect,useRef,useState} from 'react';
import type {FeedStatus,RelationQuery,RelationSnapshot} from '../../../src/ontology/relation-types';
import {api,explain} from './api';

const empty:FeedStatus[]=[];
type State={feeds:FeedStatus[];graph?:RelationSnapshot;version?:string};

export function useRelations(enabled=true){
 const [data,setData]=useState<State>({feeds:empty}),[reading,setReading]=useState(enabled);
 const [error,setError]=useState(''),[writing,setWriting]=useState(false);
 const [reload,setReload]=useState(0);
 const locked=useRef(false);
 const refresh=useCallback(()=>setReload(r=>r+1),[]);
 useEffect(()=>{
  if(!enabled){setReading(false);setData({feeds:empty});setError('');return;}
  setReading(true);
  let active=true,timer=0,readingNow=false;
  let version:string|undefined;
  async function read(){
   if(!active||readingNow)return;
   readingNow=true;
   window.clearTimeout(timer);
   let delay=60000;
   try{
    const reply=await api.ontologyRelations({operation:'read',since:version});
    if(!active)return;
    const {feeds,graph}=reply;
    if(feeds.some(f=>f.running))delay=8000;
    if(graph){
     let more=reply.more;
     for(let page=1;more;page++){
      const next=await api.ontologyRelations({operation:'read',since:reply.version,page});
      if(!active)return;
      if(!next.graph||next.page!==page||next.version!==reply.version)throw Error('ontology_revision_conflict');
      graph.topics.push(...next.graph.topics);
      graph.sources.push(...next.graph.sources);
      if(next.graph.groupNames)(graph.groupNames??=[]).push(...next.graph.groupNames);
      if(graph.network?.owner!==next.graph.network?.owner)throw Error('ontology_revision_conflict');
      if(graph.network&&next.graph.network){
       graph.network.names.push(...next.graph.network.names);
       graph.network.ties.push(...next.graph.network.ties);
      }
      for(const edge of next.graph.links)graph.links.push(edge);
      more=next.more;
     }
    }
    version=reply.version;
    setData(old=>({feeds,version:reply.version,graph:graph??(old.version===reply.version?old.graph:undefined)}));
    setError('');
   }catch(e){
    if(!active)return;
    version=undefined;
    setData({feeds:empty});setError(explain(e));delay=10000;
   }finally{
    if(active){
     setReading(false);
     readingNow=false;
     timer=window.setTimeout(()=>{if(!document.hidden)void read();},delay);
    }
   }
  }
  const onVisible=()=>{if(!document.hidden)void read();};
  void read();
  window.addEventListener('focus',onVisible);
  document.addEventListener('visibilitychange',onVisible);
  return ()=>{active=false;window.clearTimeout(timer);window.removeEventListener('focus',onVisible);
   document.removeEventListener('visibilitychange',onVisible);};
 },[enabled,reload]);
 const mutate=async(input:RelationQuery|string)=>{
  if(locked.current)return false;
  locked.current=true;setWriting(true);setError('');
  try{
   if(typeof input==='string'){
    const result=await api.exportOntologySource({label:input});
    if(!result.created)return false;
   }else await api.ontologyRelations(input);
   refresh();return true;
  }catch(e){setError(explain(e));return false;}
  finally{locked.current=false;setWriting(false);}
 };
 return {...data,error,refresh,mutate,writing,reading};
}
export type Relations=ReturnType<typeof useRelations>;
