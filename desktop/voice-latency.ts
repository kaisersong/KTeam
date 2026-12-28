// Numeric session rows only. Do not accept transcripts, window titles or image bytes.
export const latencyStages=[
 'quietMs','stopToTurnMs','preDecisionCaptureMs','preDecisionThumbnailMs',
 'stopToPlanMs','stopToTargetMs','stopToDispatchMs','stopToAcceptedMs',
 'stopToEffectMs','stopToVerifiedMs','stopToAnswerMs','observeMs','modelMs','elapsedMs',
] as const;
export type LatencyStage=typeof latencyStages[number];
export type LatencySample=Record<string,number>;
export type LatencyPercentiles={n:number;p50:number;p95:number};
export type PreDecisionWait={
 captureMs?:LatencyPercentiles;thumbnailMs?:LatencyPercentiles;
 prefetchTurns:number;freshCaptureTurns:number;thumbnailTurns:number;blockedTurns:number;
};
export type LatencyGroup={
 samples:number;failed:number;stages:Partial<Record<LatencyStage,LatencyPercentiles>>;preDecision:PreDecisionWait;
};
export type VoiceLatencyBreakdown={
 samples:number;overall:LatencyGroup;
 byBoundary:Record<string,LatencyGroup>;
 byRoute:Record<string,LatencyGroup>;
 byBoundaryRoute:Record<string,LatencyGroup>;
};

const valid=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=Number.MAX_SAFE_INTEGER;
const round=(v:number)=>Math.round(v*1000)/1000;

// Nearest-rank: index ceil(p*n)-1 on the ascending sample. Empty input has no percentile.
export function latencyPercentile(values:readonly number[],p:number){
 if(!values.length||!(p>0)||p>1)return;
 const sorted=[...values].sort((a,b)=>a-b);
 return sorted[Math.max(0,Math.ceil(p*sorted.length)-1)];
}

function percentiles(values:number[]):LatencyPercentiles|undefined{
 const p50=latencyPercentile(values,.5),p95=latencyPercentile(values,.95);
 if(p50===undefined||p95===undefined)return;
 return {n:values.length,p50:round(p50),p95:round(p95)};
}

function groupKey(value:unknown){
 return valid(value)&&Number.isInteger(value)?String(value):'unknown';
}

function blocked(row:LatencySample){
 const capture=valid(row.preDecisionCaptureMs)&&row.preDecisionCaptureMs>0&&row.preDecisionPrefetched!==1;
 const thumbnail=valid(row.preDecisionThumbnailMs)&&row.preDecisionThumbnailMs>0;
 return {capture,thumbnail,either:capture||thumbnail};
}

function summarizeGroup(rows:LatencySample[]):LatencyGroup{
 const stages:Partial<Record<LatencyStage,LatencyPercentiles>>={};
 for(const stage of latencyStages){
  const values=rows.map(row=>row[stage]).filter(valid);
  const stats=percentiles(values);
  if(stats)stages[stage]=stats;
 }
 const capture=percentiles(rows.map(row=>row.preDecisionCaptureMs).filter(valid));
 const thumbnail=percentiles(rows.map(row=>row.preDecisionThumbnailMs).filter(valid));
 let prefetchTurns=0,freshCaptureTurns=0,thumbnailTurns=0,blockedTurns=0,failed=0;
 for(const row of rows){
  if(row.failed===1)failed++;
  if(row.preDecisionPrefetched===1)prefetchTurns++;
  const wait=blocked(row);
  if(wait.capture)freshCaptureTurns++;
  if(wait.thumbnail)thumbnailTurns++;
  if(wait.either)blockedTurns++;
 }
 return {samples:rows.length,failed,stages,preDecision:{
  ...(capture?{captureMs:capture}:{}),...(thumbnail?{thumbnailMs:thumbnail}:{}),
  prefetchTurns,freshCaptureTurns,thumbnailTurns,blockedTurns,
 }};
}

function collect(rows:LatencySample[],key:(row:LatencySample)=>string){
 const groups=new Map<string,LatencySample[]>();
 for(const row of rows){
  const id=key(row),list=groups.get(id);
  if(list)list.push(row);else groups.set(id,[row]);
 }
 const out:Record<string,LatencyGroup>={};
 for(const [id,list] of [...groups.entries()].sort(([a],[b])=>a.localeCompare(b)))out[id]=summarizeGroup(list);
 return out;
}

export function summarizeVoiceLatency(rows:readonly LatencySample[]):VoiceLatencyBreakdown{
 const samples=rows.filter(row=>row&&typeof row==='object'&&!Array.isArray(row));
 return {
  samples:samples.length,
  overall:summarizeGroup(samples),
  byBoundary:collect(samples,row=>groupKey(row.boundaryKind)),
  byRoute:collect(samples,row=>groupKey(row.routeKind)),
  byBoundaryRoute:collect(samples,row=>groupKey(row.boundaryKind)+':'+groupKey(row.routeKind)),
 };
}
