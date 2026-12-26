import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {extractEvidence} from '../src/ontology/extract.js';
import type {Observation} from '../src/ontology/types.js';

const evidence = (text:string,kind:Observation['kind']='message') =>
  extractEvidence({kind,text,sourceId:'source',scope:'scope',occurredAt:1});

test('definitions, formulas and policies have distinct topics, with the strongest signal per term',()=>{
  const signals = evidence('请阅读《售后规则》。活跃客户是指近季度有回款的客户。净收入 = 回款额 - 退款额。售后规则必须按批次归档。','document');
  assert.deepEqual(signals.map(({term,kind,relation})=>[term,kind,relation]),[
    ['售后规则','Rule','defines'],['活跃客户','Concept','defines'],['净收入','Metric','defines']
  ]);
  assert.equal(signals[0]!.excerpt,'售后规则必须按批次归档');
  assert.equal(evidence('“活跃客户”的口径改为近半年回款')[0]?.kind,'Metric');
  assert.equal(evidence('# 年度操作手册','document')[0]?.kind,'Page');
});

test('recurring meetings share their topic without conflating version numbers',()=>{
  for (const title of ['2026年11月4日 产品周会','产品周会（第七期）','会议主题：产品周会 2026-12-02','产品周会20261224']) {
    const signals = evidence(title+'\n讨论【新手引导】','meeting');
    assert.deepEqual(signals.map(s=>[s.term,s.relation]),[['产品周会','discusses'],['新手引导','mentions']]);
  }
  assert.equal(evidence('工作台 3.2','meeting')[0]?.term,'工作台 3.2');
  assert.deepEqual(evidence('周例会','meeting'),[]);
});

test('natural language yields hints, never approval or commitment state',()=>{
  assert.equal(evidence('团队决定采用《售后规范》')[0]?.relation,'decision_hint');
  assert.equal(evidence('我来负责项目联调')[0]?.relation,'commitment_hint');
  assert.equal(evidence('我来负责《交割清单》')[0]?.relation,'commitment_hint');
  assert.equal(evidence('我们已敲定试点方案')[0]?.relation,'decision_hint');
  assert.equal(evidence('我明天下午整理验收材料')[0]?.relation,'commitment_hint');
  assert.equal(evidence('我会尽快跟进《质检清单》')[0]?.relation,'commitment_hint');
  assert.deepEqual(evidence('我来跟进一下'),[]);
  for (const text of ['是否决定推广《新手指南》？','我不负责《新手指南》','我提交了《新手指南》','暂定《新手指南》','请团队决定《新手指南》','我们决定由项目组拍板《新手指南》','我来整理过《新手指南》']) {
    assert.equal(evidence(text)[0]?.relation,'mentions');
  }
  for (const text of ['收到','【重要】','[图片]','同意，批准。', '']) assert.deepEqual(evidence(text),[]);
});

test('suppresses credentials, masks contacts, limits snippets and is deterministic',()=>{
  for (const secret of ['密码为秘密','api_key: def','Bearer not-a-token','验证码 123456','pass\u200bword = abc']) {
    assert.deepEqual(evidence('【演示系统】\n'+secret),[]);
  }
  const sample = '请联系 @外联 130-1234-5678 alice@example.test 【演示系统】 https://example.test/hidden\n《文档一》《文档二》《文档三》'+ '长'.repeat(20000);
  const result = evidence(sample);
  assert.equal(result.length,3);
  assert.deepEqual(result,evidence(sample));
  assert.doesNotMatch(JSON.stringify(result),/外联|130|1234|alice|example|hidden/);
  assert.ok(result.every(s=>s.term.length<=80&&s.excerpt.length<=240&&s.excerpt.includes(s.term)));
});
