import assert from 'node:assert/strict';
import {test} from 'node:test';
import {withRecordDates} from '../src/ontology/answer-dates.js';
import type {EvidenceEvent} from '../src/ontology/types.js';

function event(ref:string,at:string):EvidenceEvent {
  return {ref,source:ref.startsWith('H')?'meeting':'message',occurredAt:Date.parse(at+'Z'),stage:'计划',excerpt:'正文保密'};
}
const a=event('G0','2025-02-02T16:30'),b=event('G25','2025-02-03T01:00'),c=event('H6','2025-02-08T08:10');
const entries=[c,b,a];

test('跨日的粗略说法追加带引文的记录时间，同日多条群消息合并，日程保留时分',()=>{
  const answer='月初讨论过调整 [G0][G25]，此前已有提议 [G0]。随后安排沟通 [H6]。';
  const result=withRecordDates(answer,entries);
  assert.equal(result,answer+'\n\n来源记录（北京时间） 群消息日期 2025-02-03 [G0][G25]；日程时间 2025-02-08 16:10 [H6]');
  assert.equal(withRecordDates(result,entries),result);
  assert.deepEqual(entries,[c,b,a]);
});

test('按引文所在句核对精确日期，保留事件日期、范围与已有说明',()=>{
  for (const answer of [
    '2月3日建议 [G0]。2月8号排期 [H6]。',
    '2025-02-03 至 2025-02-08 [G0][H6]',
    '2月3日至8日 [G0][H6]',
    '2/3、2/8 [G0][H6]',
    '2025-02-03 00:30 [G0]；2025年2月8日 [H6]',
  ]) assert.equal(withRecordDates(answer,entries),answer);
  const answer='2月3日预计在2月8日实施 [G0]。随后安排讨论 [H6]。';
  assert.equal(withRecordDates(answer,entries),answer+'\n\n来源记录（北京时间） 日程时间 2025-02-08 16:10 [H6]');
  const other='拟在3月10日启用 [G0]，曾安排日程 [H6]。';
  const result=withRecordDates(other,entries);
  assert.ok(result.startsWith(other));
  assert.match(result,/群消息日期 2025-02-03/);
  assert.doesNotMatch(result,/已启用|已执行|已参加|正文保密/);
});

test('跨年同月同日不能用缺少年份的日期替代，年份已明确则省略附注',()=>{
  const next=event('G8','2026-02-03T11:30');
  const result=withRecordDates('2月3日有过建议 [G0][G8]',[next,a]);
  assert.match(result,/2025-02-03 \[G0\].*2026-02-03 \[G8\]/);
  const dated='2025年2月3日 [G0]、2026/02/03 [G8]';
  assert.equal(withRecordDates(dated,[next,a]),dated);
});

test('同月并列日期和句尾引文已标明记录日，不再重复附注或向后借用日期',()=>{
  const middle=event('H8','2025-02-05T08:00');
  for(const answer of [
    '2月3、5、8日有记录。[G0][H8][H6]',
    '2月3日、5日和8日有记录 [G0][H8][H6]。',
    '2月3日建议。 [G0]\n2月5日有安排。 [H8]\n2月8日有安排。[H6]',
  ]) assert.equal(withRecordDates(answer,[...entries,middle]),answer);
  const incomplete='2月3日至8日有记录 [G0][H8][H6]';
  assert.match(withRecordDates(incomplete,[...entries,middle]),/日程时间 2025-02-05/);
  const adjacent='2月3日提出 [G0]。[H6] 另有安排。';
  assert.match(withRecordDates(adjacent,entries),/日程时间 2025-02-08/);
});

test('单日、正式口径、越界或无效来源、代码和链接均不触发跨日附注',()=>{
  for (const other of ['[G25]','[G0]','[K1]','[E2]','[H999]','〔引用未核对 H6〕',
    '`[H6]`','\\[H6]','示例：[H6]','错误码 [H6]','[H6](#anchor)','[H6][地址]','[地址][H6]',
    'https://example.org/[H6]','\n[H6]: https://example.org','\n    [H6]','\n```ts\n[H6]\n```','\n~~~\n[H6]\n~~~']) {
    const answer='先前的说明 [G0]。'+other;
    assert.equal(withRecordDates(answer,entries),answer);
  }
  const answer='见 [G0][H6]';
  assert.equal(withRecordDates(answer,[a,{...c,source:'message'}]),answer);
  assert.equal(withRecordDates(answer,[a,{...c,occurredAt:NaN}]),answer);
  assert.equal(withRecordDates(answer,[a,c,{...c,occurredAt:b.occurredAt}]),answer);
});

test('大量引文的附注有界且不截断半个编号',()=>{
  const rows=Array.from({length:50},(_,i)=>({...a,ref:'G'+i,occurredAt:a.occurredAt+i*86400000}));
  const answer='早期有讨论 '+rows.map(e=>'['+e.ref+']').join(' ');
  const result=withRecordDates(answer,rows);
  assert.ok(result.length-answer.length<=180);
  assert.match(result,/\[G0\].*；…；.*\[G49\]$/);
  assert.equal(withRecordDates(result,rows),result);
});
