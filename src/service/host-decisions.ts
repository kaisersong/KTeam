import type {BudgetScope} from '../protocol/call-budgets.js';

export function access(api:boolean,schema:boolean,read:boolean){
 return api&&schema?'read_write':read?'read_only':'upgrade';
}

export function submission(local:boolean,attachment:boolean,manual:boolean){
 if(!local)return 'sender_identity_mismatch';
 if(attachment)return 'attachment_id_conflict';
 if(manual)return 'work_input_id_conflict';
 return null;
}

export function sourceScope(background:boolean,group:boolean,delegated:boolean,assistant:boolean,direct:boolean):BudgetScope|undefined{
 if(background)return 'background';
 if(group)return 'group';
 if(!delegated&&!assistant&&!direct)return 'background';
 return undefined;
}

export function allowance(legacy:number|undefined,configured:number|null,staged:boolean){
 const limit=configured===null?legacy:legacy===undefined?configured:Math.min(legacy,configured);
 const final=legacy!==undefined&&limit===legacy&&staged?Math.min(4,Math.floor(legacy/5)):0;
 return {limit,final};
}

export function full(calls:number,limit:number|undefined,reviewing:boolean,final:number,inReview:number){
 return limit!==undefined&&calls+(reviewing?0:Math.max(0,final-inReview))>=limit;
}

export function settlement(prior:string,phase:string){
 if(prior===phase||prior==='responded'||phase==='reserved')return;
 return {pending:prior==='reserved'?1:0,unknown:phase==='unknown'?1:prior==='unknown'&&phase==='responded'?-1:0};
}
