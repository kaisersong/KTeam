import assert from 'node:assert/strict';
import {test} from 'node:test';
import {episode} from '../src/ontology/episode.js';

function focus(text:string,term='虹桥灯塔') {
  return episode({sourceId:'fixture',scope:'demo',occurredAt:1,kind:'message',text},term);
}

test('保留当前小标题、前句所指的团队和紧邻的范围限定',()=>{
  const note='【白帆队】\n完成布景。\n【月桂队】\n该团队计划检修虹桥灯塔。仅限白天作业。';
  const hit=focus(note);
  assert.equal(hit?.excerpt,'【月桂队】 该团队计划检修虹桥灯塔。仅限白天作业。');
  assert.equal(hit?.stage,'计划');
  assert.equal(focus('月桂队负责场地维护。该团队计划检修虹桥灯塔。')?.excerpt,'月桂队负责场地维护。该团队计划检修虹桥灯塔。');
});

test('即使宾语相同也不能将相邻团队的动作归入当前团队',()=>{
  for (const gap of ['。','；','，','\n']) {
    for (const prefix of ['','1、','巡检分工：\n1、']) {
      const note=prefix+'白帆队已完成布景'+gap+'月桂队计划调整布景'+gap+'北风队已取消布景。';
      const hit=focus(note,'月桂队');
      assert.match(hit!.excerpt,/月桂队计划调整布景/);
      assert.doesNotMatch(hit!.excerpt,/白帆|北风|完成|取消/);
      assert.equal(hit?.stage,'计划');
    }
  }
});

test('指代和段落标题不可跨越列表、空行、脱敏边界或凭空引入身份',()=>{
  for(const gap of ['\n\n','\n2、','\nhttps://invalid.test/path\n']) {
    const hit=focus('1、白帆队负责场地维护。'+gap+'该团队计划检修虹桥灯塔。');
    assert.doesNotMatch(hit!.excerpt,/白帆|invalid|fixture|demo/);
    assert.equal(hit?.stage,'计划');
  }
  assert.equal(focus('虹桥灯塔\n口令: fake'),undefined);
});

test('多个标题分别统领自己的编号项，标题里的主体也可作为检索词',()=>{
  const note='【白帆队】\n1、清理展板。\n【月桂队】\n1、计划检修虹桥灯塔。\n2、整理资料。';
  const hit=focus(note);
  assert.match(hit!.excerpt,/【月桂队】.*计划检修虹桥灯塔/);
  assert.doesNotMatch(hit!.excerpt,/白帆|展板|资料/);
  assert.match(focus('【月桂队】\n计划检修虹桥灯塔。','月桂队')!.excerpt,/计划检修/);
});

test('长句裁剪保留原句首的主体、命中词和限定语，不能超出预算',()=>{
  const note='月桂队计划在'+ '多处完成例行检查后'.repeat(35)+'检修虹桥灯塔，仅限白天。';
  const hit=focus(note);
  assert.ok(hit && hit.excerpt.length<=240);
  assert.equal(hit.stage,'计划');
  assert.match(hit.excerpt,/^月桂队计划….*虹桥灯塔,仅限白天。$/);
});

test('冒号和所属关系不能单独证明发生主体切换，分步操作及限定仍需留在同一项',()=>{
  const note='1、虹桥灯塔轮休：先清点各处物料，再完成移交。备件另行登记。2、关闭其他场所。';
  const item=focus(note)!;
  assert.match(item.excerpt,/先清点各处物料,再完成移交。备件另行登记/);
  assert.doesNotMatch(item.excerpt,/其他场所/);
  const incident=focus('一、异常处理\n现象：电源不稳定；处置：虹桥灯塔改为白天检修。')!;
  assert.match(incident.excerpt,/电源不稳定.*白天检修/);
  const line=focus('虹桥灯塔的巡视规程，现场的工具摆放有数量限制。')!;
  assert.match(line.excerpt,/工具摆放/);
});
