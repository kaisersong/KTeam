import {test} from 'node:test';
import assert from 'node:assert/strict';
import {questionContext,answerContext} from '../src/ontology/answer-context.js';
import {evidenceQuestion} from '../src/ontology/ask.js';
import type {EvidenceEvent,EvidenceTimeline} from '../src/ontology/types.js';

const tick=Date.parse('2025-01-10T08:00:00Z');
function row(n:number,excerpt:string,stage='讨论'):EvidenceEvent {
  return {ref:(stage==='会议日程'?'H':'G')+n,source:stage==='会议日程'?'meeting':'message',
    occurredAt:tick+n*86400000,stage,excerpt};
}
const items=[
  row(0,'古城展馆开馆前的海报设计。'),
  row(1,'古城展馆门票由北站代售。'),
  row(2,'古城展馆维修动员会。','会议日程'),
  row(3,'馆方决定古城展馆分批恢复接待。','决策表述'),
  row(4,'古城展馆已恢复对团体开放。','进展'),
  row(5,'古城展馆停车路线。'),
  row(6,'古城展馆志愿者培训。'),
];
const t:EvidenceTimeline={term:'古城展馆',entries:items,partial:false,omitted:0,warnings:[]};

test('产品从近期精确匹配开始，补足提问对象、决策与不同来源，无关旧讨论不占输入',()=>{
  const q='古城展馆的门票由谁代售？';
  const ctx=questionContext(q,t);
  assert.equal(ctx.prompt,evidenceQuestion(q,t));
  assert.equal(ctx.omitted,1);
  assert.deepEqual(ctx.coverage,{covered:3,extended:0,added:3});
  assert.match(ctx.prompt,/仅给出相关摘录/);
  assert.doesNotMatch(ctx.prompt,/海报设计/);
  assert.match(ctx.prompt,/北站代售/);
  assert.match(ctx.prompt,/决策表述/);
  assert.match(ctx.prompt,/执行反馈/);
  assert.deepEqual(ctx.finish('结论 [G0] [E1]').invalidRefs,['G0']);
  assert.deepEqual(ctx.finish('票务 [E1]'),{answer:'票务 [G1]',invalidRefs:[]});
  assert.ok(questionContext('最早的讨论？',t).prompt.includes('海报设计'));
});

test('统计、跨期、不完整或冲突都不能只靠近几条，重试不继承上一次的缺口',()=>{
  for(const q of ['有几次活动？','1月和3月的消息','全过程','所有日程','展馆门票Q2','第三季度门票','2024-05 至 2025-01 的动作'])
    assert.equal(questionContext(q,t).refs.length,items.length);
  for(const plan of [{partial:true},{conflict:true},{omitted:1}])
    assert.equal(questionContext('北站的安排',{...t,...plan}).refs.length,items.length);
  assert.equal(questionContext('2025年1月的门票消息',t).refs.length,items.length);
  const prior={...items[0]!,occurredAt:Date.parse('2024-10-05')};
  assert.ok(questionContext('上月海报的进展',{...t,entries:[prior,...items.slice(1)]}).refs.includes('G0'));
  const retried=questionContext('重新查',{...t,entries:[items[6]!]});
  assert.deepEqual(retried.finish('复查 [E1] [G0]').invalidRefs,['G0']);
});

test('过滤前核对完整授权集，不允许藏入错号、错时、重复或冲突摘录',()=>{
  const q='代售路径';
  for(const rows of [[...items,items[0]!],[{...items[0]!,ref:'H0'},...items.slice(1)]])
    assert.throws(()=>questionContext(q,{...t,entries:rows}),/source_changed/);
  for(const input of [[{...items[0]!,ref:'G999'}],[{...items[0]!,occurredAt:tick+1}],
      [items[0]!,{...items[0]!,excerpt:'另一版'}]])
    assert.throws(()=>answerContext(q,t,input),/source_changed/);
  assert.deepEqual(answerContext(q,t,[items[1]!,items[1]!]).coverage,answerContext(q,t,[items[1]!]).coverage);
});

test('按问题决定是否附记录日期，来源时间不自动升格为业务事件日期',()=>{
  const pair={...t,entries:items.slice(3,5)};
  const text='决定分批开放 [E1]。团体已可进入 [E2]。';
  const time=questionContext('古城展馆什么时候开放？',pair).finish(text).answer;
  assert.match(time,/群消息日期 2025-01-13 \[G3\]/);
  assert.match(time,/群消息日期 2025-01-14 \[G4\]/);
  assert.doesNotMatch(questionContext('古城展馆的门槛是什么？',pair).finish(text).answer,/来源记录/);
});
