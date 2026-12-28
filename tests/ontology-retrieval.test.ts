import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {candidates,evidenceSchema,ingest,observations} from '../src/ontology/evidence.js';
import {episode} from '../src/ontology/episode.js';
import {buildTimeline,indexTopics} from '../src/ontology/timeline.js';
import {hasRequestedDates,requestedDates,unresolvedDates} from '../src/ontology/retrieval.js';
import type {Observation} from '../src/ontology/types.js';

const day=(date:string)=>Date.parse(date+'T00:00:00+08:00');
function row(id:string,text:string,at=day('2026-04-01'),kind:Observation['kind']='message'):Observation {
  return {sourceId:id,kind,scope:'garden',occurredAt:at,text,version:'v-'+id};
}
function scan(records:Observation[]) {
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON;'+evidenceSchema);
    const {snippets}=ingest(db,'garden',observations(records,'owner'),1);
    assert.equal(db.prepare('SELECT count(*) n FROM snippets WHERE content IS NOT NULL').get()?.n,0);
    const index=indexTopics(records,snippets,candidates(snippets).slice(0,500));
    const fresh=new Map(records.map(r=>[r.sourceId,r.text]));
    const batches:string[][]=[];
    const ask=(q:string,signal=new AbortController().signal)=>buildTimeline(index,undefined,q,false,async chosen=>{
      assert.ok(chosen.length<=64);
      const ids=chosen.map(e=>e.sourceId);
      assert.equal(new Set(ids).size,ids.length);
      batches.push(ids);
      return new Map(ids.filter(id=>fresh.has(id)).map(id=>[id,fresh.get(id)!]));
    },signal);
    return {ask,index,fresh,batches};
  } finally { db.close(); }
}

test('预览之外的主题仍可检索，普通介词、时间和问句用语不抢占主语，多主语仍需澄清',async()=>{
  const rows=Array.from({length:560},(_,i)=>row('x'+i,'《树种编号'+i+'》',day('2026-04-15')));
  rows.push(...['From','IN','进展','统计','How','银杏苗圃','兰溪花圃'].map(name=>row(name,'《'+name+'》')));
  const {ask,index,batches}=scan(rows);
  assert.ok(index.size>500);
  assert.equal((await ask('From 兰溪花圃 in 4月，有何进展？')).term,'兰溪花圃');
  assert.deepEqual(batches,[['兰溪花圃']]);
  assert.equal((await ask('关于「IN」的进展')).term,'IN');
  await assert.rejects(ask('兰溪花圃和银杏苗圃的进展？'),/topic_missing/);
  await assert.rejects(ask('How many in 4月？'),/topic_missing/);
  assert.equal(batches.length,2);
});

test('同名修饰语须有共同证据，不能借修饰语引入其他主题的独立记录',async()=>{
  const records=[row('head','《兰溪花圃》'),row('other','《喷灌改造》'),row('m','兰溪花圃',1,'meeting'),
    row('n','喷灌改造',1,'meeting')];
  const q='兰溪花圃的喷灌改造有何进展？';
  await assert.rejects(scan(records).ask(q),/topic_missing/);
  const {ask,batches}=scan([...records,row('both','兰溪花圃的喷灌改造暂缓。')]);
  assert.equal((await ask(q)).term,'兰溪花圃');
  assert.deepEqual(batches[0]?.sort(),['both','head','m']);
  await assert.rejects(ask('兰溪花圃和喷灌改造有何进展？'),/topic_missing/);
  assert.equal(batches.length,1);
});

