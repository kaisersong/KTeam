import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {OntologyHost} from '../src/ontology/host.js';
import {collectYunzhijia, yunzhijiaAccount, yunzhijiaGroups} from '../src/ontology/yunzhijia.js';
import {privateTempDir} from './helpers/private-temp.js';

const user = {orgId:'fixture-org',openId:'fixture-user'};
const group = {groupType:2,groupId:'fixture-group'};
const range = {from:'2026-09-01',to:'2026-09-15',groupIds:[group.groupId],meetings:false};
const calendar = {...range,groupIds:[],meetings:true};
const message = {msgId:'fixture-message',sendTime:'2026-09-01 00:00:00.000',msgType:'text',
  content:'「发货时长」口径为揽收到出库',fromOpenId:'fixture-sender'};
const start = Date.parse('2026-09-05T08:00:00+08:00');
const meeting = {id:'fixture-event',title:'交付讨论',meetingStatus:1,doneTime:start+3600000,startDate:start,endDate:start+3600000};
const recent = {list:[group]};
function fixture(handler:(args:readonly string[])=>unknown) {
  const calls:string[] = [];
  return {calls, async dailyYzj(args:readonly string[]) {
    const name = args.slice(0,3).join(' ');
    calls.push(name);
    assert.ok(['whoami','im group recent','im message list','calendar event list','calendar event get'].includes(name));
    if (name!=='whoami') assert.ok(args.includes('--jq'));
    const answer = handler(args);
    if (answer!==undefined) return answer;
    if (name==='whoami') return user;
    if (name==='im group recent') return recent;
    throw Error('unexpected_read');
  }};
}

test('group picker exposes only names and IDs of verified groups, checks the account and never reads history',async()=>{
  let changed=false;
  const cli = fixture(args=>{
    if (args[0]==='whoami') return changed?{...user,orgId:'other'}:user;
    if (args[1]!=='group') return;
    assert.doesNotMatch(args.at(-1)!,/lastMsg|content|headerUrl/);
    if (args[6]==='1') return {more:true,list:[{...group,groupId:'direct',groupType:1,groupName:'private'}]};
    return {more:false,list:[{...group,groupName:'演示群',lastMsg:'hidden'},{...group,groupName:'演示群'}]};
  });
  assert.deepEqual(await yunzhijiaGroups(cli),[{id:group.groupId,name:'演示群'}]);
  assert.deepEqual(cli.calls,['whoami','im group recent','im group recent','whoami']);
  const swapped = fixture(args=>{
    if (args[0]==='whoami') return changed?{...user,orgId:'other'}:user;
    changed=true;
    return recent;
  });
  await assert.rejects(yunzhijiaGroups(swapped),/source_changed/);
});

test('only selected multi-person groups are read, with inclusive local dates, stable identities and no raw account fields',async()=>{
  let content = message.content;
  const cli = fixture(args=>{
    if (args[1]!=='message') return;
    assert.equal(args[4],group.groupId);
    const latest = {...message,msgId:'latest',sendTime:'2026-09-15 23:59:59.999'};
    if (args.includes('newest')) return {groupId:group.groupId,more:true,list:[
      {...message,msgId:'tomorrow',sendTime:'2026-09-16 00:00:00'},latest,
    ]};
    assert.equal(args[args.indexOf('--msg-id')+1],'latest');
    return {groupId:group.groupId,more:true,list:[
      {...message,msgId:'before',sendTime:'2026-08-31 23:59:59'}, {...message,content}, latest,
      {...message,msgId:'secret',content:'密码不可写入证据'}, {...message,msgId:'image',msgType:'file'},
    ]};
  });
  const first = await collectYunzhijia({...range,groupIds:[group.groupId,group.groupId]},cli);
  assert.equal(first.account,await yunzhijiaAccount(cli));
  assert.equal(first.partial,false);
  assert.equal(first.stats.messagePages,2);
  assert.equal(first.records.length,2);
  assert.doesNotMatch(JSON.stringify(first),/fixture-|密码/);
  assert.deepEqual(first.records,(await collectYunzhijia(range,cli)).records);
  const {sourceId,version} = first.records[0]!;
  const before = cli.calls.length;
  await first.verify(sourceId,version!);
  assert.deepEqual(cli.calls.slice(before),['whoami','im group recent','im message list','whoami']);
  content = '「发货时长」口径调整';
  await assert.rejects(first.verify(sourceId,version!),/source_changed/);
  const changed = await collectYunzhijia(range,cli);
  assert.equal(changed.records[0]?.sourceId,first.records[0]?.sourceId);
  assert.notEqual(changed.records[0]?.version,first.records[0]?.version);
});

