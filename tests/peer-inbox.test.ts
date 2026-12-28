import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,rmSync} from 'node:fs';
import {privateTempDir} from './helpers/private-temp.js';
import {createAimpReceiver,normalizeAimpMessage} from '../runtime-core/src/platform/mcp/aimp-message.js';
import {PeerInbox,PeerInboxWorker,PEER_MAIL_TITLE,peerMailAttentionKey,peerMailPreview} from '../src/service/peer-inbox.js';
import {attentionLevel} from '../src/service/attention-level.js';
import {admitAttention} from '../src/service/attention-gate.js';
import {listAttentionInbox} from '../src/service/attention-inbox.js';
import {InboxState,inboxChangeItems,projectInbox} from '../src/service/inbox.js';
import {TeamStore} from '../src/service/team-store.js';

const payload=(id:number|string)=>({event_id:'e'+id,envelope_id:'m'+id,from:'peer-a',to:'bot-a',act:'inform',thread_id:'t',body:'hello '+id,received_at:'2026-01-01T00:00:00Z'});
const event=(id:number|string)=>normalizeAimpMessage('bridge',payload(id))!;
async function until(check:()=>boolean|Promise<boolean>,ms=5000){
 const deadline=Date.now()+ms;
 for(;;){
  if(await check())return;
  if(Date.now()>deadline)throw Error('condition_timeout');
  await new Promise(resolve=>setTimeout(resolve,5));
 }
}

test('durable peer inbox dedups by envelope_id or event_id across restart and stores one L1 notice',()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-peer-inbox-'));
 let inbox=new PeerInbox(root);
 try{
  const first=inbox.claim(event(1),'session-a');assert.equal(first.created,true);
  assert.equal(inbox.claim(event(1),'session-a').created,false);
  assert.equal(inbox.claim(normalizeAimpMessage('bridge',{...payload(1),event_id:'other-event'})!,'session-a').created,false);
  assert.equal(inbox.claim(normalizeAimpMessage('bridge',{...payload(1),envelope_id:'other-envelope'})!,'session-b').created,false);
  inbox.close();inbox=new PeerInbox(root);
  assert.equal(inbox.claim(event(1),'session-a').created,false);
  const items=inbox.listInboxItems();
  assert.equal(items.length,1);
  const item=items[0]!;
  assert.equal(item.title,'收到外部来信');
  assert.equal(PEER_MAIL_TITLE,'收到外部来信');
  assert.equal(item.attentionLevel,'L1');
  assert.equal(item.kind,'peer_mail');
  assert.equal(item.from,'peer-a');
  assert.equal(item.act,'inform');
  assert.equal(item.preview,'hello 1');
  assert.equal(item.status,'pending');
  // No approval, execution or notification classification is attached to peer mail.
  assert.equal('decision' in item,false);assert.equal('approval' in item,false);assert.equal('autoExecute' in item,false);
 }finally{inbox.close();rmSync(root,{recursive:true,force:true});}
});

test('peer mail projects on the inbox as an additive read/delete collection without approvals',()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-peer-inbox-view-'));
 const store=new TeamStore(root),inbox=new PeerInbox(root);
 try{
  const claimed=inbox.claim(event(1),'session-a');inbox.markPending(claimed.row.id);inbox.markMemoryWritten(claimed.row.id);inbox.markAttentionCreated(claimed.row.id);inbox.markAccepted(claimed.row.id);
  const state=new InboxState(store),source=()=>({peerMails:inbox.listInboxItems()});
  let view=projectInbox(state,source());
  assert.equal(view.peerMails.length,1);assert.equal(view.unreadCount,1);
  assert.equal(view.peerMails[0].title,'收到外部来信');assert.equal(view.peerMails[0].attentionLevel,'L1');assert.equal(view.peerMails[0].status,'accepted');
  assert.deepEqual(view.approvals,[]);assert.equal(view.activeApprovalCount,0);
  const receipt=view.peerMails[0].inbox;assert.equal(receipt.kind,'peer_mail');
  assert.equal(state.change({action:'read',items:[receipt]},inboxChangeItems(state,source())).changed,1);
  assert.equal(projectInbox(state,source()).unreadCount,0);
  const latest=projectInbox(state,source()).peerMails[0].inbox;
  assert.equal(state.change({action:'delete',items:[latest]},inboxChangeItems(state,source())).changed,1);
  view=projectInbox(state,source());
  assert.equal(view.peerMails.length,0);assert.equal(view.unreadCount,0);
  // Deleting the notice never forgets the durable dedup record.
  assert.equal(inbox.claim(event(1),'session-a').created,false);
  assert.equal(inbox.listInboxItems().length,1);
  assert.equal(peerMailPreview('<untrusted_peer from="a" auto_execute="false">hi &amp; bye</untrusted_peer>'),'hi & bye');
 }finally{inbox.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('queue pressure defers durably instead of dropping and drains when capacity frees',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-peer-inbox-queue-'));
 const inbox=new PeerInbox(root);
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
 const writes:string[]=[],notified:string[]=[];
 try{
  const worker=new PeerInboxWorker({store:inbox,sessionId:'session-a',limit:1,
   writeMemory:async body=>{writes.push(body);if(writes.length===1)await gate;},
   onPeerMessage:message=>{notified.push(message.eventId!);},
  });
  await worker.accept(event(1));
  await worker.accept(event(2));
  const deferred=inbox.ready('session-a',Date.now(),10).find(row=>row.eventId==='e2');
  assert.ok(deferred,'capacity pressure stores the message durably');
  assert.equal(deferred!.status,'deferred');
  assert.equal(inbox.listInboxItems().length,2,'deferred mail is still visible as an inbox notice');
  release();
  await until(async()=>inbox.listInboxItems().every(item=>item.status==='accepted'));
  assert.deepEqual(writes.sort(),['<untrusted_peer from="peer-a" auto_execute="false">hello 1</untrusted_peer>','<untrusted_peer from="peer-a" auto_execute="false">hello 2</untrusted_peer>']);
  assert.deepEqual(notified.sort(),['e1','e2']);
  await worker.close();
 }finally{release?.();inbox.close();rmSync(root,{recursive:true,force:true});}
});

test('deferred rows from a previous run drain when the session opens again',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-peer-inbox-restart-'));
 let inbox=new PeerInbox(root);
 const writes:string[]=[],notified:string[]=[];
 try{
  const claim=inbox.claim(event(1),'session-a',{deferred:true});assert.equal(claim.row.status,'deferred');
  inbox.close();inbox=new PeerInbox(root);
  const worker=new PeerInboxWorker({store:inbox,sessionId:'session-a',writeMemory:async body=>{writes.push(body);},onPeerMessage:message=>{notified.push(message.eventId!);}});
  worker.drain();
  await until(()=>inbox.get(claim.row.id)?.status==='accepted');
  assert.equal(writes.length,1);assert.deepEqual(notified,['e1']);
  const row=inbox.get(claim.row.id)!;assert.ok(row.memoryWrittenAt);assert.ok(row.attentionCreatedAt);
  await worker.close();
 }finally{inbox.close();rmSync(root,{recursive:true,force:true});}
});

