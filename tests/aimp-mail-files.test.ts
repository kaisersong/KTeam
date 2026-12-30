import assert from 'node:assert/strict';
import {readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import {inlineFileBytes,maxMailFileBytes} from '../src/protocol/aimp-mail-files.js';
import {batch,inlineFields,receivedInline} from '../src/service/aimp-mail-wire.js';
import {envelope} from '../src/service/aimp-message.js';
import {mailPeers} from './helpers/aimp-mail-peers.js';

const id=()=>randomBytes(16).toString('hex');
const item=(name='说明.md',value='附件内容\n第二行')=>({name,data:Buffer.from(value).toString('base64')});
const upload=(...items:ReturnType<typeof item>[])=>({id:id(),items:items.length?items:[item()]});
async function setup(t:TestContext){
 const peers=await mailPeers();
 t.after(peers.close);
 return peers;
}

test('signed reply files survive a lost ACK, restart and duplicate delivery without exposing bytes in history',async t=>{
 const {first,second,log,ack,control}=await setup(t);
 const files=upload(item(),item('note.txt','ok'));
 const request={action:'send',body:'请核对附件',thread:'case_a',files,fileBinding:await first.review()};
 const result=await first.request(request);
 assert.equal(result.attachmentStatus,'sent');
 assert.equal(result.last?.status,'waiting');
 assert.equal(first.host.conversation().outgoing[0]?.files?.length,2);
 assert.equal(JSON.stringify(first.host.conversation()).includes(item().data),false);
 await assert.rejects(first.request(request),/aimp_file_already_submitted/);
 control.loseAck=true;
 const rows=await second.scan(),mail=rows[0]!;
 assert.equal(ack.size,0);assert.equal(rows.length,1);
 assert.equal(mail.body,request.body);assert.equal(mail.thread,request.thread);
 assert.deepEqual(mail.files?.map(f=>f.name),files.items.map(f=>f.name));
 const copy={mail:mail.id,name:item().name,sha256:mail.files![0]!.sha256};
 assert.throws(()=>first.host.fileCopy(copy));
 assert.throws(()=>second.host.fileCopy({...copy,name:'unrelated.txt'}));
 assert.throws(()=>second.host.fileCopy({...copy,path:'/tmp/denied'}));
 assert.equal(second.host.fileCopy(copy).data,item().data);
 await second.restart();await first.restart();
 control.loseAck=false;
 assert.deepEqual(await second.scan(),rows);
 assert.equal(ack.size,1);
 assert.equal(second.host.fileCopy(copy).data,item().data);
 assert.equal((await first.request({action:'read'})).last?.status,'delivered');
 await assert.rejects(first.request(request),/aimp_file_already_submitted/);
 log.push({...log[0]!,id:'msg_reused'});
 assert.equal((await second.scan()).length,1);assert.equal(ack.size,1);
 assert.equal(first.insights().activities.sent,1);
 assert.equal(first.insights().activities.accepted,1);
 assert.equal(second.insights().activities.received,1);
 assert.deepEqual(second.insights().work,[]);
 for(const peer of [first,second]){
  const view=peer.insights();
  assert.equal(view.usage.requests,0);
  for(const marker of [request.body,files.id,item().name,item().data,mail.id,copy.sha256])
   assert.ok(!JSON.stringify(view).includes(marker));
 }
});

test('tracked chat and task replies retain the exact parent, one text reply, and a separate signed attachment',async t=>{
 const {first,second,log,ack}=await setup(t);
 for(const act of ['chat','propose']){
  const before=log.length;
  await first.request({action:'send',act,body:'请回复',waitId:'w_'+id()});
  const parent=log[before]!.envelope.payload;
  const mail=(await second.scan()).find(m=>m.innerId===parent.id);
  assert.ok(mail);
  const args={action:'send',act:act==='chat'?'chat':'deliver',body:'已核对',replyTo:mail.innerId,
   thread:mail.thread,files:upload(),fileBinding:await second.review()};
  await assert.rejects(second.request({...args,thread:'other'}),/aimp_reply_unsupported/);
  assert.equal(log.length,before+1);
  const result=await second.request(args);
  assert.equal(result.attachmentStatus,'sent');
  const file=log[before+1]!.envelope.payload,text=log[before+2]!.envelope.payload;
  assert.equal(file.thread_id,parent.thread_id);
  assert.equal(file.reply_to,undefined);
  assert.ok('inline_attachments' in file);
  assert.equal('inline_attachments' in text,false);
  assert.equal(text.reply_to,parent.id);assert.equal(text.body,args.body);
  const incoming=await first.scan();
  assert.equal(incoming.filter(m=>m.thread===mail.thread&&m.files).length,1);
  assert.equal(incoming.filter(m=>m.replyTo===mail.innerId).length,1);
  assert.equal(ack.size,log.length);
 }
 // Each of the two replies has a separate file envelope and a text envelope.
 assert.equal(second.insights().activities.sent,4);
 assert.equal(first.insights().activities.received,4);
 assert.equal(second.insights().activities.received,2);
});

test('only the reviewed peer and current bilateral grant can send files, and invalid posts never trigger work',async t=>{
 const {first,second,log,ack,control}=await setup(t);
 const args={action:'send',body:'文件',files:upload(),fileBinding:await first.review()};
 await assert.rejects(first.request({...args,revision:'stale'}),/aimp_stale/);
 await assert.rejects(first.request({...args,act:'propose'}));
 await assert.rejects(first.request({...args,waitId:'w_'+id()}));
 await assert.rejects(first.request({...args,body:'AIMP-ATTACH/1\nbody'}));
 await assert.rejects(first.request({...args,files:upload(item('AIMP-receive.json'))}));
 control.tier='L1';
 await assert.rejects(first.request(args),/aimp_permission_required/);
 await assert.rejects(second.review(),/aimp_permission_required/);
 control.tier='L2';control.rotate=true;
 await assert.rejects(first.request(args),/aimp_stale/);
 control.rotate=false;
 assert.equal(control.attempts,0);
 await first.request(args);
 const e=log[0]!.envelope;
 const bad={...e,payload:{...e.payload,body:'tampered'}};
 log.push({id:'msg_bad',status:'waiting',envelope:bad});
 for(const act of ['propose','request'] as const){
  const illegal=envelope(first.user,second.user.address,'no action',new Date().toISOString(),undefined,act,
   {files:inlineFields(batch(upload()).files)});
  log.push({id:'msg_'+act,status:'waiting',envelope:illegal});
 }
 control.tier='L1';
 assert.equal((await second.scan()).length,0);
 assert.equal(second.insights().activities.received,0);
 control.tier='L2';
 assert.equal((await second.scan()).length,1);
 assert.equal(second.insights().activities.received,1);
 assert.equal(first.insights().activities.sent,1);
 assert.deepEqual([...ack],['msg_1']);
});

test('a lost or refused file submission cannot auto-resend or silently advance a tracked reply',async t=>{
 const {first,second,log,control}=await setup(t);
 await first.request({action:'send',body:'请核对',waitId:'w_'+id()});
 const [parent]=await second.scan();assert.ok(parent?.innerId);
 const args={action:'send',body:'结果',thread:parent.thread,replyTo:parent.innerId,files:upload(),fileBinding:await second.review()};
 control.reject=2;
 assert.equal((await second.request(args)).attachmentStatus,'rejected');
 assert.equal(log.length,1);
 control.drop=3;
 const retry={...args,files:upload()};
 const result=await second.request(retry);
 assert.equal(result.attachmentStatus,'unknown');
 assert.equal(log.length,2);
 await second.restart();await second.scan();
 await assert.rejects(second.request(retry),/aimp_file_already_submitted/);
 assert.equal(control.attempts,3);
 assert.equal(second.host.conversation().outgoing.at(-1)?.status,'unknown');
 assert.ok(!log.some(m=>m.envelope.payload.reply_to));
 const {sent,accepted,rejected,uncertain}=second.insights().activities;
 assert.deepEqual({sent,accepted,rejected,uncertain},{sent:2,accepted:0,rejected:1,uncertain:1});
});

test('failed second message leaves a separate file receipt, no automatic resend and no duplicate after restart',async t=>{
 const {first,second,log,control}=await setup(t);
 await first.request({action:'send',body:'答复',waitId:'w_'+id()});
 const [parent]=await second.scan();assert.ok(parent?.innerId);
 control.reject=3;
 const args={action:'send',body:'附件结果',replyTo:parent.innerId,files:upload(),fileBinding:await second.review()};
 const result=await second.request(args);
 assert.equal(result.attachmentStatus,'sent');assert.equal(result.last?.status,'rejected');
 assert.equal(log.length,2);
 await second.restart();
 await assert.rejects(second.request(args),/aimp_file_already_submitted/);
 assert.equal(control.attempts,3);
 const rows=await first.scan();
 assert.equal(rows.length,1);assert.equal(rows[0]?.files?.[0]?.name,item().name);
 assert.ok(!rows[0]?.replyTo);
 assert.equal(second.insights().activities.accepted,1);
 assert.equal(second.insights().activities.rejected,1);
 assert.equal(first.insights().activities.received,1);
});

test('large replies require an explicit short-lived receiver and a signed direct storage receipt',async t=>{
 const {first,second,log,ack}=await setup(t);
 const files=upload(item('notes.txt','z'.repeat(inlineFileBytes+1)));
 const args={action:'send',body:'附件：notes.txt',files,fileBinding:await first.review()};
 await assert.rejects(first.request(args),/aimp_receive_card_required/);
 assert.equal(log.length,0);
 const offered=await second.request({action:'allowFiles',id:id(),fileBinding:await second.review()});
 assert.equal(offered.attachmentStatus,'sent');
 const listener=second.host.conversation().receiving;
 assert.ok(listener&&listener.expires>Date.now()&&listener.expires<=Date.now()+600000);
 await first.scan();
 const card=first.host.conversation().cards?.[0];
 assert.ok(card&&card.id===listener.id);
 assert.equal(second.insights().activities.sent,0,'a temporary receive card is not a business message');
 assert.equal(first.insights().activities.received,0);
 const sent=await first.request({...args,files:{...files,card:card.id}});
 assert.deepEqual(sent.transfers?.map(t=>[t.state,t.route]),[['received','local']]);
 assert.equal(sent.attachmentStatus,'sent');
 assert.ok('artifacts' in log[1]!.envelope.payload);
 assert.equal(JSON.stringify(log).includes(files.items[0]!.data),false);
 await second.request({action:'stopFiles',id:listener.id});
 assert.equal(second.host.conversation().receiving,undefined);
 await second.restart();
 const mail=(await second.scan())[0]!;
 assert.equal(ack.size,2);
 assert.equal(second.insights().activities.received,1);
 assert.equal(first.insights().activities.sent,1);
 assert.equal(first.insights().activities.accepted,1);
 const file=mail.files![0]!;
 const argsCopy={mail:mail.id,name:file.name,sha256:file.sha256};
 assert.equal(second.host.fileCopy(argsCopy).data,files.items[0]!.data);
 const home=join(second.dir,'aimp-mail');
 const stored=join(home,readdirSync(home)[0]!,'received',sent.transfers![0]!.id!,'content');
 writeFileSync(stored,'x'.repeat(inlineFileBytes+1));
 assert.throws(()=>second.host.fileCopy(argsCopy));
 assert.equal(second.host.conversation().receiving,undefined);
 await assert.rejects(second.request({action:'stopFiles',id:listener.id}),/aimp_stale/);
});

test('file names, MIME, transport digests, byte and count limits, and credential-like text fail closed',()=>{
 for(const name of ['../secret.txt','x.exe','file\u202e.md','NUL.txt',' .txt','x/name.txt']){
  assert.throws(()=>batch(upload(item(name))));
 }
 assert.throws(()=>batch(upload(item('a.txt',''))));
 assert.throws(()=>batch(upload(item('a.txt','password=not-a-password'))),/aimp_file_sensitive/);
 assert.throws(()=>batch(upload(item('a.txt'),item('A.txt'))));
 assert.throws(()=>batch(upload(...[1,2,3,4,5].map(i=>item(i+'.md')))));
 assert.throws(()=>batch({...upload(item('a.txt','a'.repeat(maxMailFileBytes+1))),card:'a'.repeat(64)}));
 const fields=inlineFields(batch(upload()).files);
 assert.ok('inline_attachments' in fields);
 const [wire]=fields.inline_attachments;
 for(const change of [{sha256:'0'.repeat(64)},{byte_length:0},{media_type:'image/gif'},{source_level:'owner'},{content_b64:'@@@'}])
  assert.throws(()=>receivedInline([{...wire,...change}]));
})
