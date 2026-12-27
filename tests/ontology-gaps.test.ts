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

test('只有主题、属性和明确值落在同一原句，才跳过无关的计划或活动',()=>{
  const question='古城展馆的预约入口是什么？';
  const entries=[row(1,'古城展馆计划更换招牌。','计划'),row(2,'古城展馆讲解培训','会议日程'),
    row(3,'古城展馆的预约入口为游客中心。'),row(4,'古城展馆建筑介绍。'),row(5,'古城展馆周边停车。')];
  const source={...t,entries};
  const complete=questionContext(question,source);
  assert.deepEqual(complete.refs,['G3','G4','G5']);
  assert.deepEqual(complete.coverage,{covered:3,extended:0,added:0});
  assert.match(complete.prompt,/游客中心/);
  for (const change of [
    row(3,'古城展馆的预约入口是什么？'),row(3,'古城展馆计划开通预约入口。','计划'),
    row(3,'古城展馆概览。西馆的预约入口为游客中心。'),row(3,'古城展馆的预约入口为待定。'),
    row(3,'古城展馆的预约入口为游客中心。','会议日程'),
  ]) {
    const ctx=questionContext(question,{...source,entries:entries.map((v,i)=>i===2?change:v)});
    assert.ok(ctx.refs.includes('G1'));
    assert.ok(ctx.refs.includes(change.source==='meeting'?'H3':'H2'));
  }
  const other=questionContext('古城展馆的预约入口是什么？之前的计划呢？',source);
  assert.ok(other.refs.includes('G1'));
  assert.equal(questionContext(question,{...source,warnings:['部分口径已裁掉']}).omitted,0);
  assert.equal(questionContext(question,{...source,trimmed:[{reason:'source_limit',count:1}]}).omitted,0);
  assert.deepEqual(complete.finish('入口 [E1] [G1]').invalidRefs,['G1']);
  assert.deepEqual(questionContext(question,source).refs,complete.refs);
});

test('检索命中明确值仍保留不同值、纠正、限制及反面证据',()=>{
  const entries=[row(1,'古城展馆预约入口为北门。'),row(2,'古城展馆更正为东门。'),
    row(3,'古城展馆仅限会员使用。'),row(4,'古城展馆未开放。','否定'),
    row(5,'古城展馆预约入口是大厅。'),row(6,'古城展馆前台。'),row(7,'古城展馆壁画。')];
  assert.equal(questionContext('古城展馆预约入口是什么？',{...t,entries}).refs.length,entries.length);
});

test('多项属性须逐项有完整陈述，短问可沿用本次主题，词形变化不覆盖属性或限制',()=>{
  const entries=[
    row(0,'lanterns 壁画巡展。'),row(1,'lanterns 讲解培训。','会议日程'),
    row(2,'lanterns 预约入口是西门。'),row(3,'lanterns 仅限团体。'),
    row(4,'lanterns 更正为东门。'),row(5,'lanterns 代售方另有补充。'),
    row(6,'lantern 内部装修。','计划'),row(7,'lantern 预约入口为大厅。'),
    row(8,'lantern 代售方是北站。'),row(9,'lantern 海报设计。'),
  ];
  const source={...t,term:'lantern',entries};
  for(const q of ['lantern的预约入口是什么？代售方是谁？','预约入口、代售方？','预约入口和代售方呢？']) {
    const ctx=questionContext(q,source);
    assert.deepEqual(ctx.refs,['H1','G2','G3','G4','G5','G7','G8','G9']);
    assert.deepEqual(ctx.coverage,{covered:3,extended:0,added:5});
    assert.deepEqual(ctx.finish('答复 [G0] [G6]').invalidRefs,['G0','G6']);
    for(const excerpt of ['lantern 代售方是谁？','lantern 代售方是待定。','lantern 概览。代售方是北站。','lantern 代售方是北…'])
      assert.equal(questionContext(q,{...source,entries:entries.map(e=>e.ref==='G8'?{...e,excerpt}:e)}).omitted,0);
    assert.equal(answerContext(q,source,[entries[7]!,{...entries[8]!,excerpt:'代售方'}]).omitted,0);
  }
  for(const q of ['预约入口？','lantern 预约入口在哪？'])
    assert.ok(!questionContext(q,source).refs.includes('G0'));
  for(const q of ['lantern 的预约入口和开放日？','lantern 的预约入口有几处？代售方是谁？','预约入口？哪个时间段？'])
    assert.equal(questionContext(q,source).omitted,0);
});

test('日程计数保留每场会议和可能影响计数的消息，只有独立无关的词形变体可省略',()=>{
  const entries=[row(0,'lanterns 壁画巡展。'), row(1,'lanterns 展厅会议。','会议日程'),
    row(2,'lanterns 预约入口另有补充。'),row(3,'lanterns 另约两场。'),row(4,'lanterns 展厅布置。'),
    row(5,'lanterns 改为大厅。'),row(6,'lantern 展厅讨论。','会议日程'),row(7,'lantern 预约入口为北门。'),
    row(8,'lantern 展厅讨论。','会议日程')];
  const source={...t,term:'lantern',entries};
  const q='lantern 一月有几次日程？预约入口是什么？';
  assert.deepEqual(questionContext(q,source).refs,entries.slice(1).map(x=>x.ref));
  for (const other of ['lantern 有几条消息？','lantern 共有几次活动？','lantern 有几次日程？谁负责？',
    '1月和2月有几次日程？','lantern 日程和讨论有几次？'])
    assert.equal(questionContext(other,source).omitted,0);
  for (const condition of [{partial:true},{conflict:true},{omitted:1}])
    assert.equal(questionContext(q,{...source,...condition}).omitted,0);
});

