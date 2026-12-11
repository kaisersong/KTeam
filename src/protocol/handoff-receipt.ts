import {createHash} from 'node:crypto';

/** Delivery, execution, failure and artifacts stay separate. A sent request is not execution. */
export type HandoffPhase='delivered'|'executed'|'failed'|'artifact';
export type HandoffRecovery='resume'|'interrupted';

export interface HandoffMemberReceipt{
 botId:string;
 jobId?:string;
 phase:HandoffPhase;
 state?:string;
 requestMessageId?:string;
 reason?:string;
 artifactCount?:number;
}

export interface HandoffReceipt{
 operationId:string;
 recovery:HandoffRecovery;
 members:HandoffMemberReceipt[];
}

const executed=new Set(['running','waiting','routing','stopping','delivered']);
const failed=new Set(['blocked','stopped','cancelled','unknown']);

export function handoffMemberPhase(input:{dispatched:boolean;state?:string;calls?:number;hasTask?:boolean;hasReceipt?:boolean;artifactCount?:number}):HandoffPhase{
 const state=input.state??'';
 if(!input.dispatched||failed.has(state)||state==='delivered'&&!input.hasReceipt)return 'failed';
 if((input.artifactCount??0)>0)return 'artifact';
 if(input.hasReceipt||(input.calls??0)>0||input.hasTask||executed.has(state))return 'executed';
 return 'delivered';
}

export function handoffPhaseLabel(phase:HandoffPhase,state?:string){
 if(phase==='delivered')return '已送达';
 if(phase==='failed')return '失败';
 if(phase==='artifact')return '已有产物';
 return state==='delivered'?'已执行':'执行中';
}

export function handoffRecoveryMarker(op:{id:string;children?:{botId?:string;jobId?:string;requestMessageId?:string}[];dispatchFailures?:{botId?:string}[]}){
 return createHash('sha256').update(JSON.stringify({
  id:op.id,
  children:(op.children??[]).map(child=>({botId:child.botId??'',jobId:child.jobId??'',requestMessageId:child.requestMessageId??''})),
  dispatchFailures:(op.dispatchFailures??[]).map(failure=>failure.botId??''),
 })).digest('hex');
}

export function handoffRestartDecision(job:{currentHandoffId?:string;state?:string;reason?:string}|null|undefined,op:{id?:string;status?:string;recoveryMarker?:string;children?:unknown[];dispatchFailures?:unknown[]}|null|undefined):'leave'|'resume'|'park'|'interrupt'{
 if(!job||!op?.id||job.currentHandoffId!==op.id)return 'leave';
 if(['returned','cancelled','failed','interrupted'].includes(op.status??''))return 'leave';
 const restarted=job.state==='unknown'&&job.reason==='host_restarted_result_unknown';
 if(!restarted)return 'leave';
 const marked=op.recoveryMarker===handoffRecoveryMarker(op as {id:string;children?:{botId?:string;jobId?:string;requestMessageId?:string}[];dispatchFailures?:{botId?:string}[]});
 if(marked&&['parked','parking','resuming'].includes(op.status??''))return 'resume';
 if(marked&&op.status==='waiting')return 'park';
 return 'interrupt';
}
