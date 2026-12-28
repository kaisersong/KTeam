import {test} from 'node:test';
import assert from 'node:assert/strict';
import {episode} from '../src/ontology/episode.js';
import {evidenceStage,reportsExecution,reviewAssertions} from '../src/ontology/assertion.js';
import type {EvidenceEvent} from '../src/ontology/types.js';

function event(ref:string,text:string):EvidenceEvent {
  const source=ref.startsWith('H')?'meeting':'message';
  const hit=episode({kind:source,sourceId:ref,scope:'demo',occurredAt:1,text},'观测站');
  assert.ok(hit);
  return {ref,source,occurredAt:1,...hit};
}

const plan=event('G7','观测站已安排下周启用。');
const decision=event('G8','已批准观测站对访客开放。');
const calendar=event('H9','观测站已启用，欢迎参观。');
const result=event('G12','观测站已于周二启用。');
const entries=[plan,decision,calendar,result];

test('计划、决定和日程不提供执行凭据，含多阶段的记录保留实际进展',()=>{
  assert.equal(evidenceStage(calendar),'仅日程');
  assert.equal(evidenceStage(plan),'计划');
  assert.equal(evidenceStage(decision),'决策表述');
  assert.equal(evidenceStage(result),'执行反馈');
  const combined=event('G13','观测站计划更换镜片，旧设备已完成拆卸。');
  assert.equal(evidenceStage(combined),'计划·含执行反馈');
  assert.deepEqual(reviewAssertions('已完成拆卸。[G13]',[combined]),[]);
  assert.match(evidenceStage(event('G14','观测站已决定下周完成更换。')),/决策表述/);
  assert.match(evidenceStage(event('G15','观测站评审会上达成共识，周末启用。')),/纪要共识/);
});

test('逐句核对引用，重复断言仅提示一次，实际执行和混合来源均不被降级',()=>{
  const warning=reviewAssertions('观测站已经启用 [G7, H9]。观测站已启用。[G7][H9]',entries);
  assert.equal(warning.length,1);
  assert.match(warning[0]!,/\[G7\]\[H9\].*计划、日程.*无法据此确认/);
  assert.match(reviewAssertions('观测站已对访客开放 [g8]。',entries)[0]!,/决策表述/);
  assert.deepEqual(reviewAssertions('当时只是计划 [G7]。之后已经启用 [G12]。',entries),[]);
  assert.deepEqual(reviewAssertions('观测站已启用 [G7][G12]。',entries),[]);
  const mixed=reviewAssertions('观测站已启用 [G12]。研讨会也已经召开了 [H9]。',entries);
  assert.equal(mixed.length,1);
  assert.match(mixed[0]!,/^\[H9\]/);
});

test('否定、假设、问题、转述、安排和缺乏引用均不触发完成断言',()=>{
  for (const phrase of [
    '仍无法确认观测站已启用','没有证据说明已启用','若已启用，请核实','是否已启用？',
    '日程标题写着“已启用”','已决定启用','已经安排对外开放','已启用后才能测试',
    '已完成了吗？','已计划完成更换','不代表已执行','观测站已启用但仍待确认',
  ]) assert.deepEqual(reviewAssertions(phrase+' [G8]',entries),[],phrase);
  for (const cited of ['','[G101]','[G7, K1]','[H9][G82]','[G8](https://example.test)','`[G8]`','[G8] 〔引用未核对 E8〕'])
    assert.deepEqual(reviewAssertions('已启用 '+cited,entries),[],cited);
  assert.deepEqual(reviewAssertions('```\n已启用 [G8]\n```',entries),[]);
  assert.deepEqual(reviewAssertions('已启用 [G8]',[]),[]);
  assert.equal(reviewAssertions('已启用 [G8]',entries).length,1);
});

test('不将明确限制证据效力的措辞再次标为肯定断言',()=>{
  for (const verb of ['证明','意味着','表明','说明','支持']) {
    assert.deepEqual(reviewAssertions('这并不'+verb+'已经部署 [G8]。',entries),[]);
    assert.equal(reviewAssertions('可以'+verb+'已经部署 [G8]。',entries).length,1);
  }
});

