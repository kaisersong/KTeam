import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {OntologyHost} from '../src/ontology/host.js';
import {relationFile,RelationStore} from '../src/ontology/relation-store.js';
import {digest} from '../src/ontology/evidence.js';
import {entityKey} from '../src/ontology/mentions.js';
import {extractLinks} from '../src/ontology/relation-extract.js';
import {sourceRanking} from '../src/ontology/relation-rank.js';
import {backfillRanks} from '../src/ontology/relation-backfill.js';
import {sourceLoader} from '../src/ontology/relation-read.js';
import {groupScope,type Connectors} from '../src/ontology/relation-source.js';
import {questionContext} from '../src/ontology/answer-context.js';
import {buildTimeline,type TopicIndex} from '../src/ontology/timeline.js';
import {planQuestion,type QuestionCatalog} from '../src/ontology/question-plan.js';
import type {Observation,EvidenceTimeline} from '../src/ontology/types.js';

const term='极光观测驿站';
const date=(month:number,day=1)=>Date.UTC(2024,month-1,day,2);
const row=(text:string,month:number,day=1,kind:'message'|'meeting'='message'):Observation=>({
  text,kind,occurredAt:date(month,day),sourceId:digest([month,day,text,kind]),version:digest(text),scope:'local',
});

function session(rows:Observation[]){
  const data=new Map(rows.map(r=>[r.sourceId,r.text]));
  const catalog:QuestionCatalog={term,partial:false,edges:rows.map((r,i)=>{
    const source=r.kind==='meeting'?'meeting':'message';
    const rank=sourceRanking(r,new Map([[term,'mentions']]),r.version!)!;
    return {source,occurredAt:r.occurredAt,sourceId:r.sourceId,version:r.version!,strictVersion:true,
      ref:(source==='message'?'G':'H')+i,mask:rank.mask,strength:rank.matches.get(term)!};
  })};
  const index:TopicIndex=new Map([[entityKey(term),{term,edges:catalog.edges.slice(0,6),conflict:false}]]);
  const batches:string[][]=[];
  const ask=(query:string,signal=new AbortController().signal)=>buildTimeline(index,term,query,true,async edges=>{
    batches.push(edges.map(e=>e.sourceId));
    return new Map(edges.map(e=>[e.sourceId,data.get(e.sourceId)!]));
  },signal,catalog);
  return {ask,batches,data,catalog};
}
const repeats=Array.from({length:22},(_,i)=>row(term+'已收到值班表。',8,24-i));

test('预览仍然轻量，问答在主题全量中按子问题和日期找原文，含义明确时停止',async()=>{
  const feb=row(term+'维修窗口在周四。',2);
  const april=row(term+'建议安装遮光帘。',4);
  const aug=row(term+'维修窗口在周一。',8);
  const {ask,batches}=session([...repeats,aug,feb,april]);
  assert.equal((await ask('')).entries.length,6);
  batches.length=0;
  const q='2月维修窗口在哪天？4月群里提议安装什么？';
  const timeline=await ask(q);
  assert.ok(timeline.entries.some(e=>e.excerpt.includes('周四')));
  assert.ok(timeline.entries.some(e=>e.excerpt.includes('遮光帘')));
  assert.ok(timeline.omitted>0);
  assert.ok(batches.flat().length<10);
  assert.equal(new Set(batches.flat()).size,batches.flat().length);
  assert.deepEqual(await ask(q),timeline);
  const again=await ask('8月维修窗口是哪天？');
  assert.equal(again.entries.length,1);
  assert.match(again.entries[0]!.excerpt,/周一/);
  assert.doesNotMatch(JSON.stringify(again),/mask|sourceId|scope/);
});

