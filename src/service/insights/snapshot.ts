import {addCounts,meters,exchanges,zeroes,purposes,quality,insightRanges,activities} from '../../protocol/work-insights.js';
import type {InsightRange,WorkInsightsSnapshot,UsageLabel} from '../../protocol/work-insights.js';
import {KTeamError} from '../../errors.js';
import {ALL,dateLabel,localDay,RETENTION,type Control,type Dimension,type Totals} from './tables.js';
import type {IdentitySlots,InsightDirectory} from './identity.js';

export function windowFor(c:Control,range:InsightRange){
 if(!insightRanges.includes(range))throw new KTeamError('insight_range_invalid');
 const end=c.highDay,begin=c.since?localDay(c.since,c.zone):0;
 const days={today:1,week:7,month:30,quarter:90,all:RETENTION}[range];
 const from=Math.max(begin,end-days+1);
 return {begin,from,end,start:range==='all'?ALL:from,until:range==='all'?ALL:end};
}
function names<T extends Record<string,number|string>>(rows:T[],label:(id:string)=>UsageLabel,keys:readonly string[],rank:string){
 const entries=new Map<string,T&UsageLabel>();
 for(const row of rows){
  const {category,...rest}=row;
  const current=label(String(category));
  const key=current.kind==='named'?String(category):current.kind;
  const prior=entries.get(key);
  if(prior){
   for(const name of keys)(prior as Record<string,number>)[name]=Number(prior[name])+Number(row[name]);
  }else entries.set(key,{...rest,...current} as unknown as T&UsageLabel);
 }
 const visible=Array.from(entries.values()).filter(row=>keys.some(name=>Number(row[name])>0));
 const count=new Map<string,number>();
 for(const row of visible)count.set(row.name,(count.get(row.name)??0)+1);
 const seen=new Map<string,number>();
 for(const row of visible)if(count.get(row.name)!>1){
  let next=(seen.get(row.name)??0)+1;
  while(count.has(row.name+' · '+next))next++;
  seen.set(row.name,next);row.name+=' · '+next;
 }
 return visible.sort((a,b)=>Number(b[rank])-Number(a[rank])||a.name.localeCompare(b.name));
}
type Snapshot=Omit<WorkInsightsSnapshot,'ownerEpoch'|'instanceId'>;
export function snapshot(t:Totals,c:Control,slots:IdentitySlots,range:InsightRange,directory:InsightDirectory):Snapshot{
 const {begin,from,end,start,until}=windowFor(c,range);
 const view:Snapshot={
  range,state:c.state,version:c.version,generation:c.generation,zone:c.zone,since:c.since,segment:c.segment,
  asOf:c.asOf,first:begin?dateLabel(range==='all'?begin:from):'',last:end?dateLabel(end):'',flags:0,
  work:[],usage:zeroes(meters),purposes:[],agents:[],models:[],peers:[],trend:[],activities:zeroes(activities),
 };
 if(!c.since)return view;
 const resolve=(table:Dimension)=>slots.resolve(c,table,directory,true);
 const agent=resolve('agent'),model=resolve('model'),peer=resolve('peer');
 view.agents=names(t.sum('agent',start,until),agent,[...meters,'turns'],'requests');
 view.models=names(t.sum('model',start,until),model,meters,'requests');
 view.peers=names(t.sum('peer',start,until),peer,exchanges,'sent');
 view.work=t.sum('work',start,until).filter(r=>r.success+r.partial+r.failed+r.unverified+r.cancelled>0);
 view.activities=t.sum('interaction',start,until)[0]??view.activities;
 const rows=t.sum('purpose',start,until);
 for(const purpose of purposes){
  const row=rows.find(r=>r.category===purpose);
  const usage=zeroes(meters);
  if(row)addCounts(meters,usage,row);
  addCounts(meters,view.usage,usage);
  view.purposes.push({purpose,...usage});
 }
 for(const rows of [view.agents,view.models]){
  const check=zeroes(meters);
  for(const line of rows)addCounts(meters,check,line);
  if(meters.some(key=>check[key]!==view.usage[key]))throw new KTeamError('insight_totals_inconsistent',409);
 }
 const exchange=zeroes(exchanges);
 for(const line of view.peers)addCounts(exchanges,exchange,line);
 if(exchanges.some(key=>exchange[key]!==view.activities[key]))throw new KTeamError('insight_totals_inconsistent',409);
 const usage=new Map(t.sum('purpose',from,end,true).map(row=>[row.day,row]));
 const flags=new Map(t.prepare('SELECT day,flags FROM summary_quality WHERE day BETWEEN ? AND ?').all(from,end)
  .map(row=>[Number(row.day),Number(row.flags)&255]));
 for(let day=from;day<=end;day++){
  const flag=flags.get(day)??0,metersForDay=zeroes(meters),row=usage.get(day);
  if(row)addCounts(meters,metersForDay,row);
  view.trend.push({date:dateLabel(day),flags:flag,...metersForDay});
  view.flags|=flag;
 }
 if(range==='all')view.flags|=t.flags(ALL)&255;
 if(c.state==='frozen')view.flags|=quality.gap;
 if(c.segment>c.since&&localDay(c.segment,c.zone)>=from)view.flags|=quality.paused;
 if(!Number.isSafeInteger(view.usage.input+view.usage.output))throw new KTeamError('insight_totals_inconsistent',409);
 return view;
}
