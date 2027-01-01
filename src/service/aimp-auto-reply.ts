import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {dispatchAimpTask} from './aimp-dispatch.js';
import {WebhookNotAuthorized,WebhookOutcomeUnknown} from './aimp-task-webhook.js';
import {AimpAnswerError,plainAimpText} from './aimp-assistant-turn.js';
import type {AimpLetter,RuleTarget} from '../protocol/aimp-network.js';
import type {AimpNetwork,AutoSource} from './aimp-network.js';
import {KTeamError} from '../errors.js';
import {trackedId} from './aimp-verify-proposal.js';
import {failureText,isTaskFailure,type TaskFailure} from '../protocol/aimp-task-failure.js';

type ViewState=NonNullable<AimpLetter['autoStatus']>;
type Work={mail:string;source:string;answer:string|null;event:string|null;attempts:number;report:string|null};
type Turn=(body:string,signal:AbortSignal)=>Promise<string>;
type Network=Pick<AimpNetwork,'automaticProposal'|'deliverAutomatically'>;

// This journal belongs to the device receiver, not to any project or chat.
// Keep the signed input until the last authorization check. Retain only
// receipt metadata after completion, never a second copy of the conversation.
export class AimpAutoReply{
 private readonly db:DatabaseSync;
 private readonly stop=new AbortController();
 private active?:Promise<void>;
 constructor(root:string,private network:Network,private turn:Turn,private available:()=>boolean,
             private changed:()=>void,private now:()=>number=Date.now,
             private dispatch:typeof dispatchAimpTask=dispatchAimpTask){
  this.db=new DatabaseSync(join(root,'aimp-auto-reply.sqlite'));
  this.db.exec(`PRAGMA busy_timeout=3000;
   CREATE TABLE IF NOT EXISTS proposals(
    mail TEXT PRIMARY KEY,scope TEXT NOT NULL,peer TEXT NOT NULL,event TEXT,
    source TEXT,state TEXT NOT NULL,answer TEXT,attempts INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL,UNIQUE(scope,peer,event));
   CREATE INDEX IF NOT EXISTS proposals_due ON proposals(state,due);
   UPDATE proposals SET state='uncertain',source=NULL,answer=NULL WHERE state IN ('running','sending');`);
  const columns=this.db.prepare('PRAGMA table_info(proposals)').all();
  if(!columns.some(col=>col.name==='target'))this.db.exec('ALTER TABLE proposals ADD COLUMN target TEXT');
  if(!columns.some(col=>col.name==='failure'))this.db.exec('ALTER TABLE proposals ADD COLUMN failure TEXT');
  if(!columns.some(col=>col.name==='report'))this.db.exec('ALTER TABLE proposals ADD COLUMN report TEXT');
  if(!columns.some(col=>col.name==='notice'))this.db.exec('ALTER TABLE proposals ADD COLUMN notice TEXT');
  this.db.exec("UPDATE proposals SET state='failed',notice='uncertain' WHERE state='uncertain' AND report IS NOT NULL");
 }
 projection(mail:string):Pick<AimpLetter,'autoStatus'|'autoTarget'|'autoFailure'|'failureNotice'>{
  const row=this.db.prepare('SELECT state,target,failure,notice FROM proposals WHERE mail=?').get(mail);
  if(!row)return {};
  const autoStatus:ViewState=row.state==='sending'?'ready':row.state as ViewState;
  const failure=row.failure;
  const detail=autoStatus==='failed'&&row.target==='assistant'&&
   (failure==='reasoning_only'||failure==='incomplete'||failure==='empty'||failure==='timeout'||failure==='input_rejected'||failure==='request_unknown');
  const n=row.notice;
  return {autoStatus,...(row.target?{autoTarget:row.target as RuleTarget}:{}),...(detail?{autoFailure:failure}:{}),
   ...(n==='sent'||n==='failed'||n==='blocked'||n==='uncertain'?{failureNotice:n}:{})};
 }
 status(mail:string){
  return this.projection(mail).autoStatus;
 }
 enqueue(mail:string,source:AutoSource){
  // A peer clock can lead by up to one minute. Delay admission, never
  // trust a future timestamp to extend the signed expiry.
  const now=this.now(),sentAt=Date.parse((source.outer as {sent_at?:string})?.sent_at??'');
  const due=sentAt>now&&sentAt<=now+60000?sentAt:now;
  const result=this.db.prepare(`INSERT OR IGNORE INTO proposals(mail,scope,peer,source,state,due)
    VALUES(?,?,?,?,'queued',?)`).run(mail,source.scope,source.from,JSON.stringify(source),due);
  if(result.changes)this.changed();
 }
 drain(){
  if(this.stop.signal.aborted)return Promise.resolve();
  return this.active??=this.processBatch().finally(()=>{this.active=undefined;});
 }
 private async processBatch(){
  // One model call at a time. Polls and user interaction continue independently.
  const rows=this.db.prepare(`SELECT mail,source,event,answer,attempts,report FROM proposals
    WHERE state IN ('queued','ready') AND due<=? ORDER BY due,rowid LIMIT 8`).all(this.now()) as Work[];
  for(const work of rows){
   if(this.stop.signal.aborted)return;
   await this.process(work);
  }
 }
 private finish(mail:string,state:ViewState,failure?:AimpLetter['autoFailure']){
  // Sending a failure notice does not turn a failed job into a success.
  this.db.prepare(`UPDATE proposals SET state=CASE WHEN report IS NULL THEN ? ELSE 'failed' END,
    notice=CASE WHEN report IS NOT NULL THEN ? END,source=NULL,answer=NULL,
    failure=COALESCE(?,failure) WHERE mail=?`).run(state,state,failure??null,mail);
  this.changed();
 }
 private async process(work:Work){
  const {mail}=work;
  const signal=this.stop.signal;
  let phase:'checking'|'running'='checking';
  try{
   const source:AutoSource=JSON.parse(work.source);
   let {answer,event}=work;
   let report:TaskFailure|undefined;
   if(work.report!==null){
    if(!isTaskFailure(work.report)||answer!==failureText[work.report])return this.finish(mail,'blocked');
    report=work.report;
   }
   if(!answer){
    const verified=await this.network.automaticProposal(source);
    if(signal.aborted)return;
    if(!verified||!this.available())return this.finish(mail,'blocked');
    const {proposal,rule,to}=verified;
    const target=rule?.target??'assistant';
    event=proposal.eventId;
    // A replay with another Relay id still has the same signed event id.
    const claim=this.db.prepare(`UPDATE OR IGNORE proposals SET state='running',event=?,target=?
      WHERE mail=? AND state='queued'`).run(event,target,mail);
    if(!claim.changes){
     // A second envelope for an already claimed event is blocked. A competing
     // drain of the same row must not overwrite the winning worker's outcome.
     const changed=this.db.prepare("UPDATE proposals SET state='blocked',source=NULL,answer=NULL WHERE mail=? AND state='queued'").run(mail);
     if(changed.changes)this.changed();
     return;
    }
    phase='running';
    this.changed();
    const budget=AbortSignal.any([signal,AbortSignal.timeout(120000)]);
    let detail:AimpLetter['autoFailure'];
    try{
     if(!rule||rule.target==='assistant')answer=await this.turn(proposal.body,budget);
     else{
      // The sender supplies only the signed proposal. Never accept a URL,
      // target or executable from the incoming text.
      const result=await this.dispatch({
       target:rule.target,id:event,body:plainAimpText(proposal.body),thread:proposal.thread,from:proposal.from,to,signal:budget,
       ...(rule.target==='webhook'?{url:rule.url,secret:rule.secret,authorize:async()=>{
        const latest=await this.network.automaticProposal(source);
        return this.available()&&!!latest&&latest.to===to&&latest.proposal.eventId===event&&
         latest.proposal.thread===proposal.thread&&latest.proposal.body===proposal.body&&
         latest.rule?.target==='webhook'&&latest.rule.url===rule.url&&latest.rule.secret===rule.secret;
       }}:{})
      });
      answer=plainAimpText(result);
     }
     budget.throwIfAborted();
     if(!answer.trim()||answer.length>4000)throw new AimpAnswerError('incomplete');
    }catch(error){
     // No partial answers, model diagnostics or untracked external messages.
     // Service shutdown leaves an ambiguous turn for local review only.
     if(error instanceof WebhookOutcomeUnknown)return this.finish(mail,'uncertain');
     if(error instanceof WebhookNotAuthorized)return this.finish(mail,'blocked');
     if(signal.aborted||!trackedId.test(event))throw error;
     detail=error instanceof AimpAnswerError?error.reason:undefined;
     report=detail==='input_rejected'?'input_rejected':budget.aborted||detail==='timeout'?'timeout':
      detail&&detail!=='request_unknown'?'invalid_result':'unavailable';
     answer=failureText[report];
    }
    const ready=this.db.prepare("UPDATE proposals SET state='ready',answer=?,attempts=0,report=?,failure=? WHERE mail=? AND state='running' AND event=?")
     .run(answer,report??null,detail??null,mail,event);
    if(!ready.changes)return;
    phase='checking';
    this.changed();
   }
   if(signal.aborted)return;
   const outcome=await this.network.deliverAutomatically(source,answer,id=>{
    if(signal.aborted||event!==id||!this.available())return false;
    const changed=this.db.prepare("UPDATE proposals SET state='sending' WHERE mail=? AND state='ready'").run(mail);
    if(changed.changes!==1)return false;
    return true;
   },report);
   this.finish(mail,outcome);
  }catch(error){
   // Only a read-only preflight is safe to repeat. Never retry an ambiguous
   // model turn or POST, even after restart.
   const sending=this.db.prepare('SELECT state FROM proposals WHERE mail=?').get(mail)?.state==='sending';
   if(!sending&&phase==='checking'&&error instanceof KTeamError&&
      (error.code==='aimp_busy'||error.code==='aimp_unreachable'||error.status>=500||error.status===429)){
    const delay=Math.min(60000,10000*2**Math.min(work.attempts,3));
    this.db.prepare('UPDATE proposals SET attempts=attempts+1,due=? WHERE mail=?').run(this.now()+delay,mail);
   }else if(!sending&&!signal.aborted&&phase==='running'&&error instanceof AimpAnswerError){
    this.finish(mail,'failed',error.reason);
   }else{
    this.finish(mail,sending||signal.aborted?'uncertain':'failed');
   }
  }
 }
 async close(){
  this.stop.abort();
  try{await this.active;}finally{this.db.close();}
 }
}
