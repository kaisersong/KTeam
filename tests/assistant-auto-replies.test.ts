import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {rmSync} from 'node:fs';
import {privateTempDir} from './helpers/private-temp.js';
import {KTeamError} from '../src/errors.js';
import {TeamStore} from '../src/service/team-store.js';
import {AutomaticReplies,automaticTarget,preparedReplies,replyStyle} from '../src/service/assistant-auto-replies.js';
import {styleCandidates} from '../src/service/assistant-reply-draft.js';
import {suggestedReplies} from '../src/service/assistant-reply-guidance.js';
import {dailyBriefCard} from '../src/service/assistant-daily-delivery.js';
import {directMessageItems,mayHaveReplied} from '../src/service/assistant-message-attention.js';
import {recentDirectChatsId,type DailyItem} from '../src/protocol/assistant-daily-types.js';
import {applyDailyCardUpdates,needsDailyReplyTarget,type AssistantDailyCard,type DailyPreparedReply} from '../src/protocol/assistant-daily-card.js';
const owner={roomId:'room',botId:'bot'},now=Date.now();
const source={kind:'yzj-message' as const,account:'test-account',revision:'1',id:recentDirectChatsId,label:'单聊'};
const question=(text:string,id='q'):DailyItem=>({id,originalId:'original-'+id,source,title:'测试',detail:text,observedAt:now,urgent:false,
 messageAttention:{text,group:'会话',kind:'reply',at:now-1000},replyTarget:{kind:'direct',id:'chat',name:'对方'}});
const original=question('为跨部门评估开通项目访问权限，需要走什么手续？');

function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kt-reply-auto-'));
 let store=new TeamStore(root);
 store.configure({roomId:owner.roomId,kind:'assistant',mode:'auto',goal:'',paused:false,quiet:false,dailyCalls:10,maxRuns:3,revision:0},0);
 store.bind({botId:owner.botId,kind:'xiaok-hosted',modelId:'test',model:'test-model',revision:1,fingerprint:'test-fingerprint'});
 store.setState('assistant-daily-plan',{config:{sources:[source]}});
 t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const change=(enabled:boolean)=>replyStyle(store,owner,{enabled,expectedRevision:replyStyle(store,owner).revision});
 return {get store(){return store;},change,restart(){store.close();store=new TeamStore(root);}};
}

test('低信息量的确认留在本机，短决策也要起草，未授权的来源、群通知和过期事项不外发',()=>{
 for(const text of ['在吗','谢谢！','好的','请确认收到','回复收到','本周进展已同步，请知悉。']){
  assert.equal(automaticTarget(question(text),now),undefined,text);
 }
 for(const text of ['能拍板吗？','能否延期？','请确认收到，另外要审批预算','有空评审下方案吗？','谁能确认测试环境还需要哪些权限？'])
  assert.ok(automaticTarget(question(text),now),text);
 assert.equal(automaticTarget(original,now+86400000),undefined);
 assert.equal(automaticTarget({...original,source:{...source,kind:'mail'}},now),undefined);
 const group={...original,replyTarget:{...original.replyTarget!,kind:'group' as const}};
 assert.equal(automaticTarget(group,now),undefined);
 assert.ok(automaticTarget({...group,messageSignals:{addressed:true,reply:false,mentioned:true,laterOwn:false,broadcast:false,spoke:false}},now));
 assert.equal(automaticTarget({...original,messageAttention:{...original.messageAttention!,kind:'follow-up'}},now),undefined);
});

