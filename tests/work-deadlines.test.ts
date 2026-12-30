import {test} from 'node:test';
import assert from 'node:assert/strict';
import {confirmationDeadline,decisionDeadline,deliveryTiming,newWorkDeadline,executionWindowMs,memberHandoffDeadline} from '../src/service/work-deadlines.js';
const now=Date.parse('2026-11-17T00:00:00Z'),hour=3600000;
const task=(hours:number)=>({terms:{deadline:new Date(now+hours*hour).toISOString()}});
test('a day for human confirmation is separate from execution, grant and unattended deadlines',()=>{
 const contract=(job:any)=>Date.parse(newWorkDeadline(job,now,true));
 assert.equal(contract({}),now+25*hour);
 assert.equal(contract({trigger:'peer'}),now+25*hour);
 assert.equal(contract({groupPlan:{mode:'work',stages:[{},{}]}}),now+27*hour);
 assert.equal(contract({trigger:'recovery'}),now+25*hour);
 for(const job of [{routine:{}},{groupResponse:{}},{trigger:'followup'},{peer:{consultation:true}}])assert.equal(contract(job),now+hour);
 const due=confirmationDeadline(now,contract({}),false);
 assert.equal(due,now+24*hour);
 assert.equal(confirmationDeadline(now,contract({}),true),now+hour);
 assert.equal(confirmationDeadline(now,contract({}),false,now+12*hour),now+12*hour);
 assert.equal(confirmationDeadline(now,now+500,false),now+500);
 assert.equal(confirmationDeadline(now,undefined,false),now+hour);
 for(const limit of [NaN,now,now-1])assert.throws(()=>confirmationDeadline(now,limit,false),/tool_approval_expired/);
 assert.equal(decisionDeadline(due,now),now+hour);
 assert.equal(decisionDeadline(due,due-1),due);
 assert.equal(executionWindowMs(task(25),now),hour);
});
test('a five-stage group contract includes member windows and final review while independent executions remain bounded',()=>{
 const plan={groupPlan:{mode:'work',stages:Array.from({length:5},()=>({requests:[{}]}))}};
 assert.equal(Date.parse(newWorkDeadline(plan,now)),now+6*hour);
 assert.equal(Date.parse(newWorkDeadline({...plan,groupResponse:{}},now)),now+hour);
 assert.equal(Date.parse(newWorkDeadline({},now)),now+hour);
 assert.equal(executionWindowMs(task(6),now),hour);
 assert.equal(executionWindowMs(task(.25),now),hour/4);
 assert.equal(executionWindowMs(task(-1),now),0);
 assert.throws(()=>newWorkDeadline({groupPlan:{mode:'work',stages:Array(9)}},now));
});
test('implicit member waits use the captured contract without extending it; explicit deadlines, missing and invalid limits fail closed',()=>{
 const captured=task(6),snapshot=JSON.stringify(captured);
 assert.equal(memberHandoffDeadline(captured,undefined,now+31*60000),now+6*hour);
 assert.equal(memberHandoffDeadline(captured,10,now),now+10*60000);
 assert.equal(memberHandoffDeadline(task(.1),60,now),now+.1*hour);
 assert.equal(memberHandoffDeadline(task(-1),undefined,now),now-hour);
 assert.equal(JSON.stringify(captured),snapshot);
 for(const minutes of [0,-1,61,1.5,NaN])assert.throws(()=>memberHandoffDeadline(captured,minutes,now));
 assert.throws(()=>memberHandoffDeadline({},undefined,now));
 assert.throws(()=>executionWindowMs({},now));
});

test('delivery cutoff includes the boundary, uses the tightest contract, and never guesses missing time',()=>{
 const due=Date.parse('2026-12-18T12:00:00+08:00');
 assert.equal(deliveryTiming(due-1000,due,due+60000),'verified');
 assert.equal(deliveryTiming(due,due,due+60000),'verified');
 assert.equal(deliveryTiming(due+1000,due,due+60000),'late');
 assert.equal(deliveryTiming(due,due,due-1),'late');
 assert.equal(deliveryTiming(NaN,due),'unknown');
 assert.equal(deliveryTiming(due,NaN),'unknown');
});
