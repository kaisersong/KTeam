import {test} from 'node:test';
import assert from 'node:assert/strict';
import {access,allowance,full,settlement,sourceScope,submission} from '../src/service/host-decisions.js';

test('host version negotiation and duplicate message conflicts keep their priority',()=>{
 for(const api of [false,true])for(const schema of [false,true]){
  assert.equal(access(api,schema,false),api&&schema?'read_write':'upgrade');
  assert.equal(access(api,schema,true),api&&schema?'read_write':'read_only');
 }
 assert.equal(submission(false,true,true),'sender_identity_mismatch');
 assert.equal(submission(true,true,true),'attachment_id_conflict');
 assert.equal(submission(true,false,true),'work_input_id_conflict');
 assert.equal(submission(true,false,false),null);
});
test('automatic and delegated roots retain their source and reserve only contracted review calls',()=>{
 assert.equal(sourceScope(true,true,true,false,false),'background');
 assert.equal(sourceScope(false,true,true,false,false),'group');
 assert.equal(sourceScope(false,false,true,false,false),undefined);
 assert.equal(sourceScope(false,false,false,true,false),undefined);
 assert.deepEqual(allowance(undefined,null,true),{limit:undefined,final:0});
 assert.deepEqual(allowance(20,10,true),{limit:10,final:0});
 assert.deepEqual(allowance(20,25,true),{limit:20,final:4});
 assert.equal(full(16,20,false,4,0),true);
 assert.equal(full(16,20,true,4,0),false);
 assert.equal(full(20,20,true,4,4),true);
});
test('a late response reconciles an unknown receipt once and never opens a second reservation',()=>{
 assert.deepEqual(settlement('reserved','unknown'),{pending:1,unknown:1});
 assert.equal(settlement('unknown','unknown'),undefined);
 assert.equal(settlement('unknown','reserved'),undefined);
 assert.deepEqual(settlement('unknown','responded'),{pending:0,unknown:-1});
 assert.equal(settlement('responded','unknown'),undefined);
});
