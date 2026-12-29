import {AsyncLocalStorage} from 'node:async_hooks';
import type {WorkInsights} from '../service/insights/collector.js';
import type {Purpose} from '../protocol/work-insights.js';
const owner=new AsyncLocalStorage<WorkInsights>();
export function withInsightOwner<T>(host:WorkInsights,work:()=>T){return owner.run(host,work);}
export type InsightContext={insightAgent?:string|null;insightPurpose?:Purpose;insightRetry?:boolean;insightProbe?:true};
type Start={kind:string;retry:boolean;adapter:string};
export function usageMeter(context:InsightContext,route:()=>string|undefined){
 const host=owner.getStore();
 if(!host?.running||context.insightProbe)return;
 let fallback=context.insightRetry===true;
 return ({kind,retry}:Start)=>{
  const purpose=kind==='embedding'?'embedding':kind==='distill'?'memory':
   context.insightPurpose??(kind==='routing'?'routing':kind==='chat'?'dialog':'other');
  const second=fallback&&kind!=='embedding'&&kind!=='distill';
  if(second)fallback=false;
  return host.begin({
   purpose,retry:retry||second,agent:kind==='embedding'?null:context.insightAgent,
   model:kind==='embedding'?undefined:route(),
  });
 };
}
