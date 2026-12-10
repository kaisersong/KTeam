import assert from 'node:assert/strict';
import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {TelegramApiError,TelegramConnector,TelegramStore,type TelegramConfirmation,type TelegramStatus,telegramRequest} from '../src/service/telegram/telegram-connector.js';

const fakeToken='101:FAKE-test-token';
const bot={id:101,is_bot:true,username:'test_bot'};
const update={update_id:111,message:{message_id:17,date:1700000000,text:'你好\n原始正文',chat:{id:42,type:'private',first_name:'联系人'}}};
function deferred<T>() {
 let resolve!:(value:T)=>void, reject!:(error:unknown)=>void;
 const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});
 return {promise,resolve,reject};
}
function fixture(t:TestContext) {
 const root=mkdtempSync(join(tmpdir(),'kteam-telegram-'));
 const key=randomBytes(32);
 const store=new TelegramStore(root,{
  isEncryptionAvailable:()=>true,
  encryptString(text){
   const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
   const encrypted=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);
   return Buffer.concat([iv,cipher.getAuthTag(),encrypted]);
  },
  decryptString(data){
   const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12));
   decipher.setAuthTag(data.subarray(12,28));
   return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8');
  },
 });
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 return {root,store};
}
test('empty storage opens without asking the OS for a key and still requires encryption to write',t=>{
 const {root}=fixture(t);let checks=0;
 const store=new TelegramStore(root,{
  isEncryptionAvailable:()=>{checks++;return false;},
  encryptString:()=>assert.fail('encryption unavailable'),decryptString:()=>assert.fail('no saved data'),
 });
 assert.deepEqual(store.load(),{version:1,inboxes:{}});
 assert.equal(checks,0);
 assert.throws(()=>store.save({version:1,inboxes:{}}),/telegram_secure_storage/);
 assert.equal(checks,1);
});
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
const status=async(connector:TelegramConnector,chatId?:number)=>
 await connector.control({action:'status',chatId},'user') as TelegramStatus;

test('invalid token and network failure do not persist credentials; cancelled validation cannot connect',async t=>{
 const {store}=fixture(t);
 const validation=deferred<unknown>();
 let attempts=0;
 const connector=new TelegramConnector(store,async()=>false,async(method)=>{
  if(method==='getUpdates')return [];
  if(++attempts===1)throw new TelegramApiError(401);
  if(attempts===2)throw new Error('network failure');
  return validation.promise;
 });
 t.after(()=>connector.stop());
 const connect=()=>connector.control({action:'connect',token:fakeToken},'user');
 await assert.rejects(connect(),/telegram_invalid_token/);
 assert.equal(store.load().connection,undefined);
 await assert.rejects(connect(),/telegram_network/);
 assert.equal(store.load().connection,undefined);
 const waiting=connect();
 assert.equal((await status(connector)).phase,'connecting');
 await assert.rejects(connect(),/telegram_busy/);
 await connector.control({action:'cancel'},'user');
 validation.resolve(bot);
 await waiting;
 assert.equal((await status(connector)).phase,'disconnected');
 assert.equal(store.load().connection,undefined);
});

test('private texts persist before offset advances, deduplicate and resume after restart',async t=>{
 const {root,store}=fixture(t);
 const poll=deferred<unknown>(), late=deferred<unknown>();
 const calls:{payload:object;signal:AbortSignal}[]=[];
 const request:typeof telegramRequest=async(method,secret,payload,signal)=>{
  assert.equal(secret,fakeToken);
  if(method==='getMe')return bot;
  assert.equal(method,'getUpdates');
  calls.push({payload,signal});
  return [[],poll.promise,late.promise][calls.length-1]??new Promise(()=>{});
 };
 const connector=new TelegramConnector(store,async()=>false,request);
 t.after(()=>connector.stop());
 await connector.control({action:'connect',token:fakeToken},'user');
 assert.equal((await status(connector)).phase,'connected');
 assert.equal(readFileSync(join(root,'telegram','credential.enc')).includes(fakeToken),false);
 poll.resolve([update,update,{...update,update_id:112,message:{...update.message,chat:{id:-10,type:'group'}}}]);
 await tick();
 const delivered=await status(connector,42);
 assert.deepEqual(delivered.conversations,[{chatId:42,title:'联系人'}]);
 assert.deepEqual(delivered.messages.map(row=>row.text),['你好\n原始正文']);
 assert.equal((calls[2]?.payload as {offset:number}).offset,113);
 assert.equal(store.load().inboxes['101']?.messages.length,1);
 connector.stop();
 assert.equal(calls[2]?.signal.aborted,true);
 late.resolve([{...update,update_id:114,message:{...update.message,message_id:18}}]);
 await tick();
 const restored=new TelegramConnector(store,async()=>false,request);
 t.after(()=>restored.stop());
 restored.start();
 assert.equal((calls[3]?.payload as {offset:number}).offset,113);
 assert.equal((await status(restored,42)).messages.length,1);
});

