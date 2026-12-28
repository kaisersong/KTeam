import { readKSwarmOwnedDshServiceScope } from './kswarm-service.js';
import type { KSwarmDshAdmission } from '../../src/runtime/conversation-activity/owned-kswarm-business.js';
import { readOriginalDshBudgetRuntimeBinding } from './harness-optimization-service.js';
import { readOriginalMainDshAdmissionDatabase } from './main-dsh-bootstrap-authority.js';
import type { AuthorityDatabase, OriginalAdmissionDatabaseBundle } from './protected-authority-database-types.js';
import { readOriginalMainDshControl } from './main-dsh-control-source.js';
import {
  DSH_A_AUTHORITY_DIGEST, DSH_A_AUTHORITY_FUNCTION, DSH_A_AUTHORITY_OPERATION_FUNCTION,
} from '../../src/runtime/multi-agent/dsh-admission-authority-data.js';
import { createKnownDirectoryWriterFence } from '../../src/runtime/verification/known-directory-writer-fence.js';
import {
  assertOrdinarySourceWriterRoute, observeOrdinarySQLiteWriter,
} from '../../src/runtime/verification/ordinary-source-writer-observation.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { readCapturedGroupsSchema } from '../../src/runtime/verification/groups-source-schema.js';
import { captureIpcData } from './ipc-data-snapshot.js';
import {
  DSH_A_DIGEST, DSH_A_FUNCTION, dshAJson, dshAFields, type DshARecord,
} from '../../src/runtime/multi-agent/dsh-admission-data.js';
import { createIntrinsicSet } from '../../src/runtime/verification/intrinsic-async-collection.js';
import { retainSourceErrorTails } from '../../src/runtime/verification/source-error-tails.js';
import { assertStandardIpcPromise } from '../../src/runtime/verification/native-ipc-promise.js';
import {
  agentRunState, type AgentActivityRun, type AgentActivityMember,
} from '../../src/runtime/conversation-activity/agent-runs.js';
import type {
  DesktopAgentSnapshot, DesktopMultiAgentGroup, MultiAgentContent, MultiAgentContentPage,
  MultiAgentDrainedBatch, MultiAgentDurableEvent, MultiAgentEventKind,
  MultiAgentManagedResource, MultiAgentMessage, MultiAgentOperation, MultiAgentPage,
  MultiAgentRootBinding, MultiAgentSender, MultiAgentControlResult,
  WorkspaceExecutionAuthorizationRow, ApprovalRequestOperation, MultiAgentApprovalStatus,
  MultiAgentApprovalReason,
} from '../shared/multi-agent-types.js';
import { encodeMultiAgentRow } from '../../src/runtime/multi-agent/row-codec.js';
import {
  MAX_CONTENT_BYTES, APPROVAL_STATUSES, APPROVAL_REASONS, boundedString, safeInteger,
  captureApprovalOperation, captureApprovalOperationForWrite, captureWorkspaceAuthorization,
  approvalEvent, captureApprovalEvent,
} from '../../src/runtime/multi-agent/approval-records.js';
import {
  aApply, aDescriptor, aOwn, aProto, aFreeze, aProxy, aPromise, aArray, APromise, aThen, aWG,
  aWS, aSync, aFreezeData, aFail,
} from './desktop-admission/intrinsics.js';
import type {
  DshClaimedCommandView, DshGithubReadAuthority, DshDesktopState,
  DshAssessmentRequestView, DshDraftSourceBodyView, DshUserBudgetAudience,
  DshBudgetObservationAudience, DshAutoAdmissionWindowView, DshDraftAdmissionRequestView,
  DshAdmissionPlan, DshDomainMetadata,
} from './desktop-admission/contracts.js';
import { createFrameReader } from './desktop-admission/frames.js';
import { createAdmissionServices } from './desktop-admission/services.js';
import { createDraftActions } from './desktop-admission/draft.js';
import { createOwnerReceipts } from './desktop-admission/owner-receipts.js';
import { createAdmissionActions } from './desktop-admission/admission.js';
import { createWindowActions } from './desktop-admission/windows.js';
import { createBrokerControl } from './desktop-admission/broker-control.js';
import { createCommandActions } from './desktop-admission/commands.js';
import { createGithubSourceActions } from './desktop-admission/github-source.js';
import { createControlActions } from './desktop-admission/apply-control.js';
import { createAssessmentActions } from './desktop-admission/assessments.js';
import { createPolicyActions } from './desktop-admission/policy.js';
import { createAdmissionSetup } from './desktop-admission/setup.js';
import { createPlanViews } from './desktop-admission/plan-views.js';
import { createBudgetViews } from './desktop-admission/budget-views.js';
import { createSourceViews } from './desktop-admission/source-views.js';
import { createAssessmentViews } from './desktop-admission/assessment-views.js';
import { createDesktopViews } from './desktop-admission/desktop-views.js';

const TABLES = ['groups', 'agents', 'events', 'messages', 'contents', 'operations', 'root_turns', 'managed_resources', 'activity_runs', 'activity_members'] as const;
const ACTIVITY_RUN_SCHEMA = `CREATE TABLE IF NOT EXISTS activity_runs(run_id TEXT PRIMARY KEY,group_id TEXT NOT NULL REFERENCES groups(group_id),data_json TEXT NOT NULL,logical_bytes INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS activity_members(run_id TEXT NOT NULL REFERENCES activity_runs(run_id),member_id TEXT NOT NULL,group_id TEXT NOT NULL REFERENCES groups(group_id),data_json TEXT NOT NULL,logical_bytes INTEGER NOT NULL,PRIMARY KEY(run_id,member_id));`;
type Table = typeof TABLES[number];
type SqlValue = string | number | null;
interface JsonRow { data_json: string; logical_bytes: number }
export interface MultiAgentThreadBinding {
  threadId: string; profileId: string; workspaceId: string; cwd: string;
  activeGroupId?: string | null; threadRevision?: number;
  pendingApprovalCount?: number;
  deleteState?: 'none' | 'delete_pending' | 'deleted';
  deletionReceipt?: ThreadDeletionReceipt;
}
export interface ThreadDeletionReceipt {
  operationId: string; requestHash: string; actorId: string; bootId: string; expectedRevision: number; startedAt: number;
  result: MultiAgentControlResult;
}

export {encodeMultiAgentRow} from '../../src/runtime/multi-agent/row-codec.js';

export function truncateMultiAgentText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return { text, truncated: false };
  return { text: new TextDecoder().decode(bytes.subarray(0, maxBytes), { stream: true }), truncated: true };
}

export {captureApprovalOperationForWrite} from '../../src/runtime/multi-agent/approval-records.js';

export interface FinalizeApprovalInput {
  groupId: string; approvalId: string; bootId: string; status: Exclude<MultiAgentApprovalStatus, 'pending'>;
  reason?: MultiAgentApprovalReason; decisionOperation?: MultiAgentOperation;
}

const WORKSPACE_AUTHORIZATION_SQL = `CREATE TABLE workspace_execution_authorizations (
  profile_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
  permission_revision INTEGER NOT NULL CHECK (typeof(permission_revision) = 'integer' AND permission_revision BETWEEN 0 AND 9007199254740991),
  execution_allowed INTEGER NOT NULL CHECK (execution_allowed IN (0, 1)), updated_at INTEGER NOT NULL, actor_id TEXT,
  last_receipt_json TEXT CHECK (last_receipt_json IS NULL OR json_valid(last_receipt_json)), PRIMARY KEY (profile_id, workspace_id));`;
const APPROVAL_INDEX_SQL = `CREATE INDEX operations_approval_requests ON operations (
  group_id, json_extract(data_json, '$.result.approval.bootId'), operation_id) WHERE json_extract(data_json, '$.command') = 'approval_request';`;
