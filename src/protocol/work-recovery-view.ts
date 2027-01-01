type RecoveryCandidate = {
 id:string;
 roomId:string;
 state:string;
 reason?:string;
 trigger?:string;
 groupResponse?:unknown;
 groupInput?:unknown;
 afterJobId?:string;
 needsReview?:boolean|number;
};
type RecoveryView={jobId?:string;memberApprovalExpired?:boolean;approvalExpired?:boolean};

const background = new Set(['assistant-notice','peer','assistant-relay','followup','regenerate','group-response']);
const interrupted = new Set(['blocked','unknown','stopped']);

export type RecoveryLink = {id:string; state:string};

export function continuationText(next:RecoveryLink) {
 const state=next.state;
 const summary=state==='delivered'?'已提交答复':state==='noop'?'已结束':
   state==='waiting'?'在等待处理':state==='blocked'?'也受阻了':
   state==='unknown'?'的结果待核对':state==='stopped'||state==='cancelled'?'已停止':
   state==='queued'||state==='held'?'在排队':state==='running'||state==='routing'?'正在进行':'状态请在详情核对';
 return '后续工作'+summary+' · '+next.id.slice(-8).toUpperCase();
}

// Only user-facing, known reasons leave this projection.
export function workInterruption(reason?:string){
 switch(reason){
  case 'group_plan_invalid':return '群聊分工未通过校验，尚未派发任务。';
  case 'group_dependency_cycle':return '成员分工相互依赖，暂时无法执行。';
  case 'routing_invalid':
  case 'routing_response_invalid':return '未能选定处理成员，请核对群成员和分工。';
  case 'group_dependency_failed':return '前一步未完成，请先查看相关工作。';
 }
}
const dispatchedDiscussion = (job:RecoveryCandidate) => job.state==='noop'&&job.reason==='group_discussion_dispatched';

export function dependentWork(job:RecoveryCandidate) {
 return ['queued','held'].includes(job.state)&&typeof job.afterJobId==='string';
}

/** Receipts and dependent messages do not own the current conversation work. */
export function latestWorkRoot<T extends RecoveryCandidate>(jobs:readonly T[],keepReview?:(prior:T,discussions:readonly T[])=>boolean):T|undefined {
 const roots=jobs.filter(job=>!job.groupResponse&&!job.groupInput&&!dependentWork(job)&&!background.has(job.trigger??''));
 const latest=roots[0];
 if(!latest||!dispatchedDiscussion(latest))return latest;
 const prior=roots.find(job=>!dispatchedDiscussion(job));
 // A progress reply can be newer than the owner's blocked summary. Only look
 // past consecutive discussions, never past a different unit of work.
 if(prior&&(prior.state==='blocked'||prior.state==='delivered'&&prior.needsReview)&&keepReview?.(prior,roots.slice(0,roots.indexOf(prior))))return prior;
 // A discussion can finish while an interrupted workflow still owns queued messages.
 return prior&&interrupted.has(prior.state)&&jobs.some(job=>job.roomId===prior.roomId&&dependentWork(job)&&job.afterJobId===prior.id)?prior:latest;
}

/** Require both the current root and a matching recovery projection from the host. */
export function currentRecoveryJob<T extends RecoveryCandidate>(roomId:string|undefined,jobs:readonly T[],recovery?:RecoveryView|null):T|undefined{
 if(!roomId||!recovery?.jobId)return;
 const job=latestWorkRoot(jobs.filter(job=>job.roomId===roomId),prior=>
  (recovery.memberApprovalExpired===true||recovery.approvalExpired===true)&&recovery.jobId===prior.id);
 if(job?.id===recovery.jobId&&(interrupted.has(job.state)||
    job.state==='delivered'&&job.needsReview&&recovery.memberApprovalExpired===true))return job;
}

export function confirmedManualWorkStop(job?:{stopNotice?:{confirmed?:boolean;cause?:string}}){
 return job?.stopNotice?.confirmed===true&&job.stopNotice.cause==='manual';
}

/** Phone notice uses the same root as the desktop. The newest job is not the root. */
export function mobileRecoveryNotice<T extends RecoveryCandidate>(roomId:string|undefined,work?:{jobs?:readonly T[];recovery?:RecoveryView|null}|null):T|undefined{
 if(!work?.jobs)return;
 return currentRecoveryJob(roomId,work.jobs,work.recovery);
}
