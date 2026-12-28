import assert from 'node:assert/strict';
import {cpSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {pathToFileURL} from 'node:url';
import {build,transform} from 'esbuild';
import {isolateRuntimeProfile,privateTempDir} from './helpers/private-temp.js';

async function loadStore(root:string) {
  const outfile=join(root,'store.mjs');
  if(process.platform==='win32')cpSync('build/shared/native',join(root,'native'),{recursive:true});
  const {warnings}=await build({
    stdin:{resolveDir:join(process.cwd(),'runtime-core/desktop/electron'),loader:'ts',contents:`
      export * as api from './desktop-multi-agent-store.js';
      export {createOriginalMainDshFrames} from './main-dsh-bootstrap-data.js';
    `},
    outfile,bundle:true,platform:'node',format:'esm',target:'node22',packages:'external',
    banner:{js:"import {createRequire as __createRequire} from 'node:module'; const require=__createRequire(import.meta.url);"},
    // These optional providers currently have type-only exports. Erase their types
    // before linking without supplying any model or owner implementation.
    logLevel:'silent',
    plugins:[{name:'desktop-store-node',setup(builder){
      // Drop unused GUI imports so loading the store never triggers the Electron installer.
      builder.onResolve({filter:/^electron$/},()=>({path:'electron',external:true,sideEffects:false}));
      builder.onLoad({filter:/main-dsh-(model|business)-source\.ts$/},async({path})=>({
        loader:'js',contents:(await transform(readFileSync(path,'utf8'),{loader:'ts',target:'node22'})).code,
      }));
    }}],
  });
  // The standalone desktop tree omits these provider implementations. Fail on
  // any new unresolved import, including an accidental cross-module re-export.
  const unavailable=new Set([
    'assertOriginalMainDshPhysicalCompositionCached','readOriginalMainDshDraftSlot',
    'readOriginalDshAssessmentResult','readOriginalMainDshBusinessSettlement',
    'readOriginalDshModelPricingRequest','loadOriginalKSwarmServicePorts',
    'hasDesktopWriterRelay','callDesktopWriterRelay','drainDesktopWriterRelay',
    'getDesktopDispatchBusinessTransport','getDesktopPreparationTransport',
    'readDesktopPreparationAcceptedWorkBinding','loadOriginalBrokerServicesReader',
  ]);
  for(const warning of warnings){
    const name=/^Import "([^"]+)"/.exec(warning.text)?.[1];
    assert.ok(warning.id==='import-is-undefined'&&name&&unavailable.has(name),warning.text);
  }
  return import(pathToFileURL(outfile).href);
}

