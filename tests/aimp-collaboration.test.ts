import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {AimpCollaboration} from '../src/service/aimp-collaboration.js';
import {KTeamError} from '../src/errors.js';

const peers=['first@left.aimp.space','second@right.aimp.space'];
const start={action:'start',goal:'Review a permission check',revision:'1',peers};
const scope='current';
const prefix='AIMP-COLLAB/1\n';
const plan=JSON.stringify({a:'Review protocol semantics',b:'Review acceptance steps'});
function fixture(t:TestContext){
 const dir=mkdtempSync(join(tmpdir(),'collab-journal-'));
 const sent:{to:string;thread:string;body:string}[]=[],calls:string[]=[];
 const state={active:true,permission:true,scope,now:Date.now(),uncertain:false,plan};
 const transport={
  noticeScope:()=>state.scope,
  async collaborationAuthority(){
   if(!state.permission)throw new KTeamError('aimp_permission_required',403);
   return {scope:state.scope,grants:['ga','gb']};
  },
  async sendCollaboration(_scope:string,addresses:string[],_grants:string[],i:number,thread:string,body:string,claim:()=>boolean){
   assert(claim());
   sent.push({to:addresses[i]!,thread,body});return !state.uncertain;
  },
  async verifiedCollaboration(_scope:string,from:string,outer:unknown){
   const e=outer as {verified:boolean;thread:string;body:string};
   return e.verified?{thread:e.thread,body:e.body,from,sentAt:state.now,expiresAt:state.now+5000,eventId:'id'}:undefined;
  }
 };
 async function turn(input:string,_signal:AbortSignal,purpose:'plan'|'summary'){
  calls.push(purpose);
  if(purpose==='plan')return state.plan;
  const data=JSON.parse(input);
  assert.deepEqual(data.finalPositions,[{slot:'A',lines:['A2']},{slot:'B',lines:['B2']}]);
  assert.ok(!input.includes('comments on b'));
  return JSON.stringify({A:[1],B:[1],decision:'Combined text'});
 }
 const open=()=>new AimpCollaboration(dir,transport,turn,()=>state.active,()=>{},()=>state.now);
 let host=open();
 t.after(async()=>{await host.close();rmSync(dir,{recursive:true,force:true});});
 const current=async()=>(await host.action({action:'list'})).jobs[0]!;
 async function give(i:number,verified=true,override:Record<string,string>={},from=peers[i]!){
  const data=JSON.parse(sent[i]!.body.slice(prefix.length));
  const body=prefix+JSON.stringify({id:data.id,slot:data.slot,kind:'result',draft:'initial',review:'comments on '+data.slot,revision:i?'B2':'A2',...override});
  await host.receive(scope,from,sent[i]!.thread,{body,verified,thread:sent[i]!.thread});
 }
 return {state,sent,calls,give,current,get host(){return host;},async restart(){await host.close();host=open();}};
}
test('one user grant, two distinct tasks, verified results only and one synthesis after restart',async t=>{
 const f=fixture(t);
 await f.host.action(start);await f.host.drain();
 assert.equal((await f.current()).phase,'waiting');
 assert.equal(f.sent.length,2);
 const [a,b]=f.sent.map(r=>JSON.parse(r.body.slice(prefix.length)));
 assert.equal(a.peer,peers[1]);assert.equal(b.peer,peers[0]);
 assert.equal(a.id,b.id);assert.equal(a.until,b.until);assert.equal(a.goal,b.goal);
 assert.notEqual(a.task,b.task);
 await f.give(1,false);await f.give(1,true,{slot:'a'});await f.give(1,true,{},peers[0]);
 await f.give(1,true,{id:'different'});
 await f.give(0);await f.give(0,true,{revision:'changed'});await f.host.drain();
 assert.equal((await f.current()).phase,'waiting');
 await f.restart();
 await f.give(1);await Promise.all([f.host.drain(),f.host.drain()]);
 assert.match((await f.current()).summary!,/Combined text[\s\S]*「A2」[\s\S]*「B2」/);
 await f.restart();await f.give(0);await f.host.drain();
 assert.equal(f.sent.length,2);
 assert.deepEqual(f.calls,['plan','summary']);
 f.state.scope='different';
 assert.equal(await f.current(),undefined);
});
test('unconfirmed, conflicting and malformed starts cannot dispatch',async t=>{
 const f=fixture(t);
 await assert.rejects(f.host.action({...start,recipients:peers}));
 await assert.rejects(f.host.action({...start,peers:[peers[0],peers[0]]}));
 f.state.permission=false;await assert.rejects(f.host.action(start));
 f.state.permission=true;f.state.plan='{"a":"shared","b":"shared"}';
 await f.host.action(start);await f.host.drain();
 assert.equal((await f.current()).phase,'failed');assert.equal(f.sent.length,0);
});
test('unknown outbound state is never repeated on reads or restart',async t=>{
 const f=fixture(t);
 f.state.uncertain=true;
 await f.host.action(start);await f.host.drain();await f.restart();await f.host.drain();
 assert.equal((await f.current()).phase,'failed');
 assert.equal(f.sent.length,1);
});
for(const reason of ['cancel','revoke','expire']){
 test('collaboration stops before synthesis on '+reason,async t=>{
  const f=fixture(t);
  await f.host.action(start);await f.host.drain();
  await assert.rejects(f.host.action(start));
  await f.give(0);await f.give(1);
  if(reason==='cancel')await f.host.action({action:'cancel',id:(await f.current()).id});
  if(reason==='revoke')f.state.permission=false;
  if(reason==='expire')f.state.now+=1800001;
  await f.host.drain();await f.restart();
  assert.equal((await f.current()).phase,reason==='cancel'?'cancelled':'failed');
  assert.deepEqual(f.calls,['plan']);
 });
}