test('分配月内日程与跨月发言的预算，保留同日会议，纪要提及不算同主题会议',async()=>{
  const series=Array.from({length:12},(_,i)=>row(term+'晚班交接',3,i+1,'meeting'));
  const extra=row(term+'早班交接',3,1,'meeting');
  const other=row('其他场站培训\n纪要提及'+term,3,20,'meeting');
  const answer=row(term+'提出增加备用电台。',1);
  const {ask}=session([...repeats,other,...series,extra,answer]);
  const q='3月有几场交接会议？1月群里提出增加什么？';
  const t=await ask(q);
  assert.ok(t.entries.some(e=>e.excerpt.includes('备用电台')));
  const visible=t.entries.filter(e=>e.source==='meeting'&&e.calendarOrigin!=='detail');
  assert.equal(visible.length,13);
  assert.match(questionContext(q,t).prompt,/13条，12天/);
  assert.equal(t.retrieval?.calendarVerified,true);
  assert.match(questionContext(q,t).prompt,/标题匹配的日程均已核验/);
  assert.doesNotMatch(questionContext(q,t).prompt,/日程记录共/);
});

test('同一关键词的多月变化按所问月份取证，密集的近况不应挤掉中间月份',async()=>{
  const series=[1,2,3,4,5,6].map(n=>row(term+'灯塔配色采用'+n+'号方案。',n));
  const {ask}=session([...repeats,...series.reverse()]);
  const result=await ask('2、3、4月的灯塔配色分别是什么？');
  assert.deepEqual(result.entries.map(e=>e.occurredAt),[2,3,4].map(n=>date(n)));
});

test('只有实际摘录才能填补缺口，索引碰撞会触发补读，简短事实不补充无关原文',async()=>{
  const rows=[row(term+'库房位置在北侧。',7),row(term+'库房位置在北侧。',6),...repeats];
  const {catalog}=session(rows);
  const q='库房位置在哪里？';
  const plan=planQuestion(catalog,q);
  assert.equal(plan.initial.length,1);
  assert.equal(plan.supplement([{ref:'G0',source:'message',occurredAt:date(7),stage:'讨论',excerpt:term+'请查收。'}])[0]?.ref,'G1');
  const sufficient=planQuestion(catalog,q);
  assert.equal(sufficient.supplement([{ref:'G0',source:'message',occurredAt:date(7),stage:'讨论',excerpt:rows[0]!.text}]).length,0);
});

test('大型时间序列保留不同月份的见证和群消息，证据字节、读取总量和中止守卫均有效',async()=>{
  const series=Array.from({length:200},(_,i)=>row(term+'夜间巡查'+i,8-Math.floor(i/25),i%25+1,'meeting'));
  const {ask,batches}=session([...series,row(term+'申请更换巡查头灯。',1)]);
  const t=await ask('历次巡查会议分别是什么日期？群里申请更换什么？');
  assert.ok(batches.flat().length<=64);
  assert.ok(Buffer.byteLength(JSON.stringify(t.entries))<=16000);
  assert.equal(new Set(t.entries.filter(e=>e.source==='meeting').map(e=>new Date(e.occurredAt).getUTCMonth())).size,8);
  assert.ok(t.entries.some(e=>e.excerpt.includes('头灯')));
  assert.equal(t.retrieval?.calendarVerified,false);
  await assert.rejects(ask('时间线',AbortSignal.abort()),{name:'AbortError'});
});

test('同一纪要的多个子问题按原文分段，遇到其他段落的标题停止，不把会议拆成多场',async()=>{
  const body=term+'纪要：\n1、门禁更换了读卡器。\n2、摄影培训延后。\n3、排水改用明沟。\n其他部门：\n4、安保采用双人轮班。';
  const {ask}=session([row(body,5),...repeats]);
  const t=await ask('5月纪要中门禁更换了什么？排水改用什么？安保怎么安排？');
  const windows=t.entries.filter(e=>e.excerpt.includes('纪要'));
  assert.equal(windows.length,1);
  assert.match(windows[0]!.excerpt,/门禁/);
  assert.match(windows[0]!.excerpt,/明沟/);
  assert.match(windows[0]!.excerpt,/…/);
  assert.doesNotMatch(windows[0]!.excerpt,/摄影|安保|双人/);
});

