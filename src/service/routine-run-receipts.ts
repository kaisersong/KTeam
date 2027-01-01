import type {TeamStore} from './team-store.js';

// The scheduler owns the occurrence. A recovery can supply its result only via
// the persisted recovery chain. The room and thread alone do not identify a run.
export function routineAttempt(store:TeamStore,run:any){
 if(!run?.jobId||run.outcome!=='enqueued')return;
 const root=store.job(run.jobId);
 if(root?.trigger!=='routine'||root.originId!==run.id||root.roomId!==run.roomId||
    root.routine?.id!==run.routineId||root.routine.scheduledAt!==run.scheduledAt||
    root.routine.threadId!==run.threadId||!!root.routine.trial!==!!run.trial||
    root.routine.mode!==run.mode)return;
 let job=root,retryCount=0;
 const seen=new Set<string>();
 for(;;){
  const link=store.operation('work-recovery:'+job.id);
  if(!link?.jobId)break;
  const child=store.job(link.jobId);
  if(!child||child.trigger!=='recovery'||child.recoveryOf!==job.id||link.sourceJobId!==job.id||
     child.roomId!==run.roomId||child.originId!==run.id||child.routine?.id!==run.routineId||
     child.routine.botId!==root.routine.botId||child.routine.threadId!==run.threadId||
     child.routine.scheduledAt!==run.scheduledAt||child.routine.configVersion!==root.routine.configVersion||
     child.routine.mode!==root.routine.mode||!!child.routine.trial!==!!root.routine.trial||
     seen.has(child.id)||seen.size>=32)break;
  job=child;seen.add(job.id);retryCount++;
 }
 return {job,retryCount};
}

export function isRoutineAttempt(job:any){
 return !!job?.routine&&(job.trigger==='routine'||job.trigger==='recovery')&&
  typeof job.originId==='string'&&job.originId.startsWith('routine-run:');
}

/** Only a compact receipt is added to the existing run, never task content,
 * provider diagnostics, credentials, or a second queue. */
export function withRunReceipt(store:TeamStore,run:any,expectedJobId?:string){
 const attempt=routineAttempt(store,run);
 if(run.jobId&&(!attempt||expectedJobId&&expectedJobId!==attempt.job.id))return run;
 const job=attempt?.job;
 const threadId=run.threadId??(job?'routine-'+run.routineId:null);
 const source={roomId:run.roomId,threadId};
 const state=job?.stopResultUnknown||job?.routineReturn?.status==='unknown'?'unknown':job?.state??run.outcome;
 const result=job?.state==='delivered'?job.results?.at(-1):undefined;
 const receipt={
  source,returnTarget:source,state,attemptJobId:job?.id??null,retryCount:attempt?.retryCount??0,
  resultOwner:result?{jobId:job.id,botId:result.botId,messageId:result.messageId,taskRef:result.taskRef}:null,
  failureReturn:job?.routineReturn??null,
  stoppedChildren:run.stoppedChildren??[],
 };
 if(Object.entries(receipt).every(([key,value])=>JSON.stringify(run[key])===JSON.stringify(value)))return run;
 return {...run,...receipt};
}

// Called inside the job's own transaction, also for crash recovery and upgrades.
export function captureRunReceipt(store:TeamStore,job:any){
 if(!isRoutineAttempt(job))return;
 const run=store.operation(job.originId);
 if(!run||run.roomId!==job.roomId||run.routineId!==job.routine.id)return;
 if(run.attemptJobId===job.id&&run.state===job.state&&!job.routineReturn&&
    ['routing','running','waiting','queued','held'].includes(job.state))return;
 const next=withRunReceipt(store,run,job.id);
 if(next!==run)store.saveOperation(next,run.revision);
}
