import {test} from 'node:test';
import assert from 'node:assert/strict';
import {answerContext} from '../src/ontology/answer-context.js';
import type {EvidenceEvent,EvidenceTimeline,PackItem} from '../src/ontology/types.js';

const at=Date.parse('2025-01-04T01:30:00Z');
const plan:EvidenceEvent={ref:'G8',source:'message',occurredAt:at,stage:'计划',excerpt:'北岸码头计划启用新闸机。'};
const schedule:EvidenceEvent={ref:'H53',source:'meeting',occurredAt:at+120000,stage:'会议日程',excerpt:'北岸码头验收协调会'};
const update:EvidenceEvent={ref:'G95',source:'message',occurredAt:at+3600000,stage:'进展',excerpt:'北岸码头已完成试运行。'};
const timeline:EvidenceTimeline={term:'北岸码头',entries:[plan,schedule,update],warnings:[],omitted:0,partial:false};
const official:PackItem={term:'北岸码头',id:'active',kind:'Concept',definition:'核准的对外名称',status:'published',confidence:1,
  version:2,recordedAt:at,validFrom:at,source:{approval:'private-review',steward:'private-steward'},conflict:true,stale:false};

test('同次检索已覆盖的段落只出现一次，缺项和截断仍会补入，分离的窗口不制造连续引文',()=>{
  const matched={...plan,excerpt:'值班通告。'+plan.excerpt};
  const result=answerContext('有哪些进展？',timeline,[matched,matched,{...update,excerpt:'已完成试运行。'}]);
  assert.deepEqual(result.coverage,{covered:1,extended:1,added:1});
  assert.equal(result.prompt.split(plan.excerpt).length,2);
  assert.equal(result.prompt.split(update.excerpt).length,2);
  assert.match(result.prompt,/主题|北岸码头/);
  assert.match(result.prompt,/仅日程/);
  assert.match(result.prompt,/执行反馈/);
  const complete=answerContext('进展',timeline,timeline.entries);
  assert.deepEqual(complete.coverage,{covered:3,extended:0,added:0});
  const original={...timeline,term:'',entries:timeline.entries.map(e=>({...e,stage:''}))};
  assert.equal(complete.prompt,answerContext('进展',original,original.entries).prompt);
  assert.match(complete.finish('已启用 [E1]。').answer,/无法据此确认/);
  const split=answerContext('进展',timeline,[{...plan,excerpt:'另有南门入口。'}]);
  assert.match(split.prompt,/"另有南门入口。" … "北岸码头计划启用新闸机。"/);
  assert.ok(split.prompt.length<complete.prompt.length+50);
});

test('拒绝不属于本轮的来源、同号冲突和来源类型串换，恢复后编号独立',()=>{
  for(const row of [{...plan,ref:'G499'},{...plan,occurredAt:at+1},{...plan,source:'meeting' as const}])
    assert.throws(()=>answerContext('进度',timeline,[row]),/source_changed/);
  assert.throws(()=>answerContext('进度',timeline,[plan,{...plan,excerpt:'另一版'}]),/source_changed/);
  assert.throws(()=>answerContext('进度',{...timeline,entries:[plan,plan]}),/source_changed/);
  assert.throws(()=>answerContext('进度',{...timeline,entries:[{...plan,ref:'H8'}]}),/source_changed/);
  const next=answerContext('进度',{...timeline,entries:[schedule]});
  assert.deepEqual(next.finish('见 [E1]'),{answer:'见 [H53]',invalidRefs:[]});
  assert.deepEqual(next.finish('见 [E2] [G8]').invalidRefs,['E2','G8']);
});

test('短引用覆盖正式层与候选层，保留冲突、日期和风险，不用日程冒充启动事实',()=>{
  const ctx=answerContext('什么时候启用？',{...timeline,official:[official],warnings:['口径冲突','记录不全']});
  assert.ok(ctx.prompt.indexOf('核准的对外名称')<ctx.prompt.indexOf(plan.excerpt));
  assert.match(ctx.prompt,/口径冲突\n记录不全/);
  assert.doesNotMatch(ctx.prompt,/private-review|private-steward|G8|H53/);
  const mixed=ctx.finish('口径 [E1]，已完成试运行 [E4]。新闸机已启用 [E2][E3]。');
  assert.match(mixed.answer,/^\[G8\]\[H53\].*无法据此确认/);
  assert.match(mixed.answer,/口径 \[K1\]，已完成试运行 \[G95\]/);
  assert.deepEqual(mixed.invalidRefs,[]);
  const following={...plan,ref:'G88',occurredAt:Date.parse('2027-01-01T01:00:00Z')};
  const years=answerContext('进展',{...timeline,entries:[plan,following]});
  assert.match(years.prompt,/2025-01-04 09:30/);
  assert.match(years.prompt,/2027-01-01 09:00/);
});

test('不同记录的长篇同文复用内容并保留独立编号，近似内容保留差异',()=>{
  const a={...plan,excerpt:'新闸机按管理处试运行要求完成信息登记后，计划在西岸同步开展培训。'};
  const b={...a,ref:'G9',occurredAt:at+720000};
  const c={...b,ref:'G10',excerpt:a.excerpt.replace('西岸','东岸')};
  const context=answerContext('进展',{...timeline,entries:[a,b,c]});
  assert.equal(context.prompt.split(a.excerpt).length,2);
  assert.ok(context.prompt.includes(c.excerpt));
  assert.match(context.prompt,/\[E2\].*同文 \[E1\]/);
  assert.deepEqual(context.finish('参照 [E1,E2]'),{answer:'参照 [G8] [G9]',invalidRefs:[]});
});
