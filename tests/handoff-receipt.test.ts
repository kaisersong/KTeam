import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {handoffMemberPhase,handoffPhaseLabel,handoffRecoveryMarker,handoffRestartDecision} from '../src/protocol/handoff-receipt.js';
import {applyLocalHandoffRestart} from '../src/service/work-handoffs.js';
import {TeamStore} from '../src/service/team-store.js';
import {privateTempDir} from './helpers/private-temp.js';

test('handoff phases keep delivery, execution, failure and artifacts apart',()=>{
 assert.equal(handoffMemberPhase({dispatched:true,state:'queued',calls:0}),'delivered');
 assert.equal(handoffMemberPhase({dispatched:true,state:'running',calls:1}),'executed');
 assert.equal(handoffMemberPhase({dispatched:true,state:'delivered',hasReceipt:true,calls:2}),'executed');
 assert.equal(handoffMemberPhase({dispatched:true,state:'delivered',hasReceipt:true,artifactCount:1}),'artifact');
 assert.equal(handoffMemberPhase({dispatched:true,state:'blocked',artifactCount:1}),'failed');
 assert.equal(handoffMemberPhase({dispatched:true,state:'delivered',hasReceipt:false}),'failed');
 assert.equal(handoffMemberPhase({dispatched:false}),'failed');
 assert.equal(handoffPhaseLabel('delivered'),'已送达');
 assert.equal(handoffPhaseLabel('executed','running'),'执行中');
 assert.equal(handoffPhaseLabel('executed','delivered'),'已执行');
 assert.equal(handoffPhaseLabel('artifact'),'已有产物');
 assert.equal(handoffPhaseLabel('failed'),'失败');
});

test('a restart resumes only a matching recovery marker and otherwise marks the handoff interrupted',()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-handoff-receipt-'));
 const store=new TeamStore(root);
 try{
  const marker=handoffRecoveryMarker({id:'work-handoff:kept',children:[{botId:'member',jobId:'child',requestMessageId:'request'}]});
  store.enqueue('parent','room','origin');
  store.enqueue('child','room','request');
  const running=store.job('parent');
  running.state='running';running.currentHandoffId='work-handoff:kept';store.save(running);
  store.saveOperation({id:'work-handoff:kept',jobId:'parent',status:'parked',recoveryMarker:marker,children:[{botId:'member',jobId:'child',requestMessageId:'request'}]},0);
  store.recover();
  assert.equal(store.job('parent').reason,'host_restarted_result_unknown');
  assert.deepEqual(applyLocalHandoffRestart(store),[]);
  const resumed=store.job('parent');
  assert.equal(resumed.state,'waiting');
  assert.equal(resumed.handoffRecovery,'resume');
  assert.equal(resumed.handoffReceipt.recovery,'resume');
  assert.equal(resumed.handoffReceipt.members[0].phase,'delivered');
  assert.equal(store.operation('work-handoff:kept').status,'parked');
  assert.equal(store.jobs('room').length,2);

  store.enqueue('open','room','origin-2');
  const open=store.job('open');
  open.state='running';open.currentHandoffId='work-handoff:open';store.save(open);
  store.saveOperation({id:'work-handoff:open',jobId:'open',status:'waiting',recoveryMarker:handoffRecoveryMarker({id:'work-handoff:open',children:[{botId:'member',jobId:'child',requestMessageId:'request'}]}),children:[{botId:'member',jobId:'child',requestMessageId:'request'}]},0);
  store.recover();
  assert.deepEqual(applyLocalHandoffRestart(store),['work-handoff:open']);
  assert.equal(store.job('open').state,'unknown');
  assert.equal(store.operation('work-handoff:open').status,'waiting');
  const openOp=store.operation('work-handoff:open');
  store.saveOperation({...openOp,status:'returned'},openOp.revision);
  const settled=store.job('open');settled.state='delivered';delete settled.reason;store.save(settled);

  store.enqueue('lost','room','origin-3');
  const lost=store.job('lost');
  lost.state='running';lost.currentHandoffId='work-handoff:lost';store.save(lost);
  store.saveOperation({id:'work-handoff:lost',jobId:'lost',status:'creating',children:[{botId:'member',jobId:'child',requestMessageId:'request'}]},0);
  store.recover();
  assert.deepEqual(applyLocalHandoffRestart(store),[]);
  const interrupted=store.job('lost');
  assert.equal(interrupted.state,'blocked');
  assert.equal(interrupted.reason,'handoff_interrupted');
  assert.equal(interrupted.handoffRecovery,'interrupted');
  assert.equal(store.operation('work-handoff:lost').status,'interrupted');
  assert.equal(interrupted.handoffReceipt.members[0].phase,'delivered');
  assert.equal(handoffRestartDecision(interrupted,store.operation('work-handoff:lost')),'leave');
  assert.equal(store.jobs('room').filter(job=>job.id.startsWith('work-handoff')).length,0);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
