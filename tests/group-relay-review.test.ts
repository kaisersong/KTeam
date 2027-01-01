import {test} from 'node:test';
import assert from 'node:assert/strict';
import {groupRelayStatus} from '../src/protocol/group-relay-status.js';
import {mentionAgentAddress} from '../src/protocol/mentions.js';
import {currentRecoveryJob} from '../src/protocol/work-recovery-view.js';
import {relayAudience,reviewBrief,reviewKeys,reviewResult} from '../src/service/group-relay-review.js';
import type {TeamSettings} from '../src/service/team-store.js';

const team:TeamSettings={kind:'group',goal:'',mode:'auto',roomId:'group',revision:1,quiet:false,paused:false};

test('relay addressing resolves only an unambiguous opening addressee and respects silence',()=>{
 const roster=[{id:'a',name:'设计'},{id:'b',name:'设计主管'},{id:'c',name:'Dev Team'}];
 const target=(body:string)=>relayAudience(team,body,roster);
 assert.deepEqual(target('@设计主管 请对照旧记录 @设计 的意见').recipients,[mentionAgentAddress('b')]);
 assert.deepEqual(target('@Dev Team 请回答').recipients,[mentionAgentAddress('c')]);
 assert.deepEqual(target('@设计 @设计主管 请看').recipients,[mentionAgentAddress('a'),mentionAgentAddress('b')]);
 for(const text of ['> @设计','`@设计`','前文说 @设计','```\n@设计\n```','@设计主管甲 请看','@未知 @设计 请看'])
  assert.deepEqual(target(text).recipients,[]);
 assert.equal(target('@设计 无需回复').skip,'no_new_contribution');
 assert.equal(target('> 无需回复\n请评估这份材料').skip,undefined);
 assert.equal(target('> @设计 请看').skip,'no_new_contribution');
 assert.deepEqual(relayAudience(team,'@设计 请看',[...roster,{id:'d',name:'设计'}]).recipients,[]);
});

test('only complete, distinct evaluations close a numbered request, and quotations do not impose work',()=>{
 const brief=reviewBrief('## 建议\n- **P0-1** 数据不完整\nP0-2 备份失败\n> P0-3 旧问题\n```\nP0-4 示例\n```');
 assert.deepEqual(brief,{required:true,refs:['P0-1','P0-2']});
 const a={ref:'P0-1',topic:'保存结果',reason:'未提供运行输出',decision:'待核验',next:'核对保存记录'};
 const b={...a,ref:'P0-2',topic:'备份失败'};
 for(const invalid of [{silent:true},{reply:'收到'},{items:[a]},{items:[a,b,b]},{items:[a,{...b,next:''}]},
    {items:[a,{...b,decision:'已完成'}]},{items:[a,b],tool:'dispatch'},{items:[a,{...b,command:'send'}]}])
  assert.equal(reviewResult(JSON.stringify(invalid),brief),undefined);
 const valid=JSON.stringify({items:[a,b]});
 assert.equal(reviewResult(valid,{required:true,refs:['P0-2'],covered:['P0-1']}),undefined);
 assert.equal(reviewResult(valid,brief)?.assessed,true);
 assert.equal(reviewResult('{"silent":true}',reviewBrief('请逐项评估材料')),undefined);
 assert.equal(reviewResult('{"silent":true}',reviewBrief('历史记录如下\n> P0-1 已解决'))?.assessed,false);
 assert.equal(reviewResult('{"reply":"收到群消息"}',reviewBrief('未标级的风险')),undefined);
 assert.equal(reviewResult('{"reply":"第二列是时间"}',reviewBrief('第二列是什么？'))?.text,'第二列是时间');
});

test('a new title cannot force a duplicate, changed evidence is retained and a changed row keeps the other key',()=>{
 const original='P0-1 旧报告\nP0-2 空记录';
 const keys=(body:string)=>reviewKeys(body,reviewBrief(body).refs).map(row=>row.key);
 const before=keys(original);
 assert.deepEqual(keys('【日报 2032-01-12】\n'+original),before);
 assert.deepEqual(keys(original.replace('空记录','记录不完整')).map((k,i)=>k===before[i]),[true,false]);
 assert.notDeepEqual(keys(original+'\n附件样例 2032-01-12'),keys(original+'\n附件样例 2032-01-13'));
 assert.notDeepEqual(keys(original+'\n`id=a`'),keys(original+'\n`id=b`'));
});

test('only matching room receipts link to replies, blocked posts can be quoted and unknown delivery is not retryable',()=>{
 const source={roomId:'group',messageId:'origin',sender:{kind:'agent',logicalAgentId:'author'},sourceRef:{kind:'assistant_relay',relayId:'key'}};
 const job={id:'job-key',roomId:source.roomId,trigger:'assistant-relay',originId:source.messageId,state:'delivered',
  activeBotId:'reviewer',results:[{botId:'reviewer',taskRef:'task',messageId:'answer'}]};
 assert.equal(groupRelayStatus(source,[job])?.replyId,'answer');
 for(const other of [{roomId:'elsewhere'},{originId:'other'},{id:'wrong'},{trigger:'peer'},{activeBotId:'author'},{results:[]}])
  assert.equal(groupRelayStatus(source,[{...job,...other}]),undefined);
 const blocked={...job,state:'blocked',reason:'group_review_incomplete'};
 assert.equal(groupRelayStatus(source,[blocked])?.canQuote,true);
 assert.equal(groupRelayStatus(source,[{...job,state:'unknown'}])?.canQuote,undefined);
 assert.equal(currentRecoveryJob('group',[blocked],{jobId:job.id}),undefined);
});
