import {activityEventLabel} from './activity-records.js';

const activeStates = new Set(['queued', 'routing', 'running', 'waiting', 'stopping']);

type Work = {id:string;roomId:string;state:string;activeBotId?:string;toolTrace?:{name?:string;type?:string;state?:string}[]};
export type WorkAttention = {id:string;roomId:string;jobId?:string;workJobId?:string;rootJobId?:string;relatedJobIds?:string[];toolName?:string;question?:string};
export const attentionJobIds = (item:Pick<WorkAttention,'jobId'|'workJobId'|'rootJobId'|'relatedJobIds'>) =>
 [item.jobId,item.workJobId,item.rootJobId,...(item.relatedJobIds??[])].filter((id):id is string=>!!id);
export const workAttentionLabel = (item: WorkAttention) =>
 item.toolName ? '等待你批准' : item.question ? '等待你回复' : '等待你处理';

export function conversationWork<T extends Work>(roomId:string,jobs:T[],attention:WorkAttention[]) {
 const byJob = new Map<string,WorkAttention>();
 for(const item of attention)for(const id of attentionJobIds(item))if(!byJob.has(id))byJob.set(id,item);
 return jobs.filter(job=>job.roomId===roomId&&activeStates.has(job.state))
  .map(job=>{
   const pending=byJob.get(job.id);
   const latest=[...(job.toolTrace??[])].reverse().find(event=>event.name&&event.state!=='failed'&&(!event.type||event.type==='model_request_started'));
   const progress=pending||job.state!=='running'||!latest?.name?undefined:
    latest.name==='model_request_started'?'正在等待模型响应':activityEventLabel({id:'',name:latest.name,state:latest.state??'',previewTruncated:false});
   return {job,attention:pending,progress:progress===latest?.name?undefined:progress};
  })
  .sort((a,b)=>Number(!!b.attention)-Number(!!a.attention));
}

export const activeWorkLabels:Record<string,string>={queued:'等待执行',routing:'正在安排',running:'正在运行',waiting:'等待结果',stopping:'正在停止'};

export function stageStatus(stage:{witness?:string;review?:{decision:string};requests:{state:string;evidence?:unknown}[]}) {
 if(stage.review?.decision==='pass')return '已通过';
 if(stage.review?.decision==='rework')return '需返工';
 if(stage.witness)return '待验收';
 if(stage.requests.some(item=>item.state==='unknown'))return '结果待核对';
 if(stage.requests.some(item=>item.evidence))return '部分已提交';
 if(stage.requests.some(item=>['blocked','cancelled','stopped'].includes(item.state)))return '交付受阻';
 return '等待交付';
}