function database(t:TestContext){
  const root=privateTempDir(join(tmpdir(),'kt-question-'));
  const store=new RelationStore(root);
  const identity={orgId:'fiction',openId:'sample',name:'测试一'};
  const account=digest([identity.orgId,identity.openId]);
  const feed=store.add('yzj',account,date(1),date(9));
  const group={groupId:'sample-room',groupType:2,groupName:'测试房间'};
  const scope=groupScope(account,group.groupId);
  const input=(rows:Observation[])=>rows.map((r,i)=>({...r,scope,sourceId:digest([scope,'msg-'+i,null]),
    version:digest([r.text,r.occurredAt,undefined])}));
  const save=(records:Observation[],rank=true)=>{
    const items=extractLinks(records,new Map([[entityKey(term),term]]));
    if(!rank)for(const item of items)delete item.ranking;
    return store.apply(feed,[{scope,items,calendar:false,checked:date(9),from:date(1),through:date(9),marker:'',reconcile:true}]);
  };
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  return {root,store,feed,group,identity,input,save,scope};
}

test('旧索引按可见版本补齐并幂等，退群、过期、暂停和版本替换不可复用，磁盘无正文',t=>{
  const {root,store,feed,input,save,scope}=database(t);
  const rows=input([row(term+'北方堆场调运了四台设备。',4)]);
  save(rows,false);
  assert.equal(store.indexExisting(feed,[{...rows[0]!,version:'stale'}]),0);
  assert.equal(store.indexExisting(feed,rows),1);
  assert.equal(store.indexExisting(feed,rows),0);
  const ranks=()=>store.db.prepare('SELECT version FROM source_rank').all().map(x=>x.version);
  assert.deepEqual(ranks(),[rows[0]!.version]);
  const edited=input([row(term+'交接记录为准。',4)]);
  save(edited);
  assert.deepEqual(ranks(),[edited[0]!.version]);
  assert.equal(store.indexExisting(feed,rows),0);
  assert.ok(!readFileSync(join(root,relationFile)).includes('北方堆场'));
  save([]);
  assert.deepEqual(ranks(),[]);
  save(rows,false);
  store.hide(feed,[scope],date(9));
  assert.equal(store.indexExisting(feed,rows),0);
  store.control(feed.id,feed.revision,'pause',date(9));
  assert.throws(()=>store.indexExisting(feed,rows),/revision_conflict/);
});

test('单复数未被当成同一专名，精确命中和普通复数发现能力仍保留',t=>{
  const {store,feed,save,input}=database(t);
  const rows=input([row('Lanterns',3,1,'meeting'),row('这次 lantern 工具的培训延期。',4),row('Lanterns 培训明天开始。',4,2)]);
  save(rows);
  const matches=store.db.prepare("SELECT strength FROM link_match WHERE label='Lanterns' ORDER BY seq").all();
  assert.deepEqual(matches.map(m=>m.strength),[2,0,1]);
  const graph=store.snapshot([feed]);
  assert.equal(graph.links.filter(l=>graph.topics[l[0]]==='Lanterns').length,2);
});

test('增量同步为旧库补齐排序信息，权限变化不落库，再次核验后恢复，不重复读取',async t=>{
  const {store,group,feed,scope,input,save}=database(t);
  const records=input([row(term+'巡查注意事项。',4)]);
  save(records,false);
  let calls=0,revoked=true;
  const connector:Connectors={async dailyYzj(args){
    calls++;
    assert.equal(args[args.indexOf('--group-id')+1],group.groupId);
    return {...group,more:false,list:[{msgId:'msg-0',content:records[0]!.text,sendTime:date(4)}]};
  }};
  const run=(visible=true)=>backfillRanks(store,feed,connector,
    visible?[{id:group.groupId,scope,marker:'',last:date(4)}]:[],new AbortController().signal,()=>false,
    async()=>{if(revoked&&calls)throw new Error('account_changed');},date(9));
  await run(false);
  assert.equal(calls,0);
  const version=store.byId(feed.id).generation;
  await assert.rejects(run(),/account_changed/);
  assert.equal(store.byId(feed.id).generation,version);
  revoked=false;
  await run();
  assert.equal(store.byId(feed.id).generation,version+1);
  await run();
  assert.equal(calls,2);
});