const laterOwn={addressed:false,reply:false,mentioned:false,laterOwn:true,broadcast:false,spoke:false};
test('单聊接话包括同秒和未引用的回应，明确回复另一条消息时保留当前问题，群聊发言不连带收起',()=>{
 const first={stamp:now-2000,id:'first',content:'需要你决定哪一份材料可以交给印厂。',own:false,author:'peer'};
 const other={...first,id:'other',stamp:now-3000};
 const own={...first,id:'response',stamp:now-1000,own:true,author:'self',content:'第二份吧。'};
 const next={...first,id:'next',stamp:now,content:'寄送地址应该填哪里？'};
 assert.ok(mayHaveReplied([own,first],first));
 assert.ok(mayHaveReplied([{...own,stamp:first.stamp},first],first));
 assert.ok(mayHaveReplied([{...own,replyTo:other.id},first],first));
 assert.ok(!mayHaveReplied([{...own,replyTo:other.id},first,other],first));
 assert.ok(!mayHaveReplied([next,own,first],next));
 const items=directMessageItems([next,own,first],'会话',source,id=>id,s=>s,true);
 assert.deepEqual(items.map(item=>item.id),['next','first']);
 assert.equal(automaticTarget({...original,messageSignals:laterOwn},now),undefined);
 assert.ok(automaticTarget({...original,replyTarget:{...original.replyTarget!,kind:'group'},messageSignals:{...laterOwn,addressed:true}},now));
});

test('有后续发言的单聊保留事项和原提醒，不标完成，不补发旧建议',()=>{
 for(const [kind,label] of [['reply','已接话'],['decision','需要确认'],['deadline','截止或到期']] as const){
  const item:DailyItem={...original,messageSignals:laterOwn,messageAttention:{...original.messageAttention!,kind}};
  const card=dailyBriefCard({id:'inbox',title:'简报',items:[item],timeZone:'UTC',redact:s=>s,evidence:new Map(),coverage:[]});
  const row=card!.brief!.attention[0]!;
  assert.ok(row.label.endsWith(label));
  assert.ok(row.continued&&!row.reply&&!row.state.handled&&!needsDailyReplyTarget(row));
  assert.match(row.next.join(' '),/后来在这段单聊/);
  assert.doesNotMatch(row.next.join(' '),/可选回复|回复草稿|可引用/);
 }
});

test('后续发言收起旧结果及迟到候选，超时项被新问题替换或重启后也不能再次调用模型',async t=>{
 const f=fixture(t);f.change(true);
 const rows=['old','slow','new'].map(id=>question('能把这周的印刷计划交给谁确认？',id));
 const [old,slow,latest]=rows as [DailyItem,DailyItem,DailyItem];
 const calls:string[]=[];
 const queue=()=>new AutomaticReplies(f.store,()=>now,()=>true,async(id,_bot,check,claim)=>{
  check();claim();calls.push(id);
  if(id==='slow')throw new KTeamError('daily_reply_draft_timeout',504);
  if(id==='new')q.enqueue('room',[{...latest,messageSignals:laterOwn}]);
  return {text:'印刷计划有几份？'};
 });
 const q=queue();
 const read=(item:DailyItem)=>preparedReplies(f.store,'room',now)(automaticTarget(item,now)!);
 q.enqueue('room',rows);await q.idle();
 assert.equal(read(old)?.state,'ready');
 assert.equal(read(latest)?.state,'continued');
 const permission=q.retryRevision('room',slow)!;
 assert.ok(permission);
 q.enqueue('room',[{...old,messageSignals:laterOwn}]);
 f.change(false);
 q.enqueue('room',[],[automaticTarget(slow,now)!.key]);
 f.change(true);
 f.restart();
 const after=queue();
 after.enqueue('room',rows);await after.idle();
 for(const item of rows)assert.deepEqual(read(item),{state:'continued'});
 assert.equal(after.retryRevision('room',slow),undefined);
 assert.throws(()=>after.retry('room',slow,permission),/daily_reply_changed/);
 assert.deepEqual(calls,['old','slow','new']);
});