test('按同次扫描的全文补全确切提及，拒绝重号、跨词、敏感来源和过期读取，恢复后再核验',async()=>{
  const seed=row('seed','《兰溪花圃》');
  const extra=row('extra','兰溪花圃通风管的维护窗口在周末。');
  const {ask,fresh,batches}=scan([seed,extra,extra,row('redacted','兰溪花圃 口令: secret'),
    row('masked','兰溪 https://example.test 花圃'),row('bad','兰溪花圃甲'),row('bad','兰溪花圃乙'),
    row('version','兰溪花圃 v2.1'),row('private','兰溪花圃',1,'document')]);
  fresh.delete('extra');
  await assert.rejects(ask('兰溪花圃的通风管何时维护？'),/source_changed/);
  fresh.set('extra',extra.text);
  const t=await ask('兰溪花圃的通风管何时维护？');
  assert.deepEqual(t.entries.map(e=>e.ref),['G0','G1']);
  assert.deepEqual(batches[0],batches[1]);
  assert.equal(t.omitted,0);
  await assert.rejects(ask('兰溪花圃',AbortSignal.abort()),{name:'AbortError'});
  await assert.rejects(scan([extra]).ask('兰溪花圃'),/topic_missing/);
  assert.equal(batches.length,2);
});

test('繁忙群聊里优先复核目标日期的日程和同日问题证据，单日多次保留独立编号',async()=>{
  const records=[row('title','《兰溪花圃》')];
  for (let i=0;i<180;i++) records.push(row('n'+i,'兰溪花圃日常管理,'+'查看今日通知,'.repeat(36),
    day(i<80?'2026-04-06':'2026-05-06')+i));
  records.push(row('older','兰溪花圃通风管将在月底修补。',day('2026-04-06')+2));
  for (const [i,d] of ['04-02','04-05','04-06','04-06','04-08','05-06'].entries())
    records.push(row('h'+i,'兰溪花圃 '+(i%2?'复盘会':'周会'),day('2026-'+d)+i,'meeting'));
  const {ask,batches}=scan(records);
  const q='兰溪花圃4月5日至6日有几次日程？通风管如何修补？';
  const t=await ask(q);
  assert.ok(batches[0]!.every(id=>!['h0','h4','h5'].includes(id)));
  assert.ok(t.entries.some(e=>e.excerpt.includes('月底修补')));
  assert.deepEqual(t.entries.filter(e=>e.source==='meeting').map(e=>e.ref),['H183','H184','H185']);
  assert.ok(Buffer.byteLength(JSON.stringify(t.entries))<=16000);
  assert.equal(t.entries.length+t.omitted,records.length);
  assert.deepEqual(t.trimmed?.map(z=>z.reason),['source_limit','context_budget']);
  assert.match(t.warnings.join(''),/不完整/);
  assert.deepEqual(await ask(q),t);
  const monthly=await ask('4月和5月，兰溪花圃分别有几次日程？');
  assert.equal(monthly.entries.filter(e=>e.source==='meeting').length,6);
});

test('日程刚好占满复核上限时仍保留所有命中项，额外消息不能推导总量',async()=>{
  const records=Array.from({length:64},(_,i)=>row('h'+i,'兰溪花圃 周会',day('2026-04-08')+i,'meeting'));
  const {ask,batches}=scan([...records,row('m','《兰溪花圃》的周会有通知。')]);
  const t=await ask('兰溪花圃 4 月有几次周会？');
  assert.equal(t.entries.length,64);
  assert.equal(t.omitted,1);
  assert.ok(t.entries.every(e=>e.source==='meeting'));
  assert.ok(!batches[0]?.includes('m'));
  assert.match(t.warnings.join(''),/不能据此统计总数/);
});

test('无消息时可在不同日程标题中定位同一重复主题',async()=>{
  const records=['周会','设备维护研讨会','复盘会'].map((title,i)=>row('h'+i,'兰溪花圃 '+title,day('2026-04-16')+i,'meeting'));
  const {ask}=scan([...records,row('x','银杏苗圃 周会',day('2026-04-15'),'meeting')]);
  assert.deepEqual((await ask('兰溪花圃 4 月共有几次日程？')).entries.map(e=>e.ref),['H0','H1','H2']);
});