test('failed memory or attention writes stay retryable and never duplicate side effects',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-peer-inbox-retry-'));
 let clock=Date.now();const now=()=>clock;
 const inbox=new PeerInbox(root,now);
 let writes=0;const notified:string[]=[];let failMemory=1;let failAttention:string|undefined='e2';
 const worker=new PeerInboxWorker({store:inbox,sessionId:'session-a',now,
  writeMemory:async ()=>{writes++;if(failMemory===writes)throw Error('memory_write_failed');},
  onPeerMessage:message=>{if(failAttention===message.eventId){failAttention=undefined;throw Error('attention_failed');}notified.push(message.eventId!);},
 });
 try{
  await worker.accept(event(1));
  await until(()=>inbox.listInboxItems().find(item=>item.eventId==='e1')?.status==='failed');
  let first=inbox.listInboxItems().find(item=>item.eventId==='e1')!;
  assert.equal(first.status,'failed');assert.equal(first.memoryWritten,false);assert.equal(first.attentionCreated,false);assert.equal(first.attempts,1);
  assert.equal(inbox.listInboxItems().length,1,'exactly one inbox notice per message');
  clock+=61_000;worker.drain();
  await until(()=>inbox.listInboxItems().find(item=>item.eventId==='e1')?.status==='accepted');
  assert.equal(writes,2,'one failed attempt plus one retry');
  assert.deepEqual(notified,['e1']);
  clock+=61_000;worker.drain();await worker.accept(event(1));
  assert.equal(writes,2);assert.deepEqual(notified,['e1']);assert.equal(inbox.listInboxItems().length,1);

  await worker.accept(event(2));
  await until(()=>inbox.listInboxItems().find(item=>item.eventId==='e2')?.status==='failed');
  const attentionOnly=inbox.listInboxItems().find(item=>item.eventId==='e2')!;
  assert.equal(attentionOnly.memoryWritten,true);assert.equal(attentionOnly.attentionCreated,false);
  const writesBefore=writes;
  clock+=61_000;worker.drain();
  await until(()=>inbox.listInboxItems().find(item=>item.eventId==='e2')?.status==='accepted');
  assert.equal(writes,writesBefore,'a retry after an attention failure never rewrites peer memory');
  assert.deepEqual(notified,['e1','e2']);
  assert.equal(inbox.listInboxItems().length,2);
  await worker.close();
 }finally{await worker.close();inbox.close();rmSync(root,{recursive:true,force:true});}
});

test('a failed durable claim is not marked as seen, so a replay can still be accepted',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-peer-inbox-claim-'));
 let inbox=new PeerInbox(root);
 const writes:string[]=[];
 let worker=new PeerInboxWorker({store:inbox,sessionId:'session-a',writeMemory:async body=>{writes.push(body);}});
 const receive=createAimpReceiver('bridge',message=>worker.accept(message));
 try{
  inbox.close();
  await receive(payload(1));
  assert.equal(writes.length,0);
  inbox=new PeerInbox(root);
  assert.equal(inbox.listInboxItems().length,0);
  worker=new PeerInboxWorker({store:inbox,sessionId:'session-a',writeMemory:async body=>{writes.push(body);}});
  await receive(payload(1));
  await until(()=>inbox.listInboxItems()[0]?.status==='accepted');
  assert.equal(writes.length,1);
  assert.equal(inbox.listInboxItems()[0]?.title,'收到外部来信');
  await worker.close();
 }finally{await worker.close();inbox.close();rmSync(root,{recursive:true,force:true});}
});