const THREAD_DELETION_COLUMNS = ["delete_state TEXT NOT NULL DEFAULT 'none' CHECK(delete_state IN ('none','delete_pending','deleted'))", 'delete_json TEXT'];
const APPROVAL_COUNT_COLUMN = 'pending_approval_count INTEGER NOT NULL DEFAULT 0 CHECK (pending_approval_count >= 0)';
const PRESENTATION_RESERVATION_INDEX_SQL = `
  CREATE UNIQUE INDEX IF NOT EXISTS operations_presentation_ordinal ON operations(group_id,json_extract(data_json,'$.presentationReservation.ordinal')) WHERE json_extract(data_json,'$.presentationReservation.ordinal') IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS operations_presentation_agent ON operations(group_id,json_extract(data_json,'$.presentationReservation.agentId')) WHERE json_extract(data_json,'$.presentationReservation.agentId') IS NOT NULL;
`;
const PRESENTATION_RESERVATION_INDEX_NAMES = new Set(['operations_presentation_ordinal', 'operations_presentation_agent']);
/** Keep quoted JSON paths/literals case- and whitespace-sensitive. */
function schemaSql(sql: string): string {
  return (sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|[^\s'"]+/g) ?? []).map(token => token.startsWith("'") ? token
    : token.replace(/^"|"$/g, '').toLowerCase()).join('').replace(/;$/, '').replace(/^create(table|index|uniqueindex)ifnotexists/, 'create$1');
}

interface KnownMultiAgentBodies {
  claimBootOwnership(pid?:number):void;
  settleBootOwnership():void;
  reconcileAgentResources(groupId:string):void;
  transaction<T>(action:(port:DesktopMultiAgentMutationPort)=>T):T;
  registerThread(binding:MultiAgentThreadBinding):void;
  initializeWorkspaceAuthorization(domain:{ profileId: string; workspaceId: string }):WorkspaceExecutionAuthorizationRow;
  compareAndSetWorkspaceAuthorization(input:{ profileId: string; workspaceId: string; expectedPermissionRevision: number; next: WorkspaceExecutionAuthorizationRow }):boolean;
  beginThreadDeletion(threadId:string,receipt:ThreadDeletionReceipt):void;
  updateThreadDeletion(threadId:string,operationId:string,result:MultiAgentControlResult):void;
  deleteThreadHistory(threadId:string,operationId:string):void;
  createGroup(threadId:string,permissionRevision?:number):DesktopMultiAgentGroup;
  putGroup(group:DesktopMultiAgentGroup,control?:boolean):void;
  clearActiveGroup(threadId:string,expectedGroupId:string):void;
  putAgent(groupId:string,input:Pick<DesktopAgentSnapshot, 'id' | 'parentId' | 'taskName' | 'canonicalName' | 'depth' | 'status' | 'turn'> & Partial<DesktopAgentSnapshot>,control?:boolean):DesktopAgentSnapshot;
  appendEvent(groupId:string,input:{ kind: MultiAgentEventKind; agentId: string; payload: Record<string, unknown>; turnId?: string }):MultiAgentDurableEvent;
  createActivityRun(input:Pick<AgentActivityRun, 'runId' | 'groupId' | 'kind' | 'originId' | 'rootTaskId'>):AgentActivityRun;
  putActivityMember(member:AgentActivityMember):void;
  confirmActivityRootTerminal(runId:string,proof:NonNullable<AgentActivityRun['rootTerminal']>):void;
  markActivityRunUnknown(runId:string,code:string):void;
  finalizeActivityRun(runId:string):AgentActivityRun | null;
  sendMessage(groupId:string,input:{ sender: MultiAgentSender; receiverId: string; text: string; kind?: MultiAgentMessage['kind']; contentId?: string; truncated?: boolean;bodyUnavailable?:true },settlement?:boolean):MultiAgentMessage;
  rerouteClosedHandoffs(groupId:string,agentId:string):void;
  drainInput(groupId:string,receiverId:string,turnId:string,maxBytes?:number):MultiAgentDrainedBatch;
  confirmApplied(groupId:string,claimId:string,turnId:string):void;
  returnClaim(groupId:string,claimId:string,expectedTurnId?:string):void;
  putContent(groupId:string,agentId:string,text:string,settlement?:boolean,unavailable?:{status: DesktopAgentSnapshot['status']}):MultiAgentContent;
  deleteUnreferencedContent(groupId:string,contentId:string):void;
  reservePresentationOrdinal(input:{groupId:string;operationId:string;requestHash:string;agentId:string}):number;
  reserveManagedFollowupTurn(input:{groupId:string;operationId:string;requestHash:string;agentId:string;previousTurnId:string;expectedTurn:number;rootEpoch:number;messageHash:string;closureHash:string}):NonNullable<MultiAgentOperation['managedTurnReservation']>;
  putOperation(operation:MultiAgentOperation,control?:boolean):void;
  commitApprovalRequest(input:ApprovalRequestOperation):{ created: boolean; operation: ApprovalRequestOperation };
  finalizeApproval(input:FinalizeApprovalInput):{ changed: boolean; operation: ApprovalRequestOperation };
  finalizeApprovalRecord(input:FinalizeApprovalInput,recovery:boolean):{ changed: boolean; operation: ApprovalRequestOperation };
  updateApprovalCount(threadId:string,count:number,changedFact?:boolean):void;
  recoverApprovalRequests():void;
  putRootBinding(binding:MultiAgentRootBinding,control?:boolean):void;
  putResource(resource:MultiAgentManagedResource,control?:boolean):void;
  recoverPreviousBoot():void;
  repairByteUsage(groupId:string):void;
  putMessage(message:MultiAgentMessage,control?:boolean):void;
  write(table:Table,groupId:string,key:Record<string, SqlValue>,indexes:Record<string, SqlValue>,data:unknown,control:boolean):void;
  applySchema(version:number):void;
  validateSchema(version:1 | 2 | 3 | 4,base:string):void;
}
export type DesktopMultiAgentMutationPort = Pick<DesktopMultiAgentStore,"claimBootOwnership"|"settleBootOwnership"|"reconcileAgentResources"|"registerThread"|"initializeWorkspaceAuthorization"|"compareAndSetWorkspaceAuthorization"|"beginThreadDeletion"|"updateThreadDeletion"|"deleteThreadHistory"|"createGroup"|"putGroup"|"clearActiveGroup"|"putAgent"|"appendEvent"|"createActivityRun"|"putActivityMember"|"confirmActivityRootTerminal"|"markActivityRunUnknown"|"finalizeActivityRun"|"sendMessage"|"rerouteClosedHandoffs"|"drainInput"|"confirmApplied"|"returnClaim"|"putContent"|"deleteUnreferencedContent"|"reservePresentationOrdinal"|"reserveManagedFollowupTurn"|"putOperation"|"commitApprovalRequest"|"finalizeApproval"|"putRootBinding"|"putResource"|"recoverPreviousBoot"|"previousGroups"|"assertResourceOwnerSettled"|"getThread"|"readWorkspaceAuthorization"|"listWorkspaceThreads"|"listWorkspaceGroups"|"activeGroup"|"getGroup"|"requireGroup"|"findThreadOperation"|"threadHasUnreleasedResources"|"threadHasAgentHistory"|"goalChildReadiness"|"listGroups"|"getAgent"|"listAgents"|"allAgents"|"residentAgents"|"agentCounts"|"readEvents"|"getActivityRun"|"getActivityRuns"|"pendingActivityRuns"|"getActivityMembers"|"listMessages"|"hasUnread"|"captureSemanticInputBoundary"|"unreadMessageIds"|"readContent"|"getOperation"|"listApprovalRequests"|"pendingCloseOperations"|"getRootBinding"|"previousRootBindings"|"resources"|"listResources"|"getByteUsage"|"recomputeByteUsage"> & {transaction<T>(action:(port:DesktopMultiAgentMutationPort)=>T):T};
const KNOWN_MUTATOR_NAMES=new Set<string>(["claimBootOwnership","settleBootOwnership","reconcileAgentResources","transaction","registerThread","initializeWorkspaceAuthorization","compareAndSetWorkspaceAuthorization","beginThreadDeletion","updateThreadDeletion","deleteThreadHistory","createGroup","putGroup","clearActiveGroup","putAgent","appendEvent","createActivityRun","putActivityMember","confirmActivityRootTerminal","markActivityRunUnknown","finalizeActivityRun","sendMessage","rerouteClosedHandoffs","drainInput","confirmApplied","returnClaim","putContent","deleteUnreferencedContent","reservePresentationOrdinal","reserveManagedFollowupTurn","putOperation","commitApprovalRequest","finalizeApproval","putRootBinding","putResource","recoverPreviousBoot"]);
const KNOWN_PORT_METHODS=["claimBootOwnership","settleBootOwnership","reconcileAgentResources","transaction","registerThread","initializeWorkspaceAuthorization","compareAndSetWorkspaceAuthorization","beginThreadDeletion","updateThreadDeletion","deleteThreadHistory","createGroup","putGroup","clearActiveGroup","putAgent","appendEvent","createActivityRun","putActivityMember","confirmActivityRootTerminal","markActivityRunUnknown","finalizeActivityRun","sendMessage","rerouteClosedHandoffs","drainInput","confirmApplied","returnClaim","putContent","deleteUnreferencedContent","reservePresentationOrdinal","reserveManagedFollowupTurn","putOperation","commitApprovalRequest","finalizeApproval","putRootBinding","putResource","recoverPreviousBoot","previousGroups","assertResourceOwnerSettled","getThread","readWorkspaceAuthorization","listWorkspaceThreads","listWorkspaceGroups","activeGroup","getGroup","requireGroup","findThreadOperation","threadHasUnreleasedResources","threadHasAgentHistory","goalChildReadiness","listGroups","getAgent","listAgents","allAgents","residentAgents","agentCounts","readEvents","getActivityRun","getActivityRuns","pendingActivityRuns","getActivityMembers","listMessages","hasUnread","captureSemanticInputBoundary","unreadMessageIds","readContent","getOperation","listApprovalRequests","pendingCloseOperations","getRootBinding","previousRootBindings","resources","listResources","getByteUsage","recomputeByteUsage"] as const;
type KnownMultiAgentTransactionFailure={stage:'commit'|'rollback'|'notification'|'admission';primary:unknown;secondaryPresent:boolean;secondary?:unknown};
type KnownMultiAgentWriter={fence?:ReturnType<typeof createKnownDirectoryWriterFence>;bodies:KnownMultiAgentBodies;integrityFailure?:{error:unknown};transactionPhase?:'beginning'|'committing'|'rolling_back';outcomeUnknown?:KnownMultiAgentTransactionFailure;admissionInvocation?:{exec(sql:string):unknown}};
const knownMultiAgentWriters=new WeakMap<object,KnownMultiAgentWriter>();
const knownWriterGet=Function.prototype.call.bind(WeakMap.prototype.get),knownWriterSet=Function.prototype.call.bind(WeakMap.prototype.set);
const knownMultiAgentPorts=new WeakMap<object,{owner:DesktopMultiAgentStore;active:boolean}>();
function knownMultiAgentWriter(owner:object):KnownMultiAgentWriter {const writer=knownWriterGet(knownMultiAgentWriters,owner);if(!writer)throw Error('known_writer_fence_owner');return writer;}
function assertKnownMultiAgentIntegrity(writer:KnownMultiAgentWriter):void {if(writer.integrityFailure)throw writer.integrityFailure.error;}
function assertKnownMultiAgentTransaction(writer:KnownMultiAgentWriter):void {if(writer.outcomeUnknown)throw Error('multi_agent_transaction_outcome_unknown',{cause:writer.outcomeUnknown.primary});if(writer.transactionPhase)throw Error('multi_agent_transaction_'+writer.transactionPhase);if(writer.admissionInvocation)throw Error('DSH_A_TRANSACTION_BUSY');}
function admitKnownMultiAgentWriter(owner:object):KnownMultiAgentWriter {const writer=knownMultiAgentWriter(owner);assertKnownMultiAgentIntegrity(writer);assertKnownMultiAgentTransaction(writer);writer.fence?.assertOpen();return writer;}
function invokeKnownMultiAgentBody(owner:DesktopMultiAgentStore,name:keyof KnownMultiAgentBodies,args:unknown[]):unknown {const writer=knownMultiAgentWriter(owner);assertKnownMultiAgentIntegrity(writer);assertKnownMultiAgentTransaction(writer);return Reflect.apply(writer.bodies[name],undefined,args);}
function createKnownMultiAgentPort(owner:DesktopMultiAgentStore):{port:DesktopMultiAgentMutationPort;seal():void} {
  const object:Object=Object.create(null),record={owner,active:true};
  for(const name of KNOWN_PORT_METHODS){Object.defineProperty(object,name,{enumerable:true,value:function(this:object,...args:unknown[]):unknown {const held=knownWriterGet(knownMultiAgentPorts,this);if(this!==object||held!==record||held.owner!==owner||!held.active)throw Error('known_writer_fence_port_owner_expired');if(KNOWN_MUTATOR_NAMES.has(name))return invokeKnownMultiAgentBody(owner,name as keyof KnownMultiAgentBodies,args);return Reflect.apply(Reflect.get(owner,name),owner,args);}});}
  knownWriterSet(knownMultiAgentPorts,object,record);return {port:Object.freeze(object) as DesktopMultiAgentMutationPort,seal(){record.active=false;}};
}

// Original Store child. Not exported as a factory: no caller can inject DB,
// transaction operations or a verifier and obtain an original semantic port.
const aExec = DatabaseSync.prototype.exec,
  aPrepare = DatabaseSync.prototype.prepare,
  aFunction = DatabaseSync.prototype.function,
  aClose = DatabaseSync.prototype.close,
  aGet = StatementSync.prototype.get,
  aAll = StatementSync.prototype.all,
  aRun = StatementSync.prototype.run;
const aOriginalDatabaseMethods=aFreeze({exec:aExec,prepare:aPrepare,function:aFunction,close:aClose}),
  aOriginalStatementMethods=aFreeze({get:aGet,all:aAll,run:aRun});
const aUnconfirmedOwners = createIntrinsicSet<object>();
const aChildren = new WeakMap<
  object,
  ReturnType<typeof birthDshAdmissionChild>
>();
const aRead = (owner: object) =>
  aApply(aWG, aChildren, [owner]) as
    | ReturnType<typeof birthDshAdmissionChild>
    | undefined;

export type {
  DshClaimedCommandView, DshGithubReadCommon, DshGithubReadAuthority,
  DshDesktopState, DshAssessmentRequestView, DshDraftSourceBodyView,
  DshUserBudgetAudience, DshBudgetObservationAudience, DshAutoAdmissionWindowView,
  DshDraftAdmissionRequestView, DshAdmissionPlan, DshDomainMetadata,
} from './desktop-admission/contracts.js';

export function readOriginalDshAdmissionPort(owner: unknown, source: unknown) {
  const record = owner && typeof owner === "object" ? aRead(owner) : undefined;
  if (!record || !record.source || record.source !== source)
    aFail("DSH_A_ORIGINAL_SOURCE_REQUIRED");
  return record.port;
}

export function readOriginalDshUserControlPort(owner: unknown, source: unknown) {
  const record=owner&&typeof owner==='object'?aRead(owner):undefined;
  if(!record||!record.userSource||record.userSource!==source)aFail('DSH_A_ORIGINAL_USER_SOURCE_REQUIRED');
  return record.port;
}

/** Warm accepted command membership only. Durable IDs cannot reconstruct an
 * effect capability after restart; cold consumers reconcile the original B. */
export function readOriginalDshClaimedCommand(realm:unknown,owner:unknown,source:unknown,claim:object):DshClaimedCommandView {
 const record=owner&&typeof owner==='object'?aRead(owner):undefined;
 if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
 return record.readClaimedCommand(realm,claim);
}

export function readOriginalDshGithubReadAuthority(realm:unknown,owner:unknown,source:unknown,proof:object,purpose:'source_binding'|'source_setup'){
  const record=owner&&typeof owner==='object'?aRead(owner):undefined;
  if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
  return record.readGithubAuthority(realm,proof,purpose) as DshGithubReadAuthority;
}

export function readOriginalDshDesktopState(realm:unknown,owner:unknown,source:unknown,scope:unknown){
  const record=owner&&typeof owner==='object'?aRead(owner):undefined;
  if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
  return aFreezeData(record.readDesktopState(realm,scope)) as DshDesktopState;
}

export function readOriginalDshAssessmentRequest(realm:unknown,owner:unknown,source:unknown,attemptId:string):DshAssessmentRequestView{
  const record=owner&&typeof owner==='object'?aRead(owner):undefined;
  if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
  return record.readAssessmentRequest(realm,attemptId);
}

export function assertOriginalDshAssessmentExecutionAuthority(realm:unknown,owner:unknown,source:unknown,attemptId:string):void{
  const record=owner&&typeof owner==='object'?aRead(owner):undefined;
  if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
  record.assertAssessmentExecution(realm,attemptId);
}

export function readOriginalDshAssessmentSourceBody(realm:unknown,owner:unknown,source:unknown,attemptId:string):readonly Readonly<{inputId:string;snapshotRef:string;objectKind:string;objectId:string;providerRevision:string;contentHash:string;title:string|null;body:string|null}>[]{
  const record=owner&&typeof owner==='object'?aRead(owner):undefined;
  if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
  return record.readAssessmentBody(realm,attemptId);
}

export function readOriginalDshDraftSourceBody(realm:unknown,owner:unknown,source:unknown,claim:object,slotDelivery:object):DshDraftSourceBodyView {
 const record=owner&&typeof owner==='object'?aRead(owner):undefined;
 if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
 return record.readDraftBody(realm,claim,slotDelivery);
}

export function readOriginalDshUserBudgetAudience(realm:unknown,owner:unknown,source:unknown,userProof:object,bodyHash:string):DshUserBudgetAudience {
 const record=owner&&typeof owner==='object'?aRead(owner):undefined;
 if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
 return record.readUserBudgetAudience(realm,userProof,bodyHash);
}

export function readOriginalDshBudgetObservationAudience(realm:unknown,owner:unknown,source:unknown,mandateId:string):DshBudgetObservationAudience{
 const record=owner&&typeof owner==='object'?aRead(owner):undefined;
 if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
 return record.readBudgetObservationAudience(realm,mandateId);
}

/** Accounting of an already accepted original command. This does not restore
 * its effect permission after mode, Mandate or Source revocation. */
export function readOriginalDshBudgetSettlementAudience(
 realm:unknown,owner:unknown,source:unknown,delivery:unknown,runtime:unknown,budgetSource:unknown,
):DshBudgetObservationAudience {
 const record=owner&&typeof owner==='object'?aRead(owner):undefined;
 if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
 return record.readBudgetSettlementAudience(realm,delivery,runtime,budgetSource);
}

/** Original SQL window plus live Native clock epoch; copied window data is not
 * a freshness, model, budget or execution capability. */
export function readOriginalDshAutoAdmissionWindow(realm:unknown,owner:unknown,source:unknown,sourceBindingId:string,mandateId:string):DshAutoAdmissionWindowView|null {
 const record=owner&&typeof owner==='object'?aRead(owner):undefined;
 if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
 return record.readAutoAdmissionWindow(realm,sourceBindingId,mandateId);
}

export function readOriginalDshAutoAdmissionWindowBaseline(realm:unknown,owner:unknown,source:unknown,sourceBindingId:string,mandateId:string):Readonly<{expectedPrefixModeHash:string;assertCurrent():void;assertLocal():void}> {
 const record=owner&&typeof owner==='object'?aRead(owner):undefined;
 if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
 return record.readWindowBaseline(realm,sourceBindingId,mandateId);
}

export function readOriginalDshDraftAdmissionRequest(realm:unknown,owner:unknown,source:unknown,proposal:object):DshDraftAdmissionRequestView {
 const record=owner&&typeof owner==='object'?aRead(owner):undefined;
 if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
 return record.readDraftAdmissionRequest(realm,proposal);
}

/** SQL revisions and accepted input identities only. This view is never a body,
 * budget, assessment, command or model-execution authorization. */
export function readOriginalDshAdmissionPlans(realm:unknown,owner:unknown,source:unknown,scan:object):readonly DshAdmissionPlan[] {
 const record=owner&&typeof owner==='object'?aRead(owner):undefined;
 if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
 return record.readAdmissionPlans(realm,scan);
}

export function readOriginalDshDomainMetadata(realm:unknown,owner:unknown,source:unknown,scope:unknown){
  const record=owner&&typeof owner==='object'?aRead(owner):undefined;
  if(!record||!record.source||record.source!==source)aFail('DSH_A_ORIGINAL_SOURCE_REQUIRED');
  const view=record.readDomainMetadata(realm,scope) as DshDomainMetadata;
  aFreeze(view.storageScope);if(view.budget)aFreeze(view.budget);return aFreeze(view);
}

function admissionSource(options: object, key = "dshAdmissionSource"): object | undefined {
  if (aProxy(options)) aFail("DSH_A_SOURCE_INVALID");
  const row = aDescriptor(options, key);
  if (!row) return;
  if (!aOwn(row, "value")) aFail("DSH_A_SOURCE_INVALID");
  const value = row.value;
  if (value === null || value === undefined) return;
  if (typeof value !== "object" || aProxy(value)) aFail("DSH_A_SOURCE_INVALID");
  const fn = aDescriptor(value, "resolve");
  if (!fn || !aOwn(fn, "value") || !aSync(fn.value))
    aFail("DSH_A_SOURCE_INVALID");
  return value;
}
function admissionBudgetBinding(options:object) {
  const slot=aDescriptor(options,'dshBudgetBinding');
  if(!slot)return;
  if(!aOwn(slot,'value')||!slot.value||typeof slot.value!=='object'||aProxy(slot.value))aFail('DSH_A_BUDGET_BINDING_REQUIRED');
  dshAFields(slot.value,['runtime','exactConstructorSource']);
  const runtime=slot.value.runtime,source=slot.value.exactConstructorSource;
  const binding=readOriginalDshBudgetRuntimeBinding(runtime,source);
  return aFreeze({runtime,source,port:binding.port,binding});
}
function admissionOwnerBinding(options:object){
 const slot=aDescriptor(options,'dshOwnerBinding');if(!slot)return;
 if(!aOwn(slot,'value')||!slot.value||typeof slot.value!=='object'||aProxy(slot.value))aFail('DSH_A_OWNER_BINDING_REQUIRED');
 dshAFields(slot.value,['service','exactAdmission']);
 const service=slot.value.service,admission=slot.value.exactAdmission;
 if(!aSync(admission))aFail('DSH_A_OWNER_BINDING_REQUIRED');
 const scope=readKSwarmOwnedDshServiceScope(service,admission as KSwarmDshAdmission);
 return aFreeze({service,admission:admission as KSwarmDshAdmission,scope});
}

function createAdmissionRuntime(
  owner: DesktopMultiAgentStore,
  db: AuthorityDatabase,
  source: object | undefined,
  userSource: object | undefined,
  budgetBinding: ReturnType<typeof admissionBudgetBinding>,
  ownerBinding: ReturnType<typeof admissionOwnerBinding>,
  bootId: string,
  maxBytes: number,
  reserveBytes: number,
  databaseBundle: OriginalAdmissionDatabaseBundle | null,
) {
  // Only the original Core reader supplies this immutable, same-addon bundle.
  // A facade receiver does not possess Node DatabaseSync/StatementSync brands.
  const aExec=databaseBundle?.databaseMethods.exec??aOriginalDatabaseMethods.exec,
    aPrepare=databaseBundle?.databaseMethods.prepare??aOriginalDatabaseMethods.prepare,
    aFunction=databaseBundle?.databaseMethods.function??aOriginalDatabaseMethods.function,
    aClose=databaseBundle?.databaseMethods.close??aOriginalDatabaseMethods.close,
    aGet=databaseBundle?.statementMethods.get??aOriginalStatementMethods.get,
    aAll=databaseBundle?.statementMethods.all??aOriginalStatementMethods.all,
    aRun=databaseBundle?.statementMethods.run??aOriginalStatementMethods.run;
  const writer = knownMultiAgentWriter(owner),
    resolve = source
      ? (aDescriptor(source, "resolve")!.value as Function)
      : undefined;
  const userResolve = userSource
    ? (aDescriptor(userSource, "resolve")!.value as Function)
    : undefined;
  const tx = aDescriptor(db, "isTransaction"),
    nativeTransaction =
      tx?.configurable === false && typeof tx.get === "function"
        ? tx.get
        : undefined;
  const pending = createIntrinsicSet<object>(),
    unknown = createIntrinsicSet<unknown>(),
    observed = createIntrinsicSet<unknown>(),
    waiters = createIntrinsicSet<() => void>();
  const writeOperation: { kind: string | null } = { kind: null };
  let authorizationRevision = 0,
    sourceAuthorizationRevision = 0;
  let abandoned = false,
    cleanupStarted = false;
  let retainedWitness = 0;
  let closed = false,
    claimed = false,
    busy = false,
    sourceFault = false,
    guard: (() => void) | undefined,
    firstPresent = false,
    first: unknown;
  function remember(value: unknown) {
    if (!firstPresent) {
      firstPresent = true;
      first = value;
    }
  }
  function poison(value: unknown) {
    remember(value);
    writer.outcomeUnknown ??= {
      stage: "admission",
      primary: value,
      secondaryPresent: false,
    };
  }
  function wake() {
    if (abandoned && !cleanupStarted && !pending.size && !unknown.size) {
      cleanupStarted = true;
      try {
        syncCall(aClose, db, [], (value) => value === undefined, true);
      } catch (error) {
        remember(error);
        unknown.add(error);
      }
    }
    if (!pending.size && !unknown.size) aUnconfirmedOwners.delete(owner);
    const rows = waiters.snapshot();
    for (let i = 0; i < rows.length; i++) rows[i]!();
  }
  function retain(raw: unknown, kind: "promise" | "unknown") {
    retainedWitness++;
    aUnconfirmedOwners.add(owner);
    if (kind === "unknown") unknown.add(raw);
    if (!aPromise(raw) || aProxy(raw) || observed.has(raw)) return;
    observed.add(raw);
    const row = { raw };
    pending.add(row);
    try {
      assertStandardIpcPromise(raw, "DSH_A_SDK_OBSERVATION_UNKNOWN");
      aApply(aThen, raw, [
        (value: unknown) => finish(value),
        (error: unknown) => {
          remember(error);
          finish(error);
        },
      ]);
    } catch (error) {
      unknown.add(raw);
      pending.delete(row);
      remember(error);
      wake();
    }
    function finish(value: unknown) {
      try {
        retainSourceErrorTails(value, retain);
      } catch (error) {
        unknown.add(raw);
        remember(error);
      } finally {
        pending.delete(row);
        wake();
      }
    }
  }
  function inventory(value: unknown) {
    retainSourceErrorTails(value, retain);
  }
  function pureLocal() {
    if (closed || !claimed) aFail("DSH_A_STORE_OWNER_UNAVAILABLE");
    if (sourceFault || writer.outcomeUnknown) aFail("DSH_A_SOURCE_UNCONFIRMED");
  }
  function local() {
    pureLocal();
    writer.fence?.assertOpen();
  }
  function syncCall(
    fn: Function,
    receiver: unknown,
    args: unknown[],
    accept: (value: unknown) => boolean,
    cleanup = false,
  ): unknown {
    const row = {};
    pending.add(row);
    try {
      if (!cleanup) {
        local();
        if (sourceFault) aFail("DSH_A_SOURCE_UNCONFIRMED");
      }
      let raw: unknown;
      try {
        raw = aApply(fn, receiver, args);
      } catch (error) {
        const before = retainedWitness;
        inventory(error);
        if (retainedWitness !== before) {
          sourceFault = true;
          poison(error);
        }
        throw error;
      }
      if (!accept(raw)) {
        inventory(raw);
        if (raw !== undefined)
          retain(raw, aPromise(raw) ? "promise" : "unknown");
        sourceFault = true;
        const error = Error("DSH_A_SDK_RETURN_UNCONFIRMED");
        poison(error);
        throw error;
      }
      return raw;
    } finally {
      pending.delete(row);
      wake();
    }
  }
  function nativeState(expected: boolean) {
    if (!nativeTransaction) aFail("DSH_A_NATIVE_TRANSACTION_UNAVAILABLE");
    const value = syncCall(
      nativeTransaction,
      db,
      [],
      (v) => typeof v === "boolean",
    );
    if (value !== expected) aFail("DSH_A_NATIVE_TRANSACTION_MISMATCH");
  }
  function invokeSource(
    fn: Function,
    receiver: unknown,
    args: unknown[],
    voidResult = false,
  ): unknown {
    if (!aSync(fn)) aFail("DSH_A_SOURCE_INVALID");
    const row = {};
    pending.add(row);
    try {
      let raw: unknown;
      try {
        raw = aApply(fn, receiver, args);
      } catch (error) {
        const before = retainedWitness;
        inventory(error);
        if (retainedWitness !== before) {
          sourceFault = true;
          poison(error);
        }
        throw error;
      }
      if (voidResult) {
        if (raw !== undefined) {
          inventory(raw);
          retain(raw, aPromise(raw) ? "promise" : "unknown");
          sourceFault = true;
          poison(Error("DSH_A_SOURCE_UNCONFIRMED"));
          aFail("DSH_A_SOURCE_UNCONFIRMED");
        }
        return;
      }
      if (
        !raw ||
        typeof raw !== "object" ||
        aProxy(raw) ||
        aPromise(raw) ||
        (aProto(raw) !== Object.prototype && aProto(raw) !== null)
      ) {
        inventory(raw);
        sourceFault = true;
        poison(Error("DSH_A_SOURCE_UNCONFIRMED"));
        aFail("DSH_A_SOURCE_UNCONFIRMED");
      }
      return raw;
    } finally {
      pending.delete(row);
      wake();
    }
  }

  const open = createFrameReader({
    owner, source, userSource, budgetBinding, ownerBinding, resolve, userResolve,
    retain, inventory, pureLocal, local, invokeSource,
    hasSourceFault: () => sourceFault,
    retainedCount: () => retainedWitness,
    rejectSource() {
      sourceFault = true;
      poison(Error("DSH_A_SOURCE_UNCONFIRMED"));
    },
  });

  function beforeSql(cleanup = false) {
    if (!cleanup) {
      guard?.();
      local();
    }
  }
  function statement(sql: string) {
    beforeSql();
    return syncCall(
      aPrepare,
      db,
      [sql],
      (value) =>
        !!value &&
        typeof value === "object" &&
        !aProxy(value) &&
        !aPromise(value),
    ) as StatementSync;
  }
  function captureSqlOutcome(raw: unknown): unknown {
    const before = retainedWitness;
    inventory(raw);
    if (retainedWitness !== before) {
      const error = Error("DSH_A_SQL_OUTCOME_UNCONFIRMED");
      sourceFault = true;
      poison(error);
      throw error;
    }
    try {
      return captureIpcData(raw);
    } catch (error) {
      sourceFault = true;
      poison(error);
      throw error;
    }
  }
  function get(sql: string, args: unknown[] = []): DshARecord | undefined {
    const stmt = statement(sql);
    const raw = syncCall(
      aGet,
      stmt,
      args,
      (value) =>
        value === undefined ||
        (!!value &&
          typeof value === "object" &&
          !aProxy(value) &&
          !aPromise(value)),
    );
    return raw === undefined
      ? undefined
      : (captureSqlOutcome(raw) as DshARecord);
  }
  function all(sql: string, args: unknown[] = []): DshARecord[] {
    const stmt = statement(sql),
      raw = syncCall(aAll, stmt, args, (value) => aArray(value));
    return captureSqlOutcome(raw) as DshARecord[];
  }
  function run(sql: string, args: unknown[] = []) {
    const stmt = statement(sql),
      raw = syncCall(
        aRun,
        stmt,
        args,
        (value) =>
          !!value &&
          typeof value === "object" &&
          !aProxy(value) &&
          !aPromise(value),
      );
    return captureSqlOutcome(raw) as {
      changes: number | bigint;
    };
  }
  function exec(sql: string, cleanup = false) {
    beforeSql(cleanup);
    return syncCall(aExec, db, [sql], (value) => value === undefined, cleanup);
  }

  function body(
    frame: object,
    purpose: string,
    context: unknown,
    action: (
      data: unknown,
      userView?: ReturnType<typeof readOriginalMainDshControl>,
    ) => unknown,
    write: boolean | "snapshot" = true,
    setupSession?: unknown,
  ) {
    if (busy || writer.transactionPhase || writer.admissionInvocation)
      aFail("DSH_A_TRANSACTION_BUSY");
    local();
    if (write === true) assertKnownMultiAgentTransaction(writer);
    if (!nativeTransaction) aFail("DSH_A_NATIVE_TRANSACTION_UNAVAILABLE");
    busy = true;
    const token = { exec: (sql: string) => exec(sql, sql === "ROLLBACK") };
    writer.admissionInvocation = token;
    try {
      nativeState(false);
      writeOperation.kind =
        purpose === "enroll_authority" ||
        purpose === "pin_budget" ||
        (purpose === "register_owner" || purpose === "register_broker_owner")
          ? "authority"
          : purpose === "policy_control" || purpose === "commit_source_setup"
            ? "control"
            : purpose === "mandate_control"
              ? "mandate"
              : purpose === "claim_command" || purpose === "control_receipt" || purpose === "broker_control_receipt"
                ? "delivery"
                : purpose === "commit_source_scan" ||
                    purpose === "import_input" ||
                    purpose === "bind_source" ||
                    purpose === "narrow_source"
                  ? "source"
                  : null;
      const opened = open(frame, purpose, context, setupSession);
      guard = opened.current;
      const actionBody = () => {
        nativeState(true);
        const result = action(opened.data, opened.userView);
        opened.current();
        const closedResponse = captureIpcData(result);
        dshAJson(closedResponse);
        guard?.();
        nativeState(true);
        return closedResponse;
      };
      const result = write
        ? writer.bodies.transaction(() => actionBody())
        : action(opened.data, opened.userView);
      nativeState(false);
      if (
        write === true &&
        (purpose === "policy_control" ||
          purpose === "commit_source_setup" ||
          purpose === "enroll_authority" ||
          purpose === "pin_budget" ||
          purpose === "mandate_control" ||
          purpose === "bind_source" ||
          purpose === "narrow_source")
      )
        authorizationRevision++;
      if (write === true) {
        const data = opened.data as DshARecord,
          control =
            data && typeof data === "object"
              ? (data.control as DshARecord | undefined)
              : undefined;
        if (
          purpose === "commit_source_setup" ||
          purpose === "enroll_authority" ||
          purpose === "bind_source" ||
          purpose === "narrow_source" ||
          (purpose === "policy_control" &&
            control &&
            (control.kind === "source_setup" ||
              control.kind === "source_config" ||
              (control.kind === "mode" &&
                (control.identity as DshARecord).kind !== "mandate")))
        )
          sourceAuthorizationRevision++;
      }
      return result;
    } catch (error) {
      remember(error);
      if (nativeTransaction) {
        try {
          if (aApply(nativeTransaction, db, []) === true) {
            poison(error);
            try {
              exec("ROLLBACK", true);
            } catch (secondary) {
              remember(secondary);
            }
          }
        } catch (secondary) {
          poison(error);
          inventory(secondary);
        }
      }
      throw error;
    } finally {
      writeOperation.kind = null;
      guard = undefined;
      writer.admissionInvocation = undefined;
      busy = false;
    }
  }

  // Capture the previous check before extending it. Only the transaction boundary resets it.
  function extendGuard(check: () => void, prior?: 'required') {
    const previous = guard;
    guard = () => {
      if (prior === 'required') previous!();
      else previous?.();
      check();
    };
  }
  function checkGuard() { guard?.(); }

  const runtime = {
    owner, source, userSource, userResolve, budgetBinding, ownerBinding, maxBytes, reserveBytes,
    local, pureLocal, invokeSource, pending, retain, remember, wake,
    get, all, run, exec, body, writeOperation, extendGuard, checkGuard,
    currentRevision: () => authorizationRevision,
    currentSourceRevision: () => sourceAuthorizationRevision,
  };
  const completion = {
    waitKnown() {
      return new APromise<void>((yes, no) => {
        const check = () => {
          if (pending.size) return;
          waiters.delete(check);
          if (unknown.size)
            no(firstPresent ? first : Error("DSH_A_SDK_UNKNOWN"));
          else yes();
        };
        waiters.add(check);
        check();
      });
    },
  };
  const lifecycle = {
    claim() {
      claimed = true;
    },
    revoke() {
      claimed = false;
    },
    close() {
      if (pending.size || unknown.size) aFail("DSH_A_SDK_BUSY");
      closed = true;
      claimed = false;
      syncCall(aClose, db, [], (v) => v === undefined, true);
    },
    exec,
    validateProfile() {
      syncCall(
        aFunction,
        db,
        [
          DSH_A_AUTHORITY_FUNCTION,
          { deterministic: true },
          () => DSH_A_AUTHORITY_DIGEST,
        ],
        (value) => value === undefined,
        true,
      );
      syncCall(
        aFunction,
        db,
        [
          DSH_A_AUTHORITY_OPERATION_FUNCTION,
          { deterministic: false },
          () => writeOperation.kind,
        ],
        (value) => value === undefined,
        true,
      );
      syncCall(
        aFunction,
        db,
        [DSH_A_FUNCTION, { deterministic: true }, () => DSH_A_DIGEST],
        (value) => value === undefined,
        true,
      );
    },
    abandon(error: unknown) {
      remember(error);
      closed = true;
      claimed = false;
      abandoned = true;
      aUnconfirmedOwners.add(owner);
      wake();
    },
  };
  return { runtime, completion, lifecycle };
}

/** @internal Per-store operations shared by admission modules. No raw database or registration handle. */
export type AdmissionRuntime = ReturnType<typeof createAdmissionRuntime>['runtime'];

function birthDshAdmissionChild({ runtime, lifecycle, completion }: ReturnType<typeof createAdmissionRuntime>) {
  const services = createAdmissionServices(runtime);
  const port = aFreeze({
    ...createDraftActions(services),
    ...createOwnerReceipts(services),
    ...createAdmissionActions(services),
    ...createWindowActions(services),
    ...createBrokerControl(services),
    ...createCommandActions(services),
    ...createGithubSourceActions(services),
    ...createControlActions(services),
    ...createAssessmentActions(services),
    ...createPolicyActions(services),
    ...createAdmissionSetup(services),
    ...completion,
  });
  return {
    source: runtime.source,
    userSource: runtime.userSource,
    port,
    ...createPlanViews(services),
    ...createBudgetViews(services),
    ...createSourceViews(services),
    ...createAssessmentViews(services),
    ...createDesktopViews(services),
    ...lifecycle,
  };
}

export class DesktopMultiAgentStore {
  private readonly db: AuthorityDatabase;
  readonly bootId: string;
  private readonly now: () => number;
  private readonly maxBytes: number;
  private readonly reserveBytes: number;
  private closed = false;
  private transactionDepth = 0;
  private readonly listeners = new Set<(event: MultiAgentDurableEvent) => void>();
  private pendingEvents: MultiAgentDurableEvent[] = [];
  private readonly committedEvents: MultiAgentDurableEvent[] = [];
  private publishing = false;
  private ownerClaimed = false;

  constructor(dbPath: string, options: { bootId?: string; now?: () => number; maxBytes?: number; reserveBytes?: number;dshAdmissionSource?:object|null;dshUserControlSource?:object|null;dshBudgetBinding?:{runtime:object;exactConstructorSource:object};dshOwnerBinding?:{service:object;exactAdmission:KSwarmDshAdmission} } = {}) {
    const source=admissionSource(options),userSource=aDescriptor(options,"dshUserControlSource")?admissionSource(options,"dshUserControlSource"):source,budgetBinding=admissionBudgetBinding(options),ownerBinding=admissionOwnerBinding(options);
    const databaseBundle=readOriginalMainDshAdmissionDatabase(source);
    this.bootId = options.bootId ?? randomUUID();
    this.now = options.now ?? Date.now;
    this.maxBytes = options.maxBytes ?? 100 * 1024 * 1024;
    this.reserveBytes = options.reserveBytes ?? 1024 * 1024;
    if (this.reserveBytes <= 0 || this.maxBytes <= this.reserveBytes) throw new Error('invalid multi-agent byte quota');
    if(!databaseBundle)assertOrdinarySourceWriterRoute();
    const bodies:KnownMultiAgentBodies={
      claimBootOwnership: (pid = process.pid):void => {
    if (this.ownerClaimed) return;
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('multi_agent_owner_unknown');
    bodies.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM boot_owners WHERE boot_id=?').get(this.bootId)) throw new Error('multi_agent_owner_boot_collision');
      const missing = this.db.prepare(`SELECT 1 FROM groups g WHERE g.boot_id<>? AND NOT EXISTS(SELECT 1 FROM boot_owners b WHERE b.boot_id=g.boot_id)
        AND (EXISTS(SELECT 1 FROM agents a WHERE a.group_id=g.group_id AND (
          json_extract(a.data_json,'$.executionActive')=1 OR json_extract(a.data_json,'$.sessionResident')=1 OR json_extract(a.data_json,'$.runtimeResident')=1))
          OR EXISTS(SELECT 1 FROM managed_resources r WHERE r.group_id=g.group_id AND json_extract(r.data_json,'$.state') NOT IN ('released','retained_by_policy'))
          OR EXISTS(SELECT 1 FROM root_turns t WHERE t.group_id=g.group_id AND json_extract(t.data_json,'$.phase') NOT IN ('settled','abandoned'))) LIMIT 1`).get(this.bootId);
      if (missing) throw new Error('multi_agent_owner_unknown');
      let cursor = '';
      for (;;) {
        const owners = this.db.prepare("SELECT boot_id,owner_pid FROM boot_owners WHERE state='active' AND boot_id>? ORDER BY boot_id LIMIT 100")
          .all(cursor) as unknown as Array<{ boot_id: string; owner_pid: number }>;
        for (const owner of owners) {
          if (!Number.isSafeInteger(owner.owner_pid) || owner.owner_pid <= 0) throw new Error('multi_agent_owner_unknown');
          let exited = false;
          try { process.kill(owner.owner_pid, 0); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') exited = true; else throw new Error('multi_agent_owner_unknown', { cause: error }); }
          if (!exited) throw new Error('multi_agent_owner_live');
          this.db.prepare("UPDATE boot_owners SET state='exited' WHERE boot_id=? AND state='active'").run(owner.boot_id);
        }
        if (owners.length < 100) break;
        cursor = owners.at(-1)!.boot_id;
      }
      this.db.prepare("INSERT INTO boot_owners(boot_id,owner_pid,state) VALUES(?,?,'active')").run(this.bootId, pid);
    });
    this.ownerClaimed = true;aRead(this)?.claim();
  },
      settleBootOwnership: ():void => {
    aRead(this)?.revoke();if (this.ownerClaimed) this.db.prepare("UPDATE boot_owners SET state='quiesced' WHERE boot_id=? AND state='active'").run(this.bootId);
  },
      reconcileAgentResources: (groupId: string):void => {
    bodies.transaction(() => {
      const pending = new Map(this.resources(groupId).filter(resource => !['released', 'retained_by_policy'].includes(resource.state)).map(resource => [resource.agentId, resource]));
      for (const agent of this.allAgents(groupId)) {
        if (agent.executionActive || agent.sessionResident || agent.runtimeResident) throw new Error('multi_agent_resource_owner_live');
        const resource = pending.get(agent.id);
        bodies.putAgent(groupId, { ...agent, resourcesReleased: !resource, cleanupPending: Boolean(resource),
          ...(resource?.lastError ? { cleanupError: resource.lastError } : { cleanupError: undefined }) }, true);
      }
    });
  },
      transaction: <T>(action:(port:DesktopMultiAgentMutationPort)=>T):T => {
      const runAction=()=>{const accepted=createKnownMultiAgentPort(this);try{const result=action(accepted.port);assertKnownMultiAgentIntegrity(knownMultiAgentWriter(this));return result;}finally{accepted.seal();}};
    if (this.transactionDepth) return runAction();
    const writer=knownMultiAgentWriter(this);
    writer.transactionPhase='beginning';
    try { if(writer.admissionInvocation)writer.admissionInvocation.exec('BEGIN IMMEDIATE');else this.db.exec('BEGIN IMMEDIATE'); }
    finally { writer.transactionPhase=undefined; }
    this.transactionDepth += 1;
    let result!:T,commitAttempted=false;
    let events:MultiAgentDurableEvent[]=[];
    try {
      result = runAction();
      if (result && typeof (result as { then?: unknown }).then === 'function') throw new Error('multi-agent transactions must be synchronous');
      assertKnownMultiAgentIntegrity(knownMultiAgentWriter(this));
      // The accepted callback port is already sealed. SDK reentry cannot join
      // this transaction once its body has finished.
      writer.transactionPhase='committing';commitAttempted=true;
      if(writer.admissionInvocation)writer.admissionInvocation.exec('COMMIT');else this.db.exec('COMMIT');
    } catch (primary) {
      const failure:KnownMultiAgentTransactionFailure={stage:commitAttempted?'commit':'rollback',primary,secondaryPresent:false};
      if(commitAttempted)writer.outcomeUnknown??=failure;
      writer.transactionPhase='rolling_back';
      try { if(writer.admissionInvocation)writer.admissionInvocation.exec('ROLLBACK');else this.db.exec('ROLLBACK'); }
      catch(secondary){failure.secondaryPresent=true;failure.secondary=secondary;writer.outcomeUnknown??=failure;}
      // A failed COMMIT return does not prove that COMMIT did not happen. A
      // secondary rollback error must never replace the original thrown value.
      throw primary;
    } finally {
      this.transactionDepth -= 1;
      events=this.pendingEvents;this.pendingEvents=[];
      writer.transactionPhase=undefined;
    }
    try {
      this.committedEvents.push(...events);this.publishCommitted();
    } catch(primary){
      // SQL is already committed. Notification failure cannot roll it back or
      // permit blind retry with a new business identity on this writer.
      writer.outcomeUnknown??={stage:'notification',primary,secondaryPresent:false};throw primary;
    }
    return result;
  },
      registerThread: (binding: MultiAgentThreadBinding):void => {
    const previous = this.getThread(binding.threadId);
    if (previous) {
      if (previous.profileId !== binding.profileId || previous.workspaceId !== binding.workspaceId || previous.cwd !== binding.cwd) throw new Error('thread ownership mismatch');
      return;
    }
    this.db.prepare('INSERT INTO thread_bindings(thread_id,profile_id,workspace_id,cwd,active_group_id,thread_revision) VALUES(?,?,?,?,NULL,0)')
      .run(binding.threadId, binding.profileId, binding.workspaceId, binding.cwd);
  },
      initializeWorkspaceAuthorization: (domain: { profileId: string; workspaceId: string }):WorkspaceExecutionAuthorizationRow => {
    const initial = captureWorkspaceAuthorization({ ...domain, permissionRevision: 0, executionAllowed: true, updatedAt: this.now(), actorId: null, lastReceiptJson: null });
    return bodies.transaction(() => {
      this.db.prepare('INSERT INTO workspace_execution_authorizations(profile_id,workspace_id,permission_revision,execution_allowed,updated_at,actor_id,last_receipt_json) VALUES(?,?,0,1,?,NULL,NULL) ON CONFLICT(profile_id,workspace_id) DO NOTHING')
        .run(initial.profileId, initial.workspaceId, initial.updatedAt);
      return this.readWorkspaceAuthorization(domain)!;
    });
  },
      compareAndSetWorkspaceAuthorization: (input: { profileId: string; workspaceId: string; expectedPermissionRevision: number; next: WorkspaceExecutionAuthorizationRow }):boolean => {
    boundedString(input.profileId); boundedString(input.workspaceId); safeInteger(input.expectedPermissionRevision);
    const next = captureWorkspaceAuthorization(input.next);
    if (next.profileId !== input.profileId || next.workspaceId !== input.workspaceId || next.permissionRevision !== input.expectedPermissionRevision + 1
      || !next.actorId || !next.lastReceiptJson) throw new Error('invalid workspace authorization CAS');
    const result = this.db.prepare('UPDATE workspace_execution_authorizations SET permission_revision=?,execution_allowed=?,updated_at=?,actor_id=?,last_receipt_json=? WHERE profile_id=? AND workspace_id=? AND permission_revision=?')
      .run(next.permissionRevision, Number(next.executionAllowed), next.updatedAt, next.actorId, next.lastReceiptJson, input.profileId, input.workspaceId, input.expectedPermissionRevision);
    return Number(result.changes) === 1;
  },
      beginThreadDeletion: (threadId: string,receipt: ThreadDeletionReceipt):void => {
    const data = encodeMultiAgentRow(receipt);
    if (Buffer.byteLength(data) > 4 * 1024) throw new Error('thread deletion receipt exceeds limit');
    const result = this.db.prepare("UPDATE thread_bindings SET delete_state='delete_pending',delete_json=?,thread_revision=thread_revision+1 WHERE thread_id=? AND thread_revision=? AND delete_state<>'deleted'")
      .run(data, threadId, receipt.expectedRevision);
    if (result.changes !== 1) throw new Error('stale thread deletion revision');
  },
      updateThreadDeletion: (threadId: string,operationId: string,result: MultiAgentControlResult):void => {
    const thread = this.getThread(threadId), receipt = thread?.deletionReceipt;
    if (!receipt || receipt.operationId !== operationId || thread?.deleteState === 'deleted') throw new Error('stale thread deletion operation');
    const data = encodeMultiAgentRow({ ...receipt, result });
    if (Buffer.byteLength(data) > 4 * 1024) throw new Error('thread deletion receipt exceeds limit');
    this.db.prepare('UPDATE thread_bindings SET delete_json=? WHERE thread_id=?').run(data, threadId);
  },
      deleteThreadHistory: (threadId: string,operationId: string):void => {
    bodies.transaction(() => {
      const thread = this.getThread(threadId), receipt = thread?.deletionReceipt;
      if (thread?.deleteState !== 'delete_pending' || receipt?.operationId !== operationId) throw new Error('stale thread deletion operation');
      if (this.threadHasUnreleasedResources(threadId)) throw new Error('thread deletion cleanup pending');
      for (const table of ['activity_members', 'activity_runs', 'events', 'messages', 'operations', 'root_turns', 'managed_resources', 'contents', 'agents', 'groups'] as const) {
        this.db.prepare(`DELETE FROM ${table} WHERE group_id IN (SELECT group_id FROM groups WHERE thread_id=?)`).run(threadId);
      }
      const data = encodeMultiAgentRow({ ...receipt, result: { operationId, state: 'completed', resourcesReleased: true } });
      this.db.prepare("UPDATE thread_bindings SET active_group_id=NULL,delete_state='deleted',delete_json=?,pending_approval_count=0,thread_revision=thread_revision+1 WHERE thread_id=?").run(data, threadId);
    });
  },
      createGroup: (threadId: string,permissionRevision = 0):DesktopMultiAgentGroup => {
    safeInteger(permissionRevision);
    return bodies.transaction(() => {
      const thread = this.getThread(threadId);
      if (!thread) throw new Error('unknown thread');
      if (thread.deleteState !== 'none') throw new Error('thread deletion prevents new groups');
      if (thread.activeGroupId) throw new Error('thread already has an active group');
      const group: DesktopMultiAgentGroup = {
        groupId: randomUUID(), threadId, bootId: this.bootId, historicalOnly: false,
        createdAt: this.now(), lastSeq: 0, byteUsage: 0, currentRootEpoch: 0, nextRootEpoch: 0, mutationBlockedReason: null, permissionRevision,
      };
      bodies.putGroup(group);
      bodies.putAgent(group.groupId, { id: `root_${group.groupId}`, parentId: null, taskName: 'main', canonicalName: '/root', depth: 0, status: 'pending', turn: 0 });
      this.db.prepare('UPDATE thread_bindings SET active_group_id=?,thread_revision=thread_revision+1 WHERE thread_id=? AND active_group_id IS NULL').run(group.groupId, threadId);
      return this.requireGroup(group.groupId);
    });
  },
      putGroup: (group: DesktopMultiAgentGroup,control = false):void => {
    const { byteUsage: _counter, ...data } = group;
    bodies.write('groups', group.groupId, { group_id: group.groupId }, {
      thread_id: group.threadId, boot_id: group.bootId, historical_only: Number(group.historicalOnly), created_at: group.createdAt,
    }, data, control);
  },
      clearActiveGroup: (threadId: string,expectedGroupId: string):void => {
    this.db.prepare('UPDATE thread_bindings SET active_group_id=NULL,thread_revision=thread_revision+1 WHERE thread_id=? AND active_group_id=?').run(threadId, expectedGroupId);
  },
      putAgent: (groupId: string,input: Pick<DesktopAgentSnapshot, 'id' | 'parentId' | 'taskName' | 'canonicalName' | 'depth' | 'status' | 'turn'> & Partial<DesktopAgentSnapshot>,control = false):DesktopAgentSnapshot => {
    return bodies.transaction(() => {
    const previous = this.getAgent(groupId, input.id);
    const ordinal = input.parentId === null ? undefined : previous ? previous.presentationOrdinal
      : this.presentationForAgent(groupId,input.id) ?? this.nextPresentationOrdinal(groupId);
    if (ordinal !== undefined && (!Number.isSafeInteger(ordinal) || ordinal < 1)) throw new Error('invalid presentation ordinal');
    const agent: DesktopAgentSnapshot = {
      createdAt: this.now(), executionActive: false, sessionResident: false, runtimeResident: false,
      resourcesReleased: false, cleanupPending: false, resumable: false, stopState: 'none', closeReason: null,
      activationState: 'prepared', unreadMessages: 0, ...previous, ...input, presentationOrdinal: ordinal,
    };
    bodies.write('agents', groupId, { group_id: groupId, agent_id: input.id }, {
      parent_id: agent.parentId, created_at: agent.createdAt,
    }, agent, control);
    return agent;
    });
  },
      appendEvent: (groupId: string,input: { kind: MultiAgentEventKind; agentId: string; payload: Record<string, unknown>; turnId?: string }):MultiAgentDurableEvent => {
    const approval = input.kind === 'approval' ? captureApprovalEvent(input.payload) : undefined;
    if (approval) input = { ...input, payload: { ...approval } };
    return bodies.transaction(() => {
      const group = this.requireGroup(groupId);
      const event: MultiAgentDurableEvent = { schemaVersion: 1, channel: 'durable', ...input, groupId, seq: group.lastSeq + 1, eventId: randomUUID(), timestamp: this.now() };
      const control = input.kind === 'status' || input.kind === 'cleanup' || input.kind === 'delivery' || input.kind === 'activity_run' || Boolean(approval && approval.status !== 'pending');
      if (Buffer.byteLength(encodeMultiAgentRow(event)) > (control ? 4 * 1024 : 64 * 1024)) throw new Error('multi-agent event exceeds wire limit');
      bodies.write('events', groupId, { group_id: groupId, seq: event.seq }, { event_id: event.eventId, agent_id: event.agentId }, event, control);
      bodies.putGroup({ ...group, lastSeq: event.seq }, control);
      this.pendingEvents.push(event);
      return event;
    });
  },
      createActivityRun: (input: Pick<AgentActivityRun, 'runId' | 'groupId' | 'kind' | 'originId' | 'rootTaskId'>):AgentActivityRun => {
    return bodies.transaction(() => {
      this.assertWritable(input.groupId);
      const group = this.requireGroup(input.groupId);
      for (const value of [input.runId,input.originId]) boundedString(value);
      const previous = this.getActivityRun(input.runId);
      if (previous) {
        if (previous.groupId !== input.groupId || previous.originId !== input.originId || previous.kind !== input.kind || previous.rootTaskId !== input.rootTaskId) throw new Error('activity_run_conflict');
        return previous;
      }
      const run: AgentActivityRun = { ...input, threadId: group.threadId, bootId: this.bootId, state: 'accepted', acceptedAt: this.now(), startSequence: group.lastSeq };
      bodies.write('activity_runs', run.groupId, { run_id: run.runId }, { group_id: run.groupId }, run, false);
      bodies.appendEvent(run.groupId, { kind: 'activity_run', agentId: `root_${run.groupId}`, payload: { run } });
      return run;
    });
  },
      putActivityMember: (member: AgentActivityMember):void => {
    bodies.transaction(() => {
      const run = this.getActivityRun(member.runId);
      if (!run || run.groupId !== member.groupId || run.terminalEventId) throw new Error('activity_run_not_open');
      this.assertWritable(member.groupId, member.physicalSettled);
      for (const value of [member.memberId,member.agentId,member.operationId]) boundedString(value);
      const previous = this.getActivityMembers(member.runId).find(item => item.memberId === member.memberId);
      if (previous && (previous.operationId !== member.operationId || previous.agentId !== member.agentId || previous.turnId && member.turnId !== previous.turnId)) throw new Error('activity_member_conflict');
      if (previous?.physicalSettled && !member.physicalSettled) throw new Error('activity_member_already_settled');
      bodies.write('activity_members', member.groupId, { run_id: member.runId, member_id: member.memberId }, { group_id: member.groupId }, member, member.physicalSettled);
    });
  },
      confirmActivityRootTerminal: (runId: string,proof: NonNullable<AgentActivityRun['rootTerminal']>):void => {
    bodies.transaction(() => {
      const run = this.getActivityRun(runId);
      if (!run || run.kind !== 'root' || run.rootTaskId !== proof.taskId) throw new Error('activity_root_proof_mismatch');
      if (run.rootTerminal && encodeMultiAgentRow(run.rootTerminal) !== encodeMultiAgentRow(proof)) throw new Error('activity_root_proof_conflict');
      if (run.rootTerminal && !run.sourceUnavailable) return;
      const { sourceUnavailable: _unavailable, ...confirmed } = run;
      bodies.write('activity_runs', run.groupId, { run_id: runId }, { group_id: run.groupId }, { ...confirmed, rootTerminal: proof }, true);
    });
  },
      markActivityRunUnknown: (runId: string,code: string):void => {
    bodies.transaction(() => {
      const run = this.getActivityRun(runId);
      if (!run || run.terminalEventId || run.sourceUnavailable === code) return;
      boundedString(code);
      bodies.write('activity_runs', run.groupId, { run_id: runId }, { group_id: run.groupId }, { ...run, sourceUnavailable: code }, true);
      bodies.finalizeActivityRun(runId);
    });
  },
      finalizeActivityRun: (runId: string):AgentActivityRun | null => {
    return bodies.transaction(() => {
      const run = this.getActivityRun(runId);
      if (!run || run.terminalEventId) return run;
      const state = agentRunState(run, this.getActivityMembers(runId));
      const next = { ...run, state };
      if (state !== run.state || ['completed','failed','cancelled'].includes(state)) {
        const event = bodies.appendEvent(run.groupId, { kind: 'activity_run', agentId: `root_${run.groupId}`, payload: { run: next } });
        if (['completed','failed','cancelled'].includes(state)) next.terminalEventId = event.eventId;
      }
      bodies.write('activity_runs', run.groupId, { run_id: runId }, { group_id: run.groupId }, next, true);
      return next;
    });
  },
      sendMessage: (groupId: string,input: { sender: MultiAgentSender; receiverId: string; text: string; kind?: MultiAgentMessage['kind']; contentId?: string; truncated?: boolean;bodyUnavailable?:true },settlement = false):MultiAgentMessage => {
    return bodies.transaction(() => {
      if (settlement && (input.sender.kind !== 'agent' || input.kind !== 'result' && input.kind !== 'error')) throw new Error('invalid settlement handoff');
      this.assertWritable(groupId, settlement);
      if (!input.text.trim() || Buffer.byteLength(input.text) > 16 * 1024) throw new Error('message exceeds 16KiB or is empty');
      if (input.sender.kind !== 'agent' && input.sender.kind !== 'user') throw new Error('invalid sender kind');
      const identityKey = input.sender.kind === 'user' ? 'actorId' : 'agentId';
      const identity = (input.sender as unknown as Record<string, unknown>)[identityKey];
      if (typeof identity !== 'string' || !identity || Object.keys(input.sender).some(key => key !== 'kind' && key !== identityKey)) {
        throw new Error('invalid sender identity');
      }
      if (input.contentId && !this.readScoped<MultiAgentContent>('contents', groupId, 'content_id', input.contentId)) {
        throw new Error('unknown content or group mismatch');
      }
      const message: MultiAgentMessage = {
        messageId: randomUUID(), groupId, sender: input.sender, receiverId: input.receiverId,
        kind: input.kind ?? 'message', preview: input.text, contentId: input.contentId,...(input.bodyUnavailable?{bodyUnavailable:true as const}:{}),
        truncated: input.truncated ?? false, deliveryState: 'unread', claimId: null, turnId: null, createdAt: this.now(),
      };
      bodies.putMessage(message);
      bodies.appendEvent(groupId, { kind: 'message_sent', agentId: input.receiverId, payload: { message } });
      return message;
    });
  },
      rerouteClosedHandoffs: (groupId: string,agentId: string):void => {
    bodies.transaction(() => {
      this.assertWritable(groupId, true);
      const closed = this.getAgent(groupId, agentId);
      if (!closed || closed.status !== 'closed') throw new Error('handoff receiver is not closed');
      let receiver = closed;
      while (receiver.status === 'closed' && receiver.parentId) receiver = this.getAgent(groupId, receiver.parentId)!;
      if (receiver.status === 'closed') return;
      const ids = this.db.prepare("SELECT message_id FROM messages WHERE group_id=? AND receiver_id=? AND delivery_state<>'context_applied' AND json_extract(data_json,'$.kind') IN ('result','error')")
        .all(groupId, agentId) as unknown as Array<{ message_id: string }>;
      for (const { message_id: id } of ids) {
        const old = this.readScoped<MultiAgentMessage>('messages', groupId, 'message_id', id)!;
        const message: MultiAgentMessage = { ...old, receiverId: receiver.id, originalReceiverId: old.originalReceiverId ?? old.receiverId,
          deliveryState: 'unread', claimId: null, turnId: null };
        bodies.putMessage(message);
        bodies.appendEvent(groupId, { kind: 'message_sent', agentId: receiver.id, payload: { message, rerouted: true } });
      }
    });
  },
      drainInput: (groupId: string,receiverId: string,turnId: string,maxBytes = 16 * 1024):MultiAgentDrainedBatch => {
    return bodies.transaction(() => {
      this.assertWritable(groupId);
      const batch: MultiAgentMessage[] = [];
      let bytes = 0;
      const unread = this.db.prepare("SELECT data_json,logical_bytes FROM messages WHERE group_id=? AND receiver_id=? AND delivery_state='unread' ORDER BY created_at,rowid").iterate(groupId, receiverId);
      for (const row of unread) {
        const message = this.parse<MultiAgentMessage>(row as unknown as JsonRow);
        const next = Buffer.byteLength(message.preview);
        if (bytes + next > Math.min(maxBytes, 16 * 1024)) break;
        bytes += next;
        batch.push(message);
      }
      if (!batch.length) return { claimId: null, messages: [] };
      const claimId = randomUUID();
      for (const message of batch) bodies.putMessage({ ...message, deliveryState: 'consuming', claimId, turnId });
      return { claimId, messages: batch.map(message => ({ ...message, deliveryState: 'consuming', claimId, turnId })) };
    });
  },
      confirmApplied: (groupId: string,claimId: string,turnId: string):void => {
    bodies.transaction(() => {
      this.assertWritable(groupId);
      const messages = (this.db.prepare('SELECT data_json,logical_bytes FROM messages WHERE group_id=? AND claim_id=? ORDER BY rowid').all(groupId, claimId) as unknown as JsonRow[]).map(row => this.parse<MultiAgentMessage>(row));
      if (!messages.length || messages.some(message => message.turnId !== turnId || message.deliveryState === 'unread')) throw new Error('stale message claim or turn');
      for (const message of messages) {
        if (message.deliveryState === 'context_applied') continue;
        bodies.putMessage({ ...message, deliveryState: 'context_applied' });
        bodies.appendEvent(groupId, { kind: 'message_consumed', agentId: message.receiverId, turnId, payload: { messageId: message.messageId, deliveryState: 'context_applied' } });
      }
    });
  },
      returnClaim: (groupId: string,claimId: string,expectedTurnId?: string):void => {
    bodies.transaction(() => {
      const messages = (this.db.prepare("SELECT data_json,logical_bytes FROM messages WHERE group_id=? AND claim_id=? AND delivery_state='consuming'").all(groupId, claimId) as unknown as JsonRow[]).map(row => this.parse<MultiAgentMessage>(row));
      if (expectedTurnId && messages.some(message => message.turnId !== expectedTurnId)) throw new Error('stale message claim or turn');
      for (const message of messages) {
        bodies.putMessage({ ...message, deliveryState: 'unread', claimId: null, turnId: null }, true);
      }
    });
  },
      putContent: (groupId: string,agentId: string,text: string,settlement = false,unavailable?: {status: DesktopAgentSnapshot['status']}):MultiAgentContent => {
    this.assertWritable(groupId, settlement);
    const clipped = truncateMultiAgentText(text, MAX_CONTENT_BYTES);
    const bytes = Buffer.from(clipped.text, 'utf8');
    const content: MultiAgentContent = { contentId: randomUUID(), groupId, agentId, utf8Text: clipped.text, byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), truncated: clipped.truncated,...(unavailable?{bodyUnavailable:true as const,status:unavailable.status}:{}) };
    bodies.write('contents', groupId, { content_id: content.contentId }, { group_id: groupId, agent_id: agentId }, content, false);
    return content;
  },
      deleteUnreferencedContent: (groupId: string,contentId: string):void => {
    bodies.transaction(() => {
      this.assertWritable(groupId);
      const content = this.readOne<MultiAgentContent>('contents', 'content_id', contentId);
      if (!content) return;
      if (content.groupId !== groupId) throw new Error('content group mismatch');
      const referenced = this.db.prepare("SELECT 1 FROM messages WHERE group_id=? AND json_extract(data_json,'$.contentId')=? UNION ALL SELECT 1 FROM agents WHERE group_id=? AND json_extract(data_json,'$.resultContentId')=? UNION ALL SELECT 1 FROM events, json_tree(events.data_json) AS reference WHERE events.group_id=? AND reference.key IN ('contentId','resultContentId') AND reference.value=? LIMIT 1")
        .get(groupId, contentId, groupId, contentId, groupId, contentId);
      if (referenced) throw new Error('content is still referenced');
      const row = this.db.prepare('SELECT logical_bytes FROM contents WHERE group_id=? AND content_id=?').get(groupId, contentId) as { logical_bytes: number };
      this.db.prepare('DELETE FROM contents WHERE group_id=? AND content_id=?').run(groupId, contentId);
      this.db.prepare('UPDATE groups SET byte_usage=byte_usage-? WHERE group_id=?').run(row.logical_bytes, groupId);
    });
  },
      reservePresentationOrdinal: (input:{groupId:string;operationId:string;requestHash:string;agentId:string}):number => {
    const {groupId,operationId,requestHash,agentId}=input;
    return bodies.transaction(()=>{
      const operation=this.getOperation(groupId,operationId);
      if(!operation||operation.command!=='spawn'||operation.requestHash!==requestHash)throw Error('operation_id_conflict');
      if(operation.presentationReservation){if(operation.presentationReservation.agentId!==agentId)throw Error('presentation reservation conflict');return operation.presentationReservation.ordinal;}
      if(operation.applyState!=='prepared'||operation.result.targetAgentId!==agentId||this.getAgent(groupId,agentId)||this.presentationForAgent(groupId,agentId)!==undefined)throw Error('presentation reservation conflict');
      const ordinal=this.nextPresentationOrdinal(groupId);
      bodies.putOperation({...operation,presentationReservation:{agentId,ordinal}});
      return ordinal;
    });
  },
      reserveManagedFollowupTurn: (input:{groupId:string;operationId:string;requestHash:string;agentId:string;previousTurnId:string;expectedTurn:number;rootEpoch:number;messageHash:string;closureHash:string}):NonNullable<MultiAgentOperation['managedTurnReservation']> => {
    const {groupId,operationId,requestHash,agentId,previousTurnId,expectedTurn,rootEpoch,messageHash,closureHash}=input;
    if(!agentId||!previousTurnId||agentId.length>128||previousTurnId.length>128||!Number.isSafeInteger(expectedTurn)||expectedTurn<2||!Number.isSafeInteger(rootEpoch)||rootEpoch<1||!/^([a-f0-9]{64})$/.test(messageHash)||!/^([a-f0-9]{64})$/.test(closureHash))throw Error('invalid followup reservation');
    return bodies.transaction(()=>{
      const operation=this.getOperation(groupId,operationId);
      if(!operation||operation.command!=='followup'||operation.requestHash!==requestHash)throw Error('followup reservation conflict');
      const expected={agentId,previousTurnId,expectedTurn,rootEpoch,messageHash,closureHash};
      if(operation.managedTurnReservation){const saved=operation.managedTurnReservation;for(const key of Object.keys(expected) as Array<keyof typeof expected>)if(saved[key]!==expected[key])throw Error('followup reservation conflict');return saved;}
      if(operation.result.state!=='queued_next_admission'||operation.result.targetAgentId!==agentId||operation.result.expectedTurn!==expectedTurn)throw Error('followup reservation conflict');
      const reserved={...expected,nextTurnId:randomUUID()};
      bodies.putOperation({...operation,managedTurnReservation:reserved});return reserved;
    });
  },
      putOperation: (operation: MultiAgentOperation,control = false):void => {
    bodies.transaction(()=>{
    if (operation.command === 'approval_request') operation = captureApprovalOperationForWrite(operation);
    const existing = this.getOperation(operation.groupId, operation.operationId);
    if (existing && existing.requestHash !== operation.requestHash) throw new Error('operation_id_conflict');
    if(existing?.command.startsWith('published_message')&&encodeMultiAgentRow(existing)!==encodeMultiAgentRow(operation))throw Error('published_message_immutable');
    if(existing?.followupInput){
      if(operation.followupInput&&(operation.followupInput.targetId!==existing.followupInput.targetId||operation.followupInput.message!==existing.followupInput.message))throw Error('followup input conflict');
      operation={...operation,followupInput:existing.followupInput};
    }
    if(existing?.followupAcceptedResult){
      if(operation.followupAcceptedResult&&JSON.stringify(operation.followupAcceptedResult)!==JSON.stringify(existing.followupAcceptedResult))throw Error('followup receipt conflict');
      operation={...operation,followupAcceptedResult:existing.followupAcceptedResult};
    }
    if(existing?.followupAckBytes!==undefined){
      if(operation.followupAckBytes!==undefined&&operation.followupAckBytes!==existing.followupAckBytes)throw Error('followup ACK conflict');
      operation={...operation,followupAckBytes:existing.followupAckBytes};
    }
    if(operation.followupAckBytes!==undefined&&(typeof operation.followupAckBytes!=='string'||Buffer.byteLength(operation.followupAckBytes)>8192))throw Error('followup ACK capacity exceeded');
    if(existing?.managedTurnReservation){
      if(operation.managedTurnReservation&&JSON.stringify(operation.managedTurnReservation)!==JSON.stringify(existing.managedTurnReservation))throw Error('followup reservation conflict');
      operation={...operation,managedTurnReservation:existing.managedTurnReservation};
    }
    if(existing?.presentationReservation){
      const reserved=existing.presentationReservation;
      if(existing?.fixedAckBytes!==undefined){if(operation.fixedAckBytes!==undefined&&operation.fixedAckBytes!==existing.fixedAckBytes)throw Error('fixed ACK conflict');operation={...operation,fixedAckBytes:existing.fixedAckBytes};}
    if(operation.fixedAckBytes!==undefined&&(typeof operation.fixedAckBytes!=='string'||Buffer.byteLength(operation.fixedAckBytes)>8192))throw Error('fixed ACK capacity exceeded');
    if(operation.presentationReservation&&(operation.presentationReservation.agentId!==reserved.agentId||operation.presentationReservation.ordinal!==reserved.ordinal))throw Error('presentation reservation conflict');
      operation={...operation,presentationReservation:reserved};
    }
    if(operation.presentationReservation&&(!Number.isSafeInteger(operation.presentationReservation.ordinal)||operation.presentationReservation.ordinal<1||!operation.presentationReservation.agentId))throw Error('invalid presentation reservation');
    bodies.write('operations', operation.groupId, { group_id: operation.groupId, operation_id: operation.operationId }, {}, operation, control);
  });
  },
      commitApprovalRequest: (input: ApprovalRequestOperation):{ created: boolean; operation: ApprovalRequestOperation } => {
    const operation = captureApprovalOperationForWrite(input), approval = operation.result.approval;
    if (operation.applyState !== 'applied' || approval.status !== 'pending' || approval.persistenceState !== 'confirmed') throw new Error('invalid new approval request');
    return bodies.transaction(() => {
      this.assertWritable(operation.groupId);
      const group = this.requireGroup(operation.groupId), thread = this.getThread(group.threadId)!;
      if (approval.bootId !== this.bootId || approval.bootId !== group.bootId || approval.threadId !== group.threadId
        || approval.profileId !== thread.profileId || approval.workspaceId !== thread.workspaceId) throw new Error('approval request ownership mismatch');
      const previous = this.getOperation(operation.groupId, operation.operationId);
      if (previous) {
        if (previous.requestHash !== operation.requestHash) throw new Error('operation_id_conflict');
        return { created: false, operation: captureApprovalOperation(previous) };
      }
      bodies.putOperation(operation);
      bodies.appendEvent(group.groupId, { kind: 'approval', agentId: approval.agentId, turnId: approval.turnId, payload: { ...approvalEvent(approval) } });
      const changed = this.db.prepare('UPDATE thread_bindings SET pending_approval_count=pending_approval_count+1,thread_revision=thread_revision+1 WHERE thread_id=? AND pending_approval_count<9007199254740991 AND thread_revision<9007199254740991').run(group.threadId);
      if (Number(changed.changes) !== 1) throw new Error('invalid approval thread counter');
      return { created: true, operation };
    });
  },
      finalizeApproval: (input: FinalizeApprovalInput):{ changed: boolean; operation: ApprovalRequestOperation } => {
    return bodies.finalizeApprovalRecord(input, false);
  },
      finalizeApprovalRecord: (input: FinalizeApprovalInput,recovery: boolean):{ changed: boolean; operation: ApprovalRequestOperation } => {
    boundedString(input.groupId); boundedString(input.approvalId); boundedString(input.bootId);
    if (!APPROVAL_STATUSES.includes(input.status) || input.status === ('pending' as string)
      || input.reason !== undefined && !APPROVAL_REASONS.includes(input.reason)
      || !recovery && input.bootId !== this.bootId) throw new Error('invalid approval finalization');
    const key = `approval-request:${input.approvalId}`;
    const decision = input.decisionOperation ? JSON.parse(encodeMultiAgentRow(input.decisionOperation)) as MultiAgentOperation : undefined;
    if (decision && (decision.groupId !== input.groupId || decision.operationId === key || decision.command === 'approval_request'
      || Buffer.byteLength(encodeMultiAgentRow(decision)) > 4096)) throw new Error('invalid approval decision receipt');
    return bodies.transaction(() => {
      const previous = this.getOperation(input.groupId, key);
      if (!previous) throw new Error('unknown approval request');
      const operation = captureApprovalOperation(previous), approval = operation.result.approval, group = this.requireGroup(input.groupId);
      if (approval.bootId !== input.bootId || group.bootId !== approval.bootId || group.threadId !== approval.threadId) throw new Error('stale approval binding');
      if (approval.status !== 'pending' && !(recovery && approval.persistenceState === 'unknown')) return { changed: false, operation };
      if (!recovery && approval.persistenceState !== 'confirmed') throw new Error('approval_persistence_unknown');
      const next = captureApprovalOperation({ ...operation, applyState: 'applied', result: { approval: {
        ...approval, status: input.status, persistenceState: 'confirmed', reason: input.reason,
      } } });
      bodies.putOperation(next, true);
      if (decision) bodies.putOperation(decision, true);
      bodies.appendEvent(group.groupId, { kind: 'approval', agentId: approval.agentId, turnId: approval.turnId, payload: { ...approvalEvent(next.result.approval) } });
      if (recovery) {
        bodies.updateApprovalCount(group.threadId, this.rawPendingApprovalCount(group.threadId), true);
      } else {
        const changed = this.db.prepare('UPDATE thread_bindings SET pending_approval_count=pending_approval_count-1,thread_revision=thread_revision+1 WHERE thread_id=? AND pending_approval_count>0 AND thread_revision<9007199254740991').run(group.threadId);
        if (Number(changed.changes) !== 1) throw new Error('invalid approval thread counter');
      }
      return { changed: true, operation: next };
    });
  },
      updateApprovalCount: (threadId: string,count: number,changedFact = false):void => {
    safeInteger(count);
    const thread = this.getThread(threadId);
    if (!thread) throw new Error('unknown approval thread');
    if (!changedFact && thread.pendingApprovalCount === count) return;
    const changed = this.db.prepare('UPDATE thread_bindings SET pending_approval_count=?,thread_revision=thread_revision+1 WHERE thread_id=? AND thread_revision<9007199254740991').run(count, threadId);
    if (Number(changed.changes) !== 1) throw new Error('invalid approval thread counter');
  },
      recoverApprovalRequests: ():void => {
    // Same original store recovery transaction/readiness stage. No host/Goal
    // callbacks or live authority are created here, including on an old boot.
    for (const group of this.previousGroups()) {
      let cursor: string | undefined;
      do {
        const page = this.listApprovalRequests({ groupId: group.groupId, bootId: group.bootId, cursor });
        for (const operation of page.items) {
          const approval = operation.result.approval;
          if (approval.status === 'pending' || approval.persistenceState === 'unknown') bodies.finalizeApprovalRecord({
            groupId: group.groupId, approvalId: approval.approvalId, bootId: group.bootId, status: 'invalidated', reason: 'restart',
          }, true);
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      bodies.updateApprovalCount(group.threadId, this.rawPendingApprovalCount(group.threadId));
    }
  },
      putRootBinding: (binding: MultiAgentRootBinding,control = false):void => {
    const existing = this.getRootBinding(binding.sourceTaskId);
    if (existing && (existing.groupId !== binding.groupId || existing.preparationId !== binding.preparationId)) throw new Error('source task binding conflict');
    bodies.write('root_turns', binding.groupId, { source_task_id: binding.sourceTaskId }, { group_id: binding.groupId, preparation_id: binding.preparationId, boot_id: binding.bootId }, binding, control);
  },
      putResource: (resource: MultiAgentManagedResource,control = false):void => {
    bodies.write('managed_resources', resource.groupId, { resource_id: resource.resourceId }, { group_id: resource.groupId, agent_id: resource.agentId }, resource, control);
  },
      recoverPreviousBoot: ():void => {
    bodies.transaction(() => {
      bodies.recoverApprovalRequests();
      // User resource disposition is allowed on historical groups too. A crash
      // during that operation must not preserve an old live/pending receipt.
      const uncertain = this.db.prepare(`SELECT o.data_json,o.logical_bytes FROM operations o JOIN groups g ON g.group_id=o.group_id
        WHERE g.boot_id<>? AND (json_extract(o.data_json,'$.applyState')='prepared'
          OR json_extract(o.data_json,'$.result.state')='cleanup_pending' OR json_extract(o.data_json,'$.result.phase')='cleanup_pending')`)
        .all(this.bootId) as unknown as JsonRow[];
      for (const row of uncertain) {
        const operation = this.parse<MultiAgentOperation>(row);
        if (operation.applyState !== 'unknown') bodies.putOperation({ ...operation, applyState: 'unknown' }, true);
      }
      const groups = (this.db.prepare('SELECT data_json,logical_bytes FROM groups WHERE boot_id<>? AND historical_only=0').all(this.bootId) as unknown as JsonRow[]).map(row => this.parse<DesktopMultiAgentGroup>(row));
      for (const group of groups) {
        bodies.repairByteUsage(group.groupId);
        for (const agent of this.allAgents(group.groupId)) bodies.putAgent(group.groupId, {
          ...agent, status: agent.status === 'pending' || agent.status === 'running' ? 'interrupted' : agent.status,
          executionActive: false, sessionResident: false, runtimeResident: false, resumable: false,
          closeReason: 'restart', activationState: 'settled',
        }, true);
        for (const message of this.readGroupRows<MultiAgentMessage>('messages', group.groupId)) {
          if (message.deliveryState === 'consuming') bodies.putMessage({ ...message, deliveryState: 'unread', claimId: null, turnId: null }, true);
        }
        for (const binding of this.readGroupRows<MultiAgentRootBinding>('root_turns', group.groupId)) {
          if (binding.phase !== 'settled' && binding.phase !== 'abandoned') bodies.putRootBinding({ ...binding, status: 'interrupted', phase: 'abandoned' }, true);
        }
        bodies.putGroup({ ...group, historicalOnly: true, byteUsage: this.getByteUsage(group.groupId) }, true);
        bodies.clearActiveGroup(group.threadId, group.groupId);
      }
    });
  },
      repairByteUsage: (groupId: string):void => {
    for (const table of TABLES) {
      const rows = this.db.prepare(`SELECT rowid,data_json FROM ${table} WHERE group_id=?`).all(groupId) as unknown as Array<{ rowid: number; data_json: string }>;
      for (const row of rows) this.db.prepare(`UPDATE ${table} SET logical_bytes=? WHERE rowid=?`).run(Buffer.byteLength(encodeMultiAgentRow(JSON.parse(row.data_json))), row.rowid);
    }
    this.db.prepare('UPDATE groups SET byte_usage=? WHERE group_id=?').run(this.recomputeByteUsage(groupId), groupId);
  },
      putMessage: (message: MultiAgentMessage,control = false):void => {
    bodies.write('messages', message.groupId, { message_id: message.messageId }, {
      group_id: message.groupId, sender_kind: message.sender.kind,
      sender_agent_id: message.sender.kind === 'agent' ? message.sender.agentId : null,
      sender_actor_id: message.sender.kind === 'user' ? message.sender.actorId : null,
      receiver_id: message.receiverId, delivery_state: message.deliveryState,
      claim_id: message.claimId, turn_id: message.turnId, created_at: message.createdAt,
    }, message, control);
  },
      write: (table: Table,groupId: string,key: Record<string, SqlValue>,indexes: Record<string, SqlValue>,data: unknown,control: boolean):void => {
    bodies.transaction(() => {
      const json = encodeMultiAgentRow(data);
      const size = Buffer.byteLength(json);
      const where = Object.keys(key).map(column => `${column}=?`).join(' AND ');
      const previous = this.db.prepare(`SELECT data_json,logical_bytes FROM ${table} WHERE ${where}`).get(...Object.values(key)) as JsonRow | undefined;
      if (control && size > 4 * 1024 && (!previous || size > previous.logical_bytes)) throw new Error('control row exceeds reserve record limit');
      const delta = size - (previous?.logical_bytes ?? 0);
      const usage = this.getByteUsage(groupId);
      if (delta > 0 && usage + delta > this.maxBytes - (control ? 0 : this.reserveBytes)) throw new Error('multi_agent_quota_exhausted');
      const columns = { ...key, ...indexes, data_json: json, logical_bytes: size };
      const names = Object.keys(columns);
      const updates = names.filter(column => !(column in key)).map(column => `${column}=excluded.${column}`).join(',');
      this.db.prepare(`INSERT INTO ${table}(${names.join(',')}) VALUES(${names.map(() => '?').join(',')}) ON CONFLICT(${Object.keys(key).join(',')}) DO UPDATE SET ${updates}`)
        .run(...Object.values(columns));
      this.db.prepare('UPDATE groups SET byte_usage=byte_usage+? WHERE group_id=?').run(delta, groupId);
    });
  },
      applySchema: (version: number):void => {
    const base = `
      CREATE TABLE IF NOT EXISTS thread_bindings(thread_id TEXT PRIMARY KEY,profile_id TEXT NOT NULL,workspace_id TEXT NOT NULL,cwd TEXT NOT NULL,active_group_id TEXT,thread_revision INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS boot_owners(boot_id TEXT PRIMARY KEY,owner_pid INTEGER NOT NULL,state TEXT NOT NULL CHECK(state IN ('active','exited','quiesced')));
      CREATE TABLE IF NOT EXISTS groups(group_id TEXT PRIMARY KEY,thread_id TEXT NOT NULL REFERENCES thread_bindings(thread_id),boot_id TEXT NOT NULL,historical_only INTEGER NOT NULL,created_at INTEGER NOT NULL,byte_usage INTEGER NOT NULL DEFAULT 0,data_json TEXT NOT NULL,logical_bytes INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS agents(group_id TEXT NOT NULL REFERENCES groups(group_id),agent_id TEXT NOT NULL UNIQUE,parent_id TEXT,created_at INTEGER NOT NULL,data_json TEXT NOT NULL CHECK(json_extract(data_json,'$.status') IN ('pending','running','completed','failed','interrupted','closed')),logical_bytes INTEGER NOT NULL,PRIMARY KEY(group_id,agent_id),FOREIGN KEY(group_id,parent_id) REFERENCES agents(group_id,agent_id));
      CREATE TABLE IF NOT EXISTS events(group_id TEXT NOT NULL,seq INTEGER NOT NULL,event_id TEXT NOT NULL UNIQUE,agent_id TEXT NOT NULL,data_json TEXT NOT NULL,logical_bytes INTEGER NOT NULL,PRIMARY KEY(group_id,seq),FOREIGN KEY(group_id,agent_id) REFERENCES agents(group_id,agent_id));
      CREATE TABLE IF NOT EXISTS messages(message_id TEXT PRIMARY KEY,group_id TEXT NOT NULL REFERENCES groups(group_id),sender_kind TEXT NOT NULL,sender_agent_id TEXT,sender_actor_id TEXT,receiver_id TEXT NOT NULL,delivery_state TEXT NOT NULL,claim_id TEXT,turn_id TEXT,created_at INTEGER NOT NULL,data_json TEXT NOT NULL,logical_bytes INTEGER NOT NULL,CHECK((sender_kind='agent' AND sender_agent_id IS NOT NULL AND sender_actor_id IS NULL) OR (sender_kind='user' AND sender_agent_id IS NULL AND sender_actor_id IS NOT NULL)),CHECK(delivery_state IN ('unread','consuming','context_applied')),CHECK(delivery_state<>'unread' OR (claim_id IS NULL AND turn_id IS NULL)),FOREIGN KEY(group_id,sender_agent_id) REFERENCES agents(group_id,agent_id),FOREIGN KEY(group_id,receiver_id) REFERENCES agents(group_id,agent_id));
      CREATE TABLE IF NOT EXISTS contents(content_id TEXT PRIMARY KEY,group_id TEXT NOT NULL,agent_id TEXT NOT NULL,data_json TEXT NOT NULL,logical_bytes INTEGER NOT NULL,FOREIGN KEY(group_id,agent_id) REFERENCES agents(group_id,agent_id));
      CREATE TABLE IF NOT EXISTS operations(group_id TEXT NOT NULL REFERENCES groups(group_id),operation_id TEXT NOT NULL,data_json TEXT NOT NULL,logical_bytes INTEGER NOT NULL,PRIMARY KEY(group_id,operation_id));
      CREATE TABLE IF NOT EXISTS root_turns(source_task_id TEXT PRIMARY KEY,group_id TEXT NOT NULL REFERENCES groups(group_id),preparation_id TEXT NOT NULL UNIQUE,boot_id TEXT NOT NULL,data_json TEXT NOT NULL,logical_bytes INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS managed_resources(resource_id TEXT PRIMARY KEY,group_id TEXT NOT NULL,agent_id TEXT NOT NULL,data_json TEXT NOT NULL,logical_bytes INTEGER NOT NULL,FOREIGN KEY(group_id,agent_id) REFERENCES agents(group_id,agent_id));
      CREATE INDEX IF NOT EXISTS agents_page ON agents(group_id,created_at,agent_id);
      ${PRESENTATION_RESERVATION_INDEX_SQL}
      CREATE UNIQUE INDEX IF NOT EXISTS agents_presentation_ordinal ON agents(group_id,json_extract(data_json,'$.presentationOrdinal')) WHERE json_extract(data_json,'$.presentationOrdinal') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS messages_receiver ON messages(group_id,receiver_id,created_at);
      CREATE INDEX IF NOT EXISTS messages_claim ON messages(group_id,claim_id);
      CREATE INDEX IF NOT EXISTS root_turns_boot ON root_turns(boot_id);
      CREATE INDEX IF NOT EXISTS groups_page ON groups(thread_id,created_at,group_id);
    `;
    if (version === 5 || version === 6) {bodies.validateSchema(4, base + ACTIVITY_RUN_SCHEMA);return;}
    if (version === 4) { bodies.validateSchema(4, base + ACTIVITY_RUN_SCHEMA); return; }
    bodies.transaction(() => {
      if (version === 0) this.db.exec(base); else bodies.validateSchema(version as 1 | 2 | 3, base);
      if (version < 2) {
        const columns = new Set((this.db.prepare('PRAGMA table_info(thread_bindings)').all() as unknown as Array<{ name: string }>).map(column => column.name));
        for (const column of THREAD_DELETION_COLUMNS) if (!columns.has(column.split(' ')[0])) this.db.exec(`ALTER TABLE thread_bindings ADD COLUMN ${column}`);
        this.db.exec(WORKSPACE_AUTHORIZATION_SQL);
        this.db.exec(`ALTER TABLE thread_bindings ADD COLUMN ${APPROVAL_COUNT_COLUMN}`);
        this.db.exec(APPROVAL_INDEX_SQL);
      }
      this.db.exec(PRESENTATION_RESERVATION_INDEX_SQL);
      this.db.exec(ACTIVITY_RUN_SCHEMA);
      this.db.exec('PRAGMA user_version=4');
      bodies.validateSchema(4, base + ACTIVITY_RUN_SCHEMA);
    });
  },
      validateSchema: (version: 1 | 2 | 3 | 4,base: string):void => {
    const definitions = base.split(';').map(sql => sql.trim()).filter(Boolean);
    if (version >= 2) definitions.push(WORKSPACE_AUTHORIZATION_SQL, APPROVAL_INDEX_SQL);
    for (let expected of definitions) {
      const match = /^CREATE (?:UNIQUE )?(TABLE|INDEX)(?: IF NOT EXISTS)? ([a-z_]+)/i.exec(expected);
      if (!match) throw new Error('multi_agent_schema_invalid');
      const [, kind, name] = match;
      if (name === 'thread_bindings') {
        const present = new Set((this.db.prepare('PRAGMA table_info(thread_bindings)').all() as unknown as Array<{ name: string }>).map(column => column.name));
        const extras = [...THREAD_DELETION_COLUMNS.filter(column => version >= 2 || present.has(column.split(' ')[0])), ...(version >= 2 ? [APPROVAL_COUNT_COLUMN] : [])];
        if (extras.length) expected = expected.replace(/\)$/, `,${extras.join(',')})`);
      }
      const actual = this.db.prepare('SELECT sql FROM sqlite_master WHERE type=? AND name=?').get(kind.toLowerCase(), name) as { sql: string } | undefined;
      // Old v1/v2 may lack these additive indexes. Existing definitions must
      // still match exactly; v3 never repairs a missing or damaged index.
      if (!actual && version < 3 && PRESENTATION_RESERVATION_INDEX_NAMES.has(name)) continue;
      if (!actual || schemaSql(actual.sql) !== schemaSql(expected)) throw new Error(`multi_agent_schema_invalid:${name}`);
    }
  }
    };
    knownWriterSet(knownMultiAgentWriters,this,{fence:databaseBundle||dbPath===':memory:'||dbPath===''?undefined:createKnownDirectoryWriterFence(dirname(dbPath),'sqlite-db'),bodies});
    admitKnownMultiAgentWriter(this);
    if(!databaseBundle)mkdirSync(dirname(dbPath), { recursive: true });
    this.db = databaseBundle?new databaseBundle.Database():new DatabaseSync(dbPath);
    const admission = birthDshAdmissionChild(createAdmissionRuntime(
      this, this.db, source, userSource, budgetBinding, ownerBinding,
      this.bootId, this.maxBytes, this.reserveBytes, databaseBundle,
    ));
    aApply(aWS, aChildren, [this, admission]);
    try {
      admission.validateProfile();
      if(!databaseBundle){observeOrdinarySQLiteWriter(dbPath, 'multi-agent-groups-sqlite-v1');assertOrdinarySourceWriterRoute();}
      const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
      if (![0, 1, 2, 3, 4, 5, 6].includes(version.user_version)) throw new Error(`unsupported multi-agent schema version ${version.user_version}`);
      this.db.exec(databaseBundle?'PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=0;':'PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=0;');
      if(version.user_version===5||version.user_version===6)readCapturedGroupsSchema(aApply(databaseBundle?.statementMethods.all??aAll,aApply(databaseBundle?.databaseMethods.prepare??aPrepare,this.db,['SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name']),[]) as Parameters<typeof readCapturedGroupsSchema>[0],version.user_version);
      bodies.applySchema(version.user_version);
    } catch (error) { admission.abandon(error); this.closed = true; throw error; }
  }

  close(): void { if (!this.closed) {const admission=aRead(this);if(admission)admission.close();else this.db.close();this.closed = true;this.listeners.clear();} }
  isClosed(): boolean { return this.closed; }

  /** Main-only startup admission. Closing SQLite does not release a JS owner. */
  claimBootOwnership(pid = process.pid): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.claimBootOwnership(pid);
  }

  /** Only the service that has physically drained all owned work may call this. */
  settleBootOwnership(): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.settleBootOwnership();
  }

  *previousGroups(): Generator<DesktopMultiAgentGroup> {
    let cursor = '';
    for (;;) {
      const rows = this.db.prepare('SELECT data_json,logical_bytes FROM groups WHERE boot_id<>? AND group_id>? ORDER BY group_id LIMIT 50')
        .all(this.bootId, cursor) as unknown as JsonRow[];
      for (const row of rows) { const group = this.parse<DesktopMultiAgentGroup>(row); cursor = group.groupId; yield group; }
      if (rows.length < 50) break;
    }
  }

  assertResourceOwnerSettled(ownerBootId: string): void {
    const row = this.db.prepare('SELECT state FROM boot_owners WHERE boot_id=?').get(ownerBootId) as { state: string } | undefined;
    if (!this.ownerClaimed || ownerBootId === this.bootId || !row || !['exited', 'quiesced'].includes(row.state)) throw new Error('multi_agent_resource_owner_unknown');
  }

  reconcileAgentResources(groupId: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.reconcileAgentResources(groupId);
  }

  subscribe(listener: (event: MultiAgentDurableEvent) => void): () => void {
    if (this.closed) throw new Error('multi-agent store closed');
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  }

  transaction<T>(action: (port:DesktopMultiAgentMutationPort) => T): T {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.transaction<T>(action);
  }

  private publishCommitted(): void {
    if (this.publishing) return;
    this.publishing = true;
    try {
      while (this.committedEvents.length) {
        const event = this.committedEvents.shift()!;
        for (const listener of [...this.listeners]) { try { listener(structuredClone(event)); } catch { /* A subscriber cannot roll back committed truth. */ } }
      }
    } finally { this.publishing = false; }
  }

  registerThread(binding: MultiAgentThreadBinding): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.registerThread(binding);
  }

  getThread(threadId: string): MultiAgentThreadBinding | null {
    const row = this.db.prepare('SELECT thread_id,profile_id,workspace_id,cwd,active_group_id,thread_revision,delete_state,delete_json,pending_approval_count FROM thread_bindings WHERE thread_id=?')
      .get(threadId) as { thread_id: string; profile_id: string; workspace_id: string; cwd: string; active_group_id: string | null; thread_revision: number;
        delete_state: MultiAgentThreadBinding['deleteState']; delete_json: string | null; pending_approval_count: number } | undefined;
    return row ? { threadId: row.thread_id, profileId: row.profile_id, workspaceId: row.workspace_id, cwd: row.cwd, activeGroupId: row.active_group_id, threadRevision: row.thread_revision,
      deleteState: row.delete_state, pendingApprovalCount: row.pending_approval_count,
      ...(row.delete_json ? { deletionReceipt: JSON.parse(row.delete_json) as ThreadDeletionReceipt } : {}) } : null;
  }

  /** Main factory/service only, for its already-resolved fixed domain. No IPC creates arbitrary domains. */
  initializeWorkspaceAuthorization(domain: { profileId: string; workspaceId: string }): WorkspaceExecutionAuthorizationRow {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.initializeWorkspaceAuthorization(domain);
  }

  readWorkspaceAuthorization(domain: { profileId: string; workspaceId: string }): WorkspaceExecutionAuthorizationRow | null {
    boundedString(domain.profileId); boundedString(domain.workspaceId);
    const row = this.db.prepare('SELECT profile_id,workspace_id,permission_revision,execution_allowed,updated_at,actor_id,last_receipt_json FROM workspace_execution_authorizations WHERE profile_id=? AND workspace_id=?')
      .get(domain.profileId, domain.workspaceId) as { profile_id: string; workspace_id: string; permission_revision: number; execution_allowed: number; updated_at: number; actor_id: string | null; last_receipt_json: string | null } | undefined;
    if (!row) return null;
    if (row.execution_allowed !== 0 && row.execution_allowed !== 1) throw new Error('invalid stored workspace authorization');
    return captureWorkspaceAuthorization({ profileId: row.profile_id, workspaceId: row.workspace_id, permissionRevision: row.permission_revision,
      executionAllowed: row.execution_allowed === 1, updatedAt: row.updated_at, actorId: row.actor_id, lastReceiptJson: row.last_receipt_json });
  }

  /** Pure durable CAS: the service owns candidate allocation and all actor authorization. */
  compareAndSetWorkspaceAuthorization(input: { profileId: string; workspaceId: string; expectedPermissionRevision: number; next: WorkspaceExecutionAuthorizationRow }): boolean {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.compareAndSetWorkspaceAuthorization(input);
  }

  listWorkspaceThreads(input: { profileId: string; workspaceId: string; cursor?: string; limit?: number }): MultiAgentPage<MultiAgentThreadBinding> {
    boundedString(input.profileId); boundedString(input.workspaceId); if (input.cursor !== undefined) boundedString(input.cursor);
    const limit = this.limit(input.limit ?? 50, 50);
    const rows = this.db.prepare('SELECT thread_id FROM thread_bindings WHERE profile_id=? AND workspace_id=? AND thread_id>? ORDER BY thread_id LIMIT ?')
      .all(input.profileId, input.workspaceId, input.cursor ?? '', limit + 1) as Array<{ thread_id: string }>;
    const items = rows.slice(0, limit).map(row => this.getThread(row.thread_id)!);
    return { items, nextCursor: rows.length > limit ? items.at(-1)!.threadId : null };
  }

  listWorkspaceGroups(input: { threadId: string; bootId: string; cursor?: string; limit?: number }): MultiAgentPage<DesktopMultiAgentGroup> {
    boundedString(input.threadId); boundedString(input.bootId); const limit = this.limit(input.limit ?? 50, 50);
    const [time, id] = this.cursor(input.cursor, Number.MAX_SAFE_INTEGER, '\uffff');
    const rows = this.db.prepare('SELECT data_json,logical_bytes FROM groups WHERE thread_id=? AND boot_id=? AND historical_only=0 AND (created_at<? OR (created_at=? AND group_id<?)) ORDER BY created_at DESC,group_id DESC LIMIT ?')
      .all(input.threadId, input.bootId, time, time, id, limit + 1) as unknown as JsonRow[];
    return this.page(rows.map(row => { const group = this.parse<DesktopMultiAgentGroup>(row); return { ...group, byteUsage: this.getByteUsage(group.groupId) }; }), limit, group => [group.createdAt, group.groupId]);
  }

  beginThreadDeletion(threadId: string, receipt: ThreadDeletionReceipt): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.beginThreadDeletion(threadId,receipt);
  }

  updateThreadDeletion(threadId: string, operationId: string, result: MultiAgentControlResult): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.updateThreadDeletion(threadId,operationId,result);
  }

  /** Called only after the service's physical host/core/Goal gate, not by tools. */
  deleteThreadHistory(threadId: string, operationId: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.deleteThreadHistory(threadId,operationId);
  }

  createGroup(threadId: string, permissionRevision = 0): DesktopMultiAgentGroup {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.createGroup(threadId,permissionRevision);
  }

  activeGroup(threadId: string): DesktopMultiAgentGroup | null {
    const id = this.getThread(threadId)?.activeGroupId;
    return id ? this.getGroup(id) : null;
  }

  getGroup(groupId: string): DesktopMultiAgentGroup | null {
    const data = this.readOne<DesktopMultiAgentGroup>('groups', 'group_id', groupId);
    return data ? { ...data, byteUsage: this.getByteUsage(groupId) } : null;
  }
  requireGroup(groupId: string): DesktopMultiAgentGroup {
    const group = this.getGroup(groupId);
    if (!group) throw new Error('unknown multi-agent group');
    return group;
  }

  /** A corrupt decoded identity must never select the next mutation's SQL key.
   * Keep the first original error sticky even when a transaction rolls back the
   * corrupt bytes, so abort/settlement and already admitted ports cannot write. */
  private failUsageIdentity(...original: [] | [unknown]): never {
    const error = original.length ? original[0] : Error('desktop_multi_agent_usage_identity_mismatch');
    const writer = knownMultiAgentWriter(this);
    writer.integrityFailure ??= { error };
    throw writer.integrityFailure.error;
  }
  hasUsageIdentityFailure(): boolean { return knownMultiAgentWriter(this).integrityFailure !== undefined; }

  readUsageGroupIdentity(groupId: string, expectedThreadId: string): DesktopMultiAgentGroup {
    assertKnownMultiAgentIntegrity(knownMultiAgentWriter(this));
    const row = this.db.prepare('SELECT group_id,thread_id,boot_id,historical_only,created_at,byte_usage,data_json FROM groups WHERE group_id=?')
      .get(groupId) as { group_id: string; thread_id: string; boot_id: string; historical_only: number; created_at: number; byte_usage: number; data_json: string } | undefined;
    if (!row) return this.failUsageIdentity();
    let decoded: unknown;
    try { decoded = JSON.parse(row.data_json); } catch (error) { return this.failUsageIdentity(error); }
    if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) return this.failUsageIdentity();
    const group = decoded as DesktopMultiAgentGroup;
    if (row.group_id !== groupId || row.thread_id !== expectedThreadId || row.boot_id !== this.bootId
      || group.groupId !== row.group_id || group.threadId !== row.thread_id || group.bootId !== row.boot_id
      || typeof group.historicalOnly !== 'boolean' || Number(group.historicalOnly) !== row.historical_only
      || group.createdAt !== row.created_at || !Number.isSafeInteger(row.created_at) || row.created_at < 0
      || !Number.isSafeInteger(row.byte_usage) || row.byte_usage < 0) return this.failUsageIdentity();
    return { ...group, byteUsage: row.byte_usage };
  }

  readUsageIdentity(groupId: string, agentId: string, expectedThreadId: string): { group: DesktopMultiAgentGroup; agent: DesktopAgentSnapshot } {
    const group = this.readUsageGroupIdentity(groupId, expectedThreadId);
    const row = this.db.prepare('SELECT group_id,agent_id,parent_id,created_at,data_json FROM agents WHERE group_id=? AND agent_id=?')
      .get(groupId, agentId) as { group_id: string; agent_id: string; parent_id: string | null; created_at: number; data_json: string } | undefined;
    if (!row) return this.failUsageIdentity();
    let decoded: unknown;
    try { decoded = JSON.parse(row.data_json); } catch (error) { return this.failUsageIdentity(error); }
    if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) return this.failUsageIdentity();
    const agent = decoded as DesktopAgentSnapshot;
    if (row.group_id !== groupId || row.agent_id !== agentId || agent.id !== row.agent_id
      || agent.parentId !== row.parent_id || !(row.parent_id === null || typeof row.parent_id === 'string' && row.parent_id.length > 0)
      || agent.createdAt !== row.created_at || !Number.isSafeInteger(row.created_at) || row.created_at < 0) return this.failUsageIdentity();
    return { group, agent: this.withUnread(groupId, agent) };
  }
  putGroup(group: DesktopMultiAgentGroup, control = false): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.putGroup(group,control);
  }

  clearActiveGroup(threadId: string, expectedGroupId: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.clearActiveGroup(threadId,expectedGroupId);
  }

  findThreadOperation(threadId: string, operationId: string, command: string): MultiAgentOperation | null {
    const row = this.db.prepare("SELECT o.data_json,o.logical_bytes FROM operations o JOIN groups g ON g.group_id=o.group_id WHERE g.thread_id=? AND o.operation_id=? AND json_extract(o.data_json,'$.command')=? LIMIT 1")
      .get(threadId, operationId, command) as JsonRow | undefined;
    return row ? this.parse<MultiAgentOperation>(row) : null;
  }

  /** Physical gate spans history as well as the active pointer; never trusts UI status. */
  threadHasUnreleasedResources(threadId: string): boolean {
    const live = this.db.prepare(`SELECT 1 FROM agents a JOIN groups g ON g.group_id=a.group_id WHERE g.thread_id=? AND (
      json_extract(a.data_json,'$.executionActive')=1 OR json_extract(a.data_json,'$.sessionResident')=1 OR json_extract(a.data_json,'$.runtimeResident')=1
      OR json_extract(a.data_json,'$.cleanupPending')=1 OR COALESCE(json_extract(a.data_json,'$.cleanupError'),'')<>''
      OR (json_extract(a.data_json,'$.activationState') IN ('prepared','activating') AND json_extract(a.data_json,'$.turn')>0)) LIMIT 1`).get(threadId);
    const disk = this.db.prepare("SELECT 1 FROM managed_resources r JOIN groups g ON g.group_id=r.group_id WHERE g.thread_id=? AND json_extract(r.data_json,'$.state') NOT IN ('released','retained_by_policy') LIMIT 1").get(threadId);
    return Boolean(live || disk);
  }

  /** Thread-wide history includes retained/old-boot children, never root-only groups. */
  threadHasAgentHistory(threadId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM groups g WHERE g.thread_id=? AND EXISTS (
      SELECT 1 FROM agents a WHERE a.group_id=g.group_id AND a.parent_id IS NOT NULL
    ) LIMIT 1`).get(threadId));
  }

  goalChildReadiness(groupId: string): 'ready' | 'waiting_children' | 'children_need_attention' {
    const failed = this.db.prepare(`SELECT 1 FROM messages m JOIN agents a ON a.group_id=m.group_id AND a.agent_id=m.sender_agent_id
      WHERE m.group_id=? AND m.delivery_state<>'context_applied' AND a.parent_id IS NOT NULL AND (
        json_extract(m.data_json,'$.kind')='error' OR (json_extract(m.data_json,'$.kind')='result'
        AND json_extract(a.data_json,'$.status') IN ('failed','interrupted'))) LIMIT 1`).get(groupId);
    if (failed) return 'children_need_attention';
    const live = this.db.prepare(`SELECT 1 FROM agents WHERE group_id=? AND parent_id IS NOT NULL AND (
      json_extract(data_json,'$.executionActive')=1 OR (json_extract(data_json,'$.turn')>0 AND json_extract(data_json,'$.activationState') IN ('prepared','activating'))) LIMIT 1`).get(groupId);
    const unread = this.db.prepare("SELECT 1 FROM messages WHERE group_id=? AND delivery_state<>'context_applied' AND json_extract(data_json,'$.kind') IN ('result','error') LIMIT 1").get(groupId);
    return live || unread ? 'waiting_children' : 'ready';
  }

  listGroups(threadId: string, cursor?: string, limit = 50, options: { onlyWithChildren?: boolean } = {}): MultiAgentPage<DesktopMultiAgentGroup> {
    const [time, id] = this.cursor(cursor, Number.MAX_SAFE_INTEGER, '\uffff');
    const childFilter = options.onlyWithChildren
      ? ' AND EXISTS (SELECT 1 FROM agents a WHERE a.group_id=groups.group_id AND a.parent_id IS NOT NULL)' : '';
    const rows = this.db.prepare(`SELECT data_json,logical_bytes FROM groups WHERE thread_id=?${childFilter} AND (created_at<? OR (created_at=? AND group_id<?)) ORDER BY created_at DESC,group_id DESC LIMIT ?`)
      .all(threadId, time, time, id, this.limit(limit, 50) + 1) as unknown as JsonRow[];
    return this.page(rows.map(row => {
      const group = this.parse<DesktopMultiAgentGroup>(row);
      return { ...group, byteUsage: this.getByteUsage(group.groupId) };
    }), limit, item => [item.createdAt, item.groupId]);
  }

  putAgent(groupId: string, input: Pick<DesktopAgentSnapshot, 'id' | 'parentId' | 'taskName' | 'canonicalName' | 'depth' | 'status' | 'turn'> & Partial<DesktopAgentSnapshot>, control = false): DesktopAgentSnapshot {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.putAgent(groupId,input,control);
  }
  getAgent(groupId: string, agentId: string): DesktopAgentSnapshot | null {
    const agent = this.readScoped<DesktopAgentSnapshot>('agents', groupId, 'agent_id', agentId);
    return agent ? this.withUnread(groupId, agent) : null;
  }
  listAgents(groupId: string, cursor?: string, limit = 50, maxBytes = 48 * 1024,
    guardIO: <T>(query: () => T) => T = query => query()): MultiAgentPage<DesktopAgentSnapshot> {
    const [time, id] = this.cursor(cursor, -1, '');
    const queryLimit = this.limit(limit, 50) + 1;
    const agents = guardIO(() => {
      const rows = this.db.prepare('SELECT data_json,logical_bytes FROM agents WHERE group_id=? AND (created_at>? OR (created_at=? AND agent_id>?)) ORDER BY created_at,agent_id LIMIT ?')
        .all(groupId, time, time, id, queryLimit) as unknown as JsonRow[];
      return rows.map(row => this.withUnread(groupId, this.parse<DesktopAgentSnapshot>(row)));
    });
    const page = this.page(agents, limit, item => [item.createdAt, item.id]);
    const items: DesktopAgentSnapshot[] = []; let bytes = 256;
    for (const agent of page.items) {
      const size = Buffer.byteLength(JSON.stringify(agent)) + 1;
      if (bytes + size > maxBytes && items.length) break;
      if (size > maxBytes) throw new Error('agent exceeds wire page limit');
      items.push(agent); bytes += size;
    }
    return { items, nextCursor: items.length < page.items.length ? Buffer.from(JSON.stringify([items.at(-1)!.createdAt, items.at(-1)!.id])).toString('base64url') : page.nextCursor };
  }
  allAgents(groupId: string): DesktopAgentSnapshot[] { return this.readGroupRows('agents', groupId); }

  residentAgents(groupId: string): DesktopAgentSnapshot[] {
    const rows = this.db.prepare("SELECT data_json,logical_bytes FROM agents WHERE group_id=? AND parent_id IS NOT NULL AND json_extract(data_json,'$.resourcesReleased')=0 ORDER BY created_at,agent_id LIMIT 8").all(groupId) as unknown as JsonRow[];
    return rows.map(row => this.withUnread(groupId, this.parse<DesktopAgentSnapshot>(row)));
  }
  agentCounts(groupId: string): { total: number; running: number; completed: number; failed: number; unread: number } {
    const row = this.db.prepare("SELECT COUNT(*) total,COALESCE(SUM(json_extract(data_json,'$.status')='running'),0) running,COALESCE(SUM(json_extract(data_json,'$.status')='completed'),0) completed,COALESCE(SUM(json_extract(data_json,'$.status')='failed'),0) failed FROM agents WHERE group_id=?").get(groupId) as { total: number; running: number; completed: number; failed: number };
    const unread = this.db.prepare("SELECT COUNT(*) count FROM messages WHERE group_id=? AND delivery_state<>'context_applied'").get(groupId) as { count: number };
    return { ...row, unread: unread.count };
  }
  private withUnread(groupId: string, agent: DesktopAgentSnapshot): DesktopAgentSnapshot {
    const row = this.db.prepare("SELECT COUNT(*) count FROM messages WHERE group_id=? AND receiver_id=? AND delivery_state<>'context_applied'").get(groupId, agent.id) as { count: number };
    return { ...agent, unreadMessages: row.count };
  }

  appendEvent(groupId: string, input: { kind: MultiAgentEventKind; agentId: string; payload: Record<string, unknown>; turnId?: string }): MultiAgentDurableEvent {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.appendEvent(groupId,input);
  }
  readEvents(groupId: string, afterSeq = 0, limit = 100): MultiAgentDurableEvent[] {
    this.requireGroup(groupId);
    const rows = this.db.prepare('SELECT data_json,logical_bytes FROM events WHERE group_id=? AND seq>? ORDER BY seq LIMIT ?')
      .all(groupId, Math.max(0, afterSeq), this.limit(limit, 100)) as unknown as JsonRow[];
    return rows.map(row => this.parse(row));
  }

  createActivityRun(input: Pick<AgentActivityRun, 'runId' | 'groupId' | 'kind' | 'originId' | 'rootTaskId'>): AgentActivityRun {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.createActivityRun(input);
  }
  getActivityRun(runId: string): AgentActivityRun | null { return this.readOne('activity_runs', 'run_id', runId); }
  getActivityRuns(groupId: string): AgentActivityRun[] { return this.readGroupRows('activity_runs', groupId); }
  *pendingActivityRuns(): Generator<AgentActivityRun> {
    let cursor = '';
    for (;;) {
      const rows = this.db.prepare("SELECT data_json,logical_bytes FROM activity_runs WHERE run_id>? AND json_extract(data_json,'$.terminalEventId') IS NULL ORDER BY run_id LIMIT 100").all(cursor) as unknown as JsonRow[];
      if (!rows.length) return;
      for (const row of rows) { const run = this.parse<AgentActivityRun>(row); cursor = run.runId; yield run; }
    }
  }
  getActivityMembers(runId: string): AgentActivityMember[] {
    return (this.db.prepare('SELECT data_json,logical_bytes FROM activity_members WHERE run_id=? ORDER BY rowid').all(runId) as unknown as JsonRow[]).map(row => this.parse(row));
  }
  putActivityMember(member: AgentActivityMember): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.putActivityMember(member);
  }
  confirmActivityRootTerminal(runId: string, proof: NonNullable<AgentActivityRun['rootTerminal']>): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.confirmActivityRootTerminal(runId,proof);
  }
  markActivityRunUnknown(runId: string, code: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.markActivityRunUnknown(runId,code);
  }
  finalizeActivityRun(runId: string): AgentActivityRun | null {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.finalizeActivityRun(runId);
  }

  sendMessage(groupId: string, input: { sender: MultiAgentSender; receiverId: string; text: string; kind?: MultiAgentMessage['kind']; contentId?: string; truncated?: boolean;bodyUnavailable?:true }, settlement = false): MultiAgentMessage {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.sendMessage(groupId,input,settlement);
  }
  /** Main settlement only: an unconfirmed claim cannot follow a closed receiver. */
  rerouteClosedHandoffs(groupId: string, agentId: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.rerouteClosedHandoffs(groupId,agentId);
  }
  listMessages(groupId: string, receiverId: string): MultiAgentMessage[] {
    const rows = this.db.prepare('SELECT data_json,logical_bytes FROM messages WHERE group_id=? AND receiver_id=? ORDER BY created_at,rowid').all(groupId, receiverId) as unknown as JsonRow[];
    return rows.map(row => this.parse(row));
  }
  hasUnread(groupId: string, receiverId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM messages WHERE group_id=? AND receiver_id=? AND delivery_state='unread' LIMIT 1").get(groupId, receiverId));
  }
  /** Main-owned input facts only; this is not a cross-process write fence. */
  captureSemanticInputBoundary(groupId: string, receiverId: string): (() => void) | undefined {
    const inspect = () => {
      if (this.closed) throw new Error('semantic_mailbox_closed');
      const group = this.requireGroup(groupId), thread = this.getThread(group.threadId);
      if (group.bootId !== this.bootId || group.historicalOnly || !thread || thread.activeGroupId !== groupId
        || thread.deleteState && thread.deleteState !== 'none' || !this.getAgent(groupId, receiverId)) throw new Error('semantic_mailbox_owner_changed');
      const blocked = Boolean(thread.pendingApprovalCount) || Boolean(this.db.prepare(
        "SELECT 1 FROM messages WHERE group_id=? AND receiver_id=? AND delivery_state<>'context_applied' LIMIT 1").get(groupId, receiverId));
      const changes = group.lastSeq, threadRevision = thread.threadRevision;
      const external = this.db.prepare('PRAGMA data_version').get()!.data_version;
      if (!Number.isSafeInteger(changes) || !Number.isSafeInteger(threadRevision) || !Number.isSafeInteger(external)) throw new Error('semantic_mailbox_revision');
      return { blocked, changes, threadRevision, external };
    };
    const captured = inspect();
    if (captured.blocked) return undefined;
    return () => {
      const current = inspect();
      if (current.blocked || current.changes !== captured.changes || current.threadRevision !== captured.threadRevision || current.external !== captured.external) throw new Error('semantic_mailbox_changed');
    };
  }
  unreadMessageIds(groupId: string, receiverId: string, senderIds: readonly string[]): string[] {
    if (!senderIds.length) return [];
    const rows = this.db.prepare("SELECT data_json,logical_bytes FROM messages WHERE group_id=? AND receiver_id=? AND delivery_state='unread' ORDER BY created_at,rowid").iterate(groupId, receiverId);
    const result: string[] = [];
    for (const row of rows) {
      const message = this.parse<MultiAgentMessage>(row as unknown as JsonRow);
      if (message.sender.kind === 'agent' && senderIds.includes(message.sender.agentId)) result.push(message.messageId);
      if (result.length === 50) break;
    }
    return result;
  }
  drainInput(groupId: string, receiverId: string, turnId: string, maxBytes = 16 * 1024): MultiAgentDrainedBatch {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.drainInput(groupId,receiverId,turnId,maxBytes);
  }
  confirmApplied(groupId: string, claimId: string, turnId: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.confirmApplied(groupId,claimId,turnId);
  }
  returnClaim(groupId: string, claimId: string, expectedTurnId?: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.returnClaim(groupId,claimId,expectedTurnId);
  }

  putContent(groupId: string, agentId: string, text: string, settlement = false, unavailable?: {status: DesktopAgentSnapshot['status']}): MultiAgentContent {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.putContent(groupId,agentId,text,settlement,unavailable);
  }
  readContent(groupId: string, contentId: string, offset: number, limit = 64 * 1024): MultiAgentContentPage {
    const content = this.readScoped<MultiAgentContent>('contents', groupId, 'content_id', contentId);
    if (!content) throw new Error('unknown content or group mismatch');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > content.byteLength) throw new Error('invalid content offset');
    const bytes = Buffer.from(content.utf8Text, 'utf8').subarray(offset, offset + this.limit(limit, 64 * 1024));
    return { contentId, base64: bytes.toString('base64'), nextOffset: offset + bytes.length, byteLength: content.byteLength, sha256: content.sha256, truncated: content.truncated,...(content.bodyUnavailable?{bodyUnavailable:true as const,status:content.status}:{}) };
  }

  /** Internal rollback/retention primitive; caller authorization belongs to the service. */
  deleteUnreferencedContent(groupId: string, contentId: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.deleteUnreferencedContent(groupId,contentId);
  }

  private nextPresentationOrdinal(groupId:string):number {
    const row=this.db.prepare("SELECT COALESCE(MAX(ordinal),0) AS ordinal FROM (SELECT json_extract(data_json,'$.presentationOrdinal') AS ordinal FROM agents WHERE group_id=? UNION ALL SELECT json_extract(data_json,'$.presentationReservation.ordinal') AS ordinal FROM operations WHERE group_id=?)").get(groupId,groupId) as {ordinal:number};
    const ordinal=Number(row.ordinal)+1;
    if(!Number.isSafeInteger(ordinal)||ordinal<1)throw Error('presentation reservation capacity exhausted');
    return ordinal;
  }
  private presentationForAgent(groupId:string,agentId:string):number|undefined {
    const rows=this.db.prepare("SELECT data_json,logical_bytes FROM operations WHERE group_id=? AND json_extract(data_json,'$.presentationReservation.agentId')=?").all(groupId,agentId) as unknown as JsonRow[];
    if(rows.length>1)throw Error('presentation reservation conflict');
    return rows.length?this.parse<MultiAgentOperation>(rows[0]).presentationReservation!.ordinal:undefined;
  }
  /** Host metadata allocation in the same durable operation; never publishes an actor. */
  reservePresentationOrdinal(input:{groupId:string;operationId:string;requestHash:string;agentId:string}):number {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.reservePresentationOrdinal(input);
  }

  /** Immutable metadata only; admission still requires the actual Main and execution capabilities. */
  reserveManagedFollowupTurn(input:{groupId:string;operationId:string;requestHash:string;agentId:string;previousTurnId:string;expectedTurn:number;rootEpoch:number;messageHash:string;closureHash:string}):NonNullable<MultiAgentOperation['managedTurnReservation']> {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.reserveManagedFollowupTurn(input);
  }

  putOperation(operation: MultiAgentOperation, control = false): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.putOperation(operation,control);
  }
  getOperation(groupId: string, operationId: string): MultiAgentOperation | null { return this.readScoped('operations', groupId, 'operation_id', operationId); }

  /** Caller supplies a service-validated invocation; this store never issues a waiter or grant. */
  commitApprovalRequest(input: ApprovalRequestOperation): { created: boolean; operation: ApprovalRequestOperation } {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.commitApprovalRequest(input);
  }

  finalizeApproval(input: FinalizeApprovalInput): { changed: boolean; operation: ApprovalRequestOperation } {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.finalizeApproval(input);
  }

  private finalizeApprovalRecord(input: FinalizeApprovalInput, recovery: boolean): { changed: boolean; operation: ApprovalRequestOperation } {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.finalizeApprovalRecord(input,recovery);
  }

  listApprovalRequests(input: { groupId: string; bootId: string; cursor?: string; limit?: number }): MultiAgentPage<ApprovalRequestOperation> {
    boundedString(input.groupId); boundedString(input.bootId); if (input.cursor !== undefined) boundedString(input.cursor);
    const limit = this.limit(input.limit ?? 50, 50);
    const rows = this.db.prepare("SELECT data_json,logical_bytes FROM operations WHERE group_id=? AND json_extract(data_json,'$.result.approval.bootId')=? AND json_extract(data_json,'$.command')='approval_request' AND operation_id>? ORDER BY operation_id LIMIT ?")
      .all(input.groupId, input.bootId, input.cursor ?? '', limit + 1) as unknown as JsonRow[];
    const items = rows.slice(0, limit).map(row => captureApprovalOperation(this.parse(row)));
    return { items, nextCursor: rows.length > limit ? items.at(-1)!.operationId : null };
  }

  private rawPendingApprovalCount(threadId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM operations o JOIN groups g ON g.group_id=o.group_id WHERE g.thread_id=? AND json_extract(o.data_json,'$.command')='approval_request' AND json_extract(o.data_json,'$.result.approval.status')='pending'")
      .get(threadId) as { count: number };
    safeInteger(row.count); return row.count;
  }
  private updateApprovalCount(threadId: string, count: number, changedFact = false): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.updateApprovalCount(threadId,count,changedFact);
  }

  private recoverApprovalRequests(): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.recoverApprovalRequests();
  }
  pendingCloseOperations(groupId: string): MultiAgentOperation[] {
    return (this.db.prepare("SELECT data_json,logical_bytes FROM operations WHERE group_id=? AND json_extract(data_json,'$.command')='close' AND json_extract(data_json,'$.applyState')='applied' AND json_extract(data_json,'$.result.state')='cleanup_pending'")
      .all(groupId) as unknown as JsonRow[]).map(row => this.parse<MultiAgentOperation>(row));
  }
  putRootBinding(binding: MultiAgentRootBinding, control = false): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.putRootBinding(binding,control);
  }
  getRootBinding(taskId: string): MultiAgentRootBinding | null { return this.readOne('root_turns', 'source_task_id', taskId); }
  *previousRootBindings(): Generator<MultiAgentRootBinding> {
    let cursor = '';
    for (;;) {
      const rows = this.db.prepare('SELECT data_json,logical_bytes FROM root_turns WHERE boot_id<>? AND source_task_id>? ORDER BY source_task_id LIMIT 50')
        .all(this.bootId, cursor) as unknown as JsonRow[];
      for (const row of rows) { const binding = this.parse<MultiAgentRootBinding>(row); cursor = binding.sourceTaskId; yield binding; }
      if (rows.length < 50) break;
    }
  }
  putResource(resource: MultiAgentManagedResource, control = false): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.putResource(resource,control);
  }
  resources(groupId: string): MultiAgentManagedResource[] { return this.readGroupRows('managed_resources', groupId); }
  listResources(groupId: string, cursor?: string): MultiAgentPage<MultiAgentManagedResource> {
    if (cursor !== undefined && (!cursor || cursor.length > 256)) throw new Error('invalid resource cursor');
    const rows = (this.db.prepare('SELECT data_json,logical_bytes FROM managed_resources WHERE group_id=? AND resource_id>? ORDER BY resource_id LIMIT 51')
      .all(groupId, cursor ?? '') as unknown as JsonRow[]).map(row => this.parse<MultiAgentManagedResource>(row));
    const items: MultiAgentManagedResource[] = []; let bytes = 256;
    for (const row of rows.slice(0, 50)) {
      const size = Buffer.byteLength(JSON.stringify(row)) + 1;
      if (size > 48 * 1024) throw new Error('resource exceeds wire page limit');
      if (bytes + size > 48 * 1024) break;
      items.push(row); bytes += size;
    }
    return { items, nextCursor: items.length < rows.length ? items.at(-1)!.resourceId : null };
  }

  recoverPreviousBoot(): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.recoverPreviousBoot();
  }

  getByteUsage(groupId: string): number {
    return (this.db.prepare('SELECT byte_usage FROM groups WHERE group_id=?').get(groupId) as { byte_usage: number } | undefined)?.byte_usage ?? 0;
  }
  recomputeByteUsage(groupId: string): number {
    return TABLES.reduce((total, table) => total + (this.db.prepare(`SELECT data_json,logical_bytes FROM ${table} WHERE group_id=?`).all(groupId) as unknown as JsonRow[])
      .reduce((sum, row) => sum + Buffer.byteLength(encodeMultiAgentRow(JSON.parse(row.data_json))), 0), 0);
  }
  private repairByteUsage(groupId: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.repairByteUsage(groupId);
  }
  private assertWritable(groupId: string, settlement = false): void {
    const group = this.requireGroup(groupId);
    if (group.historicalOnly || group.bootId !== this.bootId) throw new Error('historical group is read-only');
    if (group.mutationBlockedReason && !settlement) throw new Error(group.mutationBlockedReason);
  }
  private putMessage(message: MultiAgentMessage, control = false): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.putMessage(message,control);
  }

  private write(table: Table, groupId: string, key: Record<string, SqlValue>, indexes: Record<string, SqlValue>, data: unknown, control: boolean): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.write(table,groupId,key,indexes,data,control);
  }

  private readOne<T>(table: Table, column: string, value: string): T | null {
    const row = this.db.prepare(`SELECT data_json,logical_bytes FROM ${table} WHERE ${column}=?`).get(value) as JsonRow | undefined;
    return row ? this.parse<T>(row) : null;
  }
  private readScoped<T>(table: Table, groupId: string, column: string, value: string): T | null {
    const row = this.db.prepare(`SELECT data_json,logical_bytes FROM ${table} WHERE group_id=? AND ${column}=?`).get(groupId, value) as JsonRow | undefined;
    return row ? this.parse<T>(row) : null;
  }
  private readGroupRows<T>(table: Table, groupId: string): T[] {
    return (this.db.prepare(`SELECT data_json,logical_bytes FROM ${table} WHERE group_id=? ORDER BY rowid`).all(groupId) as unknown as JsonRow[]).map(row => this.parse<T>(row));
  }
  private parse<T>(row: JsonRow): T { return JSON.parse(row.data_json) as T; }
  private limit(value: number, maximum: number): number {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('invalid page limit');
    return Math.min(maximum, value);
  }
  private cursor(value: string | undefined, time: number, id: string): [number, string] {
    if (!value) return [time, id];
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 2 || !Number.isFinite(parsed[0]) || typeof parsed[1] !== 'string') throw new Error('invalid page cursor');
    return parsed as [number, string];
  }
  private page<T>(items: T[], limit: number, identity: (value: T) => [number, string]): MultiAgentPage<T> {
    const size = this.limit(limit, 50);
    const visible = items.slice(0, size);
    return { items: visible, nextCursor: items.length > size ? Buffer.from(JSON.stringify(identity(visible.at(-1)!))).toString('base64url') : null };
  }

  private applySchema(version: number): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.applySchema(version);
  }

  private validateSchema(version: 1 | 2 | 3 | 4, base: string): void {
    const writer=admitKnownMultiAgentWriter(this);
    return writer.bodies.validateSchema(version,base);
  }
}
