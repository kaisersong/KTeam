import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import {isLocalLimit} from '../protocol/execution-failure.js';
import {operationHash,OperationReceipts,type OperationRequest} from './operation-receipts.js';
import {routineAttempt} from './routine-run-receipts.js';
import type {TeamStore} from './team-store.js';

function failureText(job:any){
 if(job.state==='unknown'||job.failure?.code?.endsWith('_unknown'))return '本次例行任务的执行结果待核对，已停止后续操作。';
 if(isLocalLimit(job.failure))return '本次例行任务未完成，已达到调用上限。';
 if(job.failure?.code==='model_request_rejected')return '本次例行任务未完成，模型服务拒绝了请求。';
 if(job.failure?.phase==='model')return '本次例行任务未完成，模型调用失败。';
 if(job.failure?.phase==='tool')return '本次例行任务未完成，工具执行失败。';
 return '本次例行任务未完成，请在本次运行记录中查看原因。';
}

function delivery(job:any,task:any){
 const threadId=job.routine.threadId??'routine-'+job.routine.id;
 if(task.roomId!==job.roomId||task.taskRef!==job.task?.taskRef||task.threadId!==threadId)
  throw new KTeamError('routine_scope_changed',409);
 const target={roomId:job.roomId,threadId,taskRef:task.taskRef};
 const eventId='msg_'+operationHash(['routine-stop',job.originId,job.id,target]).slice(0,32);
 const request:OperationRequest={module:'routine-return',operation:'stop',idempotencyKey:job.id,
  target,confirmation:{eventId,runId:job.originId,jobId:job.id,botId:job.routine.botId},
  authorizationGeneration:job.routine.configVersion,permissionRevision:job.scopeRevision};
 return {target,eventId,request};
}
function currentOwner(store:TeamStore,job:any){
 const attempt=routineAttempt(store,store.operation(job.originId));
 if(!attempt||attempt.job.id!==job.id||attempt.job.roomId!==job.roomId||
    attempt.job.task?.taskRef!==job.task?.taskRef||attempt.job.routine.threadId!==job.routine.threadId||
    attempt.job.routine.botId!==job.routine.botId||attempt.job.routine.configVersion!==job.routine.configVersion||
    attempt.job.scopeRevision!==job.scopeRevision)
  throw new KTeamError('routine_scope_changed',409);
 return attempt.job;
}
function confirmed(task:any,eventId:string,target:{roomId:string;threadId:string;taskRef:string}){
 return task?.headId===eventId&&task.roomId===target.roomId&&task.threadId===target.threadId&&
  task.taskRef===target.taskRef&&['halted','cancelled'].includes(task.state);
}

// A stop event is already part of the task protocol. Carry the bounded reason
// there instead of appending retries, diagnostics or a second chat message.
export async function returnRoutineFailure(upstream:Upstreams,store:TeamStore,job:any,task:any){
 const receipts=new OperationReceipts(store);
 const {target,eventId,request}=delivery(job,task);
 const record=(status:'executing'|'unknown'|'succeeded')=>{
  const current=currentOwner(store,job);
  current.routineReturn={eventId,taskRef:task.taskRef,status};
  store.save(current);
  job.routineReturn=current.routineReturn;
 };
 const claim=store.transaction(()=>{
  const current=currentOwner(store,job);
  const prior=receipts.get(request);
  if(prior)return prior;
  if(!['running','routing','unknown','blocked'].includes(current.state))
   throw new KTeamError('routine_scope_changed',409);
  const result=receipts.begin(request);
  if(result.reused)return result.record;
  record('executing');
  return null;
 });
 if(claim){
  if(claim.status!=='succeeded')await reconcileRoutineReturn(store,job,task);
  return;
 }
 const body=failureText(job);
 try{
  const response=await upstream.aimp(job.roomId,'event',{id:eventId,...target,
   targetEvent:{id:task.headId,hash:task.headHash},act:'stop',body,payload:{kind:'task.stop@1',must_understand:true,reason:body}});
  if(!confirmed(response.task,eventId,target))throw new KTeamError('routine_return_unknown',409);
  store.transaction(()=>{
   receipts.complete(request,{status:'succeeded',reference:eventId});
   record('succeeded');
  });
 }catch{
  store.transaction(()=>{receipts.markUnknown(request);record('unknown');});
  // A lost response may hide an accepted stop. Only read from the original broker.
  const snapshot=await upstream.aimp(job.roomId,'tasks').catch(()=>undefined);
  const original=(snapshot?.tasks as any[]|undefined)?.find(item=>item.taskRef===task.taskRef);
  if(original)await reconcileRoutineReturn(store,job,original);
 }
}

export async function reconcileRoutineReturn(store:TeamStore,job:any,task:any){
 const receipts=new OperationReceipts(store);
 const {eventId,request,target}=delivery(job,task);
 const prior=receipts.get(request);
 if(!prior||job.routineReturn?.eventId!==eventId)return;
 if(prior.status==='executing')receipts.markUnknown(request);
 const observed=await receipts.reconcile(request,async()=>confirmed(task,eventId,target)?{status:'succeeded',reference:eventId}:null);
 store.transaction(()=>{
  const current=currentOwner(store,job);
  if(current.routineReturn?.eventId!==eventId)return;
  const status=observed?.status==='succeeded'?'succeeded':'unknown';
  if(current.routineReturn.status!==status){
   current.routineReturn={...current.routineReturn,status};store.save(current);
  }
  job.routineReturn=current.routineReturn;
 });
}
