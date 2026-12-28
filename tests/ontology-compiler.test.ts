import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {Client} from 'pg';
import {boundaryPolicy, checkDimensions, SCHEMA_POLICY_VERSION} from '../src/ontology/boundary.js';
import {answerAggregate, checkedQuery, schemaSnapshot} from '../src/ontology/sql.js';

const table = {schema:'public',table:'items',columns:['id','amount','owner_id']};
const base = {database:'postgres',user:'inspector',tables:[table,{schema:'public',table:'people',columns:['id']}]};
const policy = boundaryPolicy(base);
const question = {schema:'public',table:'items',column:'amount',aggregate:'sum'};
const sample = {approval:'test-approval',mask:'shape',retention:'memory-only',maxValues:2,
  fields:[{schema:'public',table:'items',column:'id'}],expiresAt:Date.now()+300000};

test('编译策略默认禁止样本，越权字段和失效授权均拒绝，版本可追踪',()=>{
  assert.equal(policy.version,SCHEMA_POLICY_VERSION);
  assert.equal(policy.samples,undefined);
  assert.equal(boundaryPolicy({...base,tables:base.tables}).fingerprint,policy.fingerprint);
  assert.notEqual(boundaryPolicy({...base,samples:sample}).fingerprint,policy.fingerprint);
  for (const samples of [{}, {...sample,expiresAt:1},{...sample,maxValues:0},{...sample,maxValues:101},
    {...sample,mask:'raw'},{...sample,retention:'disk'},{...sample,fields:[{...sample.fields[0],column:'secret'}]}])
    assert.throws(()=>boundaryPolicy({...base,samples}),/compiler_/);
  for (const extra of [{host:'remote'},{model:'remote'},{cache:'remote'},{samples:true},{endpoint:'remote'}])
    assert.throws(()=>boundaryPolicy({...base,...extra}),/compiler_policy_invalid/);
  assert.throws(()=>boundaryPolicy({...base,tables:[{...table,schema:'pg_catalog'}]}),/compiler_policy_invalid/);
});

test('指标问答只生成允许的聚合语句，所有筛选值均绑定，异库与原生 SQL 不可达',async()=>{
  for (const extra of [{sql:'SELECT 1'},{schema:'other'},{column:'secret'},{table:'other'},{aggregate:'random'},
    {column:'id) /*'},{filters:[{op:'eq',column:'private',value:'1'}]}])
    assert.throws(()=>checkedQuery({...question,...extra},policy),/compiler_(column_denied|query_invalid)/);
  const value = "value with ' and ;";
  const q = checkedQuery({...question,filters:[{column:'id',op:'eq',value}]},policy);
  assert.equal(q.sql,'SELECT sum("amount")::text AS value FROM "public"."items" WHERE "id" = $1');
  assert.deepEqual(q.parameters,[value]);
  await assert.rejects(schemaSnapshot({host:'db.example.invalid'},policy,()=>{}),/compiler_endpoint_denied/);
  await assert.rejects(schemaSnapshot({host:'127.0.0.1',connectionString:'postgresql://other'},policy,()=>{}),/compiler_endpoint_denied/);
});

test('部署只引用本地固定镜像，向量模型、配置和已有向量列维度必须一致',()=>{
  const deployment = readFileSync(new URL('../../deploy/ontology/compose.yaml',import.meta.url),'utf8');
  const images = deployment.split('\n').filter(line=>line.trimStart().startsWith('image:'));
  assert.equal(images.length,4);
  for (const line of images) assert.match(line,/@sha256:[a-f0-9]{64}$/);
  assert.doesNotMatch(deployment,/pgadmin|:latest|0\.0\.0\.0|https:\/\/|env_file:|build:/i);
  assert.match(deployment,/EMBED_DIMENSIONS: "512"/);
  assert.match(deployment,/verify: \{condition: service_completed_successfully\}/);
  const example = Array(512).fill(0.0123);
  checkDimensions(512,example,[512]);
  for (const action of [()=>checkDimensions(2048,example,[]),()=>checkDimensions(512,example,[2048]),
    ()=>checkDimensions(512,example.slice(1),[]),()=>checkDimensions(512,[NaN,...example.slice(1)],[])])
    assert.throws(action,/compiler_embedding_dimension_mismatch/);
});

