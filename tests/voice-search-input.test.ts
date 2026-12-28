import assert from 'node:assert/strict';
import {test} from 'node:test';
import {searchForRecipient} from '../desktop/voice-recipient-search.js';

const results={key:'panel:bound',displayOnly:true as const,items:['同事','外部好友'].map((group,i)=>
 ({group,box:{x:0.2,y:0.3+i/10,w:0.3,h:0.05}}))};
type Row={box?:{w:number;h:number};panelScope?:string;state?:string;key?:string;focused?:boolean;panel?:boolean;panelEmptyKey?:string;snapshot?:string;results?:typeof results};
const empty={state:'empty',focused:false};
const focused={...empty,focused:true};
const panel={...focused,panel:true,key:'new-field'};
const matched={...panel,state:'matched',results};
function attempt(rows:Row[],opts:{choice?:{key:string;number:number};preview?:boolean;fail?:string;
 lookup?:Parameters<typeof searchForRecipient>[0]['lookup']}={}){
 let reads=0;
 const events:string[]=[];
 const log=(stage:string,token:string)=>{
  events.push(stage+':'+token);
  if(stage===opts.fail)throw Error('assist_effect_unknown');
 };
 const run=searchForRecipient({
  signal:new AbortController().signal,preview:opts.preview??true,choice:opts.choice,lookup:opts.lookup,
  async read(dispatch,allowPanel){
   const row=rows[Math.min(reads++,rows.length-1)]!;
   if(row.panel)assert.ok(allowPanel);
   return {key:'source',state:'empty',snapshot:String(reads),token:(dispatch?'fresh-':'old-')+reads,...row};
  },
  async focus(token){log('focus',token);},async enter(token){log('enter',token);},
  searchVerified(){events.push('verified');},
  async choose(){assert.fail('静态姓名不是可点击行');},
  async receipt(){return assert.fail('没有点击不得申请会话回执');}
 });
 return {run,events,reads:()=>reads};
}

test('会话查找的空框核验仅用于首轮比较，聚焦和输入必须重新读取不同快照',async()=>{
 const lookup={...empty,key:'source',snapshot:'lookup'};
 const first=attempt([empty,panel,panel,matched],{lookup});
 assert.equal((await first.run as {status:string}).status,'choose');
 assert.equal(first.reads(),5);
 assert.deepEqual(first.events,['focus:fresh-1','verified','enter:fresh-3','verified']);
 const resumed=attempt([focused,matched],{lookup:{...lookup,focused:true}});
 assert.equal((await resumed.run as {status:string}).status,'choose');
 assert.equal(resumed.reads(),3);
 assert.deepEqual(resumed.events,['enter:fresh-1','verified']);
 for(const row of [focused,{...empty,snapshot:'lookup'},{...empty,key:'other'}]){
  const check=attempt([row],{lookup});
  await assert.rejects(check.run,/assist_changed/);
  assert.deepEqual(check.events,[]);
 }
 const occupied=attempt([{...empty,state:'occupied'}],{lookup});
 assert.equal(await occupied.run,'searchOccupied');
 assert.deepEqual(occupied.events,[]);
 const repeated=attempt([empty,{...panel,snapshot:'lookup'}],{lookup});
 await assert.rejects(repeated.run,/assist_changed/);
 assert.deepEqual(repeated.events,['focus:fresh-1']);
 const choice=attempt([],{lookup,choice:{number:1,key:'search:previous'}});
 await assert.rejects(choice.run,/assist_changed/);
 assert.equal(choice.reads(),0);
});

test('查询聚焦后或输入后可单向进入独立面板，结果仅作消歧且不能取得写入权限',async()=>{
 for(const mode of ['focus','enter','focused']){
  const rows=mode==='focus'?[empty,empty,panel,panel,panel,matched]:
   mode==='enter'?[empty,empty,focused,focused,matched]:[focused,focused,matched];
  const {run,events}=attempt(rows,{preview:mode!=='enter'});
  const answer=await run;
  assert.deepEqual(answer,{status:'choose',key:results.key,options:results.items.map((item,i)=>({...item,number:i+1}))});
  assert.deepEqual(events,mode==='focused'?['enter:fresh-2','verified']:['focus:fresh-2','verified','enter:fresh-4','verified']);
 }
 const next=attempt([],{choice:{key:results.key,number:1}});
 assert.equal(await next.run,'searchUnverified');
 assert.equal(next.reads(),0);
});

