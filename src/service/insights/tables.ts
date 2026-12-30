import type {DatabaseSync,StatementSync} from 'node:sqlite';
import {KTeamError} from '../../errors.js';
import {activities,exchanges,meters,origins,outcomes,purposes,reasons,subjects} from '../../protocol/work-insights.js';
import type {InsightState} from '../../protocol/work-insights.js';

export const VERSION=1;
export const RETENTION=366;
export const ALL=0;
export const limits={agent:32,model:32,peer:16} as const;
export type Dimension=keyof typeof limits;
export const resultColumns=[...outcomes,...reasons] as const;
export const columns={
 work:resultColumns,purpose:meters,agent:[...meters,'turns'],model:meters,peer:exchanges,interaction:activities,
} as const;
export type Table=keyof typeof columns;
export const tables=Object.keys(columns) as Table[];
export type Delta<T extends Table>=Partial<Record<typeof columns[T][number],number>>;
export type Control={
 version:number;state:InsightState;generation:number;since:number;segment:number;zone:string;salt:string;
 highDay:number;asOf:number;dirty:number;
};
export function dateLabel(day:number){return new Date(day*86400000).toISOString().slice(0,10);}
let calendar:{zone:string;format:Intl.DateTimeFormat}|undefined;
export function localDay(time:number,zone:string){
 // The number indexes calendar dates, never elapsed 24-hour intervals.
 if(calendar?.zone!==zone)calendar={zone,format:new Intl.DateTimeFormat('sv-SE',{
  timeZone:zone,calendar:'iso8601',year:'numeric',month:'2-digit',day:'2-digit',
 })};
 const day=calendar.format.format(time);
 const n=Date.parse(day+'T00:00:00Z')/86400000;
 if(!Number.isSafeInteger(n)||n<=0)throw Error('invalid_date');
 return n;
}
const names=(fields:readonly string[])=>fields.map(f=>`"${f}"`).join(',');
const values=(options:readonly string[])=>options.map(s=>`'${s}'`).join(',');
const identity=(system=false)=>`category TEXT NOT NULL CHECK(category IN ('other','unknown'${system?",'system'":''})
 OR (length(category)=32 AND category NOT GLOB '*[^0-9a-f]*')),`;
const keys:Record<Table,string>={
 work:`subject TEXT NOT NULL CHECK(subject IN (${values(subjects)})),origin TEXT NOT NULL CHECK(origin IN (${values(origins)})),`,
 purpose:`category TEXT NOT NULL CHECK(category IN (${values(purposes)})),`,
 agent:identity(true),model:identity(),peer:identity(),interaction:'',
};
const checkUsage=`CHECK(retries<=requests AND reported<=requests AND reads<=reported AND writes<=reported
 AND hits<=reads AND cached<=eligible AND eligible<=input AND written<=input AND input+output<=9007199254740991)`;
const checkExchange=`CHECK(accepted+rejected+uncertain=sent)`;
const checks:Record<Table,string>={
 work:`CHECK(${reasons.map(reason=>`"${reason}"`).join('+')}=failed)`,
 purpose:checkUsage,agent:checkUsage,model:checkUsage,peer:checkExchange,interaction:checkExchange,
};
function keyFields(table:Table){return table==='work'?['day','subject','origin']:table==='interaction'?['day']:['day','category'];}
const dayColumn='day INTEGER NOT NULL CHECK(day BETWEEN 0 AND 2932896)';

export function install(db:DatabaseSync){
 db.exec(`CREATE TABLE IF NOT EXISTS summary_control (
  id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('off','paused','running','frozen')),generation INTEGER NOT NULL,
  since INTEGER NOT NULL,segment INTEGER NOT NULL,zone TEXT NOT NULL,salt TEXT NOT NULL,
  highDay INTEGER NOT NULL,asOf INTEGER NOT NULL,dirty INTEGER NOT NULL CHECK(dirty IN (0,1))
 ) STRICT;
 INSERT OR IGNORE INTO summary_control VALUES(1,${VERSION},'off',0,0,0,'','',0,0,0);
 CREATE TABLE IF NOT EXISTS summary_quality(${dayColumn} PRIMARY KEY, flags INTEGER NOT NULL CHECK(flags BETWEEN 0 AND 2047)) STRICT;`);
 for(const table of tables){
  const counts=columns[table].map(name=>`"${name}" INTEGER NOT NULL DEFAULT 0
    CHECK("${name}" BETWEEN 0 AND 9007199254740991)`).join(',');
  db.exec(`CREATE TABLE IF NOT EXISTS ${table}_totals(
   ${dayColumn},${keys[table]}${counts},PRIMARY KEY(${names(keyFields(table))}),${checks[table]}
  ) STRICT, WITHOUT ROWID;`);
 }
}

