import type {Relation,RelationSnapshot} from '../../../src/ontology/relation-types.js';
import {relationGraph} from './ontology-map.js';

export const linkNames:Record<Relation,string>={mentions:'提及',defines:'定义',discusses:'讨论',decision_hint:'决策线索',commitment_hint:'承诺线索'};
type Support={ref:string;at:number;label:string;provider:string;role:Relation};
const rank:Record<Relation,number>={defines:5,decision_hint:4,commitment_hint:3,discusses:2,mentions:1};
export function summarizeRelations(data:RelationSnapshot){
  const graph=relationGraph(data);
  const topics=data.topics.map((term,i)=>({
    term,id:graph.nodes[i]!.id,tags:graph.nodes[i]!.tags??[],at:0,messages:0,meetings:0,documents:0,
    definitions:0,decisions:0,commitments:0,proof:[] as Support[],
  }));
  for(const [topic,source,role]of data.links){
    const [ref,at,provider]=data.sources[source]!,row=topics[topic]!;
    const node=graph.nodes[data.topics.length+source]!;
    row.at=Math.max(row.at,at);
    row[ref.startsWith('G')?'messages':ref.startsWith('H')?'meetings':'documents']++;
    if(role==='defines')row.definitions++;
    if(role==='decision_hint')row.decisions++;
    if(role==='commitment_hint')row.commitments++;
    row.proof.push({ref,at,label:node.label,provider,role});
  }
  for(const topic of topics)topic.proof.sort((a,b)=>rank[b.role]-rank[a.role]||b.at-a.at);
  const rows=topics.sort((a,b)=>b.at-a.at||b.proof.length-a.proof.length);
  return {rows,graph};
}
export type Summary=ReturnType<typeof summarizeRelations>;
export type SummaryRow=Summary['rows'][number];

export function knowledgeOrder(a:SummaryRow,b:SummaryRow){
  // Lead with actual definitions and corroborating sources. Volume alone
  // cannot turn an ordinary mention into an agreed rule.
  const score=(s:SummaryRow)=>Number(s.definitions>0)*4+Number(s.messages>0&&s.meetings>0)*2+
    Number(s.decisions+s.commitments>0);
  return score(b)-score(a)||b.definitions-a.definitions||b.at-a.at||b.proof.length-a.proof.length;
}
export function sourceCounts(row:SummaryRow){
  const count=(n:number)=>n.toLocaleString('zh-CN');
  return [row.messages&&count(row.messages)+' 条群消息',row.meetings&&count(row.meetings)+' 场会议',
    row.documents&&count(row.documents)+' 份文档'].filter(Boolean).join(' · ');
}

export function reviewCoverage(total:number,checked:{messages:number;meetings:number}){
  const n=checked.messages+checked.meetings;
  if(!n)return '';
  return n<total?'小 K 已从 '+total.toLocaleString('zh-CN')+' 条关联记录中自动核对 '+n+' 条原文。':
    '小 K 已自动核对全部 '+n+' 条原文。';
}
