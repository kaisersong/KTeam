import {addCounts,outcomes,reasons,zeroes} from '../../../../src/protocol/work-insights';
import type {Results,Usage,WorkInsightsSnapshot,WorkSummary} from '../../../../src/protocol/work-insights';
export type View=WorkInsightsSnapshot;
export const rangeNames={today:'今天',week:'近 7 天',month:'近 30 天',quarter:'近 90 天',all:'启用以来'};
export const sourceNames={personal:'我发起',proactive:'小K主动',scheduled:'计划任务',collaboration:'其他协作'};
export const subjectNames={answers:'问答检索',writing:'撰写整理',analysis:'数据分析',development:'开发运维',
 files:'文件处理',schedule:'日程提醒',messages:'消息沟通',unknown:'未分类'};
export const resultNames={success:'成功',partial:'部分完成',failed:'失败',unverified:'待核实',cancelled:'取消'};
export const reasonNames={model:'模型响应',tool:'工具执行',permission:'权限限制',connection:'连接异常',handoff:'协作交接',other:'其他原因'};
export const purposeNames={dialog:'对话执行',routing:'路由判断',proactive:'主动研判',memory:'摘要记忆',voice:'语音协作',
 screen:'看屏问答',aimp:'AIMP Network',embedding:'向量检索',other:'其他推理'};
export const number=(n:number|null|undefined)=>n==null?'—':n.toLocaleString('zh-CN');
export const percent=(n:number,d:number)=>d>0?(100*n/d).toLocaleString('zh-CN',{maximumFractionDigits:2})+'%':'—';
export const tokens=(r:Usage)=>r.reported?r.input+r.output:null;
export const cached=(r:Usage)=>r.reads?r.cached:null;
export const ratio=(r:Usage)=>percent(r.cached,r.eligible);
export const coverage=(n:number,d:number)=>d?number(n)+' / '+number(d):'—';
export function total(rows:WorkSummary[]):Results{
 const keys=[...outcomes,...reasons];
 const value=zeroes(keys);
 for(const row of rows)addCounts(keys,value,row);
 return value;
}
export function stamp({version,generation,ownerEpoch,instanceId}:View){return {version,generation,ownerEpoch,instanceId};}
export function at(value:number,zone:string){
 return new Intl.DateTimeFormat('zh-CN',{timeZone:zone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(value);
}