test('权限请求追问未给出的实际条件，不替人审批，不重复追问已知信息',()=>{
 const body='项目审计需要申请访问代码仓库的权限，可以开一下吗？';
 const choices=suggestedReplies(question(body));
 assert.ok(choices?.some(c=>/代码库/.test(c)&&/只读/.test(c)));
 assert.ok(choices?.some(c=>/几个人/.test(c)&&/什么时候/.test(c)));
 const known='报表核对申请只读权限，有效期三天，能开给测试组吗？';
 assert.doesNotMatch(suggestedReplies(question(known))!.join(' '),/多久|什么时候|只读够/);
 assert.deepEqual(styleCandidates('1. 哪几个仓库要开只读权限？\n2. 具体给谁开，用到什么时候？',body,s=>s),
  ['哪几个仓库要开只读权限？','具体给谁开，用到什么时候？']);
 for(const text of ['已经给你开通权限了。','有什么想法吗？','直接给他们开权限吧，谁来办？','可以开，权限给谁？','不用审批，哪些人要？','把权限开好了，谁来回收？'])
  assert.deepEqual(styleCandidates(text,body,s=>s),[],text);
 assert.deepEqual(styleCandidates('权限用到什么时候？\n只读够吗？',known,s=>s),[]);
 assert.deepEqual(styleCandidates('具体要开哪些目录？\n具体要开哪些目录?',body,s=>s),['具体要开哪些目录？']);
 assert.deepEqual(styleCandidates('开给谁？\n是否还有其他人需要权限？',body,()=>'<已隐藏>'),[]);
});

test('追问变化幅度需要同类、同方向的事实，否定、假设和疑问不算依据',()=>{
 const read=(source:string,reply:string)=>styleCandidates(reply,source,s=>s);
 const rise='涨幅大概有多少？';
 for(const body of ['能看下场地费吗？','场地费下调了。','参赛人数增加了。','场地费是不是涨了？','场地费没有上涨。','如果涨价怎么办？'])
  assert.deepEqual(read(body,rise),[],body);
 assert.deepEqual(read('场地费上涨了，可以继续租吗？',rise),[rise]);
 assert.deepEqual(read('看看这次的场地费。','报价有没有变化？'),['报价有没有变化？']);
 assert.deepEqual(read('交付时间推迟了。','亏损是多少？\n延期多久？'),['延期多久？']);
 assert.deepEqual(read('活动经费有缺口。','超预算多少？'),[]);
 assert.deepEqual(read('物流成本下降，门票价格未涨。','涨幅多少？\n降幅有多大？'),['降幅有多大？']);
});

test('核查进度可带状态修饰语，假设场景只复用已给出的选项，不能引入承诺',()=>{
 const read=(source:string,reply:string)=>styleCandidates(reply,source,s=>s);
 const body='复核一下走访记录，能确定进度吗？';
 for(const candidate of ['我先核实走访记录最新的进展','走访记录当前的情况我先看一下','我先确认下走访记录的实际进度'])
  assert.deepEqual(read(body,candidate),[candidate]);
 for(const candidate of ['我先核对合同最新的进度','走访记录我已经提交，目前有问题吗？','我先核实走访记录后就能交付'])
  assert.deepEqual(read(body,candidate),[]);
 const options='这趟走铁路还是走水路？';
 const conditional='走水路的话，运输多久，能赶上吗？';
 assert.deepEqual(read(options,conditional),[conditional]);
 for(const excluded of ['不要走水路，改走铁路吧。','走水路已被否决，这趟走铁路。'])
  assert.deepEqual(read(excluded,conditional),[]);
 for(const candidate of ['走空运的话，运输多久，能赶上吗？','我决定走水路，谁联系？','如果我来安排的话，能赶上吗？','走水路的话，明天能到吗？'])
  assert.deepEqual(read(options,candidate),[],candidate);
});

