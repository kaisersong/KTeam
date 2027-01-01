import {createHash} from 'node:crypto';
import {KTeamError} from '../errors.js';
import type {TeamStore} from './team-store.js';

type Outcome='succeeded'|'failed'|'cancelled';
type Status='executing'|'unknown'|Outcome;
export interface OperationRequest {
 module:'tool-approval'|'routine-return'|'daily-reply';
 operation:string;
 idempotencyKey:string;
 target:Record<string,unknown>;
 confirmation:Record<string,unknown>;
 authorizationGeneration:string|number;
 permissionRevision:string|number;
 expiresAt?:number;
 revoked?:boolean;
}
interface Evidence {
 status:Outcome;
 reference:string;
}
interface OperationBinding {
 id:string;
 module:OperationRequest['module'];
 operation:string;
 idempotencyKey:string;
 targetHash:string;
 confirmationHash:string;
 authorizationGeneration:string|number;
 permissionRevision:string|number;
}
interface Receipt extends OperationBinding {
 revision:number;
 status:Status;
 expiresAt:number|null;
 createdAt:number;
 updatedAt:number;
 latestReceipt:Evidence|null;
}
function canonical(value:unknown):unknown{
 if(Array.isArray(value))return value.map(canonical);
 if(value&&typeof value==='object')return Object.fromEntries(
  Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,v])=>[key,canonical(v)]));
 return value;
}
export function operationHash(value:unknown){
 return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
function binding(request:OperationRequest):OperationBinding{
 const {module,operation,idempotencyKey,authorizationGeneration,permissionRevision}=request;
 if(!idempotencyKey||!operation||[authorizationGeneration,permissionRevision].some(
  value=>typeof value==='string'?!value.trim():!Number.isSafeInteger(value)||value<0))
  throw new KTeamError('operation_receipt_invalid',409);
 return {id:'operation-receipt:'+operationHash([module,idempotencyKey]),module,operation,idempotencyKey,
  targetHash:operationHash(request.target),confirmationHash:operationHash(request.confirmation),
  authorizationGeneration,permissionRevision};
}
function sameOperation(row:Receipt,expected:OperationBinding){
 for(const key of Object.keys(expected) as (keyof OperationBinding)[])
  if(row[key]!==expected[key])throw new KTeamError('operation_receipt_conflict',409);
}

/** One durable claim per host operation. Callers retain responsibility for
 * authorizing a fresh request. A prior claim never grants execution rights. */
export class OperationReceipts {
 constructor(private readonly store:TeamStore){}
 get(request:OperationRequest):Receipt|null{
  const expected=binding(request),row=this.store.operation(expected.id);
  if(row)sameOperation(row,expected);
  return row;
 }
 begin(request:OperationRequest,at=Date.now()){
  return this.store.transaction(()=>{
   const prior=this.get(request);
   if(request.revoked)throw new KTeamError('operation_authorization_revoked',409);
   const expired=(until:number|null|undefined)=>until!=null&&(!Number.isSafeInteger(until)||until<=at);
   if(expired(request.expiresAt)||expired(prior?.expiresAt))throw new KTeamError('operation_authorization_expired',409);
   if(prior)return {reused:true,record:prior};
   const record:Receipt=this.store.saveOperation({...binding(request),expiresAt:request.expiresAt??null,
    createdAt:at,updatedAt:at,status:'executing',latestReceipt:null},0);
   return {reused:false,record};
  });
 }
 private update(request:OperationRequest,result:Evidence|null,observedRevision?:number):Receipt{
  return this.store.transaction(()=>{
   const row=this.get(request);
   if(!row)throw new KTeamError('operation_receipt_missing',409);
   if(row.status!=='unknown'&&row.status!=='executing'){
    if(result&&(row.status!==result.status||row.latestReceipt?.reference!==result.reference))
     throw new KTeamError('operation_receipt_conflict',409);
    return row;
   }
   if(row.status==='unknown'){
    if(!result)return row;
    if(row.revision!==observedRevision)throw new KTeamError('operation_reconcile_required',409);
   }
   return this.store.saveOperation({...row,status:result?.status??'unknown',latestReceipt:result,updatedAt:Date.now()},row.revision);
  });
 }
 complete(request:OperationRequest,result:Evidence){return this.update(request,result);}
 markUnknown(request:OperationRequest){return this.update(request,null);}
 // Only a host-side read of the original authority can resolve an uncertain effect.
 async reconcile(request:OperationRequest,observe:()=>Promise<Evidence|null>){
  const before=this.get(request);
  if(!before||before.status!=='unknown')return before;
  const result=await observe();
  return result?this.update(request,result,before.revision):before;
 }
}