test('实际主题入口只允许主机选源，答后仍核验例外证据，撤回后拒绝展示',async t=>{
  const {root,group,store,identity,feed,input,save}=database(t);
  const rows=input([...repeats.slice(0,11),row(term+'屋顶防水材料采用卷材。',2)]);
  save(rows);
  const state={withdraw:false,calls:0,missing:false};
  const connector:Connectors={async dailyYzj(args){
    if(args[0]==='whoami')return identity;
    if(args[1]==='group')return {list:[group],more:false};
    assert.equal(args[args.indexOf('--group-id')+1],group.groupId);
    return {...group,more:false,list:rows.map((r,i)=>({msgId:'msg-'+i,sendTime:r.occurredAt,
      content:i===rows.length-1&&state.missing?'已撤回':r.text}))};
  }};
  const host=new OntologyHost(root,connector,{list:async()=>({ok:true,items:[],incomplete:false})},
    async(timeline:EvidenceTimeline)=>{
      state.calls++;
      assert.ok(timeline.entries.some(e=>e.excerpt.includes('卷材')));
      if(state.withdraw)state.missing=true;
      return '使用卷材';
    });
  try{
    const admin=(v:unknown)=>host.admin(v) as Promise<any>;
    const {domain}=await admin({action:'home'});
    const {version:since}=await admin({action:'relations',operation:'status'});
    const {previewId}=await admin({action:'review-topic',domain,term,since});
    const request={action:'ask',domain,term,previewId,question:'2月屋顶防水材料是什么？'};
    const preview=await admin({...{domain,term,previewId},action:'timeline'});
    assert.equal(preview.entries.length,6);
    assert.doesNotMatch(JSON.stringify(preview),/卷材/);
    await assert.rejects(admin({...request,refs:['G8']}),/unknown_field/);
    await assert.rejects(admin({...request,term:'其他站点'}),/topic_missing/);
    assert.equal(state.calls,0);
    assert.equal((await admin(request)).answer,'使用卷材');
    state.withdraw=true;
    await assert.rejects(admin(request),/source_changed/);
    state.missing=false;
    state.withdraw=false;
    store.control(feed.id,feed.revision,'pause',date(9));
    await assert.rejects(admin(request),/revision_conflict/);
    assert.equal(state.calls,2);
  }finally{host.close();}
});

test('同一次核对只保留目录位置，页码漂移后重新定位，已退群时即使历史可用也拒绝',async t=>{
  const {group,feed,store,identity,scope,input,save}=database(t);
  const records=input([row(term+'值班登记。',6)]);
  save(records);
  const hit=records[0]!;
  let page=3,history=0;
  const seen:number[]=[];
  const read=sourceLoader(store,[{feed:store.byId(feed.id),kind:'message',source:hit.sourceId,version:hit.version!,
    label:term,role:'mentions',scope,occurred:hit.occurredAt}],{async dailyYzj(args){
    if(args[0]==='whoami')return identity;
    if(args[1]==='group'){
      const n=Number(args[args.indexOf('--page')+1]);
      seen.push(n);
      return {more:n<3,list:[n===page?group:{groupId:'other-'+n,groupType:2}]};
    }
    history++;
    return {...group,more:false,list:[{msgId:'msg-0',sendTime:hit.occurredAt,content:hit.text}]};
  }},()=>false);
  const load=()=>read([{sourceId:hit.sourceId,version:hit.version!}],new AbortController().signal);
  await load();
  assert.deepEqual(seen.splice(0),[1,2,3]);
  await load();
  assert.deepEqual(seen.splice(0),[3]);
  page=1;
  await load();
  assert.deepEqual(seen.splice(0),[3,1,2,3]);
  page=-1;
  await assert.rejects(load(),/source_changed/);
  assert.equal(history,3);
});

