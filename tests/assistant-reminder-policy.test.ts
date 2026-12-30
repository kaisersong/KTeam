import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {decideReminder,currentFact,type ReminderEvidence} from '../src/service/assistant-reminder-policy.js';
test('requested reminders respect access, handling and uncertain delivery',()=>{
 for(const fact of ['fulfilled','uncertain','withdrawn'] as const){
  const requested={origin:'requested' as const,allowed:true,due:true,fact};
  assert.deepEqual(decideReminder(requested),{action:'send',reason:'requested_check'});
  assert.equal(decideReminder({...requested,handled:true}).reason,'handled');
  assert.equal(decideReminder({...requested,allowed:false}).reason,'no_access');
  assert.equal(decideReminder({...requested,snoozed:true}).reason,'snoozed');
  assert.equal(decideReminder({...requested,due:false}).reason,'outside_window');
  assert.equal(decideReminder({...requested,delivery:'unconfirmed'}).action,'reconcile');
  assert.equal(decideReminder({...requested,delivery:'sent'}).reason,'delivered');
 }
});

test('only current, complete evidence for the same action establishes withdrawal',()=>{
 const identity={audience:'room',instance:'ticket',action:'process',round:'1',window:'morning'};
 const now=Date.now(),minute=60_000,revision='1';
 const evidence:ReminderEvidence={for:identity,revision,checkedAt:now,validUntil:now+minute,scope:'instance',fact:'withdrawn'};
 for(const difference of [{scope:'partial'},{scope:'missing'},{checkedAt:now+1},{validUntil:now},{revision:'old'},
  {for:{...identity,action:'another'}}] as const){
  assert.equal(currentFact(identity,{...evidence,...difference},revision,now),'uncertain');
 }
 assert.equal(currentFact(identity,undefined,revision,now),'uncertain');
 assert.equal(currentFact(identity,evidence,revision,now),'withdrawn');
});