test('多条候选分别核实，过滤标签和承诺，只允许用原话里的事项表达待核查',()=>{
 const source='印刷清单都核对好了吗？';
 const read=(text:string)=>styleCandidates(text,source,s=>s,true);
 assert.deepEqual(read('候选一：我先核实下印刷清单的进展。\n\n候选二：我先核对下进度。'),
  ['我先核实下印刷清单的进展','我先核对下进度']);
 assert.deepEqual(read('要哪批清单？核对时有哪些特别要求？'),['要哪批清单？','核对时有哪些特别要求？']);
 assert.deepEqual(read('\x60\x60\x60text\n印刷清单的进展我先核对下\n\x60\x60\x60'),['印刷清单的进展我先核对下']);
 assert.deepEqual(read('说明\n\x60\x60\x60\n印刷清单的进展我先核对下\n\x60\x60\x60'),[]);
 assert.deepEqual(read('要核查几个人，范围怎么定？'),['要核查几个人，范围怎么定？']);
 assert.deepEqual(styleCandidates('我先核对周四下午的日程安排，稍后回你','周四下午两点可以开会吗？',s=>s),['我先核对周四下午的日程安排']);
 assert.deepEqual(styleCandidates('我先确认下周四下午的日程安排，稍后回你','周四下午两点可以开会吗？',s=>s),[]);
 assert.deepEqual(styleCandidates('你要定稿还是送审稿？','能发一下定稿吗？',s=>s),[]);
 assert.deepEqual(styleCandidates('损失大概多少，谁负责？','可以确认下这份报告吗？',s=>s),[]);
 assert.deepEqual(styleCandidates('哪里有损失，损失大概多少？','上周有损失，情况能追一下吗？',s=>s),['哪里有损失，损失大概多少？']);
 assert.deepEqual(read('我先确认一下目前印刷清单核对的进展\n我已经核对好了。'),['我先确认一下目前印刷清单核对的进展']);
 for(const s of ['我先核实下资金到账的进展。','我先确认下我已签字的情况','收到，我会按时交付。','我批了，可以吗？',
  '我确认提交了，能收到吗？','草稿：要哪批清单？','要哪批清单？\n然后呢？\n额外说明','先给你付款可以吗？','我按这个方案执行可以吗？']){
  assert.deepEqual(read(s),[],s);
 }
});

test('启用与账号、模型和当前助理绑定。重绘、重复扫描、切换账号和重启均不能重放结果不明的请求',async t=>{
 const f=fixture(t),read=()=>preparedReplies(f.store,owner.roomId,now)(automaticTarget(original,now)!);
 const before=replyStyle(f.store,owner);
 assert.equal(before.enabled,false);
 assert.equal(before.model,'test-model');
 let calls=0;
 const queue=()=>new AutomaticReplies(f.store,()=>now,()=>true,async(_id,_bot,check,claim)=>{
  check();claim();calls++;
  assert.equal(read()?.state,'drafting');
  throw Error('lost after request');
 });
 queue().enqueue('room',[original]);assert.equal(calls,0);
 f.change(true);
 assert.throws(()=>replyStyle(f.store,owner,{expectedRevision:before.revision,enabled:true}),/style_changed/);
 const q=queue();
 q.enqueue('room',[original,original]);q.enqueue('room',[original]);await q.idle();
 assert.equal(calls,1);
 assert.equal(read()?.state,'unknown');
 f.restart();
 const after=queue();
 after.enqueue('room',[original]);await after.idle();assert.equal(calls,1);
 assert.equal(read()?.state,'unknown');
 f.change(false);assert.equal(read(),undefined);f.change(true);
 assert.equal(read()?.state,'unknown');
 assert.equal(replyStyle(f.store,{...owner,roomId:'elsewhere'}).enabled,false);
 f.store.setState('assistant-daily-plan',{config:{sources:[{...source,account:'different'}]}});
 assert.equal(replyStyle(f.store,owner).enabled,false);
 assert.equal(read(),undefined);
 f.change(true);
 f.store.bind({...f.store.binding(owner.botId)!,modelId:'changed',fingerprint:'changed',revision:2});
 assert.equal(replyStyle(f.store,owner).enabled,false);
 assert.doesNotMatch(JSON.stringify(f.store.stateEntries('assistant-style-candidates:')),/跨部门|访问权限|test-account/);
});

test('关闭自动起草、处理原消息或撤销授权后不再展示迟到的候选，单条失败不会中断其余消息',async t=>{
 const f=fixture(t);f.change(true);
 let allowed=true;
 const calls:string[]=[];
 const q=new AutomaticReplies(f.store,()=>now,(item)=>allowed&&item.id!=='closed',async(id,_bot,check,claim)=>{
  check();claim();calls.push(id);
  if(id==='fail')throw Error('lost');
  if(id==='revoke')f.change(false);
  return {text:'需要哪些材料？'};
 });
 const rows=['closed','fail','ok','revoke','next'].map(id=>question('方案需要你确认一下，可以吗？',id));
 q.enqueue('room',rows);await q.idle();
 assert.deepEqual(calls,['fail','ok','revoke']);
 const read=(i:number)=>preparedReplies(f.store,'room',now)(automaticTarget(rows[i]!,now)!);
 assert.equal(read(2),undefined);
 f.change(true);
 assert.deepEqual(read(2),{state:'ready',choices:['需要哪些材料？']});
 assert.equal(read(3)?.state,'unknown');
 allowed=false;q.enqueue('room',rows);await q.idle();assert.equal(calls.length,3);
});

