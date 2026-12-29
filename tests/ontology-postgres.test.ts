import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {statSync,rmSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {OntologyHost} from '../src/ontology/host.js';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {Client} from 'pg';
import {configuredKnowledge,PostgreSQLKnowledge} from '../src/ontology/postgres-host.js';
import type {Candidate} from '../src/ontology/types.js';
import {record} from '../src/errors.js';
import {bootstrapTenant,installOntology,postgresOntology} from '../src/ontology/postgres.js';

const host=process.env.KTEAM_TEST_PG_SOCKET;
const denied=/ontology_access_denied/;
const invalid=/ontology_invalid_input/;
const conflict=/ontology_revision_conflict/;
const candidate=(id:string,kind='Concept',source='document')=>({
  id,kind,source,term:'label-'+id,excerpt:'private-excerpt',version:'v1',sourceId:'private-origin',confidence:0.86,
});

test('the host fails closed on partial configuration, insecure TLS and untrusted connection overrides',()=>{
  const settings={tenant:'tenant',domain:'domain',token:'a'.repeat(64)};
  const connection={user:'limited',password:'test-sensitive',host:'db.invalid',database:'sample'};
  assert.throws(()=>new PostgreSQLKnowledge({...settings,connection}),/tls_required/);
  assert.throws(()=>new PostgreSQLKnowledge({...settings,connection:{...connection,ssl:{rejectUnauthorized:false}}}),/tls_required/);
  assert.throws(()=>new PostgreSQLKnowledge({...settings,connection:{...connection,ssl:true,connectionString:'override'}}),/config_required/);
  const instance=new PostgreSQLKnowledge({...settings,connection:{...connection,ssl:true}});
  assert.deepEqual(JSON.parse(JSON.stringify(instance)),{tenant:'tenant',domain:'domain'});
  const env=process.env;
  try {
    process.env={};
    assert.equal(configuredKnowledge(),undefined);
    process.env.KTEAM_ONTOLOGY_PG_TENANT='alpha';
    assert.throws(()=>configuredKnowledge(),/config_required/);
    Object.assign(process.env,{KTEAM_ONTOLOGY_PG_DOMAIN:'sales',KTEAM_ONTOLOGY_PG_TOKEN:settings.token,
      PGHOST:'db.invalid',PGUSER:'app',PGDATABASE:'db'});
    assert.throws(()=>configuredKnowledge(),/tls_required/);
    process.env.PGSSLMODE='verify-full';
    assert.equal(configuredKnowledge()?.domain,'sales');
  } finally {process.env=env;}
});

test('PostgreSQL ontology security, versioning and recovery', {skip:!host && 'run scripts/ontology-postgres-test.sh'},async t=>{
  assert.ok(host && isAbsolute(host) && (statSync(host).mode&0o077)===0);
  const suffix=randomUUID().replaceAll('-','');
  const database='ontology_test_'+suffix;
  const login='limited_'+suffix;
  const config={host,port:5432,user:'postgres',database,ssl:false};
  const provision=new Client({...config,database:'postgres'});
  const owner=new Client(config);
  const app=new Client({...config,user:login});
  await provision.connect();
  try {
    await provision.query('CREATE DATABASE '+database);
    await provision.query('CREATE ROLE '+login+' LOGIN');
    await owner.connect();
    await assert.rejects(installOntology(owner,'postgres'),denied);
    await installOntology(owner,login);
    const admin=String((await bootstrapTenant(owner,'alpha','sales')).token);
    const other=String((await bootstrapTenant(owner,'beta','sales')).token);
    await app.connect();
    const call=(token:string,op:string,b:Record<string,unknown>={},domain='sales',tenant='alpha')=>
      postgresOntology(app,token,tenant,domain,op,b);
    const grant=async(role:string,level:number)=>record(await call(admin,'grant',{role,level}));
    const agent=await grant('agent',1);
    const bot=String(agent.token);
    const viewer=await grant('viewer',0);
    const read=String(viewer.token);
    const editor=String((await grant('editor',1)).token);
    const steward=String((await grant('domain_steward',2)).token);
    const rows=[{...candidate('one'),suggestion:'Example definition',relation:'defines'},candidate('two'),candidate('name','Term'),candidate('metric','Metric'),candidate('empty','Metric')];
    const ingest=async(token:string,candidates:unknown[],tenant='alpha')=>
      record(await call(token,'ingest',{candidates},'sales',tenant)).ids as string[];
    const ids=await ingest(editor,rows);
    const [id,target,term,metric,empty]=ids;
    const [foreign]=await ingest(other,rows,'beta');
    assert.ok(id && target && term && metric && empty && foreign);
    assert.match(id,/^urn:kteam:alpha:L2:Concept:[a-f0-9-]{36}$/);
    await t.test('SQL gateway scopes tenant, domain, role and source, including direct storage access',async()=>{
      await assert.rejects(postgresOntology(owner,admin,'alpha','sales','list'),denied);
      await assert.rejects(app.query('SELECT * FROM kteam_ontology.objects'),{code:'42501'});
      await assert.rejects(app.query("SELECT kteam_ontology.bootstrap('alpha','sales')"),{code:'42501'});
      await assert.rejects(call(admin,'get',{id:foreign}),denied);
      await assert.rejects(call(admin,'list',{},'sales','beta'),denied);
      await assert.rejects(call(steward,'list',{},'private'),denied);
      await assert.rejects(call(steward,'grant',{role:'agent',level:1}),denied);
      await assert.rejects(call(admin,'execute'),denied);
      await assert.rejects(grant('agent',2),denied);
      await assert.rejects(call(bot,'audit'),denied);
      await assert.rejects(call(read,'get',{id}),denied);
      await assert.rejects(call(bot,'get',{id}),denied);
      assert.deepEqual(await call(read,'list'),[]);
      assert.deepEqual(await call(bot,'list'),[]);
      assert.deepEqual(await ingest(editor,rows),ids);
      await assert.rejects(ingest(read,rows),denied);
      await assert.rejects(ingest(editor,[candidate('unexpected'),candidate('invalid','Task')]),invalid);
      assert.equal((await call(editor,'list') as unknown[]).length,rows.length);
      const [mine]=await ingest(bot,[candidate('own')]);
      await call(bot,'draft',{id:mine,revision:2});
      await call(bot,'review',{id:mine,revision:3});
      await assert.rejects(call(bot,'publish',{id:mine,revision:4,role:'tenant_admin'}),denied);
      await assert.rejects(call(bot,'certify',{id:mine,revision:4}),denied);
      assert.equal(record(await call(bot,'get',{id:mine})).status,'review');
      await call(steward,'publish',{id:mine,revision:4});
      await assert.rejects(call(bot,'get',{id:mine}),denied);
      await call(admin,'consent',{id:mine,revision:5,principal:agent.principal,allowed:false});
      await assert.rejects(call(bot,'get',{id:mine}),denied);
      await assert.rejects(ingest(bot,[candidate('own')]),denied);
    });
    await t.test('actual CLI ingestion preserves only references for private cloud sources',async()=>{
      const item=candidate('private-title','Concept','meeting');
      const cli=spawnSync(process.execPath,['dist/src/cli.js','ontology','postgres','ingest','alpha','sales'],{
        env:{...process.env,PGHOST:host,PGPORT:'5432',PGDATABASE:database,PGUSER:login,KTEAM_ONTOLOGY_PG_TOKEN:bot},
        encoding:'utf8',input:JSON.stringify({candidates:[item]}),timeout:15000,
      });
      assert.equal(cli.status,0,cli.stderr);
      const cloud=JSON.parse(cli.stdout).ids[0];
      const result=record(await call(bot,'get',{id:cloud}));
      assert.equal(result.status,'candidate');
      assert.doesNotMatch(JSON.stringify(result),/private-/);
      await assert.rejects(call(steward,'draft',{id:cloud,revision:2}),denied);
      assert.equal((await owner.query("SELECT count(*) FROM kteam_ontology.events WHERE body::text LIKE '%private-%'")).rows[0].count,'0');
    });
    await t.test('effective and recorded time are independent, revision checks block stale writers',async()=>{
      await assert.rejects(call(steward,'publish',{id,revision:2}),conflict);
      await call(editor,'draft',{id,revision:2});
      await assert.rejects(call(editor,'draft',{id,revision:2}),conflict);
      await call(editor,'review',{id,revision:3});
      await assert.rejects(call(editor,'publish',{id,revision:4}),denied);
      const before=record(await call(editor,'get',{id})).recordedAt;
      const published=record(await call(steward,'publish',{id,revision:4,validFrom:4000}));
      assert.equal(published.status,'published');
      assert.equal(record(await call(steward,'get',{id,recordedAt:before})).status,'review');
      assert.equal(record(await call(steward,'get',{id,asOf:5000})).status,'published');
      await assert.rejects(call(steward,'get',{id,asOf:3000}),denied);
      await assert.rejects(call(read,'get',{id}),denied);
      await call(admin,'consent',{id,revision:5,principal:viewer.principal,allowed:true});
      assert.equal(record(await call(read,'get',{id})).slug,'label-one');
      const pack=record(await call(read,'context',{query:'label'}));
      assert.ok(Array.isArray(pack.items) && pack.items.length===1);
      assert.equal(pack.items[0].definition,'Example definition');
      assert.equal(pack.items[0].source.approval,id+'#5');
      assert.equal(pack.items[0].version,5);
      assert.doesNotMatch(JSON.stringify(pack),/private-|label-two/);
      await assert.rejects(call(read,'get',{id,recordedAt:before}),denied);
      await call(admin,'consent',{id,revision:5,principal:viewer.principal,allowed:false});
      await assert.rejects(call(read,'get',{id,asOf:5000}),denied);
      assert.deepEqual(record(await call(read,'context',{query:'label',asOf:5000})).items,[]);
      assert.deepEqual(await call(read,'list'),[]);
      const renamed=record(await call(steward,'rename',{id,revision:5,slug:'renamed'}));
      assert.equal(renamed.id,id);
      assert.equal(renamed.slug,'renamed');
      await call(steward,'link',{id:term,revision:2,target:id,targetRevision:6,relation:'denotes'});
      await assert.rejects(call(steward,'link',{id:term,revision:2,target:id,targetRevision:6,relation:'certifies'}),invalid);
      await assert.rejects(call(steward,'redirect',{id,revision:6,target:foreign,targetRevision:2}),denied);
      await call(steward,'redirect',{id:target,revision:2,target:id,targetRevision:6});
      await assert.rejects(call(steward,'redirect',{id,revision:6,target,targetRevision:2}),invalid);
      assert.equal(record(await call(steward,'trace',{id:target})).redirect,id);
      assert.equal((record(await call(steward,'trace',{id})).links as unknown[]).length,1);
      await assert.rejects(call(read,'trace',{id}),denied);
    });
    await t.test('certification requires a complete metric and a bounded interval',async()=>{
      const spec={formula:'sum(units)',grain:'row',filters:'all',timeBasis:'daily',unit:'qty',owner:'steward'};
      for (const item of [metric,empty]) {
        await call(editor,'draft',{id:item,revision:2,metric:item===metric?spec:{...spec,owner:''}});
        await call(editor,'review',{id:item,revision:3});
      }
      const input={id:metric,revision:4,validFrom:1000,validUntil:2000};
      await assert.rejects(call(steward,'certify',{...input,id:empty}),invalid);
      await assert.rejects(call(steward,'certify',{...input,validUntil:undefined}),invalid);
      await assert.rejects(call(steward,'publish',input),invalid);
      await call(steward,'certify',input);
      assert.equal(record(await call(steward,'get',{id:metric,asOf:1500})).status,'certified');
      await assert.rejects(call(steward,'get',{id:metric,asOf:2000}),denied);
    });
    await t.test('host answers and tool calls use independent, live, domain-bound capabilities',async()=>{
      const connection={...config,user:login};
      const settings={tenant:'alpha',domain:'sales',token:steward,connection};
      const upstream=new PostgreSQLKnowledge(settings);
      const otherTenant=new PostgreSQLKnowledge({...settings,tenant:'beta'});
      await assert.rejects(otherTenant.pack('renamed'),denied);
      const bad=new PostgreSQLKnowledge({...settings,connection:{...connection,user:'private_user_missing',password:'private_password'}});
      await assert.rejects(bad.pack('renamed'),{message:'ontology_postgres_operation_unknown'});
      const sample:Candidate={...candidate('sample'),term:'度量 ABC',kind:'Concept',source:'document',relation:'defines',
        sources:['document'],suggestion:'first definition',count:1,occurredAt:1,conflict:false};
      const second={...sample,id:'sample2',sourceId:'another',term:'度量ABC',suggestion:'second definition'};
      await upstream.ingest([sample,second,{...sample,id:'cloud',sources:['meeting','document'],term:'private-title',suggestion:'private-definition'}]);
      await upstream.ingest([sample]);
      assert.deepEqual((await upstream.pack('度量abc')).items,[]);
      const pending=(await call(steward,'list') as Record<string,unknown>[]).filter(r=>r.definition && String(r.definition).endsWith(' definition') && String(r.slug).startsWith('度量'));
      assert.equal(pending.length,2);
      for (const row of pending) {
        await call(steward,'draft',{id:row.id,revision:2});
        await call(steward,'review',{id:row.id,revision:3});
        await call(steward,'publish',{id:row.id,revision:4});
      }
      assert.equal((await owner.query("SELECT count(*) FROM kteam_ontology.events WHERE body::text LIKE '%private-%'")).rows[0].count,'0');
      const pack=await upstream.pack('度量ＡＢＣ');
      assert.equal(pack.items.length,2);
      assert.match(pack.warnings.join(''),/冲突/);
      assert.deepEqual((await upstream.pack('度量')).items,[]);
      assert.equal(record(await upstream.read('ontology_search',{query:'度量'})).total,2);
      assert.deepEqual(record(await upstream.read('ontology_context_pack',{query:'度量ABC'})).items,pack.items);
      await assert.rejects(upstream.tool(admin,'ontology_search',{query:''}),denied);
      await assert.rejects(upstream.tool(steward,'ontology_search',{query:''}),denied);
      await assert.rejects(upstream.tool(other,'ontology_search',{query:''}),denied);
      await assert.rejects(upstream.tool(bot,'collab_get_task',{}),/ontology_collab_unavailable_shared/);
      await assert.rejects(upstream.tool(bot,'ontology_search',{query:'',domain:'other'}),/unknown_field/);
      await assert.rejects(upstream.tool(bot,'ontology_context_pack',{query:'',recordedAt:1}),/unknown_field/);
      await assert.rejects(upstream.tool(bot,'ontology_submit_feedback',{id,comment:'denied'}),denied);
      assert.equal(record(await upstream.tool(bot,'ontology_search',{query:''})).total,0);
      await call(admin,'consent',{id,revision:6,principal:agent.principal,allowed:true});
      await call(admin,'consent',{id:metric,revision:5,principal:agent.principal,allowed:true});
      const matches=record(await upstream.tool(bot,'ontology_get_concept',{id}));
      assert.equal(matches.total,1);
      assert.deepEqual(record(await upstream.tool(bot,'ontology_context_pack',{query:'rename'})).items,matches.items);
      await assert.rejects(upstream.tool(bot,'ontology_get_metric',{id}),/ontology_not_found/);
      await assert.rejects(upstream.tool(bot,'ontology_get_metric',{id:metric}),/ontology_not_found/);
      assert.equal(record(await upstream.tool(bot,'ontology_get_metric',{id:metric,asOf:1500})).total,1);
      const proposal={term:'new page',definition:'candidate only'};
      const draft=record(await upstream.tool(bot,'ontology_propose_page',proposal));
      assert.equal(draft.status,'draft');
      assert.deepEqual(await upstream.tool(bot,'ontology_propose_page',proposal),draft);
      assert.equal(record(await upstream.tool(bot,'ontology_search',{query:'new page'})).total,0);
      await assert.rejects(upstream.tool(bot,'ontology_get_concept',{id:draft.id}),/ontology_not_found/);
      await assert.rejects(upstream.tool(bot,'ontology_submit_feedback',{id:draft.id,comment:'denied'}),denied);
      for (let i=0;i<2;i++) assert.deepEqual(await upstream.tool(bot,'ontology_submit_feedback',{id,comment:'recheck'}),{id});
      assert.equal((record(await call(steward,'trace',{id})).feedback as unknown[]).length,1);
      await call(admin,'consent',{id,revision:6,principal:agent.principal,allowed:false});
      await assert.rejects(upstream.tool(bot,'ontology_get_concept',{id}),/ontology_not_found/);
      await assert.rejects(upstream.tool(bot,'ontology_submit_feedback',{id,comment:'denied'}),denied);
      const limited=await grant('agent',0);
      await assert.rejects(upstream.tool(String(limited.token),'ontology_propose_page',proposal),denied);
      await call(admin,'revoke',{capability:limited.capability});
      await assert.rejects(upstream.tool(String(limited.token),'ontology_search',{query:''}),denied);
    });
    await t.test('projection replay restores all four tables without restoring revoked authority',async()=>{
      await call(admin,'revoke',{capability:agent.capability});
      await assert.rejects(call(bot,'list'),denied);
      const snapshot=async()=>{
        const tables=[];
        for (const table of ['objects','versions','links','redirects']) {
          tables.push((await owner.query('SELECT to_jsonb(a) AS v FROM kteam_ontology.'+table+' a ORDER BY v')).rows);
        }
        return tables;
      };
      const before=await snapshot();
      for (const table of before) assert.ok(table.length);
      await owner.query("DELETE FROM kteam_ontology.versions WHERE tenant='alpha'");
      await assert.rejects(call(steward,'rebuild'),denied);
      await call(admin,'rebuild');
      assert.deepEqual(await snapshot(),before);
      await call(admin,'rebuild');
      assert.deepEqual(await snapshot(),before);
      await assert.rejects(call(bot,'list'),denied);
      assert.deepEqual(await call(read,'list'),[]);
      assert.equal(record(await call(other,'get',{id:foreign},'sales','beta')).id,foreign);
      const audit=await call(admin,'audit') as Record<string,unknown>[];
      assert.ok(audit.some(a=>a.action==='publish' && a.principal===agent.principal && a.result==='denied'));
      assert.ok(audit.some(a=>a.action==='get' && a.result==='ok'));
      assert.ok(audit.every(a=>a.tenant==='alpha' && a.domain==='sales'));
      assert.ok(!JSON.stringify(audit).includes(bot));
      for (const table of ['events','audit']) {
        await assert.rejects(owner.query('UPDATE kteam_ontology.'+table+' SET tenant=tenant'),{code:'42501'});
        await assert.rejects(owner.query('DELETE FROM kteam_ontology.'+table),{code:'42501'});
        await assert.rejects(owner.query('TRUNCATE kteam_ontology.'+table),{code:'42501'});
      }
    });
    await t.test('shared scans use live authorization, never store chat excerpts or route imports to the chat model',async()=>{
      const root=privateTempDir(join(tmpdir(),'kteam-pg-scan-'));
      const groupId='private-group',domain='sales',term='蓝桥IM';
      const connector={async dailyYzj(a:readonly string[]) {
        if (a[0]==='whoami') return {openId:'human',orgId:'org'};
        if (a[1]==='group') return {list:[{groupId,groupType:2}]};
        if (a[1]==='message') return {groupId,groupType:2,more:false,list:[
          {msgId:'private-message',msgType:'text',sendTime:Date.parse('2026-11-08T09:00:00+08:00'),content:'蓝桥IM是指内部验证。'}]};
        if (a[0]==='calendar') return {list:[]};
        throw new Error('unexpected_connector_read');
      }};
      const work={list:async()=>({ok:true as const,items:[],incomplete:false})};
      const shared=new PostgreSQLKnowledge({tenant:'alpha',domain,token:steward,connection:{...config,user:login}});
      let calls=0;
      const instance=new OntologyHost(root,connector,work,async()=>{calls++;return '待确认 [G0]';},shared);
      try {
        const {previewId}=record(await instance.admin({action:'scan',domain,from:'2026-11-01',to:'2026-11-10',groupIds:[groupId],meetings:true}));
        const ask=()=>instance.admin({action:'ask',domain,previewId,question:term+'的计划是什么？'});
        assert.equal(record(await ask()).answer,'待确认 [G0]');
        const events=await owner.query("SELECT body FROM kteam_ontology.events WHERE body->>'source'='message'");
        assert.ok(events.rows.length>0);
        assert.doesNotMatch(JSON.stringify(events.rows),/蓝桥|内部验证|private-message|private-group/);
        const [imported]=await ingest(editor,[{...candidate('schema','Concept','ossie'),term,relation:'defines',suggestion:'database structure'}]);
        await call(editor,'draft',{id:imported,revision:2});
        await call(editor,'review',{id:imported,revision:3});
        await call(steward,'publish',{id:imported,revision:4});
        await assert.rejects(ask(),/requires_local_model/);
        assert.equal(calls,1);
      } finally {
        instance.close();
        rmSync(root,{recursive:true,force:true});
      }
    });
    await t.test('real host binds a tenant and returns shared formal knowledge beyond the MCP page size',async()=>{
      const root=privateTempDir(join(tmpdir(),'kteam-ontology-pg-host-'));
      const connector={async dailyYzj():Promise<never> {throw new Error('unexpected_connector_read');}};
      const work={list:async()=>({ok:true as const,items:[],incomplete:false})};
      const upstream=new PostgreSQLKnowledge({tenant:'alpha',domain:'sales',token:steward,connection:{...config,user:login}});
      const local=new OntologyHost(root,connector,work);
      const shared=new OntologyHost(root,connector,work,undefined,upstream);
      try {
        await local.admin({action:'create',domain:'local'});
        const localToken=record(await local.admin({action:'grant',domain:'local',propose:false})).token;
        const search={tool:'ontology_search',input:{query:'batch-'}};
        assert.equal(record(await local.tool('Ontology '+localToken,search)).total,0);
        await assert.rejects(shared.admin({action:'list',domain:'local'}),/denied|domain/);
        await assert.rejects(async()=>shared.tool('Ontology '+localToken,search),denied);
        const access=await grant('agent',0);
        const authorization='Ontology '+access.token;
        const batch=Array.from({length:51},(_,index)=>({...candidate('batch-'+index),term:'batch-'+index,
          relation:'defines',suggestion:'definition '+index}));
        const pageIds=await ingest(editor,batch);
        for (const pageId of pageIds) {
          await call(editor,'draft',{id:pageId,revision:2});
          await call(editor,'review',{id:pageId,revision:3});
          await call(steward,'publish',{id:pageId,revision:4});
          await call(admin,'consent',{id:pageId,revision:5,principal:access.principal,allowed:true});
        }
        assert.deepEqual(await shared.admin({action:'domains'}),{domains:['sales'],shared:true});
        await local.admin({action:'draft',domain:'local',kind:'Concept',term:'offline-draft',definition:'private'});
        await assert.rejects(shared.admin({action:'home',domain:'local'}),denied);
        await assert.rejects(shared.admin({action:'home-map',domain:'sales'}),denied);
        await assert.rejects(shared.admin({action:'relations'}),denied);
        await assert.rejects(shared.admin({action:'source-grant',label:'test'}),denied);
        await assert.rejects(async()=>shared.tool('Ontology '+'1'.repeat(64),{tool:'ontology_ingest',input:{}}),denied);
        await assert.rejects(shared.admin({action:'home',offset:-1}),invalid);
        const personal=record(await shared.admin({action:'home',query:'batch-',offset:40}));
        assert.equal(personal.domain,'sales');
        assert.equal(personal.shared,true);
        assert.equal(record(personal.counts).current,51);
        assert.ok(Array.isArray(personal.entries)&&personal.entries.length===11);
        const map=record(await shared.admin({action:'home-map'}));
        assert.ok(Array.isArray(map.topics)&&map.topics.filter(i=>i.term.startsWith('batch-')).length===51);
        assert.doesNotMatch(JSON.stringify(map),/offline-draft|approvedBy|private-excerpt|definition/);
        const viewer=await grant('viewer',0);
        const restricted=new OntologyHost(root,connector,work,undefined,new PostgreSQLKnowledge({
          tenant:'alpha',domain:'sales',token:String(viewer.token),connection:{...config,user:login},
        }));
        try {
          await call(admin,'revoke',{capability:viewer.capability});
          await assert.rejects(restricted.admin({action:'home'}),denied);
          await assert.rejects(restricted.admin({action:'home-map'}),denied);
        } finally {restricted.close();}
        await assert.rejects(shared.admin({action:'grant',domain:'sales',propose:true}),/managed_domain/);
        const direct=record(await upstream.read('ontology_search',{query:''}));
        assert.ok(Array.isArray(direct.items) && direct.items.filter(i=>i.term.startsWith('batch-')).length===51);
        const request={action:'list',domain:'sales',query:'batch-'};
        const first=record(await shared.admin(request));
        const next=record(await shared.admin({...request,offset:40}));
        assert.equal(first.shared,true);
        assert.equal(first.truncated,true);
        assert.equal(next.truncated,false);
        assert.deepEqual(first.items,[]);
        assert.deepEqual(first.candidates,[]);
        assert.ok(Array.isArray(first.current) && first.current.length===40);
        assert.ok(Array.isArray(next.current) && next.current.length===11);
        assert.deepEqual(new Set([...first.current,...next.current].map(i=>i.id)),new Set(pageIds));
        const page=record(await shared.tool(authorization,search));
        assert.equal(page.total,51);
        assert.ok(Array.isArray(page.items) && page.items.length===50);
        await call(admin,'revoke',{capability:access.capability});
        await assert.rejects(async()=>shared.tool(authorization,search),denied);
        assert.equal(record(await local.tool('Ontology '+localToken,search)).total,0);
      } finally {
        shared.close();
        local.close();
        rmSync(root,{recursive:true,force:true});
      }
    });
  } finally {
    await Promise.all([owner.end(),app.end()]);
    try {
      await provision.query('DROP DATABASE IF EXISTS '+database);
      await provision.query('DROP ROLE IF EXISTS '+login);
    } finally { await provision.end(); }
  }
});
