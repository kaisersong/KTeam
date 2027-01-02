import {join} from 'node:path';
const decide=require(join(__dirname,'kernel.node'));
const cap=n=>n==null?0:n+1;
const phase=s=>['reserved','unknown','responded'].indexOf(s)+1;
export const access=(api,schema,read)=>['read_write','read_only','upgrade'][decide(1,+api,+schema,+read)];
export const submission=(local,attachment,manual)=>[null,'sender_identity_mismatch','attachment_id_conflict','work_input_id_conflict'][decide(2,+local,+attachment,+manual)];
export const sourceScope=(background,group,delegated,assistant,direct)=>[undefined,'background','group'][decide(3,+background,+group,+delegated,+assistant,+direct)];
export function allowance(legacy,configured,staged){
 const n=decide(4,cap(legacy),cap(configured));
 return {limit:n?n-1:undefined,final:decide(5,cap(legacy),n,+staged)};
}
export const full=(calls,limit,reviewing,final,inReview)=>decide(6,calls,cap(limit),+reviewing,final,inReview)===1;
export function settlement(prior,next){
 const n=decide(7,phase(prior),phase(next),+(prior===next));
 if(n===0)return;
 return {pending:n===1||n===2?1:0,unknown:n===2||n===3?1:n===4?-1:0};
}
