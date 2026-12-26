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