test('标题内按提问定位编号项，保留限定语，不跨越其他标题、段落或掩码',()=>{
  const body='兰溪花圃月会纪要：\n1、常规管理。\n2、喷灌安排待确认。\n3、通风管的修补延续到月底。仅限白天。\n4、除草取消。';
  const focus=(q:string,text=body)=>episode(row('note',text),'兰溪花圃',q);
  const hit=focus('兰溪花圃的通风管如何修补？')!;
  assert.match(hit.excerpt,/兰溪花圃月会纪要.*通风管.*仅限白天/s);
  assert.doesNotMatch(hit.excerpt,/常规|喷灌|除草/);
  assert.equal(hit.stage,'会议纪要');
  const long='兰溪花圃月会纪要：\n1、常规管理。\n2、兰溪花圃'+ '保持日常巡检。'.repeat(50)+'通风管移交木工。';
  const detail=focus('兰溪花圃的通风管移交给谁？',long)!;
  assert.ok(detail.excerpt.length<=240);
  assert.match(detail.excerpt,/兰溪花圃.*….*通风管移交木工/s);
  for (const q of ['兰溪花圃的第二项','兰溪花圃的第2项']) assert.equal(focus(q)?.stage,'待确认');
  for (const gap of ['\n《银杏苗圃》\n','\n银杏管理团队\n','\n【银杏苗圃】\n','\n\n','\nhttps://example.test\n']) {
    const other=body+gap+'1、化肥费用已确定。';
    assert.doesNotMatch(focus('兰溪花圃的化肥费用？',other)!.excerpt,/化肥|银杏/);
  }
});

test('北京时间自然月、闭区间和跨年边界不取决于当前系统日期',()=>{
  assert.equal(hasRequestedDates('维护记录和版本 3.2'),false);
  for (const q of ['2026年4月5日至6日','4月5-6号','2026-04-05 到 2026-04-06','4/5~4/6']) {
    const within=requestedDates(q);
    assert.equal(within(day('2026-04-05')-1),false,q);
    assert.equal(within(day('2026-04-05')),true,q);
    assert.equal(within(day('2026-04-07')-1),true,q);
    assert.equal(within(day('2026-04-07')),false,q);
  }
  for (const q of ['2026年4-6月','2026年4月至6月','2026年第二季度','2026年四月至六月']) {
    assert.equal(requestedDates(q)(day('2026-05-02')),true,q);
    assert.equal(requestedDates(q)(day('2025-05-02')),false,q);
    assert.equal(requestedDates(q)(day('2026-07-01')),false,q);
  }
  const months=requestedDates('2026年1、3、5月');
  assert.ok(months(day('2026-01-05')) && months(day('2026-03-05')) && !months(day('2026-02-05')));
  const listed=requestedDates('2026年1月3、5、8日和2月');
  for (const d of ['01-03','01-05','01-08','02-23']) {
    assert.ok(listed(day('2026-'+d)));
    assert.ok(!listed(day('2025-'+d)));
  }
  assert.ok(!listed(day('2026-01-04')));
  const winter=requestedDates('2026年12月31日到1月2日');
  assert.equal(winter(day('2027-01-01')),true);
  assert.equal(winter(day('2026-01-01')),false);
  assert.equal(winter(day('2027-01-03')),false);
});

test('第二个主题仅有日程时仍须澄清并列或无共同记录的所属关系',async()=>{
  const {ask,batches}=scan([row('m','《兰溪花圃》'),row('h','兰溪花圃',1,'meeting'),
    row('o','银杏苗圃',1,'meeting'),row('c','复盘会',1,'meeting')]);
  for (const q of ['兰溪花圃进展和银杏苗圃进展如何？','兰溪花圃有几次会议？再说说银杏苗圃的会议。',
      '兰溪花圃的银杏苗圃有多少会议？','兰溪花圃最近的变化，以及银杏苗圃的工作情况？'])
    await assert.rejects(ask(q),/topic_missing/,q);
  assert.equal(batches.length,0);
  assert.equal((await ask('兰溪花圃复盘会有何进展？')).term,'兰溪花圃');
});

