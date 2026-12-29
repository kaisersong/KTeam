/** Private, bounded aggregates. No identifiers from jobs, model requests or conversations. */
export const insightRanges = ['today','week','month','quarter','all'] as const;
export type InsightRange = typeof insightRanges[number];
export const subjects = ['answers','writing','analysis','development','files','schedule','messages','unknown'] as const;
export type Subject = typeof subjects[number];
export const origins = ['personal','proactive','scheduled','collaboration'] as const;
export type WorkOrigin = typeof origins[number];
export const outcomes = ['success','partial','failed','unverified','cancelled'] as const;
export type Outcome = typeof outcomes[number];
export const reasons = ['model','tool','permission','connection','handoff','other'] as const;
export type FailureReason = typeof reasons[number];
export const purposes = ['dialog','routing','proactive','memory','voice','screen','aimp','embedding','other'] as const;
export type Purpose = typeof purposes[number];
export const meters = [
 'requests','retries','reported','input','output','reads','hits','eligible','cached','writes','written'
] as const;
export const exchanges = ['received','sent','accepted','rejected','uncertain'] as const;
export const activities = [
 'direct','group','delegated','point','draft','control','dictation','phone','screen',...exchanges,
 'jointSuccess','jointPartial','jointFailed','jointUnverified','jointCancelled'
] as const;
export type Activity = typeof activities[number];
export type Counts<K extends readonly string[]> = Record<K[number],number>;
export type Usage = Counts<typeof meters>;
export type Exchanges = Counts<typeof exchanges>;
export type Results = Counts<typeof outcomes> & Counts<typeof reasons>;
export type WorkSummary = Results & {subject:Subject;origin:WorkOrigin};
export type UsageLabel = {name:string;kind:'named'|'other'|'unknown'|'system';route?:'local'|'remote'};
export type InsightState = 'off'|'running'|'paused'|'frozen';
export interface InsightStamp {ownerEpoch:number;instanceId:string;generation:number;version:number}
export const insightActions = ['enable','pause','resume','clear'] as const;
export type InsightControl = InsightStamp & {action:typeof insightActions[number];confirmed:true};
export const quality = {gap:1,corrected:2,merged:4,paused:8,crash:16,clock:32,identity:64,storage:128} as const;
export interface WorkInsightsSnapshot extends InsightStamp {
 range:InsightRange;state:InsightState;zone:string;since:number;segment:number;asOf:number;
 first:string;last:string;flags:number;
 work:WorkSummary[];
 usage:Usage;
 trend:(Usage & {date:string;flags:number})[];
 purposes:(Usage & {purpose:Purpose})[];
 agents:(Usage & UsageLabel & {turns:number})[];
 models:(Usage & UsageLabel)[];
 peers:(Exchanges & UsageLabel)[];
 peerNamesUntil?:number;
 activities:Counts<typeof activities>;
}
export type InsightFilter = {range:InsightRange;subject:Subject;origin?:WorkOrigin;outcome:Outcome};
export type InsightLookup = InsightStamp & InsightFilter & {cursor?:number;focus?:number};
export type InsightResults = {
 items:{title:string;date:string;origin:WorkOrigin;position:number;reason?:FailureReason}[];
 cursor?:number;
};
export function zeroes<K extends readonly string[]>(names:K):Counts<K>{
 return Object.fromEntries(names.map(key=>[key,0])) as Counts<K>;
}
export function addCounts<K extends readonly string[]>(keys:K,to:Counts<K>,from:Counts<K>){
 for(const key of keys as readonly K[number][])to[key]+=from[key];
 return to;
}
export function closedCount(row:Pick<Results,'success'|'failed'|'partial'>){
 return row.success+row.partial+row.failed;
}