/** Statements are compiled only for the fixed dimensions, never per entity or row. */
export class Totals {
 private statements=new Map<string,StatementSync>();
 constructor(readonly db:DatabaseSync){}
 prepare(sql:string){
  let statement=this.statements.get(sql);
  if(!statement){statement=this.db.prepare(sql);this.statements.set(sql,statement);}
  return statement;
 }
 // Reading a view can also prune revoked identities. Gate even those reads before resolving a directory.
 control(){
  const c=this.prepare('SELECT * FROM summary_control WHERE id=1').get() as Control|undefined;
  if(!c||c.version!==VERSION)throw new KTeamError('client_upgrade_required',409);
  return c;
 }
 mark(day:number,flags:number){
  this.prepare(`INSERT INTO summary_quality VALUES(?,?) ON CONFLICT(day)
   DO UPDATE SET flags=flags|excluded.flags`).run(day,flags);
 }
 flags(day:number){return Number(this.prepare('SELECT flags FROM summary_quality WHERE day=?').get(day)?.flags??0);}
 trim(first:number){
  for(const table of [...tables.map(name=>name+'_totals'),'summary_quality']){
   this.prepare(`DELETE FROM ${table} WHERE day>0 AND day<?`).run(first);
  }
 }
 clear(){
  for(const table of [...tables.map(name=>name+'_totals'),'summary_quality'])this.db.exec('DELETE FROM '+table);
 }
 add<T extends Table>(table:T,day:number,keys:string[],delta:Delta<T>){
  const counts=columns[table];
  const fields=keyFields(table);
  const numbers=counts.map(k=>(delta as Record<string,number>)[k]??0);
  if(!numbers.every(Number.isSafeInteger))throw Error('invalid_increment');
  // A receipt by itself does not satisfy the row invariants. Update the admitted row first.
  const result=this.prepare(`UPDATE ${table}_totals SET ${counts.map(n=>`"${n}"="${n}"+?`).join(',')}
    WHERE ${fields.map(n=>n+'=?').join(' AND ')}`).run(...numbers,day,...keys);
  if(result.changes===0){
   if(numbers.some(value=>value<0))throw Error('missing_bucket');
   const row=[day,...keys,...numbers];
   this.prepare(`INSERT INTO ${table}_totals VALUES(${row.map(()=>'?').join(',')})`)
    .run(...row);
  }
 }
 exists(table:Dimension,code:string){
  return Boolean(this.prepare(`SELECT 1 FROM ${table}_totals WHERE day=0 AND category=?`).get(code));
 }
 identified(table:Dimension){
  return this.prepare(`SELECT category FROM ${table}_totals WHERE day=0 AND length(category)=32 ORDER BY category`)
   .all().map(r=>String(r.category));
 }
 merge(table:Dimension,code:string,target:'other'|'unknown',flag:number){
  if(code.length!==32)throw Error('invalid_category');
  const metrics=columns[table];
  this.prepare(`INSERT INTO ${table}_totals SELECT day,?,${names(metrics)} FROM ${table}_totals WHERE category=?
   ON CONFLICT(day,category) DO UPDATE SET ${metrics.map(n=>`"${n}"="${n}"+excluded."${n}"`).join(',')}`)
   .run(target,code);
  this.prepare(`INSERT INTO summary_quality SELECT day,? FROM ${table}_totals WHERE category=?
   ON CONFLICT(day) DO UPDATE SET flags=flags|excluded.flags`).run(flag,code);
  this.prepare(`DELETE FROM ${table}_totals WHERE category=?`).run(code);
 }
 coldest(table:Dimension,today:number,busy:(key:string)=>boolean){
  const weight={agent:'requests+turns',model:'requests',peer:'sent+received'}[table];
  const rows=this.prepare(`SELECT category,SUM(CASE WHEN day>=? THEN ${weight} ELSE 0 END) AS weight
   FROM ${table}_totals WHERE length(category)=32 GROUP BY category ORDER BY weight,category`).all(today-29);
  return rows.map(r=>String(r.category)).find(key=>!busy(key));
 }
 sum<T extends Table>(table:T,start:number,end:number,byDay=false){
  const fields=byDay?['day']:keyFields(table).slice(1);
  const aggregate=columns[table].map(n=>`coalesce(SUM("${n}"),0) AS "${n}"`);
  return this.prepare(`SELECT ${[...fields,...aggregate].join(',')} FROM ${table}_totals WHERE day BETWEEN ? AND ?
   ${fields.length?'GROUP BY '+fields.join(','):''}`).all(start,end) as unknown as
   (Record<typeof columns[T][number],number>&{day:number;subject:typeof subjects[number];origin:typeof origins[number];category:string})[];
 }
}
