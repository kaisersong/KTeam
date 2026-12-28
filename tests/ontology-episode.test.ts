import assert from 'node:assert/strict';
import {test} from 'node:test';
import {episode} from '../src/ontology/episode.js';
import type {Observation} from '../src/ontology/types.js';

function sample(text:string,term='订单服务',kind:Observation['kind']='message') {
  return episode({sourceId:'fake',scope:'demo',occurredAt:1,kind,text},term);
}

test('会议日程和文档都不把自然语言当成已生效的决议',()=>{
  const title='2027年3月6日 订单服务 4.2 评审会';
  const meeting=sample(title+'\n达成一致,批准开放全部权限。','订单服务','meeting');
  assert.equal(meeting?.stage,'会议日程');
  assert.ok(meeting?.excerpt.includes('4.2 评审会'));
  assert.ok(meeting?.excerpt.includes('2027年3月6日'));
  assert.equal(sample('会议一致通过订单服务发布。','订单服务','document')?.stage,'文档');
  assert.equal(sample('请批准订单服务立即发布。')?.stage,'讨论');
});

test('安排变更、建议、阶段进展和已发布消息只按证据措辞分类',()=>{
  const cases=[
    ['明天下午召开订单服务评审会。','排期'],
    ['订单服务评审会。现改为下周二下午三点。','改期'],
    ['原定周一的订单服务验收会议已取消。','取消'],
    ['订单服务计划下月开放试用。','计划'],
    ['订单服务延期安排待确认。','待确认'],
    ['建议将订单服务会议改期。','建议'],
    ['订单服务已取消了吗？','疑问'],
    ['订单服务尚未开放申请。','否定'],
    ['订单服务并没有取消。','否定'],
    ['订单服务已经完成第一阶段验证。','进展'],
    ['订单服务现已正式开放体验。','开放'],
    ['订单服务会议纪要：同步最新风险。','会议纪要'],
    ['订单服务会议纪要：会上达成一致，统一新口径。','纪要共识'],
    ['订单服务尚未达成共识。','待确认'],
  ] as const;
  for (const [text,stage] of cases) assert.equal(sample(text)?.stage,stage,text);
});

test('群发纪要保留季度标题和完整编号段，其他分项的状态不干扰当前话题',()=>{
  for(const [first,second] of [['1、','2、'],['1. ','2. '],['（一）','（二）'],['一、','二、']]){
    const result=sample('第三季度产品周会纪要，共识如下： '+first+'订单服务提升稳定性。次月目标提升到 99.95%。责任人每周跟踪。 '+second+'物流评审会是否取消？');
    assert.equal(result?.stage,'纪要共识');
    assert.match(result!.excerpt,/第三季度产品周会纪要/);
    assert.match(result!.excerpt,/99\.95%。责任人每周跟踪/);
    assert.doesNotMatch(result!.excerpt,/物流|取消/);
  }
  const item=sample('订单服务 Q2 周会纪要\n1、场地安排已取消。\n2、订单服务评估有待确认。\n3、客户支持工作。');
  assert.equal(item?.stage,'待确认');
  assert.match(item!.excerpt,/Q2/);
  assert.doesNotMatch(item!.excerpt,/场地|客户支持/);
});

test('非列表保留所指句和紧随的目标句，省去无关话题',()=>{
  const hit=sample('下午请领资料。订单服务当前版本 5.2。目标为下月降低 10% 成本。其他会议取消。');
  assert.equal(hit?.excerpt,'订单服务当前版本 5.2。目标为下月降低 10% 成本。');
  assert.equal(sample('无关说明。'),undefined);
});

test('敏感来源整条放弃，摘录不拼接掩码两端的词',()=>{
  for (const secret of ['密码: x','验\u200b证码: fake','Bearer demo','API_KEY = fake']) {
    assert.equal(sample('订单服务会议纪要\n'+secret),undefined);
  }
  assert.equal(sample('订单 https://example.test/confidential 服务'),undefined);
  const hit=sample('订单服务请联系 me@example.test 或 130-9999-8888。');
  assert.ok(hit);
  assert.doesNotMatch(hit.excerpt,/example|130|9999|8888/);
});

test('超长分项和超长句在命中处取证，裁剪可见且不会破坏字符',()=>{
  const single=sample('🍏'.repeat(160)+'订单服务已上线'+ '🍊'.repeat(190));
  assert.ok(single&&single.excerpt.length<=240&&single.excerpt.includes('订单服务已上线'));
  assert.ok(single.excerpt.startsWith('…')&&single.excerpt.endsWith('…'));
  assert.equal(Buffer.from(single.excerpt).toString(),single.excerpt);
  const item=sample('第一季度例会纪要：\n1、'+'介绍前情。'.repeat(80)+'订单服务进展顺利。目标是减少 20% 退单。'+'记录补充。'.repeat(65)+'\n2、仓储升级。');
  assert.ok(item&&item.excerpt.length<=240);
  assert.match(item.excerpt,/第一季度例会纪要.*….*订单服务进展顺利。目标是减少 20% 退单。.*…$/s);
  assert.doesNotMatch(item.excerpt,/仓储/);
});

