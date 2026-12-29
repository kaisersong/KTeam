import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mentionQuery,rebaseMentions,selectedMentions,groupMentionTargets} from '../src/protocol/mentions.js';
import {updateMentionDirectory,mentionResults} from '../desktop/renderer/src/aimp-mentions.js';
const member={name:'CTO',address:'agent://kteam.local/a'},token={...member,start:0,end:4};
test('mention picker finds cursor-local queries without treating email addresses as mentions',()=>{
 assert.deepEqual(mentionQuery('@',1),{start:0,end:1,query:''});
 assert.equal(mentionQuery('mail@example.com',16),undefined);
 assert.deepEqual(mentionQuery('请 @CTO 看看',6),{start:2,end:6,query:'CTO'});
 assert.equal(mentionQuery('@CTO\nhello',10),undefined);
});
test('mention identities survive unrelated edits but disappear when the selected token is edited or removed',()=>{
 assert.deepEqual(selectedMentions('@CTO 请看',[token],[member]),[member.address]);
 const shifted=rebaseMentions('@CTO 请看','请 @CTO 请看',[token]);assert.equal(shifted[0]?.start,2);
 assert.deepEqual(rebaseMentions('@CTO 请看','@CTO 请检查',[token]),[token]);
 for(const text of ['@CEO 请看','CTO 请看','请看',''])assert.deepEqual(rebaseMentions('@CTO 请看',text,[token]),[]);
 assert.deepEqual(selectedMentions('@CTO',[token],[]),[]);
 assert.deepEqual(selectedMentions('@CTO',[],[member]),[]);
 assert.deepEqual(selectedMentions('@CTO',[token,token],[member]),[member.address]);
});
test('agent-authored or unproven mention metadata never selects a user reply target',()=>{
 const message={sender:{kind:'user'},sourceRef:{kind:'aimp_l0',envelope:{mentions:[member.address]}}};assert.deepEqual(groupMentionTargets(message),[member.address]);
 assert.deepEqual(groupMentionTargets({...message,sender:{kind:'agent'}}),[]);
 assert.deepEqual(groupMentionTargets({...message,sourceRef:{kind:'bot_private_message',envelope:message.sourceRef.envelope}}),[]);
});

test('assistant @ uses only shared Agent identities and keeps same-name addresses distinct',async()=>{
 const {aimpChoices,aimpQuery}=await import('../desktop/renderer/src/aimp-mentions.js');
 const a='studio@alpha.aimp.space',b='studio@beta.aimp.space',address='self@home.aimp.space';
 const network={status:'connected' as const,revision:'1',address,handle:'home',directory:{
  contacts:[{handle:'alpha',agents:[a,a]},{handle:'beta',agents:[b]},{handle:'empty',agents:[]}],pending:[{handle:'waiting',canConfirm:true}]}};
 assert.deepEqual(aimpChoices(network,'STUDIO').map(x=>x.address),[a,b]);
 assert.deepEqual(aimpChoices(network,'beta').map(x=>x.address),[b]);
 assert.deepEqual(aimpChoices(network,'waiting'),[]);
 assert.deepEqual(aimpChoices({...network,directory:undefined},''),[]);
 assert.deepEqual(aimpChoices({status:'disconnected',revision:'2'},''),[]);
 assert.deepEqual(aimpQuery('＠studio@b',9),{start:0,end:9,query:'studio@b'});
 assert.equal(aimpQuery(a,a.length),undefined);
 assert.equal(aimpQuery('@studio ',8),undefined);
 assert.deepEqual(aimpQuery('发给 @st 内容',6),{start:3,end:6,query:'st'});
});

test('recent @ suggestions are scoped to a single current connection, expire and never carry permissions',()=>{
 const address='work@peer.aimp.space',self='desk@me.aimp.space';
 const account={status:'connected' as const,handle:'me',address:self,revision:'one'};
 const current=updateMentionDirectory(undefined,{...account,invite:'one-time',directory:{contacts:[
  {handle:'peer',agents:[address,address],grants:[{address,agent:'work',mine:false,peer:'peer',tier:'L3'}]},
  {handle:'quiet',agents:[]},{handle:'me',own:true,agents:[self]}
 ],pending:[{handle:'pending',canConfirm:true}]}},100);
 assert.doesNotMatch(JSON.stringify(current),/one-time|pending|grants|L3/);
 assert.deepEqual(mentionResults(current,'PEER',false,110).choices.map(x=>x.address),[address]);
 assert.match(mentionResults(current,'quiet',false,110).hint,/尚未共享/);
 assert.match(mentionResults(current,'pending',false,110).hint,/没有匹配/);
 const outage={...account,issue:'offline' as const};
 const recent=updateMentionDirectory(current,outage,200);
 assert.equal(recent.status,'recent');
 assert.equal(mentionResults(recent,'work',false,201).action,'重试');
 assert.equal(mentionResults(recent,'work',false,201).revision,account.revision);
 assert.equal(mentionResults(recent,'work',false,201).choices[0]?.address,address);
 const again=updateMentionDirectory(recent,outage,59_999);
 assert.deepEqual(mentionResults(again,'',false,60_100).choices,[]);
 for(const view of [undefined,{...outage,revision:'two'},{...outage,address:'other@me.aimp.space'},
  {...account,issue:'unauthorized' as const},{...account,issue:'invalid' as const},
  {...account,directory:{contacts:[],pending:[]}},{status:'disconnected' as const,revision:'two'},
  {status:'pending' as const,revision:'three',expires:999,code:'x',fingerprint:'f',paused:true}]){
  const gone=updateMentionDirectory(recent,view,300);
  assert.deepEqual(mentionResults(gone,'',false,301).choices,[]);
  assert.equal(mentionResults(gone,'',false,301).revision,undefined);
  assert.deepEqual(mentionResults(updateMentionDirectory(gone,outage,302),'',false,303).choices,[]);
 }
});