test('verification rechecks membership and source version, fails closed on loss, then recovers',async()=>{
  let member = true, switched = false, switchDuringRead = false, removed = false;
  let content = '「验收清单」'+'示例'.repeat(300);
  const cli = fixture(args=>{
    if (args[0]==='whoami') return switched?{...user,openId:'other'}:user;
    if (args[1]==='group') return member?recent:{list:[]};
    if (args[1]==='message') {
      if (switchDuringRead) switched=true;
      return {groupId:group.groupId,list:removed?[]:[{...message,content}],more:false};
    }
  });
  const {records,verify} = await collectYunzhijia(range,cli);
  const {sourceId,version} = records[0]!;
  const check = ()=>verify(sourceId,version!);
  records.length = 0;
  const before = cli.calls.length;
  await assert.rejects(verify('missing',version!),/source_changed/);
  await assert.rejects(verify(sourceId,'wrong'),/source_changed/);
  await assert.rejects(verify(sourceId,version!,AbortSignal.abort()),{name:'AbortError'});
  assert.equal(cli.calls.length,before);
  switched=true;
  await assert.rejects(check(),/source_changed/);
  switched=false;
  member=false;
  await assert.rejects(check(),/group_unverified/);
  assert.ok(!cli.calls.slice(before).includes('im message list'));
  member=true;
  removed=true;
  await assert.rejects(check(),/source_changed/);
  removed=false;
  switchDuringRead=true;
  await assert.rejects(check(),/source_changed/);
  switched=false;
  switchDuringRead=false;
  await check();
  content+='更新';
  await assert.rejects(check(),/source_changed/);
  const refreshed=await collectYunzhijia(range,cli);
  await refreshed.verify(sourceId,refreshed.records[0]!.version!);
});

test('verification reads only the original meeting date and refuses changed minutes, cancellation or missing evidence',async()=>{
  let initial = true, cancelled = false, deleted = false, note = '已核对验收清单';
  const cli = fixture(args=>{
    if (args[2]==='get') return {...meeting,content:note};
    if (args[2]!=='list') return;
    if (!initial) {
      assert.equal(args[4],'2026-09-05');
      assert.equal(args[6],'2026-09-05');
    }
    return {list:deleted?[]:[{...meeting,record:true,cancelDate:cancelled?start:0}]};
  });
  const {records,verify} = await collectYunzhijia({...calendar,to:'2026-09-10'},cli);
  initial=false;
  const {sourceId,version}=records[0]!;
  const check = ()=>verify(sourceId,version!);
  await check();
  deleted=true;
  await assert.rejects(check(),/source_changed/);
  deleted=false;
  cancelled=true;
  await assert.rejects(check(),/source_changed/);
  cancelled=false;
  await check();
  note='已修订验收清单';
  await assert.rejects(check(),/source_changed/);
});