test('未独立核空的占位、旧查询、聚焦漂移和面板替换均不能触发输入',async()=>{
 for(const state of ['placeholder','occupied','matched']){
  const {run,events}=attempt([empty,{...empty,state}]);
  assert.equal(await run,'searchOccupied');
  assert.deepEqual(events,[]);
 }
 for(const rows of [[empty,focused],[empty,empty,{...panel,state:'occupied'}],[empty,empty,focused,panel],
  [empty,empty,panel,focused],[empty,empty,panel,{...panel,key:'changed'}],
  [empty,empty,panel,{...panel,snapshot:'3'}],[empty,empty,focused,empty]]){
  const {run,events}=attempt(rows);
  await assert.rejects(run,/assist_changed|assist_effect_unknown/);
  assert.ok(!events.some(e=>e.startsWith('enter:')));
 }
});

test('聚焦或查询派发后读回异常不重试，不从独立面板退回到原会话继续输入',async()=>{
 for(const fail of ['focus','enter','repeat','revert','other','occupied']){
  const last=fail==='repeat'?{...matched,snapshot:'5'}:fail==='revert'?focused:
   fail==='other'?{...matched,key:'other'}:{...matched,state:'occupied'};
  const {run,events}=attempt([empty,empty,panel,panel,matched,last],{fail});
  await assert.rejects(run,/assist_changed|assist_effect_unknown/);
  assert.deepEqual(events,fail==='focus'?['focus:fresh-2']:fail==='enter'?
   ['focus:fresh-2','verified','enter:fresh-4']:['focus:fresh-2','verified','enter:fresh-4','verified']);
 }
});

test('清空图标占位只允许首次精确读回时缩短同一个已聚焦搜索框',async()=>{
 const shorter={...matched,key:'shorter',panelEmptyKey:panel.key};
 const run=(...tail:Row[])=>attempt([empty,empty,panel,panel,...tail]).run;
 assert.equal((await run(shorter) as {status:string}).status,'choose');
 for(const tail of [[{...shorter,panelEmptyKey:'foreign'}],[{...shorter,state:'empty'}],[matched,shorter],
  [shorter,{...shorter,key:'smaller',panelEmptyKey:shorter.key}]])await assert.rejects(run(...tail),/assist_changed/);
});

test('查询后搜索框正在收窄时只补读，必须看到完整清空图标和精确的旧框证明',async()=>{
 const ready={...panel,panelScope:'bound',box:{w:420,h:32}};
 const moving={...matched,panelScope:'bound',box:{w:409,h:32},key:'middle'};
 const settled={...moving,box:{w:398,h:32},panelEmptyKey:ready.key,key:'final'};
 const run=(...rows:Row[])=>attempt([empty,empty,ready,ready,...rows]);
 const first=run(moving,settled);
 assert.equal((await first.run as {status:string}).status,'choose');
 assert.deepEqual(first.events,['focus:fresh-2','verified','enter:fresh-4','verified']);
 for(const tail of [[moving],[moving,ready],[moving,{...settled,focused:false}],
  [moving,{...settled,panelScope:'replaced'}],[moving,{...settled,panelEmptyKey:'other'}],
  [moving,{...settled,snapshot:'5'}],[{...moving,box:{w:380,h:32}},settled],
  [{...moving,state:'occupied'},settled],[{...moving,panelScope:'other'},settled]]){
  const t=run(...tail);
  await assert.rejects(t.run,/assist_changed/);
  assert.deepEqual(t.events,['focus:fresh-2','verified','enter:fresh-4']);
 }
});

test('正文先于清空图标到达时只接受同一已聚焦搜索框的一次收窄，新布局独立稳定后才显示编号',async()=>{
 const ready={...panel,panelScope:'bound',box:{w:405,h:32}};
 const original={...ready,state:'matched',results};
 const moving={...original,key:'moving',box:{w:393,h:32}};
 const final={...moving,key:'final',box:{w:381,h:32},panelEmptyKey:ready.key};
 const start=(...tail:Row[])=>attempt([empty,empty,ready,ready,...tail]);
 for(const tail of [[original,final],[original,moving,final]]){
  const trial=start(...tail);
  assert.equal((await trial.run as {status:string}).status,'choose');
  assert.equal(trial.reads(),4+tail.length+1);
  assert.deepEqual(trial.events,['focus:fresh-2','verified','enter:fresh-4','verified']);
 }
 for(const rows of [[original,{...final,panelScope:'other'}],[original,{...final,panelEmptyKey:'other'}],
  [original,{...final,focused:false}],[{...original,focused:false},final],[original,{...final,state:'occupied'}],
  [original,{...final,box:{w:355,h:32}}],[original,{...final,box:ready.box}],[original,{...final,snapshot:'5'}],
  [original,final,original],[original,final,{...final,focused:false}],[original,final,{...final,panelEmptyKey:undefined}],
  [original,{...original,results:undefined},final],[original,final,{...final,key:'again',panelEmptyKey:'final'}]]){
  const trial=start(...rows);
  await assert.rejects(trial.run,/assist_changed/);
  assert.deepEqual(trial.events,['focus:fresh-2','verified','enter:fresh-4','verified']);
 }
});
