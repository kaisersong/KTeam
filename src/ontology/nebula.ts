import type {TopicIndex} from './timeline.js';
import type {Signal} from './types.js';

type Relation=Signal['relation'];
// A snapshot has no account, group or database identifiers, reader capability,
// excerpts or links. The G/H numbers refer only to rows of this scan.
export type NebulaSnapshot={format:'kteam-nebula/1';topics:string[];sources:[string,number][];links:[number,number,Relation][]};
export function nebulaGraph(index:TopicIndex):NebulaSnapshot {
  const result:NebulaSnapshot={format:'kteam-nebula/1',topics:[],sources:[],links:[]};
  const refs=new Map<string,number>();
  for(const {term,edges} of index.values()){
    if(!edges.length)continue;
    const topic=result.topics.push(term)-1;
    for(const {ref,occurredAt,evidence} of edges){
      let source=refs.get(ref);
      if(source===undefined){
        source=result.sources.push([ref,occurredAt])-1;
        refs.set(ref,source);
      }
      result.links.push([topic,source,evidence?.relation??'mentions']);
    }
  }
  return result;
}

const relations=new Set<Relation>(['mentions','defines','discusses','decision_hint','commitment_hint']);
export function isNebulaSnapshot(data:unknown):data is NebulaSnapshot {
  if(!data||typeof data!=='object'||Object.keys(data).length!==4)return false;
  const {format,topics,sources,links}=data as NebulaSnapshot;
  if(format!=='kteam-nebula/1'||!Array.isArray(topics)||!Array.isArray(sources)||!Array.isArray(links)||
     topics.length>25000||sources.length>100000||!links.length||links.length>250000)return false;
  const labels=new Set<string>(),refs=new Set<string>(),seen=new Set<number>();
  for(const label of topics){
    if(typeof label!=='string'||!label.trim()||label.length>80||/[\p{Cc}\p{Cf}<>]/u.test(label)||labels.has(label))return false;
    labels.add(label);
  }
  for(const row of sources){
    if(!Array.isArray(row)||row.length!==2)return false;
    const [ref,time]=row;
    if(typeof ref!=='string'||!/^([GH])(0|[1-9]\d{0,8})$/.test(ref)||refs.has(ref)||
       !Number.isSafeInteger(time)||time<0||time>8640000000000000)return false;
    refs.add(ref);
  }
  const linkedTopics=new Set<number>(),linkedSources=new Set<number>();
  for(const link of links){
    if(!Array.isArray(link)||link.length!==3)return false;
    const [t,s,r]=link;
    if(!Number.isInteger(t)||!Number.isInteger(s)||t<0||s<0||t>=topics.length||s>=sources.length||
       !relations.has(r)||seen.has(t*sources.length+s))return false;
    seen.add(t*sources.length+s);
    linkedTopics.add(t);linkedSources.add(s);
  }
  return linkedTopics.size===topics.length&&linkedSources.size===sources.length;
}

export function expandNebula({topics,sources,links}:NebulaSnapshot){
  const counts=topics.map(()=>0);
  const edges=links.map(([t,s,relation])=>{
    counts[t]=counts[t]!+1;
    return {from:'T'+t,to:sources[s]![0],relation};
  });
  const nodes=[
    ...topics.map((label,i)=>({id:'T'+i,label,kind:'topic' as const,count:counts[i]!})),
    ...sources.map(([id,time])=>id.startsWith('G')
      ?{id,label:'群消息 '+id,kind:'message' as const,time}
      :{id,label:'会议日程 '+id,kind:'meeting' as const,time}),
  ];
  return {nodes,edges};
}
