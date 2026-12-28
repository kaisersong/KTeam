import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planSources,validPlanSources} from '../src/service/aimp-plan-sources.js';

test('only section headings in supplied material declare labels',()=>{
 const goal=['检查示例，正文中错误引用了资料E。','### **A.** 说明','Ｂ．核对目标','- C、测试',
  '~~~','E. 仅示例','~~~','CLI. 0.1','A. 补充','[D] 其他依据'].join('\r\n');
 assert.deepEqual(planSources(goal),['A','B','C','D']);
 assert.deepEqual(planSources('请检查 A/B 数据和 L2 CLI。'),[]);
 assert.deepEqual(planSources('A. 范围\nD. 实验\nE. 附录'),['A','D','E']);
});

test('validate all cited labels, including lists, ranges, wrappers and mixed-width text',()=>{
 const labels=['A','B','C'];
 for(const ref of ['评审C与材料A/B/E','核实第 E 段','参考材料 Ａ／Ｂ／Ｅ','资料A、B 和 E',
  '根据 A、B 及 E 的用例','第E节未验证','E段中的文字','资料：**E**','【E】','见 [E]',
  '材料A至E','材料 A–E','E 中给出的测试','sections A through C; see section E','材料 A, B and E',
  '材料A、E、C','以E来说明依据','E. 回程规则','材料A/B/\u200bE']){
  assert.equal(validPlanSources(labels,[ref]),false,ref);
 }
 assert.equal(validPlanSources(['A','C'],['资料 A-C']),false);
 assert.equal(validPlanSources(['A','C'],['材料A、C']),true);
 assert.equal(validPlanSources(['A','D','E'],['评审材料A/D/E']),true);
 assert.equal(validPlanSources([],['单独判断方案 A/B/E']),true);
 for(const text of ['评审 A/B 及材料 C','核查 CLI、L2 与 E2E 以及 API','资料A到C','核对 e-mail 记录给小K的复核意见',
  '请向A方核对，说明对 B 的建议。','审查 KTeam、AIMP 和 preflight.ts','参考材料B和C。']){
  assert.equal(validPlanSources(labels,[text]),true,text);
 }
});