test('stored peer mail hands exactly one L1 notice to the unified attention inbox',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-peer-attention-'));
 let inbox=new PeerInbox(root);
 const writes:string[]=[];
 const worker=new PeerInboxWorker({store:inbox,sessionId:'session-a',writeMemory:async body=>{writes.push(body);}});
 try{
  await worker.accept(event(1));
  await until(()=>inbox.listInboxItems()[0]?.status==='accepted');
  const row=inbox.listInboxItems()[0]!;
  let items=listAttentionInbox(Date.now(),root);
  assert.equal(items.length,1,'one durable row becomes one attention-inbox item');
  const item=items[0]!;
  assert.equal(item.key,peerMailAttentionKey(row.id));
  assert.equal(item.title,'收到外部来信');
  assert.deepEqual(item.fact,{kind:'progress'});
  assert.equal(attentionLevel(item.fact),'L1');
  // The shared gate admits it as ordinary L1 progress and defers it while typing.
  const at=Date.now();
  assert.deepEqual(admitAttention(item.fact,{now:at}),{level:'L1',decision:'admit'});
  assert.deepEqual(admitAttention(item.fact,{now:at,typing:true}),{level:'L1',decision:'defer',reason:'typing'});
  assert.deepEqual(admitAttention(item.fact,{now:at,quiet:true}),{level:'L1',decision:'defer',reason:'quiet'});
  // Inbound peer mail is never a question, approval, block or accepted delivery.
  assert.notEqual(attentionLevel(item.fact),'L2');
  assert.deepEqual(Object.keys(item.fact),['kind'],'peer mail carries no approval, question, block or acceptance flag');
  // Duplicate delivery, restart and re-claim never add a second notice.
  await worker.accept(event(1));
  await worker.close();
  inbox.close();inbox=new PeerInbox(root);
  assert.equal(inbox.claim(event(1),'session-a').created,false);
  assert.equal(listAttentionInbox(Date.now(),root).length,1);
  // A deferred row is handed off once at store time and its drain reuses that notice.
  const deferred=inbox.claim(event(2),'session-a',{deferred:true});
  assert.equal(deferred.row.status,'deferred');
  assert.equal(listAttentionInbox(Date.now(),root).length,2);
  const drain=new PeerInboxWorker({store:inbox,sessionId:'session-a',writeMemory:async body=>{writes.push(body);}});
  drain.drain();
  await until(()=>inbox.get(deferred.row.id)?.status==='accepted');
  assert.equal(listAttentionInbox(Date.now(),root).length,2,'a deferred drain never adds a second notice');
  await drain.close();
  assert.equal(writes.length,2,'a retried hand-off never rewrites peer memory');
 }finally{await worker.close();inbox.close();rmSync(root,{recursive:true,force:true});}
});

test('a failed attention hand-off stays retryable and duplicates no notice or peer memory',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-peer-attention-retry-'));
 let clock=Date.now();const now=()=>clock;
 // A directory where the attention inbox file belongs makes the hand-off write fail.
 const blocking=join(root,'attention-inbox.json');
 mkdirSync(blocking,{recursive:true});
 const inbox=new PeerInbox(root,now);
 let writes=0;
 const worker=new PeerInboxWorker({store:inbox,sessionId:'session-a',now,writeMemory:async()=>{writes++;}});
 try{
  await worker.accept(event(1));
  await until(()=>inbox.listInboxItems().find(item=>item.eventId==='e1')?.status==='failed');
  const failed=inbox.listInboxItems().find(item=>item.eventId==='e1')!;
  assert.equal(failed.memoryWritten,true,'the peer memory write is not undone by a failed hand-off');
  assert.equal(failed.attentionCreated,false,'a failed hand-off is not recorded as done');
  assert.deepEqual(listAttentionInbox(clock,root),[]);
  rmSync(blocking,{recursive:true,force:true});
  clock+=61_000;worker.drain();
  await until(()=>inbox.listInboxItems().find(item=>item.eventId==='e1')?.status==='accepted');
  assert.equal(writes,1,'the retry reuses the recorded peer memory write');
  const items=listAttentionInbox(clock,root);
  assert.equal(items.length,1);
  assert.equal(items[0]!.title,'收到外部来信');
  assert.equal(attentionLevel(items[0]!.fact),'L1');
  // Another delivery of the same message cannot add a third write.
  await worker.accept(event(1));clock+=61_000;worker.drain();
  assert.equal(writes,1);assert.equal(listAttentionInbox(clock,root).length,1);
 }finally{await worker.close();inbox.close();rmSync(root,{recursive:true,force:true});}
});
