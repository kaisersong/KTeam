import {randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {KTeamError} from '../../errors.js';
import {quality,insightActions,type InsightControl} from '../../protocol/work-insights.js';
import {IdentitySlots} from './identity.js';
import {ALL,install,localDay,RETENTION,Totals,VERSION,type Control,type Table,type Delta} from './tables.js';

export class Batch {
 constructor(readonly totals:Totals,readonly control:Control,readonly now:number){}
 each(day:number,fn:(d:number)=>void){
  if(!Number.isSafeInteger(day)||day<1||day>this.control.highDay)throw Error('invalid_day');
  if(day>this.control.highDay-RETENTION)fn(day);
  fn(ALL);
 }
 add<T extends Table>(table:T,day:number,keys:string[],delta:Delta<T>){
  this.each(day,d=>this.totals.add(table,d,keys,delta));
 }
 flag(day:number,flags:number){this.each(day,d=>this.totals.mark(d,flags));}
}

/** Held only by the owning host. Never take ownership from a second read connection. */
export class InsightWriter {
 readonly totals:Totals;
 readonly slots:IdentitySlots;
 private stopped=false;
 private active=false;
 private broken=false;
 constructor(db:DatabaseSync,readonly clock=Date.now){
  this.totals=new Totals(db);
  this.slots=new IdentitySlots(this.totals);
  try{
   this.lock(()=>{
    install(db);
    const c=this.totals.control();
    if(c.version!==VERSION)throw Error('incompatible');
    this.active=c.state==='running';
    if(!this.active)return;
    if(c.dirty)this.freeze(quality.crash);
    else this.advance(c);
   });
  }catch{this.broken=true;}
 }
 get running(){return this.active&&!this.stopped&&!this.broken;}
 protected get db(){return this.totals.db;}
 protected lock<T>(run:()=>T):T{
  if(this.db.isTransaction)return run();
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const result=run();
   this.db.exec('COMMIT');
   return result;
  }catch(error){
   if(this.db.isTransaction)this.db.exec('ROLLBACK');
   throw error;
  }
 }
 private advance(c:Control,now=this.clock()){
  const today=localDay(now,c.zone);
  if(today<c.highDay||now<c.asOf){this.freeze(quality.clock);return;}
  if(today>c.highDay)this.totals.trim(today-RETENTION+1);
  this.totals.prepare('UPDATE summary_control SET asOf=?,highDay=?,dirty=1 WHERE id=1').run(now,today);
  c.asOf=now;c.highDay=today;
  return new Batch(this.totals,c,now);
 }
 private freeze(reason:number){
  this.broken=true;
  const c=this.totals.control();
  if(c.highDay)this.totals.mark(c.highDay,quality.gap|reason);
  this.totals.mark(ALL,quality.gap|reason);
  this.db.exec("UPDATE summary_control SET state='frozen',generation=generation+1,dirty=0 WHERE id=1");
  this.slots.reset();this.active=false;this.broken=false;
 }
 /** Analytics failures never roll back an accepted message or cause a retry. */
 protected write<T>(apply:(b:Batch)=>T,generation?:number):T|undefined{
  if(!this.running)return;
  try{
   return this.lock(()=>{
    const c=this.totals.control();
    if(c.state!=='running'||generation!==undefined&&generation!==c.generation)return;
    this.db.exec('SAVEPOINT work_insights');
    try{
     const batch=this.advance(c);
     const result=batch?apply(batch):undefined;
     this.db.exec('RELEASE work_insights');
     return result;
    }catch{
     this.db.exec('ROLLBACK TO work_insights; RELEASE work_insights');
     this.freeze(quality.storage);
    }
   });
  }catch{this.broken=true;}
 }
 inconsistent(){this.write(()=>{throw Error('inconsistent_evidence');});}
 gap(){
  this.write(b=>b.flag(b.control.highDay,quality.gap));
 }
 protected current(){
  if(this.stopped)throw new KTeamError('insight_host_changed',409);
  const c=this.totals.control();
  if(this.broken||c.version!==VERSION){c.state='frozen';return c;}
  if(c.state==='running'){
   if(!this.advance(c))return this.totals.control();
  }
  return c;
 }
 change(input:Pick<InsightControl,'generation'|'version'|'action'|'confirmed'>){
  const {action,version,generation,confirmed}=input;
  if(!insightActions.includes(action)||confirmed!==true||this.stopped)throw new KTeamError('insight_confirmation_required');
  const state=this.lock(()=>{
   const c=this.totals.control();
   if(generation!==c.generation||version!==c.version)throw new KTeamError('insight_revision_changed',409);
   if(action==='clear'){
    if(c.version!==VERSION)throw new KTeamError('client_upgrade_required',409);
    this.totals.clear();
    this.db.exec(`UPDATE summary_control SET state='off',since=0,segment=0,zone='',salt='',
     highDay=0,asOf=0,dirty=0,generation=generation+1 WHERE id=1`);
    return 'off';
   }
   if(action==='pause'&&c.state==='running'){
    if(!this.advance(c))return 'frozen';
    this.totals.mark(ALL,quality.paused);
    this.totals.mark(c.highDay,quality.paused);
    this.db.exec("UPDATE summary_control SET state='paused',generation=generation+1,dirty=0 WHERE id=1");
    return 'paused';
   }
   if(c.version!==VERSION||this.broken||!(action==='enable'&&c.state==='off'||
      action==='resume'&&(c.state==='paused'||c.state==='frozen')))throw new KTeamError('insight_revision_changed',409);
   const now=this.clock(),zone=c.zone||Intl.DateTimeFormat().resolvedOptions().timeZone;
   const today=localDay(now,zone);
   if(now<c.asOf||today<c.highDay)throw new KTeamError('insight_clock_invalid',409);
   this.totals.trim(today-RETENTION+1);
   if(action==='resume'){
    const flag=c.state==='paused'?quality.paused:quality.gap;
    for(let d=Math.max(c.highDay,today-RETENTION+1);d<=today;d++)this.totals.mark(d,flag);
    this.totals.mark(ALL,flag);
   }
   this.totals.prepare(`UPDATE summary_control SET state='running',generation=generation+1,
    since=?,segment=?,zone=?,salt=?,highDay=?,asOf=?,dirty=1 WHERE id=1`)
    .run(c.since||now,now,zone,c.salt||randomBytes(32).toString('hex'),today,now);
   return 'running';
  });
  this.active=state==='running';this.slots.reset();this.broken=false;
 }
 close(){
  if(this.running){
   try{this.lock(()=>this.db.exec("UPDATE summary_control SET dirty=0 WHERE id=1 AND state='running'"));}
   catch{/* A retained dirty marker forces an explicit restart boundary. */}
  }
  this.stopped=true;
  this.slots.reset();
 }
}
