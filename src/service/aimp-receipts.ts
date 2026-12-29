import type {MailFile} from '../protocol/aimp-mail-files.js';
import type {AimpAct,AimpProgress} from '../protocol/aimp-network.js';

type Receipt=NonNullable<AimpProgress['last']>;
export type SentLetter={files?:MailFile[];innerId?:string;replyTo?:string;waitId?:string;to:string;body?:string;thread?:string;act?:AimpAct;last:Receipt};
export type DeliveryUpdate={letter:SentLetter;status:Receipt['status']};
type Plan={due:number;attempt:number;expedited?:boolean};
function keyFor(scope:string,letter:SentLetter){
 return JSON.stringify([scope,letter.to,letter.last.id,letter.last.at]);
}

function pending(last:Receipt){
 return !!last.id&&/^[a-zA-Z0-9_-]{1,128}$/.test(last.id)&&
  (last.status==='waiting'||last.status==='held_for_review'||last.status==='unknown');
}

// First reads of retained history and newly sent mail take priority over
// repeated polls. The host keeps only the last 100 letters. No message
// contents or credentials are needed in the retry schedule.
export class ReceiptSchedule{
 private retries=new Map<string,Plan>();
 // A newly paired reply is a reason to read the Relay receipt, never a
 // substitute for one. ACK can cross the reply, so allow two quick rechecks.
 expedite(scope:string,letter:SentLetter){
  if(!pending(letter.last))return false;
  this.retries.set(keyFor(scope,letter),{due:0,attempt:0,expedited:true});
  return true;
 }
 forgetSettled(scope:string,sent:SentLetter[]){
  for(const letter of sent)if(!pending(letter.last))this.retries.delete(keyFor(scope,letter));
 }
 nextExpedited(){
  let due=Infinity;
  for(const plan of this.retries.values())if(plan.expedited)due=Math.min(due,plan.due);
  return due;
 }
 take(scope:string,sent:SentLetter[],now:number,expeditedOnly=false){
  const plans=new Map<string,Plan>();
  const due=sent.slice().reverse().flatMap(letter=>{
   if(!pending(letter.last))return [];
   const key=keyFor(scope,letter);
   if(plans.has(key))return [];
   const plan=this.retries.get(key)??{due:0,attempt:0};
   plans.set(key,plan);
   return plan.due<=now&&(!expeditedOnly||plan.expedited)?[{letter,plan}]:[];
  });
  this.retries=plans;
  return due.sort((a,b)=>Number(!!b.plan.expedited)-Number(!!a.plan.expedited)||a.plan.due-b.plan.due)
   .slice(0,4).map(({letter,plan})=>{
   if(plan.expedited&&plan.attempt<2)plan.due=now+(plan.attempt++===0?1000:3000);
   else{
    if(plan.expedited){plan.expedited=false;plan.attempt=0;}
    plan.due=now+10000*2**Math.min(5,plan.attempt++);
   }
   return letter;
  });
 }
}

// A status read may finish after another read, a new send or consent change.
// Merge only the receipt into the current row. Never restore an old session.
export function mergeReceipts(sent:SentLetter[],updates:DeliveryUpdate[]){
 let changed=false;
 for(const {letter:{to,last},status} of updates){
  if(status==='unknown'||status==='rejected')continue;
  const row=sent.find(r=>r.to===to&&r.last.id===last.id&&r.last.at===last.at);
  if(!row||!pending(row.last)||row.last.status===status)continue;
  if(row.last.status!==last.status&&status!=='delivered'&&status!=='expired')continue;
  row.last.status=status;
  changed=true;
 }
 return changed;
}