test('desktop multi-agent store',async t=>{
  isolateRuntimeProfile(t);
  const root=privateTempDir(join(process.cwd(),'node_modules/.kteam-desktop-store-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const {api,createOriginalMainDshFrames}=await loadStore(root);
  const thread={threadId:'thread',profileId:'profile',workspaceId:'workspace',cwd:root};
  const sender={kind:'user',actorId:'operator'};

  function open(ctx:TestContext,name:string,options:object={}) {
    const store=new api.DesktopMultiAgentStore(join(root,name+'.sqlite'),options);
    ctx.after(()=>store.close());
    return store;
  }
  function group(ctx:TestContext,name:string) {
    const store=open(ctx,name);
    store.claimBootOwnership();
    store.registerThread(thread);
    const {groupId}=store.createGroup(thread.threadId);
    return {store,groupId,agentId:'root_'+groupId};
  }

  await t.test('the public readers require the store’s original source',ctx=>{
    const store=open(ctx,'readers');
    assert.deepEqual(api.truncateMultiAgentText('甲乙',5),{text:'甲',truncated:true});
    assert.equal(api.encodeMultiAgentRow({z:1,a:{y:0,b:false}}),'{"a":{"b":false,"y":0},"z":1}');
    assert.throws(()=>api.readOriginalDshAdmissionPort(store,{}),/DSH_A_ORIGINAL_SOURCE_REQUIRED/);
    assert.throws(()=>api.readOriginalDshUserControlPort(store,{}),/DSH_A_ORIGINAL_USER_SOURCE_REQUIRED/);
    const readers=[
      'readOriginalDshClaimedCommand','readOriginalDshGithubReadAuthority','readOriginalDshDesktopState',
      'readOriginalDshAssessmentRequest','assertOriginalDshAssessmentExecutionAuthority','readOriginalDshAssessmentSourceBody',
      'readOriginalDshDraftSourceBody','readOriginalDshUserBudgetAudience','readOriginalDshBudgetObservationAudience',
      'readOriginalDshBudgetSettlementAudience','readOriginalDshAutoAdmissionWindow','readOriginalDshAutoAdmissionWindowBaseline',
      'readOriginalDshDraftAdmissionRequest','readOriginalDshAdmissionPlans','readOriginalDshDomainMetadata',
    ];
    assert.deepEqual(Object.keys(api).sort(),[
      'DesktopMultiAgentStore','captureApprovalOperationForWrite','encodeMultiAgentRow','truncateMultiAgentText',
      'readOriginalDshAdmissionPort','readOriginalDshUserControlPort',...readers,
    ].sort());
    for(const name of readers)assert.throws(()=>api[name]({},store,{},{}),/DSH_A_ORIGINAL_SOURCE_REQUIRED/,name);
  });

  await t.test('failed transactions roll back events and byte accounting and seal their ports',ctx=>{
    const {store,groupId,agentId}=group(ctx,'transactions');
    const usage=store.getByteUsage(groupId),published:number[]=[];
    store.subscribe(({seq}:{seq:number})=>published.push(seq));
    const send=()=>store.sendMessage(groupId,{sender,receiverId:agentId,text:'消息'});
    assert.throws(()=>store.transaction(()=>{
      send();
      store.createGroup(thread.threadId);
    }),/already has an active group/);
    assert.deepEqual(store.listMessages(groupId,agentId),[]);
    assert.deepEqual(store.readEvents(groupId),[]);
    assert.deepEqual(published,[]);
    assert.equal(store.getByteUsage(groupId),usage);
    const port=store.transaction((port:unknown)=>port);
    assert.throws(()=>port.registerThread(thread),/known_writer_fence_port_owner_expired/);
    send();
    const {claimId}=store.drainInput(groupId,agentId,'turn');
    assert.ok(claimId);
    assert.throws(()=>store.confirmApplied(groupId,claimId,'other'),/stale message claim/);
    store.confirmApplied(groupId,claimId,'turn');
    store.confirmApplied(groupId,claimId,'turn');
    assert.deepEqual(published,[1,2]);
    assert.deepEqual(store.drainInput(groupId,agentId,'next'),{claimId:null,messages:[]});
    assert.equal(store.getByteUsage(groupId),store.recomputeByteUsage(groupId));
  });

  await t.test('activity completion waits for a matching root proof and publishes once',ctx=>{
    const {store,groupId,agentId}=group(ctx,'activity');
    const run={runId:'run',groupId,kind:'root',originId:'origin',rootTaskId:'task'};
    const first=store.createActivityRun(run);
    assert.deepEqual(store.createActivityRun(run),first);
    assert.throws(()=>store.createActivityRun({...run,originId:'other'}),/activity_run_conflict/);
    store.putActivityMember({runId:run.runId,groupId,agentId,memberId:'member',operationId:'op',
      state:'settled',physicalSettled:true,outcome:'completed'});
    store.markActivityRunUnknown(run.runId,'source_lost');
    assert.equal(store.getActivityRun(run.runId).state,'unknown');
    const proof={taskId:'task',sessionId:'session',eventIndex:1,outcome:'completed'};
    assert.throws(()=>store.confirmActivityRootTerminal(run.runId,{...proof,taskId:'other'}),/activity_root_proof_mismatch/);
    store.confirmActivityRootTerminal(run.runId,proof);
    const terminal=store.finalizeActivityRun(run.runId);
    assert.equal(terminal.state,'completed');
    assert.deepEqual(store.finalizeActivityRun(run.runId),terminal);
    const events=store.readEvents(groupId);
    assert.equal(events.length,3);
    assert.equal(events.at(-1).eventId,terminal.terminalEventId);
  });

  await t.test('restart invalidates pending approvals and leaves uncertain operations for reconciliation',ctx=>{
    const {store,groupId,agentId}=group(ctx,'recovery');
    const request=api.captureApprovalOperationForWrite({
      groupId,operationId:'approval-request:one',requestHash:'request',command:'approval_request',applyState:'applied',
      result:{approval:{
        ...thread,groupId,agentId,bootId:store.bootId,approvalId:'one',turn:1,turnId:'turn',canonicalName:'/root',
        toolName:'write',ownerId:'owner',slotId:'slot',capabilityId:'cap',revision:1,permissionRevision:0,
        invocationNonce:'nonce',inputSha256:'0'.repeat(64),inputByteLength:0,issuedAt:1,minDeadlineAt:2,
        status:'pending',persistenceState:'confirmed',
      }},
    });
    assert.throws(()=>store.registerThread({...thread,profileId:'other'}),/thread ownership mismatch/);
    const foreign=structuredClone(request);
    foreign.result.approval.workspaceId='other';
    assert.throws(()=>store.commitApprovalRequest(foreign),/approval request ownership mismatch/);
    assert.equal(store.commitApprovalRequest(request).created,true);
    assert.equal(store.commitApprovalRequest(request).created,false);
    assert.throws(()=>store.commitApprovalRequest({...request,requestHash:'different'}),/operation_id_conflict/);
    assert.equal(store.getThread(thread.threadId).pendingApprovalCount,1);
    store.putOperation({groupId,operationId:'spawn',command:'spawn',requestHash:'spawn',applyState:'prepared',result:{targetAgentId:'child'}});
    store.sendMessage(groupId,{sender,receiverId:agentId,text:'处理中'});
    assert.ok(store.drainInput(groupId,agentId,'turn').claimId);
    store.settleBootOwnership();
    store.close();

    const next=open(ctx,'recovery');
    next.claimBootOwnership();
    next.recoverPreviousBoot();
    next.recoverPreviousBoot();
    assert.equal(next.getThread(thread.threadId).pendingApprovalCount,0);
    assert.equal(next.getThread(thread.threadId).activeGroupId,null);
    assert.equal(next.getOperation(groupId,'spawn').applyState,'unknown');
    assert.equal(next.getAgent(groupId,agentId).status,'interrupted');
    assert.equal(next.listMessages(groupId,agentId)[0].deliveryState,'unread');
    const approval=next.getOperation(groupId,request.operationId).result.approval;
    assert.equal(approval.status,'invalidated');
    assert.equal(approval.reason,'restart');
    assert.equal(next.readEvents(groupId).length,3);
    assert.throws(()=>next.sendMessage(groupId,{sender,receiverId:agentId,text:'重试'}),/historical group is read-only/);
    assert.equal(next.getByteUsage(groupId),next.recomputeByteUsage(groupId));
  });

  await t.test('DSH migration checks ownership, retries after SQLite contention and survives reopening',async ctx=>{
    const live=()=>assert.equal(store.isClosed(),false);
    const {methods:source}=createOriginalMainDshFrames(live,()=>{live();api.readOriginalDshAdmissionPort(store,source);},()=>Boolean(store));
    const store=open(ctx,'dsh',{dshAdmissionSource:source});
    const port=api.readOriginalDshAdmissionPort(store,source);
    assert.equal(api.readOriginalDshUserControlPort(store,source),port);
    assert.ok(Object.isFrozen(port));
    assert.deepEqual(Reflect.ownKeys(port),[
      'prepareDraft','finalizeAdmission','importOwnerReceipt','commitAdmission','prepareAdmission',
      'establishWindow','importBrokerControlReceipt','importControlReceipt','readOperation',
      'registerBrokerOwnerDomain','registerOwnerDomain','claimCommand','enrollAuthority',
      'commitGithubSourceScan','commitGithubSourceSetup','applyControl','reserveAssessment',
      'importAssessmentCandidate','publishEgressPolicy','putMandate','pinBudget','upgradeAdmission',
      'readEvaluationBasis','initialize','establishSourceBinding','importVerifiedInput',
      'narrowSourceBinding','readSourceInput','waitKnown',
    ]);
    assert.throws(()=>api.readOriginalDshAdmissionPort(store,{...source}),/DSH_A_ORIGINAL_SOURCE_REQUIRED/);
    const init=source.openBootstrap('initialize'),upgrade=source.openBootstrap('migrate_admission');
    const user={requestSource:'user'},scheduler={requestSource:'scheduler'};
    assert.throws(()=>port.initialize(init,user),/DSH_A_STORE_OWNER_UNAVAILABLE/);
    store.claimBootOwnership();
    assert.throws(()=>port.initialize(init,scheduler),/DSH_A_SOURCE_REQUIRED/);
    assert.throws(()=>port.initialize({...init},user),/DSH_MAIN_NATIVE_AUTHORITY_REQUIRED/);
    assert.equal(port.initialize(init,user).profile,'main_dsh_source_ingress_writer_v1');
    const db=new DatabaseSync(join(root,'dsh.sqlite'));
    try{
      const version=()=>db.prepare('PRAGMA user_version').get()!.user_version;
      assert.equal(version(),5);
      db.exec('BEGIN IMMEDIATE');
      assert.throws(()=>port.upgradeAdmission(upgrade,user),/database is locked/);
      db.exec('ROLLBACK');
      assert.equal(version(),5);
      assert.throws(()=>port.upgradeAdmission(upgrade,scheduler),/DSH_A_SOURCE_REQUIRED/);
      const result=port.upgradeAdmission(upgrade,user);
      assert.equal(result.profile,'main_dsh_admission_authority_v1');
      assert.deepEqual(port.upgradeAdmission(upgrade,user),result);
      assert.equal(version(),6);
    }finally{db.close();}
    const history=source.openReadHistory({schemaVersion:1,query:{kind:'command',commandId:'command'}});
    assert.throws(()=>port.readOperation(history,scheduler),/DSH_A_SCOPE_REQUIRED/);
    await port.waitKnown();
    store.settleBootOwnership();
    assert.throws(()=>port.initialize(init,user),/DSH_A_STORE_OWNER_UNAVAILABLE/);
    store.close();
    const next=open(ctx,'dsh');
    next.claimBootOwnership();
    assert.throws(()=>api.readOriginalDshAdmissionPort(next,source),/DSH_A_ORIGINAL_SOURCE_REQUIRED/);
    next.registerThread(thread);
    assert.equal(next.getThread(thread.threadId).profileId,thread.profileId);
  });
});