test('版本和词界约束须同时满足，重新读取也须取正确的那个词',async()=>{
  const {ask,batches}=scan([row('a','《Orchard》'),row('b','Orchard v2上线。SuperOrchard已排期。'),
    row('c','Orchard v2上线。Orchard暂缓。')]);
  const t=await ask('Orchard 的最新消息？');
  assert.deepEqual(batches[0]?.sort(),['a','c']);
  assert.equal(t.entries.find(e=>e.ref==='G2')?.excerpt,'Orchard暂缓。');
});

test('混合问题保留相关聊天记录，日程独占预算时不能声称已核验所有记录',async()=>{
  const base=day('2026-04-05');
  const records=Array.from({length:75},(_,i)=>row('h'+i,'兰溪花圃 周会',base+i,'meeting'));
  const {ask}=scan([...records,row('m','《兰溪花圃》喷灌试验尚未完成。',base),row('n','兰溪花圃安排值班。',base+40)]);
  for (const followup of ['群里怎么说喷灌试验？','喷灌试验结果如何？']) {
    const t=await ask('兰溪花圃有几次周会？'+followup);
    assert.equal(t.entries.filter(e=>e.source==='message').length,1);
    assert.ok(t.entries.some(e=>e.excerpt.includes('试验尚未完成')));
    assert.ok(t.omitted>0);
  }
});

test('整年按北京时间截取，未能可靠解析的日期不适合自动汇总',()=>{
  const q='2026年有几次日程？';
  assert.equal(unresolvedDates(q),false);
  assert.equal(hasRequestedDates(q),true);
  for (const d of ['2026-01-01','2026-12-31']) assert.ok(requestedDates(q)(day(d)));
  for (const d of ['2025-12-31','2027-01-01']) assert.ok(!requestedDates(q)(day(d)));
  for (const label of ['近7天','上周','2月一日到三日','1月上旬','3日到8日','今年2月','12月32日','2月30日','2025年2月29日'])
    assert.ok(unresolvedDates(label+'有几次日程？'),label);
  for (const label of ['2024年2月29日','2026年2月至3月','2025年到2026年','4月3日至5日','2026年1、3、5月'])
    assert.ok(!unresolvedDates(label+'有几次日程？'),label);
});

test('大量群聊词出现在日程正文也不升级为并列主语，长问句仍只取原主题',async()=>{
  const words=['现场记录','观测条件','浮标间距','颜色调整','费用变动','日常巡查','设备状态','维修周期','验收标准',
    ...Array.from({length:2048},(_,i)=>'观察样本'+i+'号')];
  const records=words.map((word,i)=>row('g'+i,'《'+word+'》'));
  for (let i=0;i<words.length;i+=40)
    records.push(row('h'+i,'档案归类'+i+'号\n'+words.slice(i,i+40).join('、'),i+1,'meeting'));
  records.push(row('a','《晨露Lab》'),row('b','晨露 Lab',2,'meeting'),row('c','晨露Lab正在校准浮标间距。'),
    row('short1','《颜色》'),row('short2','颜色',3,'meeting'));
  const {ask,batches,index}=scan(records);
  assert.ok(index.size>2000);
  for (const name of words.slice(0,9)) {
    const edges=index.get(name)!.edges;
    assert.ok(edges.some(e=>e.source==='meeting'));
    assert.ok(edges.every(e=>e.source==='message'||e.strictVersion));
  }
  for (const q of [
    '请结合现场记录和观测条件，梳理晨露 Lab 的浮标间距和颜色调整。费用变动、日常巡查分别有什么结论？',
    '晨露Lab的设备状态还是维修周期有变化？群里关于验收标准和现场记录分别怎么说？',
    '晨露ＬＡＢ在4月的观测条件有哪些？哪些涉及浮标间距、颜色调整，哪些只是日常巡查？',
    '结合现场记录，晨露Lab在4月有哪些变化？对“浮标间距”和“验收标准”是如何描述的？它的维修周期呢？',
    '晨露Lab，设备状态和颜色有何变化？这次的浮标间距呢？',
  ]) {
    const t=await ask(q);
    assert.equal(t.term,'晨露 Lab');
    assert.deepEqual(batches.at(-1)?.sort(),['a','b','c']);
  }
  await assert.rejects(ask('晨露Lab和现场记录分别如何？'),/topic_missing/);
  await assert.rejects(ask('晨露Lab对比日常巡查'),/topic_missing/);
  assert.equal(batches.length,5);
});