test('已有明确值或仅有片段相关时，均保留旧反问和质疑',()=>{
  const entries=[row(0,'古城展馆真的如此吗','疑问'),row(1,'古城展馆的说法遭质疑。'),
    row(2,'古城展馆预约入口为大厅。'),row(3,'古城展馆北站停车。'),row(4,'古城展馆周边游览。')];
  for (const q of ['预约入口？','北站怎么走？'])
    assert.deepEqual(questionContext(q,{...t,entries}).refs,entries.map(x=>x.ref));
});

test('跨来源检索已命中多问的每个主题时，纯词形匹配仍需独立关联',()=>{
  const exact=[row(1,'lanterns 维修评审','会议日程'),row(2,'lanterns 预算讨论。')];
  const weak={...row(3,'lantern 壁画布展。'),evidence:{status:'candidate' as const,version:'1',confidence:0.4,relation:'mentions' as const}};
  const q='lanterns 的维修情况？预算呢？';
  const source={...t,term:'lanterns',entries:[...exact,weak]};
  assert.deepEqual(answerContext(q,source,exact).refs,['H1','G2']);
  for(const excerpt of ['lantern 更正为周四。','lantern 年度预算。','lantern 未开馆。'])
    assert.equal(answerContext(q,{...source,entries:[...exact,{...weak,excerpt}]},exact).omitted,0);
  assert.equal(answerContext(q,source,exact.slice(0,1)).omitted,0);
  assert.equal(answerContext(q+'负责人呢？',source,exact).omitted,0);
  assert.equal(answerContext(q+'所有消息',source,exact).omitted,0);
});

test('各月独立提问须逐月有精确来源，才可忽略没有其他关联的词形讨论',()=>{
  const meeting=row(0,'lanterns 检修会','会议日程');
  const chat=row(35,'lanterns 灯罩改造。');
  const weak={...row(24,'lantern 壁画布展。'),evidence:{status:'candidate' as const,version:'1',confidence:0.4,relation:'mentions' as const}};
  const q='lanterns 1 月有几次日程？2 月群里灯罩怎么改造？';
  const source={...t,term:'lanterns',entries:[meeting,weak,chat]};
  const ctx=questionContext(q,source);
  assert.deepEqual(ctx.refs,['H0','G35']);
  assert.match(ctx.prompt,/日程条目均保留/);
  for (const other of [q+'3月呢？',q+'进展呢？','lanterns 1月到2月的日程？',q+'2月有几条消息？',q+'1月的群消息？'])
    assert.equal(questionContext(other,source).omitted,0);
  for (const excerpt of ['lantern 灯罩改造。','lantern 例会另约。','lantern 仅限下午。','lantern 3月闭馆。'])
    assert.equal(questionContext(q,{...source,entries:[meeting,{...weak,excerpt},chat]}).omitted,0);
  assert.equal(questionContext(q,{...source,entries:[meeting,weak]}).omitted,0);
});

test('弱匹配仅定位到月份时该月不得删减，未定位到时整批保留',()=>{
  const weak={...row(4,'lantern 画廊。'),evidence:{status:'candidate' as const,version:'1',confidence:0.4,relation:'mentions' as const}};
  const source={...t,term:'lanterns',entries:[row(0,'lanterns 会议','会议日程'),weak,
    {...weak,...row(45,'lantern 按预算采购。')},{...weak,...row(46,'lantern 五金。')}]};
  assert.deepEqual(questionContext('lanterns 1 月有几次日程？2 月预算怎么用？',source).refs,['H0','G45','G46']);
  assert.equal(questionContext('lanterns 1 月有几次日程？2 月维修进展？',source).omitted,0);
});

test('完整检索逐月已有主题与独立对象词时，变体需有额外关联，订正和状态仍保留',()=>{
  const exact=[row(0,'lanterns 巡检','会议日程'),row(2,'lanterns 灯罩申购。'),row(35,'lantern 年度预算调整。')];
  const weak={...row(38,'lantern 建议埋设管道，哪家负责？','建议'),evidence:{status:'candidate' as const,version:'1',confidence:0.4,relation:'mentions' as const}};
  const source={...t,term:'lanterns',entries:[...exact,weak]};
  const q='lanterns 1月群里灯罩怎么申购？2月预算怎么定？';
  assert.deepEqual(answerContext(q,source,exact).refs,['H0','G2','G35']);
  for(const change of [row(38,'lantern 预算再确认。'),row(38,'lantern 更正为北站。'),row(38,'lantern 仅限团队。'),row(38,'lantern 已完成布展。','进展')])
    assert.equal(answerContext(q,{...source,entries:[...exact,{...weak,...change}]},exact).omitted,0);
  assert.equal(answerContext(q,source,exact.slice(0,2)).omitted,0);
  assert.equal(answerContext(q.replace('预算','管道'),source,exact).omitted,0);
  assert.equal(answerContext(q,{...source,conflict:true},exact).omitted,0);
});