const bin = process.env.KTEAM_TEST_PG_BINDIR;
test('只读副本真实查询，零样本、脱敏配额、主库拒绝、回答拦截和持久审计', {skip:!bin},async()=>{
  const dir = mkdtempSync('/tmp/kteam-compiler-');
  const data = join(dir,'data');
  const connection = {host:dir,port:5432};
  const run = (tool:string,...args:string[])=>execFileSync(join(bin!,tool),args,{stdio:'pipe'});
  let running = false;
  const stop = ()=>{
    run('pg_ctl','-D',data,'-m','fast','-w','stop');
    running=false;
  };
  const start = ()=>{
    run('pg_ctl','-D',data,'-l',join(dir,'instance.log'),'-o',"-k "+dir+" -h '' -p 5432 -c restore_command=false",'-w','start');
    running=true;
  };
  const events:string[] = [];
  const audit = (event:string,detail:unknown)=>{events.push(event+' '+JSON.stringify(detail));};
  try {
    run('initdb','--no-sync','--no-locale','--encoding=UTF8','--auth-local=trust','--auth-host=reject','-U','postgres','-D',data);
    start();
    const owner = new Client({...connection,database:'postgres',user:'postgres'});
    await owner.connect();
    try {
      await owner.query(`
        CREATE ROLE inspector LOGIN;
        CREATE TABLE people(id int PRIMARY KEY);
        CREATE TABLE items(id int PRIMARY KEY, amount numeric, owner_id int REFERENCES people(id), private text DEFAULT 'hidden-default');
        COMMENT ON COLUMN items.amount IS 'hidden-comment';
        INSERT INTO people VALUES (5);
        INSERT INTO items(id,amount,owner_id) VALUES (1,2.10,5),(2,99999999999999999.11,5),(3,NULL,5);
        GRANT SELECT (id,amount,owner_id) ON items TO inspector;
        GRANT SELECT (id) ON people TO inspector;
        CHECKPOINT;`);
    } finally { await owner.end(); }
    await assert.rejects(schemaSnapshot(connection,policy,audit),/compiler_replica_required/);
    stop();
    writeFileSync(join(data,'standby.signal'),'');
    start();
    const raw = await schemaSnapshot(connection,policy,audit);
    assert.equal(raw.sampled,0);
    assert.deepEqual(raw.keys.map(k=>k.kind).sort(),['f','p','p']);
    assert.deepEqual(raw.keys.find(k=>k.kind==='f')?.target,{schema:'public',table:'people',columns:['id']});
    assert.doesNotMatch(JSON.stringify(raw),/hidden|private|999999|shapes/);
    assert.equal(JSON.stringify(events).includes('sample_start'),false);
    await assert.rejects(schemaSnapshot(connection,boundaryPolicy({...base,user:'postgres'}),audit),/compiler_replica_required/);
    await assert.rejects(schemaSnapshot(connection,boundaryPolicy({...base,tables:[{...table,columns:['private']}]}),audit),/compiler_column_unavailable/);
    const masked = await schemaSnapshot(connection,boundaryPolicy({...base,samples:sample}),audit);
    assert.equal(masked.sampled,2);
    assert.match(JSON.stringify(masked),/"shapes":\{"digits":2\}/);
    assert.ok(events.some(event=>event.startsWith('sample_end')));
    const corrected = await answerAggregate(connection,policy,{...question,claim:'5'},audit);
    assert.equal(corrected.answer,'100000000000000001.21');
    assert.equal(corrected.regenerated,true);
    assert.equal((await answerAggregate(connection,policy,{...question,claim:corrected.answer},audit)).regenerated,false);
    const empty = await answerAggregate(connection,policy,{...question,filters:[{column:'id',op:'eq',value:'9'}]},audit);
    assert.equal(empty.answer,'无可用数值');
    assert.doesNotMatch(JSON.stringify(events),/999999|hidden|100000000000000001/);
    const root = join(dir,'client');
    const cli = (input:object)=>spawnSync(process.execPath,['--preserve-symlinks',fileURLToPath(new URL('../src/cli.js',import.meta.url)),
      'ontology','compiler','answer','--stdin'],{encoding:'utf8',input:JSON.stringify(input),env:{...process.env,
        KTEAM_DATA_DIR:root,PGHOST:dir,PGPORT:'5432',KTEAM_COMPILER_POLICY:JSON.stringify(base)}});
    const denied = cli({...question,column:'private'});
    assert.notEqual(denied.status,0);
    assert.match(denied.stderr+denied.stdout,/compiler_column_denied/);
    const ok = cli({...question,claim:'unverified second number 5'});
    assert.equal(ok.status,0,ok.stderr);
    assert.equal(JSON.parse(ok.stdout).answer,corrected.answer);
    assert.doesNotMatch(ok.stdout,/unverified/);
    const db = new DatabaseSync(join(root,'ontology-compiler.sqlite'));
    try {
      const records = db.prepare('SELECT event FROM audit').all().map(row=>row.event);
      assert.deepEqual(records,['start','failure','start','query','claim_mismatch']);
      assert.throws(()=>db.exec('DELETE FROM audit'),/append only/);
    } finally {db.close();}
    const sampleOnce = ()=>spawnSync(process.execPath,['--preserve-symlinks',fileURLToPath(new URL('../src/cli.js',import.meta.url)),
      'ontology','compiler','schema'],{encoding:'utf8',env:{...process.env,KTEAM_DATA_DIR:root,PGHOST:dir,PGPORT:'5432',
        KTEAM_COMPILER_POLICY:JSON.stringify({...base,samples:sample})}});
    const first = sampleOnce();
    assert.equal(first.status,0,first.stderr);
    assert.equal(JSON.parse(first.stdout).sampled,2);
    const {collectionReceipt}=await import('../src/ontology/collection.js');
    const snapshot=JSON.parse(first.stdout).snapshot;
    const receipt=collectionReceipt(root,snapshot);
    assert.equal(receipt.version,'masked-shape-v1');
    assert.equal(receipt.link,'operator');
    assert.equal(receipt.fingerprint,JSON.parse(first.stdout).fingerprint);
    assert.throws(()=>collectionReceipt(root,'0'.repeat(64)),/unverified/);
    assert.throws(()=>collectionReceipt(root,'invalid'),/invalid/);
    const repeated = sampleOnce();
    assert.notEqual(repeated.status,0);
    assert.match(repeated.stdout+repeated.stderr,/compiler_sampling_already_attempted/);
  } finally {
    if (running) stop();
    rmSync(dir,{recursive:true,force:true});
  }
});
