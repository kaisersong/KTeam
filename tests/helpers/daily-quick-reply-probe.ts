import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {dispatchDesktop,type createDesktopAPI} from '../../desktop/semantic-api.js';
import {dailySourceKey,defaultDaily,type DailySource} from '../../src/protocol/assistant-daily.js';
import {recentDirectChatsId} from '../../src/protocol/assistant-daily-types.js';
import {dailyBriefCard,type BriefDelivery} from '../../src/service/assistant-daily-delivery.js';
import {AssistantDailySources} from '../../src/service/assistant-daily-sources.js';
import {EnterpriseConnectors} from '../../src/service/enterprise-connectors.js';
import {MailConnectors} from '../../src/service/mail-connectors.js';
import type {TeamStore} from '../../src/service/team-store.js';

const hash=(text:string)=>createHash('sha256').update(text).digest('hex');

/** Exercise the desktop bridge, private transcript, actual connector child process and persistent receipt together. */
export async function quickReplyProbe(input:{api:ReturnType<typeof createDesktopAPI>;store:TeamStore;modelRoot:string;roomId:string;clickLegacy?:(messageId:string)=>Promise<void>;editInCard?:(messageId:string,text:string)=>Promise<void>;publish:(input:BriefDelivery)=>Promise<string>}){
 const {api,store,modelRoot,roomId,publish}=input;
 const binDir=join(modelRoot,'tools','yzj-cli',process.platform+'-'+process.arch);
 const fixture=join(modelRoot,'reply-fixture.json'),effects=join(modelRoot,'reply-effects.jsonl');
 mkdirSync(binDir,{recursive:true});
 writeFileSync(join(binDir,'yzj-cli'),`#!/usr/bin/env node
const fs=require('node:fs'),args=process.argv.slice(2),cmd=args.slice(0,3).join(' ');
const state=JSON.parse(fs.readFileSync(${JSON.stringify(fixture)},'utf8'));
let data;
if(args[0]==='whoami')data={orgId:'org',openId:state.user};
else if(cmd==='im group recent')data={list:[{groupType:1,groupId:state.chatId,groupName:'测试联系人',lastMsgId:state.messages[0].msgId,lastMsgSendTime:state.at}]};
else if(cmd==='im message list')data={group:{groupId:state.chatId,groupName:'测试联系人'},list:state.messages};
else if(cmd==='calendar event list')data={list:state.events};
else if(cmd==='contact user get')data={list:[{name:'测试主持人',openId:'host-open-id'}]};
else if(cmd==='im message send'){
 fs.appendFileSync(${JSON.stringify(effects)},JSON.stringify(args)+'\\n');
 if(state.loseReceipt)process.exit(1);
 data=undefined;
}else if(args[0]==='--version'){console.log('yzj-cli 0.1.10');process.exit(0);}
else process.exit(1);
console.log(JSON.stringify({success:true,data}));
`,{mode:0o700});
 const user='local-user',at=Date.now()-60000,now=Date.now();
 const message={replyMsgId:'',fromOpenId:'sender',msgId:'inbound',sendTime:at,content:'邀请参加 17:00 的评审会议，请确认是否参会。'};
 const start=now+9*60000,end=start+30*60000;
 const meeting={id:'conflict',title:'项目评审',startTime:start,endTime:end,meetOrganizers:['host-open-id']};
 const outgoing=['林姐，时间收到了。','林姐，材料发你了。'].map((content,index)=>({...message,msgId:'out-'+index,fromOpenId:user,sendTime:at-1000-index,content}));
 const incoming=['大哥，资料到了。','大哥，周一见。'].map((content,index)=>({...message,msgId:'earlier-'+index,sendTime:at-2000-index,content}));
 const state={at,user,chatId:'original-chat',messages:[message,...outgoing,...incoming],loseReceipt:false,events:[meeting,{...meeting,id:'other',title:'另一个会议',meetOrganizers:[]}]};
 const update=()=>writeFileSync(fixture,JSON.stringify(state));
 const sent=()=>existsSync(effects)?readFileSync(effects,'utf8').trim().split('\n').map(line=>JSON.parse(line) as string[]):[];
 update();
 const enterprise=new EnterpriseConnectors({configRoot:modelRoot});
 const sources=new AssistantDailySources(new MailConnectors(),enterprise);
 const account=hash(JSON.stringify(['org',user])),revision=hash(JSON.stringify(['org',user,null]));
 const chats:DailySource={kind:'yzj-message',id:recentDirectChatsId,label:'近期单聊',account,revision};
 const calendar:DailySource={...chats,kind:'yzj-calendar',id:'calendar',label:'日历'};
 store.setState('assistant-daily-plan',{revision:17,changedAt:now,skips:[],config:{...defaultDaily('UTC'),sources:[chats,calendar]}});
 const signal=AbortSignal.timeout(30000);
 const makeCard=async(source:DailySource)=>{
  const scan=await sources.scan(source,at-60000,now,'UTC',signal);
  const item=scan.items[0]!;
  store.setState('assistant-daily-source:'+hash(dailySourceKey(source)),{at:now,coverage:{source,state:'partial',from:at,checkedAt:now},items:scan.items});
  const id='assistant-daily-message-'+hash(item.id);
  const card=dailyBriefCard({id,title:'收件测试',items:[item],timeZone:'UTC',redact:text=>text,evidence:new Map(),coverage:[]})!;
  const messageId=await publish({kind:'message-notice',id,roomId,body:'测试提醒 '+item.title,card,deadline:Date.now()+60000,guard:async()=>{}});
  const action={messageId,itemId:item.id,choice:0};
  const reply=card.brief!.attention[0]?.reply??card.brief!.agenda[0]?.reply;
  assert.ok(reply);
  return {item,action,reply};
 };
 try{
  const chat=await makeCard(chats),event=await makeCard(calendar);
  assert.equal(sent().length,0);
  assert.equal(chat.item.originalId,'inbound');
  const send=(args:unknown)=>dispatchDesktop(api,'sendDailyReply',[args]) as Promise<{status:string;text:string}>;
  await assert.rejects(send({...chat.action,recipient:'injected'}));
  await assert.rejects(send({...chat.action,itemId:event.item.id}),/daily_reply_changed/);
  const change=(nickname:string,expectedRevision:number)=>api.setDailyReplyAddress({messageId:chat.action.messageId,itemId:chat.item.id,nickname,expectedRevision});
  assert.equal(chat.reply.address?.suggestion,'林姐');
  await assert.rejects(api.setDailyReplyAddress({messageId:chat.action.messageId,itemId:event.item.id,nickname:'新称呼',expectedRevision:0}),/daily_reply_changed/);
  await assert.rejects(api.setDailyReplyAddress({...chat.action,nickname:'新称呼',expectedRevision:0,peerId:'other'}),/daily_invalid_input/);
  assert.equal((await change('测试联系人',0)).reply.address.revision,0);
  assert.equal(store.stateEntries('assistant-contact-address:').length,0);
  state.user='changed';update();
  await assert.rejects(change('林姐',0),/daily_source_unavailable/);
  await assert.rejects(send(chat.action),/daily_source_unavailable|daily_reply_changed/);
  state.user=user;state.messages.push({...message,msgId:'already-answered',fromOpenId:user,sendTime:now});update();
  await assert.rejects(send(chat.action),/daily_reply_changed/);
  state.messages.pop();update();
  assert.equal(sent().length,0);
  const saved=await change('林姐',0);
  assert.equal(saved.reply.address.nickname,'林姐');
  assert.equal(saved.reply.choices[1],'林姐，'+chat.reply.choices[1]);
  assert.ok((await change('阿林',0)).conflict);
  await assert.rejects(send(chat.action),/daily_address_changed/);
  // A different reminder for the same person inherits the name in its rendered preview.
  state.messages[0]={...message,msgId:'new-inbound'};update();
  const later=await makeCard(chats);
  const historyWithName=await api.conversationHistory({roomId,tail:true});
  const laterView=historyWithName.messages.find((row:any)=>row.messageId===later.action.messageId).assistantDailyCard.brief.attention[0].reply;
  assert.equal(laterView.choices[1],saved.reply.choices[1]);
  const sendChoice={...later.action,choice:1,addressRevision:laterView.address.revision};
  const requests=await Promise.all([send(sendChoice),send(sendChoice)]);
  assert.ok(requests.some(result=>result.status==='sent'));
  assert.deepEqual(sent(),[['im','message','send','--group-id','original-chat','--reply-msg-id','new-inbound','--msg-type','text','--content',saved.reply.choices[1]]]);
  const replay=await send(later.action);
  assert.deepEqual(replay,{status:'sent',text:saved.reply.choices[1]});
  meeting.meetOrganizers[0]='changed-host';update();
  await assert.rejects(send(event.action),/daily_reply_changed/);
  meeting.meetOrganizers[0]='host-open-id';state.loseReceipt=true;update();
  const uncertainText='任老师，这次我无法参加。';
  assert.equal((await send({...event.action,editedText:uncertainText})).status,'unconfirmed');
  assert.equal((await send({...event.action,choice:1})).status,'unconfirmed');
  assert.deepEqual(sent()[1],['im','message','send','--to-open-id','host-open-id','--msg-type','text','--content',uncertainText]);
  assert.equal(sent().length,2);
  assert.equal(store.stateEntries('assistant-contact-address:').length,1);
  const history=await api.conversationHistory({roomId,tail:true});
  assert.deepEqual(history.messages.find((row:any)=>row.messageId===later.action.messageId).assistantDailyCard.brief.attention[0].reply.receipt,replay);
  state.loseReceipt=false;
  state.messages[0]={...message,msgId:'trial-request',content:'请问产品有试用版本了吗？我想申请试用，看看能否用于英语访谈。'};
  update();
  const snapshot=await sources.scan(chats,at-60000,now,'UTC',signal);
  const item=snapshot.items[0]!;
  const older={...item,replyTarget:undefined};
  // An older card can contain the same display name from another source revision.
  const other={...older,source:{...chats,revision:'revoked'}};
  const id='assistant-daily-brief:legacy-evening';
  const card=dailyBriefCard({id,title:'测试晚报',items:[older,other],timeZone:'UTC',redact:text=>text,evidence:new Map(),coverage:[]})!;
  const [row,unmatched]=card.brief!.attention;
  assert.ok(row&&unmatched&&!row.reply&&!unmatched.reply);
  row.next=['可选回复  我核对后再确认 / 请先把相关材料发我'];
  const messageId=await publish({id,roomId,body:'测试晚报 · 两项待处理',card,deadline:Date.now()+60000,guard:async()=>{}});
  const receiptKey='assistant-daily-card:'+messageId;
  const published=store.state<{replyFormat?:1}>(receiptKey)!;
  delete published.replyFormat;
  store.setState(receiptKey,published);
  const snapshotKey='assistant-daily-source:'+hash(dailySourceKey(chats));
  store.setState(snapshotKey,{at:now,waterline:now,coverage:{source:chats,state:'partial',from:at-60000,checkedAt:now},items:[older],
   recentCursors:{[hash(JSON.stringify([chats.account,'original-chat']))]:{lastId:'inbound',itemId:item.id,triageVersion:3}}});
  const legacy={messageId,itemId:item.id,choice:0,addressRevision:1};
  const readLegacy=async()=>(await api.conversationHistory({roomId,tail:true})).messages.find((m:any)=>m.messageId===messageId).assistantDailyCard;
  assert.equal((await readLegacy()).restoreReplies,true);
  await assert.rejects(api.sendDailyReply(legacy),/daily_reply_changed/);
  await assert.rejects(api.restoreDailyReplies({messageId:chat.action.messageId}),/daily_reply_changed/);
  await assert.rejects(api.restoreDailyReplies({messageId,roomId:'another-room'}),/daily_invalid_input/);
  if(input.clickLegacy)await input.clickLegacy(messageId);
  else{
   const {replies}=await api.restoreDailyReplies({messageId});
   assert.deepEqual(Object.keys(replies),[row.id]);
   const preview=replies[row.id].choices[0];
   assert.match(preview,/能否安排试用/);
   assert.equal(sent().length,2);
   assert.deepEqual(await api.sendDailyReply(legacy),{status:'sent',text:preview});
  }
  const restored=(await readLegacy()).brief.attention;
  assert.equal(restored[1].reply,undefined);
  assert.equal(restored[0].next.some((line:string)=>line.startsWith('可选回复')),false);
  assert.equal(restored[0].reply.receipt.status,'sent');
  assert.equal(restored[0].reply.receipt.text,restored[0].reply.choices[0]);
  assert.deepEqual(sent()[2],['im','message','send','--group-id','original-chat','--reply-msg-id','trial-request','--msg-type','text','--content',restored[0].reply.receipt.text]);
  assert.equal((await api.sendDailyReply(legacy)).status,'sent');
  assert.equal(sent().length,3);
  state.messages[0]={...message,msgId:'edit-me'};update();
  const edit=await makeCard(chats);
  const editedText='许老师，我周四可以参加。\n请把地点发我。';
  const editAction={...edit.action,editedText,addressRevision:1};
  for(const invalid of ['   ','x'.repeat(2001),'bad\0text']){
   await assert.rejects(api.sendDailyReply({...editAction,editedText:invalid}),/daily_invalid_input/);
  }
  if(input.editInCard)await input.editInCard(edit.action.messageId,editedText);
  else assert.deepEqual(await api.sendDailyReply(editAction),{status:'sent',text:editedText});
  assert.deepEqual(await api.sendDailyReply({...editAction,editedText:'另一条'}),{status:'sent',text:editedText});
  assert.deepEqual(sent()[3],['im','message','send','--group-id','original-chat','--reply-msg-id','edit-me','--msg-type','text','--content',editedText]);
  state.messages[0]={...message,msgId:'after-edited'};update();
  const readOffer=async(messageId:string)=>(await api.conversationHistory({roomId,tail:true})).messages.find((m:any)=>m.messageId===messageId).assistantDailyCard.brief.attention[0].reply;
  const next=await makeCard(chats);
  assert.ok((await readOffer(next.action.messageId)).choices[0].startsWith('许老师，'));
  // The assistant can also learn from its owner's delivered direct reply while there is no open reminder.
  state.chatId='second-chat';
  const external={...message,fromOpenId:'second-peer',msgId:'external-question'};
  state.messages=[{...message,fromOpenId:user,msgId:'delegated',sendTime:at+1,replyMsgId:external.msgId,content:'乔老师，周四见。'},external];
  update();await api.refreshDailyWork();
  state.messages.unshift({...external,msgId:'next-question',sendTime:at+2});update();
  const second=await makeCard(chats);
  assert.ok((await readOffer(second.action.messageId)).choices[0].startsWith('乔老师，'));
  assert.ok((await readOffer(next.action.messageId)).choices[0].startsWith('许老师，'));
  assert.equal(sent().length,4);
  return {event:event.action,chat:later.action,original:chat.action,legacy,edit:editAction,next:next.action,count:()=>sent().length};
 }finally{await enterprise.close();}
}