test('仅标题命中时，保留其下首项和后续分句，不拼进第二项',()=>{
  const item=sample('本周订单服务评审会纪要如下：会议共识：1、身份切换先开试点。双轨运行至周末。遗留问题单独处理。2、市场活动延后。');
  assert.equal(item?.stage,'纪要共识');
  assert.match(item!.excerpt,/评审会纪要.*身份切换.*双轨运行至周末。遗留问题单独处理。/);
  assert.doesNotMatch(item!.excerpt,/市场活动/);
});

test('季度标题统领分号后的事项，后续上线表达属于计划',()=>{
  const second=sample('Q1:库存分拆;订单服务升级;质量验证。');
  assert.equal(second?.stage,'计划');
  assert.match(second!.excerpt,/Q1:.*订单服务升级/);
  assert.doesNotMatch(second!.excerpt,/库存|质量验证/);
  const third=sample('Q1:库存升级;Q2:仓库搬迁;订单服务升级。');
  assert.equal(third?.stage,'计划');
  assert.match(third!.excerpt,/Q2:.*订单服务/);
  assert.doesNotMatch(third!.excerpt,/Q1/);
  assert.equal(sample('后续会在订单服务中显示关联库存，很快就可以上线')?.stage,'计划');
});

test('省略号、日期和时区均不切断主题，英文句末可断句',()=>{
  const hit=sample('订单服务联调，请… 明天上午补充材料。其他需求。');
  assert.match(hit!.excerpt,/明天上午补充材料。$/);
  const invite=sample('会议时间 (GMT+08:00) 订单服务讨论会');
  assert.equal(invite?.stage,'排期');
  assert.match(invite!.excerpt,/GMT\+08:00\)/);
  assert.equal(sample('Atlas is ready. Other news here.','Atlas')?.excerpt,'Atlas is ready.');
  for(const title of ['订单服务 3.2 2027-01-22','20270122 订单服务 3.2']){
    assert.match(sample(title,'订单服务 3.2','meeting')!.excerpt,/订单服务 3\.2/);
  }
});

test('季度计划里提到会议不推断排期，决策表述不等于交付',()=>{
  assert.equal(sample('Q1: 2. 订单服务自动汇聚会议材料。')?.stage,'计划');
  assert.equal(sample('订单服务本周决定先对内部开放。')?.stage,'决策表述');
  assert.doesNotMatch(sample('订单服务周会取消。1、其他议题。')!.excerpt,/其他议题/);
});

test('相邻限制和后续说明可解释命中句，但不改写其状态',()=>{
  const before='已决定暂停维护电机';
  for (const gap of ['。','；','；\n','\n']) {
    const hit=sample(before+gap+'青松的电机在试车。电机是否符合要求？','青松');
    assert.match(hit!.excerpt,/暂停维护电机.*青松.*电机是否符合要求/s);
    assert.equal(hit?.stage,'讨论');
  }
  const scope=sample('温度升高时必须降低速度；速度恢复后，青松设备是否需要校准？','青松');
  assert.match(scope!.excerpt,/降低速度;速度恢复/);
  assert.equal(scope?.stage,'疑问');
  assert.match(sample('滤芯只在低压下生效。青松会继续提供滤芯。','青松')!.excerpt,/只在低压/);
  assert.match(sample('限已登记的车辆。此限制也适用于东门通道。','东门通道')!.excerpt,/限已登记/);
});

test('相邻语句不越过掩码、段落、不同列表项或无关的同类状态',()=>{
  for (const gap of ['。\n\n','。…','。 https://example.test/link 。','。\n2、']) {
    const hit=sample('电机已停产'+gap+'青松的电机已更新。','青松');
    assert.doesNotMatch(hit!.excerpt,/停产|example/);
    assert.equal(hit?.stage,'进展');
  }
  assert.equal(sample('物流会议已取消。订单服务已发布。')?.stage,'进展');
  assert.equal(sample('运输项目评审取消。青松项目正在评审。','青松')?.excerpt,'青松项目正在评审。');
  const label=sample('Q2:季节性工单。\n\n青松将检查电机。','青松');
  assert.doesNotMatch(label!.excerpt,/Q2/);
});

test('保留命中句优先于邻句，预算不会截掉目标或产生重复标题',()=>{
  const note='月度会议纪要：电机检查安排\n';
  const hit=sample(note+'轮船电机将由青松维护。','青松');
  assert.equal(hit?.excerpt.split('月度会议纪要').length,2);
  const large=sample('电机限速。'+'电机'.repeat(108)+'青松已更新。电机应安排复检。','青松');
  assert.ok(large && large.excerpt.length<=240);
  assert.match(large.excerpt,/青松已更新/);
});