test('reply needs one explicit approval, goes to the original chat, and reuses the acceptance receipt',async t=>{
 const {store}=fixture(t);
 const never=deferred<unknown>();
 const submitted:object[]=[];
 let approved=false;
 const seen:TelegramConfirmation[]=[];
 const connector=new TelegramConnector(store,async confirmation=>{seen.push(confirmation);return approved;},async(method,_token,payload)=>{
  if(method==='getMe')return bot;
  if(method==='getUpdates')return (payload as {timeout:number}).timeout?never.promise:[update];
  submitted.push(payload);
  return {message_id:18,date:1700000001,chat:{id:42}};
 });
 t.after(()=>connector.stop());
 await connector.control({action:'connect',token:fakeToken},'user');
 const reply={action:'reply',revision:(await status(connector)).bot!.revision,chatId:42,messageId:17,text:'第一行\n第二行',requestId:randomUUID()};
 await assert.rejects(connector.control(reply,'agent'),/telegram_denied/);
 await assert.rejects(connector.control({...reply,approved:true},'user'),/telegram_invalid_input/);
 await assert.rejects(connector.control({...reply,chatId:43},'user'),/telegram_unknown_chat/);
 assert.deepEqual(await connector.control(reply,'user'),{ok:true,outcome:'cancelled'});
 assert.equal(submitted.length,0);
 approved=true;
 const receipt=await connector.control(reply,'user');
 assert.deepEqual(seen.at(-1),{bot:'test_bot',chatId:42,title:'联系人',text:reply.text,threadId:undefined});
 assert.deepEqual(submitted,[{chat_id:42,message_thread_id:undefined,text:reply.text}]);
 assert.deepEqual(await connector.control(reply,'user'),receipt);
 await assert.rejects(connector.control({...reply,text:'不同正文'},'user'),/telegram_changed/);
 assert.equal((await status(connector,42)).messages.filter(row=>row.outgoing).length,1);
 assert.equal(submitted.length,1);
});

for(const revoke of [false,true])test(revoke?'revocation removes credentials and invalidates a waiting approval':'disconnect aborts polling and invalidates a waiting approval',async t=>{
 const {store}=fixture(t);
 const pending=deferred<unknown>(), approval=deferred<boolean>();
 let signal:AbortSignal|undefined, sends=0;
 const connector=new TelegramConnector(store,()=>approval.promise,async(method,_secret,payload,requestSignal)=>{
  if(method==='getMe')return bot;
  if(method==='sendMessage'){sends++;return {};}
  if(!(payload as {timeout:number}).timeout)return [update];
  signal=requestSignal;
  return pending.promise;
 });
 t.after(()=>connector.stop());
 await connector.control({action:'connect',token:fakeToken},'user');
 const revision=(await status(connector)).bot!.revision;
 const input={action:'reply',revision,chatId:42,messageId:17,text:'回复',requestId:randomUUID()};
 const sending=connector.control(input,'user');
 if(revoke){pending.reject(new TelegramApiError(401));await tick();}
 else {
  await connector.control({action:'disconnect',revision},'user');
  pending.resolve([{...update,update_id:112,message:{...update.message,message_id:19}}]);
 }
 assert.equal(signal?.aborted,true);
 assert.equal((await status(connector)).phase,'disconnected');
 assert.equal(store.load().connection,undefined);
 assert.equal(store.load().inboxes['101']?.messages.length,1);
 approval.resolve(true);
 await assert.rejects(sending,/telegram_changed/);
 await assert.rejects(connector.control(input,'user'),/telegram_changed/);
 assert.equal(sends,0);
});

test('unknown send outcomes survive restart and are not replayed',async t=>{
 const {store}=fixture(t);
 let sends=0;
 const request:typeof telegramRequest=async(method,_secret,payload)=>{
  if(method==='getMe')return bot;
  if(method==='getUpdates')return (payload as {timeout:number}).timeout?new Promise(()=>{}):[update];
  sends++;
  throw Error('response lost');
 };
 const connector=new TelegramConnector(store,async()=>true,request);
 t.after(()=>connector.stop());
 await connector.control({action:'connect',token:fakeToken},'user');
 const input={action:'reply',revision:(await status(connector)).bot!.revision,chatId:42,messageId:17,text:'回复',requestId:randomUUID()};
 await assert.rejects(connector.control(input,'user'),/telegram_send_unknown/);
 connector.stop();
 const restored=new TelegramConnector(store,async()=>true,request);
 t.after(()=>restored.stop());
 restored.start();
 await assert.rejects(restored.control(input,'user'),/telegram_send_unknown/);
 await assert.rejects(restored.control({...input,requestId:randomUUID()},'user'),/telegram_send_unknown/);
 assert.equal(sends,1);
});

test('failed persistence leaves the update available for the next poll',async t=>{
 const {store}=fixture(t);
 const retry=deferred<void>();
 const stopPoll=deferred<unknown>();
 const offsets:(number|undefined)[]=[];
 const save=store.save.bind(store);
 let failNextWrite=false;
 store.save=state=>{
  if(failNextWrite){failNextWrite=false;throw Error('temporary disk failure');}
  save(state);
 };
 const request:typeof telegramRequest=async(method,_secret,payload)=>{
  if(method==='getMe')return bot;
  const query=payload as {offset?:number;timeout:number};
  if(!query.timeout)return [];
  offsets.push(query.offset);
  if(offsets.length===1)failNextWrite=true;
  return offsets.length<=2?[update]:stopPoll.promise;
 };
 const pause=(async()=>retry.promise) as typeof import('node:timers/promises').setTimeout;
 const connector=new TelegramConnector(store,async()=>false,request,pause);
 t.after(()=>connector.stop());
 await connector.control({action:'connect',token:fakeToken},'user');
 await tick();
 assert.equal((await status(connector)).phase,'reconnecting');
 assert.equal(store.load().inboxes['101']?.offset,undefined);
 retry.resolve();
 await tick();
 assert.deepEqual(offsets,[undefined,undefined,112]);
 assert.equal((await status(connector,42)).messages.length,1);
 assert.equal((await status(connector)).phase,'connected');
});
