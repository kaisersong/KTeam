import {test} from 'node:test';
import assert from 'node:assert/strict';
import {answerContext,questionContext} from '../src/ontology/answer-context.js';
import {answerInstructions} from '../src/ontology/ask.js';
import type {EvidenceEvent,EvidenceTimeline} from '../src/ontology/types.js';

function meeting(id:number,time:string,title:string):EvidenceEvent {
  return {ref:'H'+id,occurredAt:Date.parse(time+'Z'),source:'meeting',stage:'会议日程',excerpt:'海滨站'+title};
}
const chat:EvidenceEvent={ref:'G42',occurredAt:Date.parse('2025-02-01T09:30Z'),source:'message',
  stage:'讨论',excerpt:'海滨站拟再加两场例会。'};
const t:EvidenceTimeline={term:'海滨站',warnings:[],omitted:0,partial:false,entries:[
  meeting(11,'2025-01-30T16:00','日常例会'),meeting(12,'2025-01-31T00:00','日常例会'),
  meeting(13,'2025-01-31T16:30','巡查'),chat,meeting(34,'2025-02-01T16:30','巡查'),
  meeting(35,'2025-02-02T16:30','双周评审会'),meeting(36,'2025-02-03T16:30','周例会'),
]};

test('按北京时间逐月核对可见日程，跨月和同日多场分别计数，群消息不计入',()=>{
  const q='海滨站1月31日至2月2日有几次日程，分别在哪几天？';
  const ctx=questionContext(q,t);
  assert.match(ctx.prompt,/各类日程记录共4条，3天。2025-01\(2条\) 31日\[E1\]\[E2\]，2025-02\(2条\) 01日\[E3\] 02日\[E5\]/);
  assert.deepEqual(ctx.finish('1月31日两条[E1][E2]，2月1、2日各一条。[E3][E5]'),{
    answer:'1月31日两条[H11][H12]，2月1、2日各一条。[H13][H34]',invalidRefs:[],
  });
  const split=questionContext('海滨站1月有几次日程？2月份群里提出了什么？',t);
  assert.match(split.prompt,/各类日程记录共2条，1天。2025-01 31日\[E1\]\[E2\]/);
  assert.match(split.prompt,/再加两场例会/);
  const reversed=questionContext(q,{...t,entries:[...t.entries].reverse()});
  assert.match(reversed.prompt,/31日\[E7\]\[E6\]，2025-02\(2条\) 01日\[E5\] 02日\[E3\]/);
});

test('同文和不同标题按已核验条目分组，标题及话题不证明决策和执行',()=>{
  const q='海滨站日程中，例会和巡查各几次？';
  const ctx=questionContext(q,t);
  assert.match(ctx.prompt,/"例会" 3条\[E1\]\[E2\]\[E7\]/);
  assert.match(ctx.prompt,/"巡查" 2条\[E3\]\[E5\]/);
  const sub=questionContext('海滨站的周例会、双周评审会各有几场？',t);
  assert.match(sub.prompt,/"周例会" 1条\[E7\]/);
  assert.match(sub.prompt,/"双周评审会" 1条\[E6\]/);
  assert.doesNotMatch(sub.prompt,/"例会" 3条/);
  assert.match(sub.finish('已经决定举办年度大会 [E7]。').answer,/仅有日程，无法据此确认已决定/);
  assert.match(sub.finish('已召开双周评审会 [E6]。').answer,/仅有日程，无法据此确认已执行/);
  const alternative={...t.entries[0]!,excerpt:'海滨站双周评审会'};
  const retrieval=answerContext('海滨站有几次双周评审会？',t,[alternative,alternative]);
  assert.match(retrieval.prompt,/"双周评审会" 1条\[E6\]/);
});

test('截断、缺失和非法来源不能产生全量统计，重新核验时不复用旧数字',()=>{
  const q='海滨站共有几次日程？';
  for(const change of [{partial:true},{omitted:7},{trimmed:[{reason:'source_limit' as const,count:8}]}]) {
    const prompt=questionContext(q,{...t,...change}).prompt;
    assert.match(prompt,/不能推断总数。可见各类日程合计6条/);
    assert.doesNotMatch(prompt,/日程记录共/);
  }
  for (const corrupted of [{occurredAt:NaN},{ref:'H12'},{ref:'G10'}]) {
    const entries=[{...t.entries[0]!,...corrupted},...t.entries.slice(1)];
    assert.throws(()=>questionContext(q,{...t,entries}),/ontology_source_changed/);
  }
  const none=questionContext('海滨站3月有几次日程？',t);
  assert.match(none.prompt,/未见相应日程，不能推断没有开会/);
  const retry=questionContext(q,{...t,entries:t.entries.slice(0,1)});
  assert.match(retry.prompt,/日程记录共1条，1天/);
  assert.deepEqual(retry.finish('日程 [E1] [E2]').invalidRefs,['E2']);
  assert.doesNotMatch(questionContext('海滨站上周有几次日程？',t).prompt,/日程记录共/);
});

test('单事实问句不随相同群消息次数增长篇幅，逐项或长文请求不套用短答限制',()=>{
  const q='海滨站负责人是谁？';
  const entries=Array.from({length:14},(_,i)=>({...chat,ref:'G'+i,excerpt:'海滨站负责人是小冬。'}));
  const ctx=questionContext(q,{...t,entries});
  assert.equal(ctx.prompt.split('负责人是小冬').length,2);
  assert.equal(ctx.refs.length,14);
  assert.match(answerInstructions(q,ctx.refs.length),/100字内/);
  for(const request of ['逐项列出完整记录','请分三段详述','给出长文','写三千字','用 500 个字介绍'])
    assert.doesNotMatch(answerInstructions(request,ctx.refs.length),/字内/);
});

test('限制条件不明确时保留资料，按不同分句的日期分别核算日程',()=>{
  const split=questionContext('海滨站2月有几次会议，1月群里说了什么？',t);
  assert.match(split.prompt,/日程记录共4条，4天。2025-02/);
  for(const q of ['近7天有几场会议？','2月一日到三日有几场会议？','共几次日程？上周呢？']){
    const ctx=questionContext(q,t);
    assert.doesNotMatch(ctx.prompt,/日程记录共/);
    assert.match(ctx.prompt,/双周评审会/);
  }
  const detail={...t.entries[0]!,calendarOrigin:'detail' as const};
  const mixed={...t.entries[1]!,calendarOrigin:'mixed' as const,excerpt:'海滨站评审会。下周组织巡查会议。'};
  const result=questionContext('海滨站共有几次巡查会议？',{...t,entries:[detail,mixed]});
  assert.match(result.prompt,/日程记录共1条/);
  assert.match(result.prompt,/仅日程说明或纪要提及/);
  assert.doesNotMatch(result.prompt,/按日程摘录含词统计/);
});
