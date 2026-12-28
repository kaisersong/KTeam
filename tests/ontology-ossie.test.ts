import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {ossieCandidates} from '../src/ontology/ossie.js';

const input = {
  semantic_model:[
    'version: 0.3.0.dev0',
    'name: ledger',
    'datasets:',
    '  - name: orders',
    '    source: db.orders',
    '    fields:',
    '      - {name: id, expression: {sql: id}}',
    '      - {name: buyer, expression: {sql: buyer}, sample_values: [SAMPLE]}',
    '    metrics:',
    '      - {name: 订单数, expression: {sql: "COUNT(id)"}, certified: true}',
    '  - name: clients',
    '    source: db.clients',
    '    fields:',
    '      - {name: id, expression: {sql: client_id}}',
    'relationships:',
    '  - {name: 购买, from: orders, from_columns: [buyer], to: clients, to_columns: [id]}',
    'metrics:',
    '  - {name: 参与人数, expression: {sql: "COUNT(DISTINCT orders.buyer)"}}',
  ].join('\n'),
  ontology:[
    'version: 0.3.0.dev0',
    'name: commerce',
    'concepts:',
    '  - name: 订单',
    '    type: EntityType',
    '    description: 交易记录',
    '    relationships:',
    '      - {name: 客户, roles: [{concept: 客户}], verbalizes: ["{订单} 属于 {客户}"]}',
    '  - name: 客户',
    '    type: EntityType',
    '    ai_context: {examples: [PRIVATE]}',
  ].join('\n'),
  mapping:[
    'version: 0.3.0.dev0',
    'name: sales',
    'ontology_ref: {name: commerce, iri: "file:///do-not-read"}',
    'semantic_model_ref: {name: ledger}',
    'concept_mappings:',
    '  - concept: 订单',
    '    object_mappings: [{expression: orders.id}]',
    '    link_mappings:',
    '      - object_mapping: {expression: orders.id}',
    '        children:',
    '          - {relationship: 客户, object_mapping: {concept: 客户, expression: orders.buyer}}',
    '  - concept: 客户',
    '    object_mappings: [{referent_mappings: [{relationship: 编号, expression: clients.id}]}]',
  ].join('\n'),
};

test('linked documents yield stable, qualified candidates without samples, raw formulas or certifications',()=>{
  const entries = ossieCandidates(input);
  assert.deepEqual(entries,ossieCandidates(input));
  assert.equal(new Set(entries.map(e=>e.sourceId)).size,9);
  const signals = entries.map(e=>e.signal);
  assert.deepEqual(signals.filter(s=>s.kind==='Metric').map(s=>s.term),['orders.订单数','参与人数']);
  for (const term of ['字段 orders.id','字段 clients.id','关系 订单.客户','连接 购买']) assert.ok(signals.some(s=>s.term===term));
  assert.match(signals.find(s=>s.term==='字段 orders.id')!.excerpt,/db\.orders/);
  assert.match(signals.find(s=>s.term==='订单')!.excerpt,/orders\.buyer.*orders\.id.*交易记录/);
  assert.doesNotMatch(JSON.stringify(entries),/PRIVATE|SAMPLE|COUNT|certified|file:/);
  const revision = ossieCandidates({...input,semantic_model:input.semantic_model.replace('COUNT(id)','COUNT(1)')});
  assert.deepEqual(entries.map(e=>e.sourceId),revision.map(e=>e.sourceId));
  assert.notDeepEqual(entries,revision);
  const legacy = input.ontology.replace('concepts:','ontology:').replaceAll('- name:','- concept:');
  assert.deepEqual(ossieCandidates({...input,ontology:legacy}),entries);
});

test('table and filter changes retain identity, revise evidence, and never copy predicate values',()=>{
  const updated = ossieCandidates({...input,
    semantic_model:input.semantic_model.replace('db.orders','{kind: table, identifier: [test, orders]}'),
    mapping:input.mapping.replace('expression: orders.id', 'expression: orders.id WHERE ( orders.buyer == PRIVATE )'),
  });
  const original = ossieCandidates(input);
  assert.deepEqual(updated.map(e=>e.sourceId),original.map(e=>e.sourceId));
  assert.match(updated.find(e=>e.signal.term==='字段 orders.id')!.signal.excerpt,/test\.orders/);
  assert.match(updated.find(e=>e.signal.term==='订单')!.signal.excerpt,/条件摘要/);
  assert.doesNotMatch(JSON.stringify(updated),/PRIVATE/);
});

test('mismatched documents, dangling references and malformed mappings fail closed',()=>{
  for (const change of [
    {mapping:input.mapping.replace('ledger','other')},
    {mapping:input.mapping.replace('commerce','other')},
    {mapping:input.mapping.replace('orders.buyer','orders.invented')},
    {mapping:input.mapping.replace('concept: 订单','concept: 未声明')},
    {ontology:input.ontology.replace('concept: 客户','concept: 未声明')},
    {semantic_model:input.semantic_model.replace('name: buyer','name: id')},
    {semantic_model:input.semantic_model.replace('from_columns: [buyer]','from_columns: [unknown]')},
    {ontology:input.ontology.replace('0.3.0.dev0','unknown')},
  ]) assert.throws(()=>ossieCandidates({...input,...change}),/ontology_ossie_invalid/);
  assert.ok(ossieCandidates(input).length);
});

