import {fields,KTeamError,record} from '../errors.js';
import {budgetScopes,unlimitedCallBudgets,type BudgetScope,type CallBudgets,type CallBudgetPolicy,type CallBudgetView} from '../protocol/call-budgets.js';
import {calendarWindow} from '../runtime/calendar.js';
import type {TeamStore,TeamSettings} from './team-store.js';

const key='call-budget-settings';
function limit(value:unknown){
 if(value===null)return null;
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1)throw new KTeamError('invalid_call_budget');
 return value;
}
function parseLimits(value:unknown):CallBudgets{
 const input=record(value);
 fields(input,[...budgetScopes]);
 const limits=unlimitedCallBudgets();
 for(const scope of budgetScopes){
  const row=record(input[scope]);
  fields(row,['perTask','daily']);
  limits[scope]={perTask:limit(row.perTask),daily:limit(row.daily)};
 }
 return limits;
}
export function callBudgetPolicy(store:TeamStore):CallBudgetPolicy{
 const saved=store.state<CallBudgetPolicy>(key);
 if(saved===null)return {revision:0,limits:unlimitedCallBudgets()};
 if(!Number.isSafeInteger(saved.revision)||saved.revision<1)throw new KTeamError('invalid_call_budget');
 return {revision:saved.revision,limits:parseLimits(saved.limits)};
}

// Category keys cannot collide with a room, voice lease or assistant turn.
const dailyKey=(day:string,scope:BudgetScope)=>day+'/budget:'+scope;
export function callBudgetView(store:TeamStore):CallBudgetView{
 return store.transaction(()=>{
  const day=calendarWindow().today;
  const used={background:0,group:0,delegation:0};
  for(const scope of budgetScopes)used[scope]=store.callCount(dailyKey(day,scope));
  return {...callBudgetPolicy(store),day,used};
 });
}
export function saveCallBudgets(store:TeamStore,value:unknown){
 const input=record(value);
 fields(input,['expectedRevision','limits']);
 const limits=parseLimits(input.limits);
 return store.transaction(()=>{
  const prior=callBudgetPolicy(store);
  if(input.expectedRevision!==prior.revision)throw new KTeamError('app_settings_changed',409);
  if(JSON.stringify(limits)!==JSON.stringify(prior.limits)){
   store.setState(key,{revision:prior.revision+1,limits});
  }
  return callBudgetView(store);
 });
}

export function serviceScope(team:TeamSettings):BudgetScope{
 return team.kind==='group'?'group':team.kind==='peer'?'delegation':'background';
}
export function budgetExceeded(scope:BudgetScope,period:'task'|'day'):never{
 throw new KTeamError('team_budget_exhausted',409,{causeCode:scope+'_'+period+'_call_limit'});
}
// Called inside the same BEGIN IMMEDIATE as the request witness and root ledger.
// A delegated request counts once towards its source and once towards the
// narrower delegation cap. It is still only one request in the room ledger.
export function chargeDailyCalls(store:TeamStore,day:string,limits:CallBudgets,scopes:BudgetScope[]){
 for(const scope of scopes){
  const cap=limits[scope].daily,id=dailyKey(day,scope);
  if(cap!==null&&store.callCount(id)>=cap)budgetExceeded(scope,'day');
  store.incrementCallCount(id);
 }
}
