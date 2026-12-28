import {KTeamError} from '../errors.js';
import type {DailyEnterpriseProvider} from '../protocol/assistant-daily-types.js';

type Row=Record<string,unknown>;
type Event={id:string;title:string;start:number;end:number;busy:boolean};
export const row=(value:unknown):Row=>value&&typeof value==='object'&&!Array.isArray(value)?value as Row:{};
export const string=(value:unknown)=>typeof value==='string'?value.trim().slice(0,256):'';
export function list(value:unknown,...keys:string[]):Row[]{
 if(Array.isArray(value))return value.map(row);
 for(const key of keys){
  const items=row(value)[key];
  if(Array.isArray(items))return items.map(row);
 }
 throw new KTeamError('daily_source_response_unknown',502);
}
export function wecomList(value:unknown,key:string){
 const entry=row(value);
 return entry[key]===undefined&&entry[key+'_count']===0?[]:list(value,key);
}
export function unwrap(value:unknown,provider:DailyEnterpriseProvider){
 const entry=row(value);
 if(entry.success===false||entry.ok===false||entry.errcode!==undefined&&entry.errcode!==0||
  (provider==='feishu'&&entry.ok!==true))throw new KTeamError('daily_source_unavailable',503);
 return entry.data??entry.result??value;
}
export function timestamp(value:unknown,offset=28800){
 if(typeof value==='number'&&Number.isFinite(value))return value<1e11?value*1000:value;
 if(typeof value!=='string')return NaN;
 if(/^\d{10}(?:\d{3})?$/.test(value))return timestamp(Number(value));
 if(/^\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(value))
  return Date.parse(value.replace(' ','T')+'Z')-offset*1000;
 return /(?:Z|[+-]\d{2}:?\d{2})$/.test(value)?Date.parse(value):NaN;
}
export function wecomTime(at:number){
 return new Date(at+28800000).toISOString().slice(0,19).replace('T',' ');
}
export function event(entry:Row):Event|undefined {
 if(['cancelled','canceled','declined'].includes(string(entry.status).toLowerCase()))return;
 const startField=row(entry.start_time??entry.start);
 const endField=row(entry.end_time??entry.end);
 // All-day entries have no hour to remind the user about.
 if(startField.date&&!startField.datetime&&!startField.timestamp||entry.is_all_day===true||entry.isAllDay===true)return;
 const timezone=row(entry.timezone);
 const offset=typeof timezone.timezone_offset==='number'?timezone.timezone_offset:28800;
 const start=timestamp(entry.begin_time??entry.startDateTime??startField.datetime??startField.dateTime??startField.timestamp??entry.start_time??entry.start,offset);
 const end=timestamp(entry.endDateTime??endField.datetime??endField.dateTime??endField.timestamp??entry.end_time??entry.end,offset);
 const id=string(entry.event_id??entry.eventId??entry.schedule_id??entry.sub_meeting_id??entry.meeting_id??entry.id);
 const title=string(entry.summary??entry.subject??entry.title);
 if(!id||!title||!Number.isFinite(start)||!Number.isFinite(end)||end<=start)
  throw new KTeamError('daily_source_response_unknown',502);
 return {id,title,start,end,busy:entry.transparency!=='transparent'&&entry.free_busy_status!=='free'};
}