test('全量规范名与预览中的别名指向同一组来源，保留预览冲突标识',async()=>{
  const rows=[row('m','《晨露 Lab》'),row('h','晨露Lab',1,'meeting')];
  const db=new DatabaseSync(':memory:');
  try {
    db.exec(evidenceSchema);
    const {snippets}=ingest(db,'garden',observations(rows,'owner'),1);
    const preview=candidates(snippets).map(c=>({...c,term:'晨露 Ｌａｂ',conflict:true}));
    const index=indexTopics(rows,snippets,preview);
    assert.equal(index.size,1);
    for (const term of ['晨露Lab','晨露 Ｌａｂ','晨露 lab',undefined]) {
      const t=await buildTimeline(index,term,'晨露lab情况如何？',false,
        async()=>new Map(rows.map(r=>[r.sourceId,r.text])),new AbortController().signal);
      assert.ok(t.conflict);
      assert.equal(t.term,preview[0]!.term);
      assert.deepEqual(t.entries.map(e=>e.ref),['H1','G0']);
    }
  } finally {db.close();}
});

test('主题与描述词局部交叠时不借用描述词的记录，独立重提仍检查并列',async()=>{
  const {ask,batches}=scan([
    row('g','《温室育苗》'),row('h','温室育苗',1,'meeting'),row('x','《育苗基地》'),
  ]);
  assert.equal((await ask('温室育苗基地的进展如何？')).term,'温室育苗');
  assert.deepEqual(batches[0]?.sort(),['g','h']);
  await assert.rejects(ask('温室育苗基地对比育苗基地如何？'),/topic_missing/);
});

test('无独立会议名时，唯一同时出现于群聊与会议标题的术语可消歧，纪要正文不算标题',async()=>{
  const records=[row('g','《育种周期》'),row('x','《巡查资料》')];
  const question='按巡查资料看，育种周期有何变化？';
  const scanWith=(title:string)=>scan([...records,row('h',title,1,'meeting')]);
  const {ask,batches}=scanWith('春季育种周期研讨');
  assert.equal((await ask(question)).term,'育种周期');
  assert.deepEqual(batches[0]?.sort(),['g','h']);
  await assert.rejects(ask('巡查资料与育种周期分别说了什么？'),/topic_missing/);
  await assert.rejects(scanWith('温室周会\n育种周期有变').ask(question),/topic_missing/);
  await assert.rejects(scanWith('巡查资料和育种周期研讨').ask(question),/topic_missing/);
});

test('附有说明的日程只返回完整标题时，分类仍然只使用已核验的标题',async()=>{
  const records=[row('g','《物流场站》'),row('h','物流场站巡检\n备注：加固站台护栏。',1,'meeting'),
    row('n','后勤例会\n物流场站巡检预计下月开始。',2,'meeting')];
  const {ask}=scan(records);
  const answer=await ask('物流场站有几次巡检会议？');
  const title=answer.entries.find(e=>e.ref==='H1')!;
  assert.equal(title.excerpt,'物流场站巡检');
  assert.equal(title.calendarOrigin,undefined);
  assert.equal(answer.entries.find(e=>e.ref==='H2')?.calendarOrigin,'detail');
});
