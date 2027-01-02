import {test} from 'node:test';import assert from 'node:assert/strict';import {join,resolve} from 'node:path';import {mkdirSync} from 'node:fs';
import {realUpstreams} from './helpers/real-upstreams.js';import {TeamStore} from '../src/service/team-store.js';import {TeamCoordinator} from '../src/service/coordination.js';import {TeamAutomation} from '../src/service/automation.js';import {ToolApprovals} from '../src/service/tool-approvals.js';import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';import {saveBotProfile} from '../src/service/bot-profile.js';import {WorkNotifications,saveNotificationPreferences} from '../src/service/work-notifications.js';import {defaultNotificationPreferences,notificationQuiet} from '../src/protocol/notification-preferences.js';import {KTeamError} from '../src/errors.js';import {startHost} from '../src/service/server.js';import {initConfig} from '../src/service/config.js';import {hostRequest} from '../src/service/client.js';import {NotificationDelivery} from '../desktop/notification-delivery.js';import {EventEmitter} from 'node:events';
const user={requestSource:'user'},models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})};
async function setup(mode='completed',reply?:()=>string){
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await realUpstreams(),root=join(f.root,'host'),config=join(f.root,'config'),workspace=join(f.root,'workspace');mkdirSync(root,{mode:0o700});mkdirSync(config);mkdirSync(workspace);const previous=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=config;const store=new TeamStore(root),approvals=new ToolApprovals(store);let automation:TeamAutomation|undefined;
 try{const coordinator=new TeamCoordinator(f.upstream,store,1,models),member=await coordinator.createMember({name:'通知员',modelId:'fixture',requestId:'notification-member'},user);await saveBotProfile(f.upstream,store,{botId:member.bot.id,expectedRevision:0,description:'合成资料核对',instructions:'仅使用合成资料',participation:'auto',workspace,followup:false});const roomId=(await coordinator.createGroup({title:'合成通知团队',memberAgentIds:[member.bot.id],requestId:'notification-team'},user)).room.roomId;
 const origin=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_44444444444444444444444444444444',room_id:roomId,thread_id:'notification',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'@通知员 请核对合成资料并提交结果。'});store.enqueue('notification-root',roomId,String(origin.messageId));let calls=0;
 automation=new TeamAutomation(f.upstream,store,1,async input=>{await input.onRequest?.();calls++;if(mode==='blocked')throw new KTeamError('model_quota_exhausted',429);if(mode==='question')await input.tools!.find(tool=>tool.definition.name==='ask_user')!.execute({question:'合成私聊问题 PRIVATE_QUESTION_51',options:['仅看合成资料']},{});if(mode==='approval'||mode==='network-approval'){const job=store.job('notification-root'),task=job.task,binding=store.binding(member.bot.id)!;const network=mode==='network-approval';await approvals.ask({roomId,displayRoomId:member.roomId,botId:member.bot.id,jobId:job.id},network?'bash':'write',network?{command:'curl --max-time 6 https://example.test/synthetic-path?token=SYNTHETIC_SECRET'}:{file_path:join(workspace,'fictional.txt')},input.signal,async()=>{await f.upstream.aimp(roomId,'execution-check',{logicalAgentId:member.bot.id,taskRef:task.taskRef,epoch:task.epoch,bindingRevision:binding.revision,hostFence:1});});}return {text:reply?.()??'合成资料已核对，已提交答复供本人验收。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};},coordinator,undefined,undefined,approvals);
 let now=Date.now();const notifications=new WorkNotifications(f.upstream,store,coordinator,()=>automation!.privateChats!.questions(),()=>approvals.list(),async job=>{await automation!.routines.guard(job);await automation!.handoffs?.guard(job);await automation!.privateChats?.validatePeer(job);},()=>now,()=>approvals.recent(undefined,200));
 return {...f,root,store,member,roomId,automation,approvals,notifications,calls:()=>calls,advance:(ms:number)=>now+=ms,enable:()=>saveNotificationPreferences(store,{expectedRevision:0,enabled:true}),async end(){approvals.close();await automation!.close();store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}};
 }catch(error){approvals.close();await automation?.close();store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();throw error;}
}
async function until(check:()=>boolean,running?:Promise<unknown>){const end=Date.now()+30000;let settled=false;running?.then(()=>{settled=true;},()=>{settled=true;});while(!check()&&Date.now()<end){if(settled)break;await new Promise(r=>setTimeout(r,10));}assert.ok(check(),settled?'approval never appeared before work settled':'approval did not appear in time');}
async function readyL2(f:{notifications:WorkNotifications;advance:(ms:number)=>void}){await f.notifications.pending();f.advance(2000);return f.notifications.pending();}
test('a terminal network approval reaches the desktop with an action preview and opens only its original card',async()=>{
 const f=await setup('network-approval');
 let running:Promise<void>|undefined,delivery:NotificationDelivery|undefined;
 try{
  running=f.automation.tick();
  await until(()=>f.approvals.list().length===1);
  const approval=f.approvals.list()[0]!;
  assert.match(approval.reason,/终端网络请求/);
  f.enable();
  const hidden=(await readyL2(f)).items[0]!;
  saveNotificationPreferences(f.store,{expectedRevision:1,showPreview:true});
  await assert.rejects(f.notifications.claim(hidden),/notification_source_changed/);
  const notice=new EventEmitter(),native=Object.assign(notice,{show:()=>notice.emit('show')});
  let body:string|undefined,notificationNavigation:any;
  delivery=new NotificationDelivery({
   request:async(route,value)=>route.endsWith('/presence')?f.notifications.setPresence(value):
    route.endsWith('/pending')?f.notifications.pending():
    route.endsWith('/claim')?f.notifications.claim(value):
    route.endsWith('/receipt')?f.notifications.acknowledge(value):f.notifications.locate(value),
   supported:()=>true,foreground:()=>false,
   create:options=>{body=options.body;return native;},
   navigate:async navigation=>{notificationNavigation=navigation;},
  });
  await delivery.poll();
  f.advance(2000);
  await delivery.poll();
  assert.equal(body,'请求通过终端访问网络，待你批准');
  notice.emit('click');
  await until(()=>!!notificationNavigation);
  assert.equal(notificationNavigation.approvalId,approval.id);
  assert.equal(notificationNavigation.roomId,f.member.roomId);
  assert.equal(f.store.operation(approval.id).status,'pending');
  await f.approvals.decide({id:approval.id,expectedHash:approval.hash,decision:'deny'});
  await running;
 }finally{delivery?.close();await f.end();await running?.catch(()=>{});}
});
test('competing approval decisions record exactly one winner from the original request',async()=>{
 const f=await setup('network-approval');
 let running:Promise<void>|undefined;
 try{
  running=f.automation.tick();
  await until(()=>f.approvals.list().length===1,running);
  const [approval]=f.approvals.list();
  assert.ok(approval);
  const request={id:approval.id,expectedHash:approval.hash};
  const outcomes=await Promise.allSettled([
   f.approvals.decide({...request,decision:'allow_once'}),
   f.approvals.decide({...request,decision:'deny'}),
  ]);
  assert.equal(outcomes.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(outcomes.filter(result=>result.status==='rejected').length,1);
  const stored=f.store.operation(approval.id);
  assert.ok(stored&&['allow_once','deny'].includes(stored.decision));
  const repeat=await f.approvals.decide({...request,decision:stored.decision});
  assert.equal(repeat.reused,true);
  assert.equal(stored.status,stored.decision==='deny'?'denied':'allowed');
  await running;
  assert.equal(f.calls(),1);
 }finally{await f.end();await running?.catch(()=>{});}
});
test('notification quiet hours handle time zones, cross-midnight bounds and daylight saving without model work',()=>{const p=defaultNotificationPreferences();p.quietHours={enabled:true,start:'22:00',end:'08:00',timeZone:'Asia/Shanghai'};assert.equal(notificationQuiet(p,Date.parse('2026-11-10T14:00:00Z')),true);assert.equal(notificationQuiet(p,Date.parse('2026-11-10T23:59:00Z')),true);assert.equal(notificationQuiet(p,Date.parse('2026-11-11T00:00:00Z')),false);p.quietHours={enabled:true,start:'01:00',end:'03:00',timeZone:'America/New_York'};assert.equal(notificationQuiet(p,Date.parse('2026-11-01T05:30:00Z')),true);assert.equal(notificationQuiet(p,Date.parse('2026-11-01T06:30:00Z')),true);p.quiet=true;assert.equal(notificationQuiet(p,Date.parse('2026-11-01T12:00:00Z')),true);});
test('completion notification claims are unique, verify actual delivery, and never mark any messages read',async()=>{const f=await setup();try{await f.automation.tick();assert.equal((await f.notifications.pending()).items.length,0);f.enable();const items=(await f.notifications.pending()).items;assert.equal(items.length,1);assert.equal(f.calls(),1);const claims=await Promise.all([f.notifications.claim(items[0]),f.notifications.claim(items[0])]),claim:any=claims.find(value=>value.claimed);assert.equal(claims.filter(value=>value.claimed).length,1);assert.equal(claim.body,'成员已提交答复，等待你核对');assert.equal(claim.silent,true);f.notifications.acknowledge({id:claim.id,token:claim.token,status:'issued'});const before=f.store.seen(f.roomId);const located=await f.notifications.locate({id:claim.id});assert.equal(located.navigation.messageId,f.store.job('notification-root').results[0].messageId);assert.deepEqual(f.store.seen(f.roomId),before);assert.equal((await f.notifications.pending()).items.length,0);assert.equal(f.calls(),1);}finally{await f.end();}});
test('quiet settings, stale preferences and already-seen delivery prevent an OS claim without losing messages',async()=>{const f=await setup();try{await f.automation.tick();f.enable();const item=(await f.notifications.pending()).items[0];saveNotificationPreferences(f.store,{expectedRevision:1,quiet:true});assert.equal((await f.notifications.pending()).items.length,0);await assert.rejects(f.notifications.claim(item),/notification_source_changed/);saveNotificationPreferences(f.store,{expectedRevision:2,quiet:false});const current=(await f.notifications.pending()).items[0],claim:any=await f.notifications.claim(current),message=(await f.upstream.conversationMessage(f.roomId,f.store.job('notification-root').results[0].messageId)).message;f.store.markSeen(f.roomId,[message.roomSequence]);assert.equal((await f.notifications.pending()).items.length,0);assert.equal((await f.notifications.locate({id:claim.id})).navigation.messageId,message.messageId,'a user may reopen a notification for an already read message');assert.equal((await f.upstream.messages(f.roomId,0,100)).messages.filter((m:any)=>m.sender.kind==='agent').length,1);assert.throws(()=>saveNotificationPreferences(f.store,{expectedRevision:3,quietHours:{start:'08:00',end:'08:00'}}),/notification_settings_invalid/);}finally{await f.end();}});
test('a blocked job and a real private question point to different truthful destinations',async()=>{const blocked=await setup('blocked');try{await blocked.automation.tick();blocked.enable();const item=(await readyL2(blocked)).items[0],claim:any=await blocked.notifications.claim(item);assert.match(claim.body,/未完成|待核对/);const nav=(await blocked.notifications.locate({id:claim.id})).navigation;assert.equal(nav.jobId,'notification-root');assert.equal(nav.messageId,undefined);}finally{await blocked.end();}
 const f=await setup('question');let running:Promise<void>|undefined;try{running=f.automation.tick();await until(()=>f.automation.privateChats!.questions().length===1);f.enable();const question=f.automation.privateChats!.questions()[0]!,item=(await readyL2(f)).items[0],claim:any=await f.notifications.claim(item);assert.doesNotMatch(claim.body,/PRIVATE_QUESTION_51/);const located=await f.notifications.locate({id:claim.id});assert.equal(located.navigation.questionId,question.id);assert.equal(located.navigation.roomId,question.roomId);assert.notEqual(question.roomId,f.roomId);await f.automation.privateChats!.answer({id:question.id,answer:'仅使用合成资料'});await running;await assert.rejects(f.notifications.locate({id:claim.id}),/notification_source_changed/);}finally{await f.end();await running?.catch(()=>{});}});
test('an actual pending tool approval locates its private display Room and does not approve anything',async()=>{const f=await setup('approval');let running:Promise<void>|undefined;try{running=f.automation.tick();await until(()=>f.approvals.list().length===1);f.enable();const approval=f.approvals.list()[0]!,item=(await readyL2(f)).items[0],claim:any=await f.notifications.claim(item),nav=(await f.notifications.locate({id:claim.id})).navigation;assert.match(claim.body,/批准/);assert.equal(nav.approvalId,approval.id);assert.equal(nav.roomId,f.member.roomId);assert.equal(f.approvals.list().length,1);assert.deepEqual(f.store.seen(f.member.roomId),[]);await f.approvals.decide({id:approval.id,expectedHash:approval.hash,decision:'deny'});await running;}finally{await f.end();await running?.catch(()=>{});}});
test('archiving a real source or passing its expiry prevents an old notification from being claimed',async()=>{const f=await setup();try{await f.automation.tick();f.enable();const item=(await f.notifications.pending()).items[0];assert.equal(f.broker.room.archiveRoom({roomId:f.roomId},{sessionId:'notification-archive',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()}).ok,true);assert.equal((await f.notifications.pending()).items.length,0);await assert.rejects(f.notifications.claim(item));f.advance(86400001);assert.equal((await f.notifications.pending()).items.length,0);}finally{await f.end();}});
test('a lost claim response is never followed by a native show or an automatic replay after restart',async()=>{const f=await setup();let delivery:NotificationDelivery|undefined;try{await f.automation.tick();f.enable();let shown=0;const request=async(route:string,value?:any)=>{if(route.endsWith('/presence'))return f.notifications.setPresence(value);if(route.endsWith('/pending'))return f.notifications.pending();if(route.endsWith('/claim')){await f.notifications.claim(value);throw new KTeamError('upstream_operation_unknown',503);}throw Error('unexpected route');};delivery=new NotificationDelivery({request,supported:()=>true,foreground:()=>false,create:()=>{shown++;return new EventEmitter() as any;},navigate:async()=>{}});await delivery.poll();await delivery.poll();assert.equal(shown,0);delivery.close();delivery=new NotificationDelivery({request,supported:()=>true,foreground:()=>false,create:()=>{shown++;return new EventEmitter() as any;},navigate:async()=>{}});await delivery.poll();assert.equal(shown,0);f.advance(31000);assert.equal(f.notifications.settings().receipts[0]!.status,'unknown');assert.equal(f.calls(),1);}finally{delivery?.close();await f.end();}});
test('native event receipts and a click only project the verified source; foreground changes skip display',async()=>{const f=await setup();let delivery:NotificationDelivery|undefined;try{await f.automation.tick();f.enable();let foreground=false,notice:any,shows=0,navigation:any;const request=async(route:string,value?:any)=>route.endsWith('/presence')?f.notifications.setPresence(value):route.endsWith('/pending')?f.notifications.pending():route.endsWith('/claim')?f.notifications.claim(value):route.endsWith('/receipt')?f.notifications.acknowledge(value):route.endsWith('/locate')?f.notifications.locate(value):undefined;delivery=new NotificationDelivery({request,supported:()=>true,foreground:()=>foreground,create:()=>{notice=new EventEmitter();notice.show=()=>{shows++;notice.emit('show');};return notice;},navigate:async value=>{navigation=value;}});await delivery.poll();assert.equal(shows,1);notice.emit('click');await until(()=>!!navigation);assert.equal(navigation.roomId,f.roomId);assert.deepEqual(f.store.seen(f.roomId),[]);assert.equal(f.notifications.settings().receipts[0]!.status,'issued');await delivery.poll();assert.equal(shows,1);}finally{delivery?.close();await f.end();}});
test('actual host notification routes deny other clients and preserve settings CAS',async()=>{const f=await setup();let host:Awaited<ReturnType<typeof startHost>>|undefined;try{await f.automation.tick();await f.automation.close();initConfig(f.root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});f.store.setState('assistant-proactivity',{enabled:false});host=await startHost({root:f.root,upstream:f.upstream.options});const settings:any=await hostRequest(f.root,'kteam-main','/v1/desktop-notifications/settings');assert.equal(settings.preferences.enabled,false);await hostRequest(f.root,'kteam-main','/v1/desktop-notifications/settings',{expectedRevision:0,enabled:true});await assert.rejects(hostRequest(f.root,'kteam-main','/v1/desktop-notifications/settings',{expectedRevision:0,enabled:false}),/notification_settings_changed/);for(const route of ['settings','pending'])await assert.rejects(hostRequest(f.root,'kteam-companion','/v1/desktop-notifications/'+route),/notification_client_forbidden/);await assert.rejects(hostRequest(f.root,'kteam-companion','/v1/desktop-notifications/claim',{}),/notification_client_forbidden/);}finally{await host?.close();await f.end();}});
test('foreground arrival after a claim records a known skip without native display or read effects',async()=>{const f=await setup();let delivery:NotificationDelivery|undefined;try{await f.automation.tick();f.enable();let foreground=false,shows=0;const request=async(route:string,value?:any)=>{if(route.endsWith('/presence'))return f.notifications.setPresence(value);if(route.endsWith('/pending'))return f.notifications.pending();if(route.endsWith('/claim')){const result=await f.notifications.claim(value);foreground=true;return result;}if(route.endsWith('/receipt'))return f.notifications.acknowledge(value);throw Error('unexpected route');};delivery=new NotificationDelivery({request,supported:()=>true,foreground:()=>foreground,create:()=>{shows++;return new EventEmitter() as any;},navigate:async()=>{}});await delivery.poll();assert.equal(shows,0);assert.equal(f.notifications.settings().receipts[0]!.status,'skipped');assert.deepEqual(f.store.seen(f.roomId),[]);foreground=false;await delivery.poll();assert.equal(shows,0);}finally{delivery?.close();await f.end();}});
test('delivery admission is bounded and Room quiet defers attempts without deleting source facts',async()=>{const f=await setup();try{await f.automation.tick();for(let i=1;i<4;i++){const origin=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+String(i+4).repeat(32),room_id:f.roomId,thread_id:'notification-'+i,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'@通知员 请核对第 '+i+' 份合成资料。'});f.store.enqueue('notification-'+i,f.roomId,String(origin.messageId));await f.automation.tick();}f.enable();let settings=f.store.settings(f.roomId)!;f.store.configure({...settings,quiet:true},settings.revision);assert.equal((await f.notifications.pending()).items.length,0);settings=f.store.settings(f.roomId)!;f.store.configure({...settings,quiet:false},settings.revision);const items=(await f.notifications.pending()).items;assert.equal(items.length,4);for(const item of items.slice(0,3))await f.notifications.claim(item);await assert.rejects(f.notifications.claim(items[3]),/notification_rate_limited/);f.advance(60001);assert.equal((await f.notifications.claim(items[3])).claimed,true);assert.equal(f.store.jobs(f.roomId).filter(job=>job.state==='delivered').length,4);assert.equal(f.calls(),4);}finally{await f.end();}});
test('an explicit test notification is labeled as a test, obeys quiet, and cannot create work or mark reads',async()=>{const f=await setup();try{f.enable();const before=f.store.jobs().length,claim=f.notifications.test();assert.match(claim.title,/测试/);assert.match(claim.body,/不涉及工作/);assert.equal((await f.notifications.locate({id:claim.id})).navigation.settings,'notifications');assert.equal(f.store.jobs().length,before);assert.deepEqual(f.store.seen(f.roomId),[]);assert.throws(()=>f.notifications.test(),/notification_rate_limited/);saveNotificationPreferences(f.store,{expectedRevision:1,quiet:true});f.advance(61000);assert.throws(()=>f.notifications.test(),/notification_quiet/);}finally{await f.end();}});
test('stale native clicks show a source-change explanation, while a closed controller cannot navigate late',async()=>{const f=await setup();let delivery:NotificationDelivery|undefined;try{await f.automation.tick();f.enable();const item=(await f.notifications.pending()).items[0],claim:any=await f.notifications.claim(item);assert.equal(f.broker.room.archiveRoom({roomId:f.roomId},{sessionId:'stale-click',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()}).ok,true);let navigation:any;delivery=new NotificationDelivery({request:(_route,value:any)=>f.notifications.locate(value),supported:()=>true,foreground:()=>false,create:()=>{throw Error('must not show');},navigate:async value=>{navigation=value;}});await delivery.activate(claim.id);assert.deepEqual(navigation,{error:'notification_source_changed'});delivery.close();navigation=undefined;let release!:()=>void;const gate=new Promise<void>(resolve=>release=resolve);delivery=new NotificationDelivery({request:async(_route,value:any)=>{await gate;return f.notifications.locate(value);},supported:()=>true,foreground:()=>false,create:()=>{throw Error('must not show');},navigate:async value=>{navigation=value;}});const activation=delivery.activate(claim.id);delivery.close();release();await activation;assert.equal(navigation,undefined);}finally{delivery?.close();await f.end();}});

test('the actual sidebar read-through watermark suppresses a previously listed completion on claim',async()=>{
 const f=await setup();
 try{
  await f.automation.tick();
  f.enable();
  const [item]=(await f.notifications.pending()).items;
  assert.ok(item);
  const recent=f.store.jobs(f.roomId).find(job=>job.state==='delivered');
  const message=(await f.upstream.conversationMessage(f.roomId,recent.results[0].messageId)).message as any;
  f.store.setState('sidebar:'+f.roomId,{revision:1,pinnedAt:null,manualUnread:false,readThrough:message.roomSequence});
  assert.equal((await f.notifications.pending()).items.length,0);
  await assert.rejects(f.notifications.claim(item),/notification_already_read/);
  assert.deepEqual(f.store.seen(f.roomId),[]);
 }finally{await f.end();}
});

test('a superseded approval produces one blocked notice for the original job without replay',async()=>{
 const f=await setup('approval');
 let running:Promise<void>|undefined;
 try{
  running=f.automation.tick();
  await until(()=>f.approvals.list().length===1,running);
  const [approval]=f.approvals.list();
  assert.ok(approval);
  f.enable();
  const pending=(await readyL2(f)).items[0]!;
  const row=f.store.operation(approval.id);
  f.store.saveOperation({...row,status:'cancelled',reason:'runtime_changed_before_execution',cancelledAt:Date.now()},row.revision);
  f.advance(1000);
  await assert.rejects(f.notifications.claim(pending),/notification_source_changed/);
  saveNotificationPreferences(f.store,{expectedRevision:1,showPreview:true});
  const [item]= (await readyL2(f)).items;
  assert.match(item.key,/^stopped-approval:/);
  const claim:any=await f.notifications.claim(item);
  assert.match(claim.body,/运行环境已更新，原审批已作废/);
  assert.deepEqual(JSON.parse(JSON.stringify((await f.notifications.locate({id:claim.id})).navigation)),
   {roomId:f.roomId,jobId:approval.jobId});
  assert.equal((await f.notifications.pending()).items.length,0);
  assert.equal((await f.notifications.claim(item)).claimed,false);
  assert.equal(f.store.operation(approval.id).status,'cancelled');
  assert.equal(f.calls(),1);
 }finally{await f.end();await running?.catch(()=>{});}
});


test('L2 notifications stay batched for two seconds and L1 completion is deferred while typing',async()=>{
 const blocked=await setup('blocked');
 try{
  await blocked.automation.tick();
  blocked.enable();
  assert.equal((await blocked.notifications.pending()).items.length,0);
  blocked.advance(1999);
  assert.equal((await blocked.notifications.pending()).items.length,0);
  blocked.advance(1);
  assert.equal((await blocked.notifications.pending()).items.length,1);
 }finally{await blocked.end();}
 const f=await setup();
 try{
  await f.automation.tick();
  f.enable();
  f.notifications.setPresence({typing:true});
  assert.equal((await f.notifications.pending()).items.length,0);
  const item=(await f.notifications.pending());
  assert.equal(item.deferred,true);
  f.notifications.setPresence({typing:false});
  const ready=(await f.notifications.pending()).items;
  assert.equal(ready.length,1);
  const claim:any=await f.notifications.claim(ready[0]);
  assert.equal(claim.claimed,true);
 }finally{await f.end();}
});

test('owner inbox facts pass through the same quiet, typing, foreground and rate-limit gate',async()=>{
 const f=await setup();
 try{
  await f.automation.tick();
  f.enable();
  const {enqueueAttentionInbox}=await import('../src/service/attention-inbox.js');
  enqueueAttentionInbox({key:'activity:owner-complete',fact:{kind:'completed'},title:'kteam 工作状态已更新',body:'会话中有新的工作进展，请打开原会话查看。',at:Date.now()},f.root);
  f.notifications.setPresence({typing:true});
  assert.equal((await f.notifications.pending()).items.some((item:any)=>item.key==='activity:owner-complete'),false);
  f.notifications.setPresence({typing:false,foreground:true});
  assert.equal((await f.notifications.pending()).items.length,0);
  f.notifications.setPresence({foreground:false});
  saveNotificationPreferences(f.store,{expectedRevision:1,quiet:true});
  assert.equal((await f.notifications.pending()).items.length,0);
  saveNotificationPreferences(f.store,{expectedRevision:2,quiet:false});
  const items=(await f.notifications.pending()).items;
  assert.equal(items.some((item:any)=>item.key==='activity:owner-complete'),true);
  for(const item of items.slice(0,3))await f.notifications.claim(item);
  if(items.length>3)await assert.rejects(f.notifications.claim(items[3]),/notification_rate_limited/);
  else{
   enqueueAttentionInbox({key:'activity:owner-complete-2',fact:{kind:'completed'},title:'kteam 工作状态已更新',body:'会话中有新的工作进展，请打开原会话查看。',at:Date.now()},f.root);
   enqueueAttentionInbox({key:'activity:owner-complete-3',fact:{kind:'completed'},title:'kteam 工作状态已更新',body:'会话中有新的工作进展，请打开原会话查看。',at:Date.now()},f.root);
   const more=(await f.notifications.pending()).items;
   for(const item of more.slice(0,Math.max(0,3-items.length)))await f.notifications.claim(item);
   const leftover=(await f.notifications.pending()).items[0];
   if(leftover)await assert.rejects(f.notifications.claim(leftover),/notification_rate_limited/);
  }
 }finally{await f.end();}
});

test('peer mail reaches the desktop as one L1 notice through the shared gate and never becomes an approval',async()=>{
 const f=await setup();
 try{
  await f.automation.tick();
  f.enable();
  const [{PeerInbox},{normalizeAimpMessage}]=await Promise.all([import('../src/service/peer-inbox.js'),import('../runtime-core/src/platform/mcp/aimp-message.js')]);
  const inbox=new PeerInbox(f.root);
  try{
   const event=normalizeAimpMessage('bridge',{event_id:'peer-notify-1',envelope_id:'peer-notify-m1',from:'peer-a',to:'bot-a',act:'inform',body:'合成外部来信'})!;
   const claimed=inbox.claim(event,'session-a');
   assert.equal(claimed.created,true);
   const key=String(claimed.row.id);
   assert.equal((await f.notifications.pending()).items.some((item:any)=>item.key===key),true,'stored peer mail is pending through the shared attention gate');
   f.notifications.setPresence({typing:true});
   assert.equal((await f.notifications.pending()).items.some((item:any)=>item.key===key),false,'L1 peer mail defers while typing');
   f.notifications.setPresence({typing:false});
   const item=(await f.notifications.pending()).items.find((item:any)=>item.key===key);
   assert.ok(item);
   const claim:any=await f.notifications.claim(item);
   assert.equal(claim.claimed,true);
   assert.equal(claim.title,'收到外部来信');
   assert.deepEqual(f.approvals.list(),[],'peer mail never becomes an approval');
   assert.equal(inbox.claim(event,'session-a').created,false);
   assert.equal((await f.notifications.pending()).items.some((item:any)=>item.key===key),false,'a delivered notice is never queued again');
  }finally{inbox.close();}
 }finally{await f.end();}
});

test("task review is separately opted in, versioned and deduplicated on the broker after loss of a mobile receipt",async()=>{
 const f=await setup();
 try{
  const {MobileDevices,mobilePairFingerprint}=await import("../src/mobile/devices.js");
  const {mobileB64,newMobileKeypair}=await import("../src/protocol/mobile-wire.js");
  const {MobileFacade}=await import("../src/mobile/facade.js");
  const {ConversationService}=await import("../src/service/conversation.js");
  await f.automation.tick();
  const devices=new MobileDevices(f.store);
  devices.configure({action:"enable"});
  const pair=(allowTaskReview:boolean)=>{
   const {payload}=devices.invite(1),peer=mobileB64(newMobileKeypair().publicKey);
   const initial=devices.authenticate(payload.inviteId).principal;
   devices.pair(initial,peer,{name:"验收设备"});
   devices.configure({action:"approve",id:payload.inviteId,fingerprint:mobilePairFingerprint(peer),
    allowTaskReview,allowApprovals:!allowTaskReview});
   const credential=devices.pair(initial,peer,{name:"验收设备"});
   devices.pair(initial,peer,{action:"finish"});
   return devices.authenticate(credential.deviceId).principal;
  };
  const phone=pair(true),other=pair(false);
  assert.throws(()=>devices.assert(phone,true),/mobile_approval_not_granted/);
  const facade=new MobileFacade({upstream:f.upstream,conversations:new ConversationService(f.root,f.upstream,f.store)},f.store,devices);
  const taskRef=f.store.job("notification-root").results[0].taskRef;
  const read=async()=>((await f.upstream.aimp(f.roomId,"tasks")).tasks as any[]).find(row=>row.taskRef===taskRef);
  const delivered=await read();
  const request={roomId:f.roomId,operationId:"review",taskRef,expectedHead:delivered.headId,
   expectedHash:delivered.headHash,expectedRevision:delivered.revision};
  await assert.rejects(facade.call(other,"tasks.review",request),/mobile_review_not_granted/);
  await assert.rejects(facade.call(phone,"tasks.review",{...request,decision:"pass"}),/field|input/);
  await assert.rejects(facade.call(phone,"tasks.review",{...request,operationId:"stale",expectedHash:"old"}),/review_delivery_changed/);
  await assert.rejects(facade.call(phone,"tasks.review",{...request,operationId:"foreign",roomId:f.member.roomId}),/task_not_found/);
  assert.equal((await read()).state,"delivered");
  const result=await facade.call(phone,"tasks.review",request);
  assert.equal(result.state,"accepted");
  const accepted=await read();
  assert.equal(accepted.revision,delivered.revision+1);
  assert.deepEqual(await facade.call(phone,"tasks.review",request),result);
  await assert.rejects(facade.call(phone,"tasks.review",{...request,operationId:"extra"}),/review_delivery_changed/);
  await assert.rejects(facade.call(phone,"tasks.review",{...request,expectedHead:"different"}),/mobile_operation_conflict/);
  // Simulate loss of just the final phone receipt. The real accepted event
  // must match the exact originating phone operation to allow recovery.
  const lookup={operationId:request.operationId},id="mobile-operation:"+phone.id+":"+request.operationId;
  const row=f.store.operation(id);
  f.store.saveOperation({...row,status:"executing",result:undefined},row.revision);
  f.store.saveOperation({...row,id:id+"2",status:"unknown",result:undefined},0);
  assert.equal((await facade.call(phone,"operations.get",{operationId:"review2"})).status,"unknown");
  assert.equal((await facade.call(other,"operations.get",lookup)).status,"not_received");
  const recovered=await facade.call(phone,"operations.get",lookup);
  assert.equal(recovered.result.reconciled,true);
  assert.equal((await read()).headId,accepted.headId);
  devices.configure({action:"revoke",id:phone.id});
  await assert.rejects(facade.call(phone,"operations.get",lookup),/mobile_device_revoked/);
 }finally{await f.end();}
});

test('an accepted delivery is classified L2 on the production review path and can be claimed after the two-second window',async()=>{
 const f=await setup();
 try{
  await f.automation.tick();
  f.enable();
  const delivered=f.store.job('notification-root');
  assert.equal(delivered.state,'delivered');
  const taskRef=delivered.results[0].taskRef;
  const task=((await f.upstream.aimp(f.roomId,'tasks')).tasks as any[]).find((item:any)=>item.taskRef===taskRef);
  const {createHash}=await import('node:crypto');
  const reviewed=await f.upstream.aimp(f.roomId,'event',{id:'msg_'+createHash('sha256').update(String(taskRef)+String(task.revision)+'pass').digest('hex').slice(0,32),roomId:f.roomId,threadId:task.threadId,taskRef:task.taskRef,targetEvent:{id:task.headId,hash:task.headHash},act:'review',body:'用户验收通过。',payload:{kind:'task.review@1',must_understand:true,decision:'pass',findings:[],trust_root:'human://kteam.local/user.local'}});
  assert.notEqual((reviewed as any).ok,false);
  assert.equal(((await f.upstream.aimp(f.roomId,'tasks')).tasks as any[]).find((item:any)=>item.taskRef===taskRef).state,'accepted');
  const first=await f.notifications.pending();
  assert.equal(first.items.length,0);
  assert.equal(first.deferred,true);
  f.advance(2000);
  const ready=(await f.notifications.pending()).items;
  assert.equal(ready.length,1);
  assert.match(ready[0].key,/^completed:/);
  const claim:any=await f.notifications.claim(ready[0]);
  assert.equal(claim.claimed,true);
  assert.equal(claim.body,'交付已通过验收');
 }finally{await f.end();}
});

test('three L2 facts inside the two-second window merge into one summary notification and do not reappear',async()=>{
 const f=await setup('blocked');
 try{
  await f.automation.tick();
  f.enable();
  const {enqueueAttentionInbox}=await import('../src/service/attention-inbox.js');
  enqueueAttentionInbox({key:'activity:batch-input',fact:{kind:'input_required',question:true},title:'需要回复',body:'有一条问题需要你回复',at:Date.now()},f.root);
  enqueueAttentionInbox({key:'activity:batch-blocked',fact:{kind:'blocked',blocked:true},title:'工作受阻',body:'工作有未完成或结果待核对的事项',at:Date.now()},f.root);
  assert.equal((await f.notifications.pending()).items.length,0);
  f.advance(2000);
  const ready=(await f.notifications.pending()).items;
  assert.equal(ready.length,1);
  assert.match(ready[0].key,/^l2-batch:/);
  const shown:string[]=[];
  const delivery=new NotificationDelivery({request:async(route,value)=>route.endsWith('/presence')?{ok:true}:route.endsWith('/pending')?f.notifications.pending():route.endsWith('/claim')?f.notifications.claim(value):route.endsWith('/receipt')?f.notifications.acknowledge(value):f.notifications.locate(value),supported:()=>true,foreground:()=>false,create:options=>{shown.push(options.body);const notice=new EventEmitter() as any;notice.show=()=>queueMicrotask(()=>notice.emit('show'));return notice;},navigate:async()=>{}});
  await delivery.poll();
  assert.equal(shown.length,1);
  assert.match(shown[0]!,/有 3 项需要你处理/);
  await delivery.poll();
  assert.equal(shown.length,1);
  assert.equal((await f.notifications.pending()).items.length,0);
  assert.equal((await f.notifications.claim(ready[0]) as any).claimed,false);
  delivery.close();
 }finally{await f.end();}
});

test('unchanged routine completions stay L0 on the production path while a changed result still notifies',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 let text='例行核对结果保持不变。';
 const f=await setup('completed',()=>text);
 try{
  await f.automation.tick();
  const {routine}=await f.automation.routines.save({roomId:f.roomId,botId:f.member.bot.id,name:'核对合成资料',prompt:'阅读本会话资料并提交结果。',schedule:{kind:'interval',startAt:Date.now()+60000,minutes:15},timeZone:'Asia/Shanghai',maxRuns:3,endAt:null,enabled:false,expectedRevision:0,requestId:'routine-unchanged',overlap:'skip'});
  const first=await f.automation.routines.trial({roomId:f.roomId,id:routine.id,expectedRevision:routine.revision,requestId:'routine-first'});
  await f.automation.tick();
  assert.equal(f.store.job(first.jobId).state,'delivered');
  assert.equal(f.store.job(first.jobId).routine?.unchanged,false);
  f.enable();
  const originReady=(await f.notifications.pending()).items.find((item:any)=>item.key.startsWith('completed:notification-root'));
  if(originReady)await f.notifications.claim(originReady);
  const firstReady=(await f.notifications.pending()).items.find((item:any)=>item.key.startsWith('completed:'+first.jobId));
  assert.ok(firstReady);
  await f.notifications.claim(firstReady);
  const second=await f.automation.routines.trial({roomId:f.roomId,id:routine.id,expectedRevision:routine.revision,requestId:'routine-second'});
  await f.automation.tick();
  assert.equal(f.store.job(second.jobId).state,'delivered');
  assert.equal(f.store.job(second.jobId).routine?.unchanged,true);
  assert.equal((await f.notifications.pending()).items.some((item:any)=>item.key.startsWith('completed:'+second.jobId)),false);
  text='例行核对结果已经变化。';
  const third=await f.automation.routines.trial({roomId:f.roomId,id:routine.id,expectedRevision:routine.revision,requestId:'routine-third'});
  await f.automation.tick();
  assert.equal(f.store.job(third.jobId).state,'delivered');
  assert.equal(f.store.job(third.jobId).routine?.unchanged,false);
  const changed=(await f.notifications.pending()).items.find((item:any)=>item.key.startsWith('completed:'+third.jobId));
  assert.ok(changed);
  const claim:any=await f.notifications.claim(changed);
  assert.equal(claim.claimed,true);
 }finally{await f.end();}
});

test('a resumed routing timeout no longer asks the user to intervene',async()=>{
 const f=await setup('blocked');
 try{
  await f.automation.tick();f.enable();
  const job=f.store.job('notification-root');
  f.store.save({...job,reason:'execution_timeout',failure:{...job.failure,phase:'routing',code:'execution_timeout'}});
  assert.equal((await readyL2(f)).items.length,1);
  f.store.saveOperation({id:'work-recovery:'+job.id,jobId:'retry',sourceJobId:job.id,status:'queued'},0);
  assert.equal((await f.notifications.pending()).items.length,0);
 }finally{await f.end();}
});
