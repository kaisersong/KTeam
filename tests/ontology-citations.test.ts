import assert from 'node:assert/strict';
import {test} from 'node:test';
import {evidenceCitations} from '../src/ontology/citations.js';

test('单次证据表按实际顺序还原各类来源，组合引用逐个可定位',()=>{
  const list=['K3','H9','G0'];
  const {key,decode}=evidenceCitations(list);
  assert.deepEqual(list.map(key),['E1','E2','E3']);
  list.reverse();
  assert.deepEqual(decode('按口径 [E1]，日程（e2），原文【Ｅ３】。见 [e2、E3 / k3] [H9][G0]'),{
    answer:'按口径 [K3]，日程[H9]，原文[G0]。见 [H9] [G0] [K3] [H9][G0]',invalidRefs:[],
  });
  assert.equal(decode('附 (来源：E1；E2) ［e3］').answer,'附 [K3] [H9] [G0]');
  assert.equal(decode('（摘录 [E1]，[ E2 ][ E3 ]）').answer,'（摘录 [K3]，[H9][G0]）');
  assert.equal(decode('[E3]: 已检验').answer,'[G0]: 已检验');
  assert.equal(evidenceCitations(list).decode('[E1]').answer,'[G0]');
});

test('伪造、越界和省略编号不能推测为合法来源，错误按首次出现汇总且不会污染下次回答',()=>{
  const {key,decode}=evidenceCitations(['H9','G15','K1']);
  assert.throws(()=>key('G9'),/source_changed/);
  for (const invalid of [['E1'],['G4','G4'],['H02'],['G1] [K1']]) {
    assert.throws(()=>evidenceCitations(invalid),/invalid_input/);
  }
  const bad=decode('[G9] [E0] [E4] [E1, e4] [E2-E3] (e1、3) [K2] [E01]');
  assert.deepEqual(bad.invalidRefs,['G9','E0','E4','E2-E3','E1、3','K2','E01']);
  assert.deepEqual(decode('[E1]–[E3]、【E1】至【E2】').invalidRefs,['E1–E3','E1至E2']);
  assert.match(bad.answer,/引用未核对 G9/);
  assert.match(bad.answer,/\[H9\]/);
  assert.doesNotMatch(bad.answer,/\[(?:G9|G15|K1|E4)\]/);
  assert.deepEqual(decode('[E2]'),{answer:'[G15]',invalidRefs:[]});
  assert.deepEqual(evidenceCitations([]).decode('[E1][K1]').invalidRefs,['E1','K1']);
});

test('普通数字、示例、代码、转义和链接中的文本不改写也不计作引用',()=>{
  const {decode}=evidenceCitations(['G20']);
  const literal=[
    '仓库 E1，季度 [2026]，区间 (1,2)，示例：[E1]，`[E99]`，\\[E1]。',
    '[E7](https://example.org/) https://example.org/path/[E1] [E9](#anchor)',
    '[E1][库存] [示意图][E9] [E2][]', '[E1]: https://example.org/', '    const list=[E1]', '```ts', '[E1]', '```', '~~~', '[E66]', '~~~',
  ].join('\r\n');
  assert.deepEqual(decode(literal+'\n核对 [E1]。'),{answer:literal+'\n核对 [G20]。',invalidRefs:[]});
});

test('行文复述同一编号时还原编号，保护正文中的标识符且不推断新引用',()=>{
  const {decode}=evidenceCitations(['H4','G8','G25'],'设备 E2 停机');
  assert.deepEqual(decode('E1 提到 E2，另见 E3 [E1][E2]。'),{answer:'H4 提到 E2，另见 E3 [H4][G8]。',invalidRefs:[]});
  assert.equal(decode('E1abc E1_F CE1 E14 e1 [E1]').answer,'E1abc E1_F CE1 E14 e1 [H4]');
});

test('只按本轮连续且同类的临时编号展开区间，拒绝跨类、倒序、缺前缀和越界',()=>{
  const {decode}=evidenceCitations(['G43','G87','G9','G50','H71','H3','G57']);
  assert.equal(decode('【E2】至【E4】及 [E5–E6]').answer,'[G87] [G9] [G50]及 [H71] [H3]');
  for (const bad of ['E4-E7','E1-E6','E0-E2','E3-E1','E2-E2','E3-4','G43-G50','E1-E99999999999999999999'])
    assert.deepEqual(decode('['+bad+']').invalidRefs,[bad]);
  assert.deepEqual(decode('[E1-E4]'.repeat(33)).invalidRefs,['E1-E4']);
  assert.deepEqual(decode('[E1-E4]').invalidRefs,[]);
});