test('reject malformed YAML, anchors, duplicate keys, unsupported tags and excessive input without echoing it',()=>{
  const malformed = [
    'x: &loop [*loop]','x: &copy y\nz: *copy','x: !custom value','name: duplicate',
    '---\nname: extra','x: ['.concat('['.repeat(40),']'.repeat(41)),'x: '+ 'a'.repeat(512*1024),
  ];
  for (const suffix of malformed) {
    assert.throws(()=>ossieCandidates({...input,mapping:input.mapping+'\nsecret: DO_NOT_ECHO\n'+suffix}),
      {message:'ontology_ossie_invalid'});
  }
});

test('三份结构文件可作为一个压缩包导入，方言表达式和扩展中的计算指标仅保留来源与指纹',async()=>{
  const {zipSync,strToU8}=await import('fflate');
  const {readModelArchive,modelEntries}=await import('../src/ontology/ossie.js');
  const files={...input,semantic_model:input.semantic_model
    .replace('{sql: id}','{nonportable_dialects: [{dialect: ANSI_SQL, expression: original_key}]}')+
    '\nnonportable_extensions:\n  - data:\n      native_document:\n        semantic_layer:\n'+
    '          terms: [{id: t1, name: Term}]\n          sql_attributes:\n'+
    '            manual: [{term_id: t1, name: Total, sql: SUM_PRIVATE, description: "certified only outside"}]'};
  const build=(files:Record<string,string>)=>Buffer.from(zipSync(
    Object.fromEntries(Object.entries(files).map(([key,v])=>[key+'.yaml',strToU8(v)]))));
  const archive=build(files);
  const rows=modelEntries(readModelArchive(archive));
  assert.equal(rows.length,10);
  assert.equal(rows.find(row=>row.signal.term==='Total')?.lineage.externalClaim,'mentioned');
  assert.equal(rows.find(row=>row.signal.term==='orders.订单数')?.lineage.externalClaim,'declared');
  assert.doesNotMatch(JSON.stringify(rows),/original_key|SUM_PRIVATE|PRIVATE|SAMPLE|certified only/);
  assert.deepEqual(rows.find(row=>row.signal.term==='订单')!.lineage.fields,['orders.buyer','orders.id']);
  for (const invalid of [archive.subarray(0,-3),Buffer.alloc(12),build({...files,other:'file'}),
    build({...files,mapping:'X'.repeat(600000)}),build({...input,'../mapping':'fake'})])
    assert.throws(()=>readModelArchive(invalid),/ontology_ossie_invalid/);
  const broken=Buffer.from(archive);
  const crc=broken.readUInt32LE(broken.length-6)+16;broken[crc]=broken[crc]!^1;
  assert.throws(()=>readModelArchive(broken),/ontology_ossie_invalid/);
});

test('导入与认证隔离，重启重试不新增，异义进入冲突队列，受限令牌不能读取来源',async t=>{
  const {OntologyStore}=await import('../src/ontology/store.js');
  const {modelEntries}=await import('../src/ontology/ossie.js');
  const {privateTempDir}=await import('./helpers/private-temp.js');
  const {rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const root=privateTempDir(join(tmpdir(),'kt-model-'));
  let db=new OntologyStore(root);
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  const domain='blue', admin=(action:string,data:object={})=>db.admin({action,domain,...data}) as any;
  admin('create');
  const {token}=admin('grant',{propose:true});
  const invoke=(tool:string,input:object)=>db.tool(token,{tool,input});
  const entries=modelEntries(input);
  assert.equal(db.importModel(domain,entries).added,9);
  assert.deepEqual(admin('list').items,[]);
  assert.deepEqual(admin('search',{query:''}).items,[]);
  db.close();db=new OntologyStore(root);
  assert.equal(db.importModel(domain,entries).added,0);
  assert.equal(admin('import-review').total,9);
  assert.throws(()=>invoke('import-review',{}),/denied/);
  assert.doesNotMatch(JSON.stringify(invoke('ontology_context_pack',{query:''})),/ledger|订单|declared/);
  const evidence=admin('list').candidates.find((c:any)=>c.term==='订单').id;
  const draft=admin('draft',{term:'订单',definition:'经审批确认的业务记录',kind:'Concept',evidence});
  const review=admin('submit',{id:draft.id,revision:1});
  const current=admin('publish',{id:review.id,revision:2,reason:'测试通过'});
  const queue=admin('import-review',{conflictsOnly:true});
  assert.equal(queue.total,1);
  assert.equal(queue.items[0].concept,current.concept);
  const pack=admin('context',{query:'订单'});
  assert.equal(pack.items[0].source.policyVersion,'import-structure-v1');
  assert.equal(pack.items[0].confidence,0.8);
  assert.equal(pack.conflict,true);
  assert.equal(pack.items[0].conflict,true);
  const candidate=admin('list').candidates.find((c:any)=>c.id===evidence);
  assert.equal(candidate.conflict,true);
  assert.equal(candidate.suggestion,undefined);
  const {withKnowledge,guardAnswer}=await import('../src/ontology/timeline.js');
  const clipped=admin('context',{query:'订单',budget:512});
  assert.equal(clipped.items.length,0);
  const timeline=withKnowledge({term:'订单',warnings:[],entries:[],partial:false,omitted:0},clipped);
  assert.match(guardAnswer('答复',timeline),/冲突/);
  assert.equal(pack.items.length,1);
  assert.doesNotMatch(JSON.stringify(pack),/ledger|orders|declared/);
  assert.equal(admin('import-review',{domain:(admin('create',{domain:'green'})).domain}).total,0);
});