test('the host requires fresh access at every transition and a new preview after restart',async t=>{
  const root = privateTempDir(join(tmpdir(),'kt-ontology-authority-'));
  let switched=false, member=true, content='请核对《交付清单》。';
  const cli = fixture(args=>{
    if (args[0]==='whoami') return switched?{...user,openId:'other'}:user;
    if (args[1]==='group') return member?recent:{list:[]};
    if (args[1]==='message') return {groupId:group.groupId,list:[{...message,content}],more:false};
  });
  const open = ()=>new OntologyHost(root,cli,{list:async()=>({ok:true,items:[],incomplete:false})});
  let host=open();
  t.after(()=>{host.close();rmSync(root,{force:true,recursive:true});});
  const admin = (action:string,input={})=>host.admin({action,domain:'delivery',...input}) as Promise<any>;
  await admin('create');
  const {candidates} = await admin('scan',range);
  const draft = {term:'交付清单',kind:'Page',definition:'每次验收需要核对的交付项',evidence:candidates[0].id};
  switched=true;
  await assert.rejects(admin('draft',draft),/source_changed/);
  switched=false;
  assert.deepEqual((await admin('list')).items,[]);
  const {id,revision} = await admin('draft',draft);
  member=false;
  await assert.rejects(admin('submit',{id,revision}),/group_unverified/);
  member=true;
  const review = await admin('submit',{id,revision});
  const publish = {id,revision:review.revision,reason:'已核对来源'};
  content='请核对《补充清单》。';
  await assert.rejects(admin('publish',publish),/source_changed/);
  host.close();
  host=open();
  content='请核对《交付清单》。';
  await assert.rejects(admin('publish',publish),/source_changed/);
  assert.deepEqual((await admin('list')).current,[]);
  await admin('scan',range);
  assert.equal((await admin('publish',publish)).status,'published');
  assert.equal((await admin('list')).current.length,1);
});

test('invalid input, access changes, unverified groups and broken pagination cannot broaden the collection',async()=>{
  const refused = fixture(()=>undefined);
  for (const options of [{from:'2026-02-29'}, {to:'2026-09-00'}, {to:'2027-03-10'},
    {groupIds:['--profile']}, {groupIds:[]}, {maxPages:0}, {maxPages:51}, {profile:'other'}])
    await assert.rejects(collectYunzhijia({...range,...options},refused));
  assert.deepEqual(refused.calls,[]);
  for (const groupType of [1,3,8,undefined]) {
    const cli = fixture(args=>args[1]==='group'?{list:[{...group,groupType}]}:undefined);
    await assert.rejects(collectYunzhijia(range,cli),/ontology_group_unverified/);
  }
  await assert.rejects(collectYunzhijia(range,fixture(args=>args[1]==='message'?{groupId:'other',list:[]}:undefined)),/source_changed/);
  const mixed = fixture(args=>args[1]==='message'?{groupId:group.groupId,list:[{...message,groupType:1}]}:undefined);
  await assert.rejects(collectYunzhijia(range,mixed),/source_changed/);
  await assert.rejects(collectYunzhijia(range,fixture(()=>({...user,tokenStatus:'expired'}))),/login_required/);
  const repeated = fixture(args=>args[1]==='message'?{groupId:group.groupId,more:true,list:[message]}:undefined);
  const limited = await collectYunzhijia({...range,maxPages:1},repeated);
  assert.ok(limited.partial);
  assert.equal(limited.stats.messagePages,1);
  const stalled = await collectYunzhijia(range,repeated);
  assert.ok(stalled.partial);
  assert.equal(stalled.stats.messagePages,2);
  assert.equal(stalled.records.length,1);
});

test('aborted reads and account switches discard the whole batch, subsequent reads can recover',async()=>{
  let switched = false, fail = true;
  const cli = fixture(args=>{
    if (args[0]==='whoami') return switched ? {...user,openId:'other'} : user;
    if (args[1]==='message') {
      switched = fail;
      return {groupId:group.groupId,list:[message],more:false};
    }
  });
  await assert.rejects(collectYunzhijia(range,cli,AbortSignal.abort()),{name:'AbortError'});
  assert.deepEqual(cli.calls,[]);
  await assert.rejects(collectYunzhijia(range,cli),/source_changed/);
  switched=false;
  fail=false;
  assert.equal((await collectYunzhijia(range,cli)).records.length,1);
});

