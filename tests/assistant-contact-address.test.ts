import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {DailyItem} from '../src/protocol/assistant-daily-types.js';
import {replacedReplySalutation} from '../src/protocol/assistant-daily-card.js';
import {dailyQuickReply} from '../src/service/assistant-daily-replies.js';
import {changeContactAddress,openingContactAddress,rememberObservedAddress,personalizedReply,suggestedContactAddress} from '../src/service/assistant-contact-address.js';
import {assistantDailyCardForMessage,rememberAssistantDailyCard} from '../src/service/assistant-daily-card-receipts.js';
import {TeamStore} from '../src/service/team-store.js';

test('learns distinct opening salutations from corroborated outgoing messages',()=>{
 const suggest=(texts:string[],name='林云')=>suggestedContactAddress(texts.map((text,id)=>({id:String(id),text})),name);
 assert.equal(suggest(['林姐，收到','林姐，谢谢']),'林姐');
 assert.equal(suggest(['林姐，收到','林姐，谢谢'],'林姐'),undefined);
 assert.equal(suggest(['林姐，收到','林姐，收到'],'其他人'),undefined);
 assert.equal(suggest(['林姐，收到','林姐，谢谢','阿云，麻烦你']),undefined);
 assert.equal(suggest(['林姐，收到']),'林姐');
 assert.equal(suggest(['知远，材料收到了。'],'顾知远'),'知远');
 assert.equal(suggest(['知远，材料收到了。'],'欧阳知远'),'知远');
 assert.equal(suggest(['知远，材料收到了。'],'顾思源'),undefined);
 assert.equal(suggest(['明天，材料会发来。'],'顾明天'),undefined);
 assert.equal(suggestedContactAddress([{id:'m',text:'山竹你好，材料到了。',toPeer:true}],'林云'),'山竹');
 for(const text of ['谢谢，明天见','哈哈，这次我来','嗯嗯，周五见','请汇总，晚点看','我和周总，稍后到','请问林姐，时间确定了吗？','阿云说“林姐，收到”','大家好，谢谢'])assert.equal(openingContactAddress(text,'林云'),undefined);
 assert.equal(suggest(['她说“林姐，收到”','收到，谢谢']),undefined);
});

test('recognizes a replaced opening nickname across subsequent body edits',()=>{
 const edited=replacedReplySalutation('小林，周五见。','山竹，周五见。');
 assert.equal(edited,'山竹');
 assert.equal(openingContactAddress('山竹，改到周一。','林云',edited),'山竹');
 assert.equal(openingContactAddress('收到，改到周一。','林云',edited),undefined);
 assert.equal(openingContactAddress('收到，周五见。','林云','收到'),undefined);
 assert.equal(replacedReplySalutation('小林，周五见。','收到，改到周一。'),undefined);
});

test('contact preferences use the private room, provider account and peer identity while preserving the recipient',()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-address-')),store=new TeamStore(root);
 const item:DailyItem={source:{kind:'yzj-message',id:'recent-direct-chats-30',account:'account',revision:'v1',label:'单聊'},
  id:'item',originalId:'incoming',title:'Alice',detail:'需要回复',urgent:true,observedAt:1,
  replyTarget:{kind:'direct',name:'Alice',id:'conversation',peerId:'peer'},
  messageAttention:{kind:'reply',group:'Alice',at:1,text:'请问时间？'}};
 const offer=(input:DailyItem)=>dailyQuickReply(input,text=>text,'UTC')!;
 try{
  const named=offer({...item,replyTarget:{...item.replyTarget!,name:'顾知远',peerId:'second-peer'}});
  const scope='restored-room',sentText='知远，麻烦核对时间。';
  const row={id:'a',label:'待回复',title:'顾知远',detail:'',next:[],urgent:false,state:{handled:false,revision:0},reply:named};
  const message={messageId:'old',text:'提醒',roomId:scope,sender:{kind:'agent',logicalAgentId:'bot'},sourceRef:{kind:'aimp_reply',taskRef:'task'}};
  rememberAssistantDailyCard(store,'old',scope,'bot','task','提醒',{artifactId:'card',content:'',brief:{title:'',agenda:[],attention:[row],notes:[],coverage:[]}});
  const receiptKey='assistant-daily-reply:'+scope+':'+named.key;
  const restored=()=>assistantDailyCardForMessage(store,message)?.brief?.attention[0]?.reply;
  store.setState(receiptKey,{status:'unconfirmed',text:sentText});
  assert.equal(restored()?.address?.nickname,undefined);
  store.setState(receiptKey,{status:'sent',text:sentText});
  assert.equal(restored()?.address?.nickname,'知远');
  assert.equal(personalizedReply(store,scope,named).choices[0],'知远，'+named.choices[0]);
  changeContactAddress(store,scope,named,'',1);
  assert.equal(restored()?.address?.nickname,undefined);
  const original=offer(item);
  const save=(value:string,revision:number)=>changeContactAddress(store,'room',original,value,revision);
  assert.equal(save(' ＡＬＩＣＥ ',0).reply.address?.nickname,undefined);
  assert.equal(store.stateEntries('assistant-contact-address:room:').length,0);
  assert.throws(()=>save('林姐\n@all',0),/daily_address_invalid/);
  assert.equal(save('小林',0).reply.choices[0],'小林，'+original.choices[0]);
  assert.equal(personalizedReply(store,'room',original).recipient,original.recipient);
  const withTarget=(target:NonNullable<DailyItem['replyTarget']>)=>personalizedReply(store,'room',offer({...item,replyTarget:target}));
  assert.equal(withTarget({...item.replyTarget!,id:'new-chat'}).address?.nickname,'小林');
  assert.equal(withTarget({...item.replyTarget!,peerId:'other'}).address?.nickname,undefined);
  assert.equal(withTarget({...item.replyTarget!,kind:'group'}).address,undefined);
  assert.equal(withTarget({...item.replyTarget!,peerId:undefined}).address,undefined);
  assert.equal(personalizedReply(store,'other-room',original).address?.nickname,undefined);
  const other=offer({...item,source:{...item.source,account:'other-account'}});
  assert.equal(personalizedReply(store,'room',other).address?.nickname,undefined);
  const organizer=offer({...item,source:{...item.source,kind:'yzj-calendar'},deadline:2,calendarEnd:3,detail:'会议 · 冲突 例会',
   replyTarget:{kind:'organizer',id:'peer',name:'Alice'}});
  assert.equal(personalizedReply(store,'room',organizer).address?.nickname,'小林');
  assert.equal(save('Alice',1).reply.address?.nickname,undefined);
  rememberObservedAddress(store,'room','account','peer','小林');
  assert.equal(save('过期称呼',1).conflict,true);
  assert.deepEqual(personalizedReply(store,'room',original).choices,original.choices);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
