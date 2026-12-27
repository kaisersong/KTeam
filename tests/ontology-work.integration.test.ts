import {createHash,randomUUID} from 'node:crypto';
import {noDeliveryType} from '../src/ontology/collab-projection.js';
import {LOCAL_HUMAN,agentAddress} from '../src/service/collaboration.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {realUpstreams} from './helpers/real-upstreams.js';
import {OntologyHost} from '../src/ontology/host.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {EnterpriseConnectors} from '../src/service/enterprise-connectors.js';
import {WorkFacts} from '../src/service/work-facts.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {startHost} from '../src/service/server.js';

test('links are pinned to authorized work, keep no writable copy and disappear with the room',async()=>{
  const f=await realUpstreams(), store=new TeamStore(f.root);
  const connector=new EnterpriseConnectors({configRoot:join(f.root,'runtime')});
  const host=new OntologyHost(f.root,connector,new WorkFacts(f.upstream,store));
  try {
    const owner={requestSource:'user'};
    const coordinator=new TeamCoordinator(f.upstream,store,1,{
      catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'}),
    });
    const member=await coordinator.createMember({name:'质量检查',modelId:'fixture',requestId:'quality'},owner);
    const group=await coordinator.createGroup({title:'验收',memberAgentIds:[member.bot.id],requestId:'team'},owner);
    const roomId=group.room.roomId;
    store.enqueue('check-delivery',roomId,'origin');
    const root=store.job('check-delivery');
    const eventId=()=>'msg_'+randomUUID().replaceAll('-','');
    const request=(await f.upstream.aimp(roomId,'event',{id:eventId(),threadId:'probe',act:'request',body:'private payload',
      payload:{kind:'task.request@1',must_understand:true,description:'private payload',deadline:new Date(Date.now()+3600000).toISOString(),
        expires:new Date(Date.now()+300000).toISOString(),budget:'none',acceptance:{predicates:['artifact_hash']},
        assignee:agentAddress(member.bot.id),reviewer:LOCAL_HUMAN}})).task;
    root.task=(await f.upstream.aimp(roomId,'agent-event',{logicalAgentId:member.bot.id,id:eventId(),threadId:request.threadId,
      taskRef:request.taskRef,act:'accept',body:'accept',targetEvent:{id:request.headId,hash:request.headHash},
      payload:{kind:'task.accept@1',must_understand:true,terms_hash:request.termsHash,caveats:[]}})).task;
    root.state='waiting';
    store.save(root);
    const run=(action:string,input={})=>host.admin({domain:'quality',action,...input}) as Promise<any>;
    await run('create');
    const d=await run('draft',{term:'验收规则',kind:'Rule',definition:'复核交付清单'});
    const r=await run('submit',{id:d.id,revision:d.revision});
    const {concept:id}=await run('publish',{id:d.id,revision:r.revision,reason:'负责人核对'});
    const fact=(await run('work')).items[0];
    const link={roomId,workId:fact.id,version:fact.version,id,expectedVersion:1};
    await assert.rejects(run('link-work',{...link,expectedVersion:2}),/ontology_revision_conflict/);
    await assert.rejects(run('link-work',{...link,version:'stale'}),/work_fact_changed/);
    const {taskId}=await run('link-work',link);
    await run('link-work',link);
    const grant=await run('grant',{collab:true,propose:true});
    const tool=async(tool:string,input:Record<string,unknown>)=>host.tool('Ontology '+grant.token,{tool,input}) as Promise<any>;
    const details=await tool('collab_get_task',{id,taskId});
    assert.equal(details.items[0].commitment,'promised');
    assert.equal(details.items[0].owner,agentAddress(member.bot.id));
    assert.doesNotMatch(JSON.stringify(details),/private payload|验收|roomId|taskRef|messageId/);
    assert.equal((await tool('collab_list_commitments',{id})).items.length,1);
    const proposed={id,taskId,taskVersion:fact.version,expectedVersion:1,impact:'部分资料未到',remedy:'核对后再提交'};
    await assert.rejects(tool('collab_report_deviation',{...proposed,taskVersion:'old'}),/conflict/);
    const report=await tool('collab_report_deviation',proposed);
    assert.equal(report.status,'draft');
    assert.deepEqual(await tool('collab_report_deviation',proposed),report);
    const auditCount=async()=> (await run('audit')).events.filter((e:any)=>e.action==='collab_notice').length;
    assert.equal(await auditCount(),1);
    await run('collab-review',{id:report.id,revision:1,status:'recorded',reason:'偏差已核实'});
    assert.equal(await auditCount(),2);
    assert.deepEqual((await run('collab-inbox')).notices.map((n:any)=>n.reason),['deviation_recorded','deviation_submitted']);
    const graph=await run('graph',{id});
    assert.ok(graph.links.some((e:any)=>e.relation==='made_by'));
    assert.ok(graph.links.some((e:any)=>e.relation==='impacts'));
    await tool('ontology_submit_feedback',{id,taskId,comment:'请补充验收周期'});
    assert.ok((await run('graph',{id})).links.some((e:any)=>e.relation==='in_task'));
    await assert.rejects(tool('collab_get_task',{id,taskId:'unknown'}),/denied/);
    assert.equal((await run('work',{id})).items[0].linkedVersion,1);
    assert.equal((await run('audit')).events.filter((e:any)=>e.action==='about').length,1);
    assert.equal(store.job(root.id).state,'waiting');
    // Verify real Broker bytes and human approval. A declaration is itself a
    // receipt, but is not counted as a concrete deliverable.
    const logicalAgentId=member.bot.id;
    const active=(await f.upstream.aimp(roomId,'begin-execution',{logicalAgentId,taskRef:root.task.taskRef,
      requestId:eventId(),expectedRevision:root.task.revision,bindingRevision:1,hostFence:1})).task;
    const admission={logicalAgentId,taskRef:active.taskRef,epoch:active.epoch,bindingRevision:1,hostFence:1};
    const body=JSON.stringify({kind:'kteam.no-delivery@1',taskRef:active.taskRef,reason:'PRIVATE_DECLARATION_ONLY'});
    const {message}=await f.upstream.aimp(roomId,'chat',{...admission,text:body});
    const delivered=(await f.upstream.aimp(roomId,'agent-event',{...admission,id:eventId(),threadId:active.threadId,
      act:'deliver',body:'声明',targetEvent:{id:active.headId,hash:active.headHash},
      artifacts:[{ref:'message://'+roomId+'/'+message.messageId,version:1,
        sha256:createHash('sha256').update(body).digest('hex'),media_type:noDeliveryType}],
      payload:{kind:'task.deliver@1',must_understand:true,draft:false,caveats:['PRIVATE_CAVEAT']}})).task;
    const unverified=await tool('collab_list_commitments',{id});
    assert.equal(unverified.incomplete,true);
    assert.equal(unverified.items.length,0);
    await f.upstream.aimp(roomId,'verify-delivery',{taskRef:active.taskRef});
    const receipt=await tool('collab_get_task',{id,taskId});
    assert.equal(receipt.items[0].task,'review');
    assert.equal(receipt.items[0].artifactCount,0);
    assert.equal(receipt.items[0].noDeliveryDeclared,true);
    assert.equal(receipt.items[0].caveatCount,1);
    await f.upstream.aimp(roomId,'event',{id:eventId(),taskRef:active.taskRef,threadId:active.threadId,act:'review',
      body:'审核通过',targetEvent:{id:delivered.headId,hash:delivered.headHash},
      payload:{kind:'task.review@1',must_understand:true,decision:'pass',findings:[],trust_root:LOCAL_HUMAN}});
    const accepted=await tool('collab_get_task',{id,taskId});
    assert.equal(accepted.items[0].task,'done');
    assert.equal(accepted.items[0].commitment,'fulfilled');
    assert.equal(await auditCount(),3);
    const inbox=await run('collab-inbox');
    assert.equal(inbox.notices.filter((n:any)=>n.reason==='delivery_caveats').length,1);
    assert.doesNotMatch(JSON.stringify([receipt,accepted,inbox,await run('graph',{id})]),/PRIVATE_CAVEAT|PRIVATE_DECLARATION_ONLY|commitment_broken/);
    root.state='blocked';
    store.save(root);
    const changed=(await run('work',{id})).items[0];
    assert.equal(changed.workChanged,true);
    await assert.rejects(tool('collab_get_task',{id,taskId}),/denied/);
    await run('link-work',{...link,version:changed.version});
    assert.equal((await run('work',{id})).items[0].workChanged,false);
    store.setState('deleted-conversation:'+roomId,true);
    assert.equal((await run('work',{id})).items.length,0);
    assert.equal((await run('collab-inbox')).items.length,0);
    assert.equal((await run('collab-inbox')).notices.length,0);
    await assert.rejects(tool('collab_get_task',{id,taskId}),/denied/);
    assert.equal((await tool('collab_list_commitments',{id})).items.length,0);
    await assert.rejects(run('link-work',link),/work_fact_changed/);
  } finally {
    host.close();
    await connector.close();
    store.close();
    await f.close();
  }
});

test('CLI uses the versioned host API and the secondary client cannot administer the ontology',async()=>{
  const f=await realUpstreams(),root=join(f.root,'host'),upstream=f.upstream.options;
  initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
  const host=await startHost({root,upstream});
  try {
    await assert.rejects(hostRequest(root,'kteam-companion','/v1/ontology',{action:'domains'}),/user_action_required/);
    async function cli(action:string,input?:unknown) {
      let stdout='';
      const child=execFile(process.execPath,['--preserve-symlinks','dist/src/cli.js','ontology',action,'sales',...(input?['--stdin']:[])],
        {env:{...process.env,KTEAM_DATA_DIR:root},timeout:20000});
      child.stdout!.on('data',data=>{stdout+=data;});
      child.stdin!.end(input?JSON.stringify(input):'');
      assert.equal((await once(child,'close'))[0],0);
      return JSON.parse(stdout);
    }
    await cli('create');
    const result=await cli('document',{sourceId:'manual',text:'活跃客户是指最近有回款的客户。'});
    assert.equal(result.candidates[0].term,'活跃客户');
    const list=await cli('list');
    assert.equal(list.current.length,0);
    assert.equal(list.candidates.length,1);
  } finally { await host.close();await f.close(); }
});