const pottery:EvidenceEvent[]=[
  {ref:'G41',source:'message',occurredAt:1,stage:'计划',excerpt:'陶艺教室已安排下周开放。'},
  {ref:'G42',source:'message',occurredAt:2,stage:'决策表述',excerpt:'校方昨日决定启用新窑炉。'},
  {ref:'G43',source:'message',occurredAt:3,stage:'进展',excerpt:'旧窑炉昨天完成修复。'},
  {ref:'H44',source:'meeting',occurredAt:4,stage:'会议日程',excerpt:'陶艺展启动。'},
];

test('相对时间区分过去的动作和安排，反问、否定与保留意见均不作执行反馈',()=>{
  for (const phrase of [
    '上周已安排启用新窑炉','昨日决定开放教室','明天就完成了','下周就已完成',
    '教室不是已经开放了吗','难道已经修复','谁说已经启用','并没完成修复',
    '非已启用','尚非实际启用','均非已完成','已不再启用','昨天原定启用','已通知将开放','若确实开放','实际启用了吗',
    '上周未能完成','新窑炉已经启用，但仍待核实','昨天已完成开放准备',
  ]) {
    assert.equal(reportsExecution(phrase),false,phrase);
    assert.deepEqual(reviewAssertions(phrase+' [G42]',pottery),[],phrase);
  }
  for (const phrase of ['昨天完成修复','教室确实开放了','窑炉实际启用','陶艺教室上周正式开放','新窑炉已于周一启用']) {
    assert.equal(reportsExecution(phrase),true,phrase);
    assert.equal(reviewAssertions(phrase+' [G42]',pottery).length,1,phrase);
  }
});

test('同句各自引用独立校验，合并引用保留混合来源，复述去重',()=>{
  const warnings=reviewAssertions('旧窑炉昨天完成修复 [G43]，教室已开放 [G41]，新窑炉尚未启用 [G42]。教室已开放 [G41][G41]。',pottery);
  assert.deepEqual(warnings,['[G41] 仅有计划，无法据此确认已执行。']);
  assert.equal(reviewAssertions('教室未开放 [G41]，新窑炉已启用 [G42]。',pottery).length,1);
  for (const refs of ['[G41，G43]','[G41]、[G43]','[G41][K1]','[G41][G999]','[G41x]','\\[G41]','https://example.test/[G41]'])
    assert.deepEqual(reviewAssertions('教室已开放 '+refs,pottery),[],refs);
  for (const fake of [{...pottery[0]!,ref:'H55'},{...pottery[0]!,ref:'K1'},pottery[0]!])
    assert.deepEqual(reviewAssertions('教室已开放 ['+fake.ref+']',[...pottery,fake]),[]);
  assert.equal(reviewAssertions('教室已开放 [G41]',pottery).length,1);
});

test('日程和计划不能证明已决定，混合引用不推断决定是否成立',()=>{
  const warnings=reviewAssertions('已决定开放教室 [G41][H44]。已决定开放教室 [H44][G41]',pottery);
  assert.equal(warnings.length,1);
  assert.match(warnings[0]!,/无法据此确认已决定/);
  const combined={...pottery[0]!,excerpt:'计划下周开放教室。已决定启用新窑炉。'};
  assert.deepEqual(reviewAssertions('已决定启用新窑炉 [G41]',[combined]),[]);
  const schedule={...pottery[0]!,stage:'进展',excerpt:'已经安排召开陶艺展筹备会。'};
  assert.equal(evidenceStage(schedule),'排期');
  assert.match(reviewAssertions('陶艺展筹备会昨日召开 [G41]',[schedule])[0]!,/排期/);
  assert.deepEqual(reviewAssertions('已决定启用新窑炉 [G41][G42]',pottery),[]);
  assert.deepEqual(reviewAssertions('已安排开放教室 [G41]',pottery),[]);
  assert.deepEqual(reviewAssertions('是否已决定开放教室 [G41]',pottery),[]);
});
