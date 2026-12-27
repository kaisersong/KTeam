import {test} from 'node:test';
import assert from 'node:assert/strict';
import {answerContext,questionContext} from '../src/ontology/answer-context.js';
import {reportsExecution} from '../src/ontology/assertion.js';
import {episode} from '../src/ontology/episode.js';
import {combine} from '../src/ontology/excerpts.js';
import {factBoundaries} from '../src/ontology/fact-boundaries.js';
import type {EvidenceTimeline} from '../src/ontology/types.js';

function pick(text:string) {
  return episode({text,kind:'message',sourceId:'fixture',scope:'demo',occurredAt:10},'枫叶塔')!;
}

test('相邻标题保留计划归属，不能从上个章节、空段或掩码借用主体',()=>{
  const plan='碧水方案\n1、枫叶塔照明升级。';
  const local='北风队\n'+plan;
  assert.equal(pick(local).excerpt,'北风队 碧水方案 1、枫叶塔照明升级。');
  assert.equal(pick('【星湖组】\n翠屏计划\n1、整理用品。\n'+local).excerpt,pick(local).excerpt);
  for (const gap of ['\n\n','\n…\n','\n山谷项目\n'])
    assert.doesNotMatch(pick('北风队'+gap+plan).excerpt,/北风队/);
  assert.match(pick('《碧水方案》\n1、枫叶塔照明升级。').excerpt,/《碧水方案》/);
  assert.match(pick('枫叶塔预约入口为北门。更正：改为东门。').excerpt,/更正:改为东门/);
  assert.doesNotMatch(pick('枫叶塔预约入口为北门。\n\n更正：改为东门。').excerpt,/东门/);
});

test('保留质疑及并列关系，反问无法证明执行，也不能扭转下一句明确的反馈',()=>{
  for (const s of ['难道枫叶塔已验收。','谁说枫叶塔已交付！','凭什么说枫叶塔已修复']) {
    assert.equal(pick(s).stage,'疑问');
    assert.equal(reportsExecution(s),false);
    assert.ok(reportsExecution(s+'。现场已完成验收。'));
  }
  assert.match(pick('有人说枫叶塔已经修复。这就算修好了？').excerpt,/这就算修好了/);
  assert.match(factBoundaries('怎么处理？',['首先核对入场证，散客和团体在不同柜台办理。']),/并列/);
  assert.match(factBoundaries('分几步？',['有回执就代表批准了吗？']),/被质疑/);
  assert.equal(factBoundaries('再见',['已再次开放，不再收费。']),'');
});

test('限定提示只由本次可见群消息触发一次，不从日程、问题或过期内容生成结论',()=>{
  const excerpt='【北风队】难道枫叶塔已交付？';
  const message={source:'message' as const,stage:'疑问',excerpt,ref:'G1',occurredAt:20};
  const t:EvidenceTimeline={term:'枫叶塔',entries:[message,{...message,ref:'G2'}],warnings:[],partial:false,omitted:0};
  const q='枫叶塔归属？';
  const ctx=questionContext(q,t);
  assert.equal(ctx.prompt.split('被质疑').length,2);
  assert.match(ctx.prompt,/标题明示/);
  assert.doesNotMatch(answerContext(q,t,t.entries).prompt,/标题明示|被质疑/);
  const retry=questionContext(q,{...t,entries:[{...message,source:'meeting',ref:'H1',stage:'会议日程'}]});
  assert.doesNotMatch(retry.prompt,/标题明示|被质疑/);
  assert.deepEqual(retry.finish('核查 [G2]').invalidRefs,['G2']);
});

test('同一记录标题与条目都已出现则不再补，缺标题单独补，歧义不跨越',()=>{
  const head='照明工程方案:',detail='2、枫叶塔照明升级。';
  const extra=head+' '+detail,full=head+' 1、外围供电。'+detail;
  assert.deepEqual(combine(full,extra),[full]);
  assert.deepEqual(combine('…沿街。'+detail,extra),[head+' …','…沿街。'+detail]);
  for(const material of [full+detail,head+'…说明。'+detail,head+'\n\n说明。'+detail,head+'另一方案:说明。'+detail])
    assert.deepEqual(combine(material,extra),[material,extra]);
});

test('混合陈述和质疑按各自分句保留立场，标题限定到列出的事项',()=>{
  const text='【春季养护方案】应由园艺部修剪。为什么让物业自行修剪？';
  const guidance=factBoundaries('谁负责？',[text]);
  assert.match(guidance,/相邻陈述也不能改成疑问/);
  assert.match(guidance,/只涵盖所列事项/);
  assert.doesNotMatch(guidance,/物业|园艺部/);
});
