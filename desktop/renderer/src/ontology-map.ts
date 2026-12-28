import {domainTags,graphTags,subjectTags,unclassified} from '../../../src/ontology/domain-tags.js';
import {expandNebula,type NebulaSnapshot} from '../../../src/ontology/nebula.js';
import {entityKey} from '../../../src/ontology/mentions.js';
import type {OntologyMap} from '../../../src/ontology/home.js';
import type {Candidate} from '../../../src/ontology/types.js';
import type {NebulaGraph} from './ontology-nebula-model.js';
import type {RelationSnapshot} from '../../../src/ontology/relation-types.js';

type Preview={nebula?:NebulaSnapshot;candidates:Candidate[]};

export function previewTags({nebula,candidates}:Preview){
  const excerpts=new Map(candidates.map(row=>[row.term,row.excerpt]));
  const tags=new Map<string,string[]>();
  if(nebula){
    const labels=graphTags(nebula.topics,nebula.links,excerpts);
    nebula.topics.forEach((term,i)=>tags.set(term,labels[i]!));
  }
  const other=candidates.filter(item=>!tags.has(item.term));
  const inferred=subjectTags(other.map(item=>item.term),other.map(item=>domainTags(item.term,item.excerpt)));
  other.forEach((item,i)=>tags.set(item.term,inferred[i]!));
  return tags;
}

// An authorized projection, a preview or an opened snapshot supplies source edges.
// Approved knowledge adds its own classifications without granting source access.
export function ontologyGraph(home?:OntologyMap,snapshot?:NebulaSnapshot,labels?:Map<string,string[]>,saved?:RelationSnapshot):NebulaGraph {
  const graph:NebulaGraph=snapshot?expandNebula(snapshot):saved?relationGraph(saved):{nodes:[],edges:[]};
  const topics=new Map<string,NebulaGraph['nodes'][number]>();
  const byKey=new Map<string,NebulaGraph['nodes'][number]|undefined>();
  if(snapshot||saved){
    const tags=snapshot?labels??previewTags({nebula:snapshot,candidates:[]}):undefined;
    for(const node of graph.nodes)if(node.kind==='topic'){
      if(tags)node.tags=tags.get(node.label);
      topics.set(node.label,node);
      const key=entityKey(node.label);
      byKey.set(key,byKey.has(key)?undefined:node);
    }
  }
  const tagIds=new Map<string,string>();
  for(const {term,tags} of home?.topics??[]){
    let topic=topics.get(term)??byKey.get(entityKey(term));
    if(!topic){
      topic={kind:'topic',id:'T'+topics.size,label:term};
      graph.nodes.push(topic);
      topics.set(term,topic);
    }
    // Keep the original names for both links. Only join unambiguous aliases.
    topic.storedTerm=term;
    const merged=new Set([...(topic.tags??[]),...tags]);
    if(merged.size>1)merged.delete(unclassified);
    topic.tags=[...merged];
    for(const tag of tags){
      if(tag===unclassified)continue;
      let id=tagIds.get(tag);
      if(!id){
        id='D'+tagIds.size;
        graph.nodes.push({kind:'tag',id,label:tag});
        tagIds.set(tag,id);
      }
      graph.edges.push({from:topic.id,to:id,relation:'auto_tag'});
    }
  }
  return graph;
}

export function relationGraph(data:RelationSnapshot):NebulaGraph{
  const {topics,sources,links}=data;
  const tags=graphTags(topics,links),counts=topics.map(()=>0);
  const edges=links.map(([t,s,relation])=>{
    counts[t]=counts[t]!+1;
    return {from:'T'+t,to:sources[s]![0],relation};
  });
  const nodes:NebulaGraph['nodes']=topics.map((label,i)=>({id:'T'+i,label,kind:'topic',count:counts[i],tags:tags[i]}));
  for(const [id,time,origin]of sources){
    const kind=id.startsWith('G')?'message':id.startsWith('H')?'meeting':'document';
    const label=origin+' · '+(kind==='message'?'群消息 ':kind==='meeting'?'会议日程 ':'文档 ')+id;
    nodes.push({id,label,kind,time});
  }
  return {nodes,edges};
}

export function taggedGraph(graph:NebulaGraph,tag:string):NebulaGraph{
  if(!tag)return graph;
  const visible=new Set(graph.nodes.filter(n=>n.kind==='topic'&&n.tags?.includes(tag)).map(n=>n.id));
  const edges=graph.edges.filter(edge=>visible.has(edge.from));
  for(const edge of edges)visible.add(edge.to);
  return {nodes:graph.nodes.filter(n=>visible.has(n.id)),edges};
}