test('completed meeting occurrences are separate from ordinary, uncertain and cancelled calendar entries, minutes must match',async()=>{
  const next = {...meeting,startDate:start+86400000,endDate:start+90000000,doneTime:start+90000000};
  let mismatch = true;
  const cli = fixture(args=>{
    if (args[2]==='get') return {...meeting,startDate:mismatch?next.startDate:start,content:'议题为交付审核'};
    if (args[2]!=='list') return;
    if (args[4]==='2026-09-15') return {list:[]};
    assert.equal(args[6],'2026-09-14');
    return {list:[{...meeting,record:true},next,{...meeting,id:'cancelled',cancelDate:start},
      {...meeting,id:'reason',cancelReason:'已取消'},{...meeting,id:'ordinary',title:'提醒'},
      {...meeting,id:'unknown',doneTime:0},{...meeting,id:'upcoming',meetingStatus:0,doneTime:null}]};
  });
  await assert.rejects(collectYunzhijia(calendar,cli),/source_changed/);
  mismatch=false;
  const result = await collectYunzhijia(calendar,cli);
  assert.equal(result.stats.calendarWindows,2);
  assert.equal(result.stats.minutes,1);
  assert.deepEqual(result.records.map(v=>v.text),['交付讨论\n议题为交付审核','交付讨论']);
  assert.notEqual(result.records[0]?.sourceId,result.records[1]?.sourceId);
  assert.ok(cli.calls.every(name=>!name.startsWith('im ')));
});

test('fresh activity can move a source behind the latest page but never substitute another message',async()=>{
  let moved=false,changed=false;
  const cli=fixture(a=>{
    if(a[1]!=='message')return;
    const next=a.includes('--msg-id');
    if(next)assert.equal(a[a.indexOf('--msg-id')+1],'newer');
    const newer={...message,msgId:'newer',sendTime:'2026-09-09 10:00:00'};
    const item=changed?{...message,msgId:'replacement'}:message;
    return {groupId:group.groupId,list:moved&&!next?[newer]:[item],more:moved&&!next};
  });
  const sample=await collectYunzhijia(range,cli);
  moved=true;
  await sample.verify(sample.records[0]!.sourceId,sample.records[0]!.version!);
  changed=true;
  await assert.rejects(sample.verify(sample.records[0]!.sourceId,sample.records[0]!.version!),/source_changed/);
});

test('版本号邻接日程日期时保留版本尾数，仍遮盖联系方式',async()=>{
  const entry={...meeting,title:'星河评审 3.2 2026-09-05 联系 130-1234-5678'};
  const cli=fixture(a=>a[0]==='calendar'?{list:[entry]}:undefined);
  const r=await collectYunzhijia({...calendar,to:'2026-09-10'},cli);
  assert.match(r.records[0]!.text,/3\.2 2026年09月05日/);
  assert.doesNotMatch(r.records[0]!.text,/130|1234/);
});

test('nebula is opt-in, bound to a preview and subject to the same source checks',async t=>{
  const root=privateTempDir(join(tmpdir(),'kt-ontology-nebula-'));
  let member=true;
  const cli=fixture(args=>args[0]==='whoami'?user:args[1]==='group'?member?recent:{list:[]}:
    {groupId:group.groupId,list:[message],more:false});
  const host=new OntologyHost(root,cli,{list:async()=>({ok:true,items:[],incomplete:false})});
  t.after(()=>{host.close();rmSync(root,{force:true,recursive:true});});
  const admin=(action:string,input={})=>host.admin({action,domain:'ship',...input}) as Promise<any>;
  await admin('create');
  const scan={...range,to:'2027-02-27'};
  await assert.rejects(admin('scan',{...scan,to:'2027-02-28'}));
  await assert.rejects(admin('scan',{...scan,includeNebula:'1'}));
  assert.equal((await admin('scan',scan)).nebula,undefined);
  const {previewId,nebula}=await admin('scan',{...scan,includeNebula:true});
  assert.ok(nebula.topics.includes('发货时长'));
  assert.equal(JSON.stringify(nebula).includes(message.content),false);
  const topic={previewId,term:'发货时长'};
  member=false;
  await assert.rejects(admin('timeline',topic),/group_unverified|source_changed/);
  member=true;
  const next=await admin('scan',{...scan,includeNebula:true});
  await assert.rejects(admin('timeline',topic),/source_changed/);
  assert.equal((await admin('timeline',{...topic,previewId:next.previewId})).entries.length,1);
  await admin('clear',{previewId:next.previewId});
  await assert.rejects(admin('timeline',{...topic,previewId:next.previewId}),/source_changed/);
});
