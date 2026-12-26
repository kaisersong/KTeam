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
    await run('link-work',link);
    await run('link-work',link);
    assert.equal((await run('work',{id})).items[0].linkedVersion,1);
    assert.equal((await run('audit')).events.filter((e:any)=>e.action==='about').length,1);
    assert.equal(store.job(root.id).state,'waiting');
    root.state='blocked';
    store.save(root);
    const changed=(await run('work',{id})).items[0];
    assert.equal(changed.workChanged,true);
    await run('link-work',{...link,version:changed.version});
    assert.equal((await run('work',{id})).items[0].workChanged,false);
    store.setState('deleted-conversation:'+roomId,true);
    assert.equal((await run('work',{id})).items.length,0);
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
