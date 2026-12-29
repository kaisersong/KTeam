import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {digest} from '../src/ontology/evidence.js';
import {communicationFeature,communicationProfile,ownerProfile} from '../src/ontology/communication.js';
import {indexCommunication,backfillCommunication} from '../src/ontology/relation-backfill.js';
import {extractLinks,type SourceItem} from '../src/ontology/relation-extract.js';
import {day,groupScope,yunzhijiaReader,type Connectors} from '../src/ontology/relation-source.js';
import {RelationStore} from '../src/ontology/relation-store.js';
import {RelationService} from '../src/ontology/relation-service.js';

const now=Date.parse('2026-09-16T09:00:00+08:00'),account=digest(['tenant','owner']);
const scope=groupScope(account,'group'),profile={account,id:'owner',name:''};
const group={id:'group',scope,last:now-1,marker:'marker'};
const peerKey=digest([account,'friend']);
const signal=()=>AbortSignal.timeout(10000);

function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-communication-'));
 const store=new RelationStore(root),feed=store.add('yzj',account,now-190*day,now);
 const rows=Array.from({length:18},(_,i)=>({msgId:'m'+i,fromOpenId:i<15?'owner':'friend',msgType:'text',
  sendTime:now-(20-i)*60000,content:i<12?'麻烦发下两个方案的实测数据，哪天有结果？':i===12?'转发同事的话':i===13?'验证码 123456':'“引用内容”'}));
 const state={paused:false,openId:'owner',reads:0};
 const connector:Connectors={async dailyYzj(args){
  if(args[0]==='whoami')return {orgId:'tenant',openId:state.openId};
  assert.equal(args.slice(0,3).join(' '),'im message list');
  assert.equal(args[args.indexOf('--group-id')+1],group.id);
  state.reads++;
  return {groupId:group.id,groupType:2,more:false,list:rows};
 }};
 const service=new RelationService(root,connector,()=>state.paused,()=>now);
 const apply=(items:SourceItem[],calendar=false)=>store.apply(feed,[{scope:calendar?digest([account,'calendar']):scope,
  from:feed.start,through:now,calendar,checked:now,marker:'new',items:extractLinks(items,new Map()),reconcile:false}]);
 t.after(async()=>{await service.close();store.close();rmSync(root,{force:true,recursive:true});});
 return {store,feed,connector,state,service,apply,
  read:()=>yunzhijiaReader(connector,account,signal(),profile).messages(group,feed.start,now)};
}

test('沟通偏好只采用可核对的本人短文本，样本不足不推断，特征不保留原句',()=>{
 const example='麻烦核对实际数据，有结果吗？';
 const feature=communicationFeature(true,'text',example);
 assert.deepEqual(Object.keys(feature),['own','units','flags']);
 assert.equal(communicationProfile(Array(11).fill(feature)),undefined);
 const summary=communicationProfile(Array(12).fill(feature));
 assert.equal(summary?.questioning,true);
 assert.equal(summary?.polite,true);
 assert.deepEqual(summary?.habits,[{key:'evidence',count:12}]);
 assert.equal(communicationFeature(false,'text',example).units,0);
 assert.equal(communicationFeature(true,'image',example).units,0);
 for(const text of ['请转发资料','我说“可以”','访问 https://example.invalid','验证码 123456','@owner','x'.repeat(170)])
  assert.equal(communicationFeature(true,'text',text).units,0,text.slice(0,8));
});

test('同一账号的群内协作与共同日程只用事前证据，隐藏、切换与暂停立即失效',async t=>{
 const {store,feed,service,state,read,apply}=fixture(t);
 const rows=await read();
 for(const row of rows.slice(-3))row.people=[{key:peerKey,name:'林同学',role:'reply_in'}];
 assert.equal(apply(rows).affected,18);
 assert.equal(apply(rows).duplicates,18);
 const title='松林交付计划';
 apply([{kind:'meeting',title,text:title+'议题记录',scope:digest([account,'calendar']),sourceId:digest('event'),
  occurredAt:now-100000,people:[{key:peerKey,name:'林同学',role:'calendar'}]}],true);
 const p=service.communication(account)!;
 const query={group:'group',peerKey,text:'《松林交付计划》评审情况如何？',at:now};
 const context=p.read(query)!;
 assert.deepEqual([context.exchanges,context.meetings,context.inGroup,context.senderFrequency,context.groupShare],[3,1,true,1,5]);
 assert.equal(context.outgoing,0);
 assert.equal(context.profile?.samples,12);
 assert.deepEqual(context.profile?.habits.map(h=>h.key),['evidence','options','timing']);
 assert.equal(context.sharedTopic,true);
 assert.equal(p.read({...query,at:now-3600000})?.exchanges,0);
 assert.equal(p.read({...query,at:now-3600000})?.sharedTopic,false);
 assert.equal(p.read({...query,peerKey:digest(['another','friend'])})?.exchanges,0);
 assert.equal(service.communication(digest('other')),undefined);
 assert.deepEqual((await service.request({operation:'status'})).feeds[0]?.communication,context.profile);
 state.openId='unexpected';
 assert.equal((await service.request({operation:'status'})).feeds[0]?.communication,undefined);
 state.openId='owner';
 state.paused=true;
 assert.equal(p.read(query),undefined);
 assert.equal(service.communication(account),undefined);
 state.paused=false;
 store.hide(feed,[scope],now);
 assert.equal(p.current(),false);
 assert.equal(p.read(query),undefined);
 const after=service.communication(account)!.read(query)!;
 assert.equal(after.profile,undefined);
 assert.equal(after.exchanges,0);
 assert.equal(after.meetings,1);
 assert.equal(indexCommunication(store,feed,rows),0);
 store.control(feed.id,feed.revision,'pause',now);
 assert.equal(service.communication(account),undefined);
 assert.throws(()=>indexCommunication(store,feed,rows));
});

test('历史补充仅匹配可见来源、时间和版本，重复、编辑、删除和中断均不污染游标',async t=>{
 const {store,feed,connector,state,read,apply}=fixture(t);
 const rows=await read();
 apply(rows.map(({communication,...row})=>row));
 const cursor=store.cursors(feed.id).get(scope);
 const count=()=>Number(store.db.prepare('SELECT count(*) n FROM communication_features').get()?.n);
 const sample=rows[0]!;
 assert.equal(indexCommunication(store,feed,[{...sample,version:'bad'},{...sample,scope:'bad'},
  {...sample,sourceId:'bad'},{...sample,occurredAt:now},{...sample,removed:true}]),0);
 const fill=(guard:()=>Promise<void>)=>backfillCommunication(store,feed,connector,[group],signal(),()=>state.paused,guard,now,profile);
 let checks=0;
 await assert.rejects(fill(async()=>{if(++checks===2)throw Error('account_changed');}),/account_changed/);
 assert.equal(count(),0);
 await fill(async()=>{});
 assert.equal(count(),18);
 assert.equal(ownerProfile(store.db,feed,now)?.samples,12);
 assert.equal(ownerProfile(store.db,feed,now+181*day),undefined);
 const reads=state.reads;
 await fill(async()=>{});
 assert.equal(state.reads,reads);
 assert.equal(indexCommunication(store,feed,rows),0);
 assert.deepEqual(store.cursors(feed.id).get(scope),cursor);
 apply([{...sample,version:'edited',communication:communicationFeature(false,'text','另一位发言')}]);
 assert.equal(indexCommunication(store,feed,[sample]),0);
 assert.equal(ownerProfile(store.db,feed,now),undefined);
 apply([{...rows[1]!,removed:true,version:'revoked'}]);
 assert.equal(count(),17);
 assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
});
