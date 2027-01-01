import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {Worker} from 'node:worker_threads';
import {TeamStore} from '../src/service/team-store.js';
import {OperationReceipts,type OperationRequest} from '../src/service/operation-receipts.js';
import {privateTempDir} from './helpers/private-temp.js';

const input:OperationRequest={module:'tool-approval',operation:'decision',idempotencyKey:'shared-id',
 target:{room:'source',agent:'member',path:'private-test-path'},
 confirmation:{decision:'allow_once',args:['private-test-input']},
 authorizationGeneration:'grant-one',permissionRevision:4,expiresAt:3000};

function fixture(){
 const root=privateTempDir(join(tmpdir(),'kteam-receipts-'));
 let store=new TeamStore(root);
 return {root,receipts:new OperationReceipts(store),
  restart(){store.close();store=new TeamStore(root);store.recover();return new OperationReceipts(store);},
  close(){store.close();rmSync(root,{recursive:true,force:true});}};
}

test('two concurrent SQLite writers claim exactly one execution slot',async()=>{
 const f=fixture(),gate=new SharedArrayBuffer(4);
 const workers:Worker[]=[];
 try{
  const claim=()=>new Promise<boolean>((resolve,reject)=>{
   const worker=new Worker(`
    const {parentPort,workerData:d}=require('node:worker_threads');
    (async()=>{
     const {TeamStore}=await import(d.store);
     const {OperationReceipts}=await import(d.receipts);
     const store=new TeamStore(d.root);
     try{
      const gate=new Int32Array(d.gate);
      if(Atomics.add(gate,0,1)===0){
       if(Atomics.wait(gate,0,1,30000)==='timed-out')throw new Error('second writer did not start');
      }else Atomics.notify(gate,0);
      parentPort.postMessage(new OperationReceipts(store).begin(d.input,1000).reused);
     }finally{store.close();}
    })().catch(e=>{throw e;});
   `,{eval:true,workerData:{gate,input,root:f.root,
    store:new URL('../src/service/team-store.js',import.meta.url).href,
    receipts:new URL('../src/service/operation-receipts.js',import.meta.url).href}});
   workers.push(worker);
   worker.once('message',resolve);worker.once('error',reject);
   worker.once('exit',code=>{if(code)reject(Error('writer failed '+code));});
  });
  assert.deepEqual((await Promise.all([claim(),claim()])).sort(),[false,true]);
  const claimRecord=f.receipts.get(input);
  assert.equal(claimRecord?.revision,1);
  assert.doesNotMatch(JSON.stringify(claimRecord),/private-test/);
 }finally{await Promise.all(workers.map(worker=>worker.terminate()));f.close();}
});

test('authorization, exact operation and target are checked without sharing keys across modules',()=>{
 const f=fixture(),r=f.receipts;
 try{
  assert.throws(()=>r.begin(input,3000),/authorization_expired/);
  assert.throws(()=>r.begin({...input,revoked:true},1000),/authorization_revoked/);
  assert.equal(r.get(input),null);
  assert.equal(r.begin(input,1000).reused,false);
  assert.equal(r.begin({...input,target:{path:'private-test-path',agent:'member',room:'source'}},1001).reused,true);
  for(const change of [{target:{...input.target,room:'other'}},{confirmation:{decision:'deny'}},
    {operation:'another'},{authorizationGeneration:'grant-two'},{permissionRevision:5}]){
   assert.throws(()=>r.begin({...input,...change},1002),/receipt_conflict/);
  }
  const other={...input,module:'routine-return' as const};
  assert.equal(r.begin(other,1003).reused,false);
  const done=r.complete(other,{status:'succeeded',reference:'event-2'});
  assert.deepEqual(r.complete(other,{status:'succeeded',reference:'event-2'}),done);
  assert.throws(()=>r.complete(other,{status:'failed',reference:'unrelated'}),/receipt_conflict/);
  assert.equal(r.get(input)?.status,'executing');
  assert.equal(f.restart().get(other)?.latestReceipt?.reference,'event-2');
 }finally{f.close();}
});

test('expiry, revocation, late completion and failed checks preserve uncertainty after a restart',async()=>{
 const f=fixture();
 try{
  f.receipts.begin(input,1000);
  const r=f.restart();
  assert.equal(r.get(input)?.status,'unknown');
  assert.equal(r.begin(input,2000).reused,true);
  assert.throws(()=>r.begin({...input,expiresAt:9000},3100),/authorization_expired/);
  assert.throws(()=>r.begin({...input,revoked:true},2500),/authorization_revoked/);
  assert.throws(()=>r.complete(input,{status:'succeeded',reference:'late'}),/reconcile_required/);
  await assert.rejects(r.reconcile(input,async()=>{throw Error('offline');}),/offline/);
  assert.equal((await r.reconcile(input,async()=>null))?.status,'unknown');
  let checks=0;
  const observe=async()=>{checks++;return {status:'succeeded' as const,reference:'original-event'};};
  await assert.rejects(r.reconcile({...input,target:{room:'another'}},observe),/receipt_conflict/);
  const ok=await r.reconcile(input,observe);
  assert.deepEqual(await r.reconcile(input,observe),ok);
  assert.equal(checks,1);
  assert.equal(f.restart().get(input)?.latestReceipt?.reference,'original-event');
 }finally{f.close();}
});
