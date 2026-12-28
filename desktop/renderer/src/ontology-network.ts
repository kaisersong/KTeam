import type {RelationSnapshot} from '../../../src/ontology/relation-types.js';
import type {NebulaGraph,Person,Star} from './ontology-nebula-model.js';

type Node=NebulaGraph['nodes'][number];
const count=(n:number)=>n.toLocaleString('zh-CN');
const fields=():Person=>({sent:0,received:0,meetings:0,weight:0});
export function collaborationCaption(node:Node){
  const p=node.person;
  if(!p)return '';
  if(p.owner)return '我 · '+count(node.count??0)+' 位协作人';
  const direct=p.received+p.sent;
  return [p.alias,direct&&count(direct)+' 条群内互动',p.meetings&&count(p.meetings)+' 个共同日程'].filter(Boolean).join(' · ');
}

export function addPeople(graph:NebulaGraph,data:RelationSnapshot){
  const people=data.network;
  if(!people?.names.length||!people.owner)return;
  const owner:Node={id:'ME',kind:'person',label:people.owner,person:{...fields(),owner:true},count:0};
  const peers=people.names.map((label,i):Node=>({id:'P'+i,kind:'person',label,person:fields(),time:0}));
  const sizes=new Map<number,number>();
  for(const [,s,kind]of people.ties)if(kind==='calendar')sizes.set(s,(sizes.get(s)??0)+1);
  const latest=people.ties.reduce((t,[,s])=>Math.max(t,data.sources[s]?.[1]??0),0);
  const unique=new Set<string>();
  for(const [person,source,relation]of people.ties){
    const row=data.sources[source],peer=peers[person];
    if(!row||!peer||!row[0].startsWith(relation==='calendar'?'H':'G'))continue;
    const [ref,t]=row,key=person+'/'+ref;
    if(unique.has(key))continue;
    unique.add(key);
    const stats=peer.person!;
    const recent=1/(1+(latest-t)/(60*86400000));
    if(relation==='calendar'){
      stats.meetings++;
      stats.weight+=recent/Math.sqrt(sizes.get(source)??1);
    }else{
      if(relation.endsWith('_in'))stats.received++;
      else stats.sent++;
      stats.weight+=recent*(relation.startsWith('reply')?3:2);
    }
    peer.time=Math.max(peer.time??0,t);
    graph.edges.push({from:peer.id,to:ref,relation});
  }
  const groups=new Map<string,Node[]>();
  for(const peer of peers){
    if(!peer.time)continue;
    const same=groups.get(peer.label)??[];
    same.push(peer);
    groups.set(peer.label,same);
    graph.nodes.push(peer);
    graph.edges.push({from:owner.id,to:peer.id,relation:'collaborator'});
    owner.count!++;
  }
  for(const group of groups.values())if(group.length>1)group.forEach((node,i)=>{
    node.person!.alias='同名协作人 '+(i+1)+'/'+group.length;
  });
  if(owner.count)graph.nodes.push(owner);
}

export const rankedPeers=<T extends Node>(nodes:T[])=>nodes.filter(n=>n.person&&!n.person.owner)
  .sort((a,b)=>b.person!.weight-a.person!.weight||(b.time??0)-(a.time??0));

export type GraphView='people'|'topics';
export type PeerFilter='all'|'exchange'|'calendar';
export function matchesPeer(star:Node|Star,filter:PeerFilter){
  const p=star.person;
  return p&&!p.owner&&(filter==='all'||(filter==='exchange'?p.sent+p.received>0:p.meetings>0));
}