test('补读其他群时复用上次遍历的页码，仍回查该页且不使用被撤回的消息',async t=>{
  const {group,feed,store,identity,scope}=database(t);
  const other={...group,groupId:'extra-room'};
  const rooms=[group,other];
  const proof=rooms.map(({groupId},i)=>{
    const s=groupScope(feed.account,groupId),at=date(4,i+1);
    return {feed,scope:s,kind:'message' as const,source:digest([s,'entry',null]),version:digest([term,at,undefined]),
      occurred:at,role:'mentions' as const,label:term};
  });
  assert.equal(proof[0]!.scope,scope);
  const pages:number[]=[];
  let withdrawn=false;
  const read=sourceLoader(store,proof,{async dailyYzj(args){
    if(args[0]==='whoami')return identity;
    if(args[1]==='group'){
      const n=Number(args[args.indexOf('--page')+1]);
      pages.push(n);
      return {more:n<2,list:[rooms[n-1]]};
    }
    const i=rooms.findIndex(g=>g.groupId===args[args.indexOf('--group-id')+1]);
    return {...rooms[i],more:false,list:withdrawn?[]:[{msgId:'entry',sendTime:proof[i]!.occurred,content:term}]};
  }},()=>false);
  const load=(i:number)=>read([{sourceId:proof[i]!.source,version:proof[i]!.version}],new AbortController().signal);
  await load(0);
  assert.deepEqual(pages.splice(0),[1,2]);
  await load(1);
  assert.deepEqual(pages.splice(0),[2]);
  withdrawn=true;
  await assert.rejects(load(1),/source_changed/);
  assert.deepEqual(pages,[2]);
});

test('同步页码仅用于有关系的可见群，重新核对同名群身份，隐藏及暂停立即清除页码',async t=>{
  const {group,feed,store,identity,scope,input,save}=database(t);
  const [hit]=input([row(term+'值班登记。',6)]);
  save([hit!]);
  const directory={scope,id:group.groupId,name:group.groupName,last:0,marker:'',page:7};
  const update=()=>store.nameGroups(feed,[directory,{...directory,id:'not-linked',scope:'other'}],date(9));
  update();
  assert.equal(store.groupPage(feed,scope),7);
  assert.equal(store.groupPage(feed,'other'),undefined);
  const pages:number[]=[];
  const read=sourceLoader(store,[{feed:store.byId(feed.id),kind:'message',source:hit!.sourceId,version:hit!.version!,
    label:term,role:'mentions',scope,occurred:hit!.occurredAt}],{async dailyYzj(args){
    if(args[0]==='whoami')return identity;
    if(args[1]==='group'){
      const n=Number(args[args.indexOf('--page')+1]);
      pages.push(n);
      return {more:false,list:[{...group,groupId:'same-name'}]};
    }
    assert.fail('不得读取同名群的历史记录');
  }},()=>false);
  await assert.rejects(read([{sourceId:hit!.sourceId,version:hit!.version!}],new AbortController().signal),/source_changed/);
  assert.deepEqual(pages,[7,1]);
  store.hide(feed,[scope],date(9));
  assert.equal(store.groupPage(feed,scope),undefined);
  save([hit!]);
  update();
  assert.equal(store.groupPage(feed,scope),7);
  store.control(feed.id,feed.revision,'pause',date(9));
  assert.equal(store.groupPage(feed,scope),undefined);
});