test('只标记已确认的生成超时，关闭再开启和重新扫描不重放，同一队列继续处理后续消息',async t=>{
 const f=fixture(t);f.change(true);
 const rows=['slow','interrupted','later'].map(id=>question('排期需要重新确认吗？',id));
 const calls:string[]=[];
 const q=new AutomaticReplies(f.store,()=>now,()=>true,async(id,_bot,check,claim)=>{
  check();claim();calls.push(id);
  if(id==='slow')throw new KTeamError('daily_reply_draft_timeout',504);
  if(id==='interrupted')throw Error('interrupted');
  return {text:'具体要调整哪一段？'};
 });
 q.enqueue('room',rows);await q.idle();
 f.change(false);f.change(true);
 q.enqueue('room',rows);await q.idle();
 assert.deepEqual(calls,['slow','interrupted','later']);
 const read=(i:number)=>preparedReplies(f.store,'room',now)(automaticTarget(rows[i]!,now)!);
 assert.deepEqual(read(0),{state:'unknown',timeout:true});
 assert.deepEqual(read(1),{state:'unknown'});
 assert.equal(read(2)?.state,'ready');
});

test('重新起草只接受当前授权和原消息对应的未知记录，二次中断后不再受理',async t=>{
 const f=fixture(t);f.change(true);
 let allowed=true,calls=0;
 const queue=()=>new AutomaticReplies(f.store,()=>now,()=>allowed,async(_id,_bot,check,claim)=>{
  check();claim();calls++;
  throw Error('interrupted');
 });
 const q=queue();
 const revision=()=>q.retryRevision('room',original);
 assert.equal(revision(),undefined);
 q.enqueue('room',[original]);await q.idle();
 const first=revision()!;
 assert.ok(first);
 assert.throws(()=>q.retry('wrong',original,first),/daily_reply_changed/);
 assert.throws(()=>q.retry('room',question('这份安排怎么改？'),first),/daily_reply_changed/);
 allowed=false;
 assert.throws(()=>q.retry('room',original,first),/daily_reply_changed/);
 allowed=true;
 f.change(false);f.change(true);
 assert.throws(()=>q.retry('room',original,first),/daily_reply_changed/);
 const current=revision()!;
 q.retry('room',original,current);
 assert.throws(()=>q.retry('room',original,current),/daily_reply/);
 await q.idle();
 assert.equal(calls,2);
 f.restart();
 const after=queue();
 assert.equal(after.retryRevision('room',original),undefined);
 assert.throws(()=>after.retry('room',original,current),/daily_reply_changed/);
 after.enqueue('room',[original]);await after.idle();
 assert.equal(calls,2);
});

test('候选随同一张简报的增量更新出现，关闭后撤回，确认回执覆盖候选',()=>{
 const card={brief:{attention:[{id:'a',state:{handled:false,revision:0},reply:{version:'v',key:'k',choices:['本机建议']}}],agenda:[]}} as unknown as AssistantDailyCard;
 const rows=[{assistantDailyCard:card}];
 const prepared:DailyPreparedReply={state:'ready',choices:['要重点核对哪些指标？']};
 const shown=applyDailyCardUpdates(rows,{preparedReplies:{v:prepared}});
 assert.deepEqual(shown[0]!.assistantDailyCard.brief!.attention[0]!.reply!.prepared,prepared);
 assert.equal(applyDailyCardUpdates(shown,{preparedReplies:{v:{...prepared}}}),shown);
 for(const change of [{preparedReplies:{v:null}},{replyReceipts:{k:{status:'sent' as const,text:'已核实'}}}]){
  const result=applyDailyCardUpdates(shown,change);
  assert.equal(result[0]!.assistantDailyCard.brief!.attention[0]!.reply!.prepared,undefined);
 }
});
