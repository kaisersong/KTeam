import assert from 'node:assert/strict';
import {test} from 'node:test';
import {observations} from '../src/ontology/evidence.js';
import {entityKey,linkMentions,mentionSpan} from '../src/ontology/mentions.js';
import type {Observation} from '../src/ontology/types.js';

const entry = (kind:Observation['kind'],text:string,sourceId:string):Observation =>
  ({kind,text,sourceId,scope:kind,occurredAt:1,version:'v1'});
const calendar = (text:string,id='meeting')=>entry('meeting',text,id);
const message = (text:string,id='message')=>entry('message',text,id);
const scan = (...records:Observation[])=>observations(records,'test-account');

test('仅消除中英文之间的横向空白，词界、掩码、分行和版本均保留',()=>{
  assert.equal(entityKey('　ＡＩ  速记  '),'ai速记');
  assert.equal(entityKey('青碧 IM 频道'),entityKey('青碧im频道'));
  assert.equal(entityKey('Blue  Sky 项目'),entityKey('BLUE SKY项目'));
  for (const [left,right] of [
    ['Blue Sky','BlueSky'],['青碧 IM','青碧 I M'],['AI\n速记','AI 速记'],['AI…速记','AI速记'],
    ['青碧 3.1','青碧 31'],['青碧 3.1','青碧 3.10'],['项目 内容','项目内容'],
  ] as const) assert.notEqual(entityKey(left),entityKey(right));
});

test('定位返回原始 UTF-16 区间，跳过缩写和版本的子串',()=>{
  const source='🚩前置…XAI速记、最新 ＡＩ \t　速记 草稿';
  const span=mentionSpan(source,'ai速记');
  assert.ok(span);
  assert.equal(source.slice(span.start,span.end),'ＡＩ \t　速记');
  const term='青碧 IM';
  assert.equal(mentionSpan('青碧 Image',term),undefined);
  assert.equal(mentionSpan('青碧 IM2',term),undefined);
  assert.equal(mentionSpan('青碧\nIM',term),undefined);
  assert.equal(mentionSpan('青碧…IM',term),undefined);
  assert.equal(mentionSpan('青碧...IM','青碧…IM'),undefined);
  assert.equal(mentionSpan('BlueSky','Blue Sky'),undefined);
  assert.equal(mentionSpan('客户端 3.2.1','客户端 3.2'),undefined);
  assert.equal(mentionSpan('客户端 3.20','客户端 3.2'),undefined);
  assert.equal(mentionSpan('大学生','大学'),undefined);
  assert.equal(mentionSpan('AI 速记员','AI速记'),undefined);
  assert.deepEqual(mentionSpan('通知：会议明天开','会议'),{start:3,end:5});
});

test('多主题消息可补充跨源实体，每条保留自身摘录，回放不重复加词',()=>{
  const records=[
    calendar('2026年5月13日 AI 速记开发讨论','a'),calendar('青碧 IM 研发讨论','b'),
    calendar('北斗项目验收标准','c'),calendar('客群活跃度','d'),
    message('请阅读《资料甲》《资料乙》《资料丙》。涉及 AI速记、青碧IM、北斗项目验收标准与客群活跃度。'),
  ];
  const rows=scan(...records);
  const linked=rows.at(-1)!.signals.filter(s=>s.kind==='Concept');
  assert.deepEqual(linked.map(s=>s.term).sort(),['AI速记','青碧IM','北斗项目验收标准','客群活跃度'].sort());
  assert.ok(linked.every(s=>s.relation==='mentions' && s.excerpt.includes(s.term) && !s.excerpt.includes('研发讨论')));
  const title=rows[0]!.signals.find(s=>entityKey(s.term)==='ai速记');
  assert.ok(title?.excerpt.includes('2026年5月13日 AI 速记开发讨论') && !title.excerpt.includes('资料甲'));
  const before=structuredClone(rows);
  linkMentions(rows,records);
  assert.deepEqual(rows,before);
  assert.deepEqual(scan(...records),before);
});

test('独立首字母、通用短语和重复来源不构成交叉佐证，保留相同版本',()=>{
  for (const term of ['IM','周会','项目管理','产品周报','工作会议','青碧']) {
    const rows=scan(calendar(term),calendar(term),message(term),message(term));
    assert.equal(rows[2]!.signals.length,0);
  }
  const repeated=scan(calendar('青碧','a'),calendar('青碧','b'),message('青碧','c'),message('青碧','d'));
  assert.equal(repeated[2]!.signals[0]?.term,'青碧');
  assert.equal(scan(calendar('青碧 IM 3.2'),message('青碧IM 3.20'))[1]!.signals.length,0);
  assert.equal(scan(calendar('青碧 IM 3.2'),message('青碧IM 3.2'))[1]!.signals[0]?.term,'青碧IM 3.2');
  assert.equal(scan(calendar('Blue Sky'),message('BlueSky'))[1]!.signals.length,0);
});

test('不跨账号扫描、文档、错位来源或凭据边界补全主题',()=>{
  const title=calendar('北斗项目验收标准'),source=message('北斗项目验收标准已发。');
  scan(title,source);
  assert.deepEqual(observations([source],'different-account')[0]!.signals,[]);
  for (const text of ['北斗项目\n验收标准','北斗项目 https://example.test/x 验收标准','北斗项目验收标准\n密码 abc','北斗项目验收标准 API_KEY = x']) {
    assert.deepEqual(scan(title,message(text))[1]!.signals,[]);
  }
  assert.deepEqual(scan(title,entry('document',source.text,'d'))[1]!.signals,[]);
  const rows=scan(title,message('未提到该主题'));
  for (const other of [{...source,version:'v2'},{...source,sourceId:'other'},{...source,occurredAt:2}]) {
    linkMentions(rows,[title,other]);
    assert.deepEqual(rows[1]!.signals,[]);
  }
  const redacted=scan(title,message('北斗项目验收标准已发至 demo@example.test'))[1]!.signals[0]!;
  assert.doesNotMatch(redacted.excerpt,/demo|example/);
});
