// Read stdout from a single comparison. Keep failed or interrupted runs separate.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const rows=readFileSync(0,'utf8').split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
assert(rows.length);
const median=list=>{
 const v=[...list].sort((a,b)=>a-b);
 assert(v.length&&v.every(Number.isFinite));
 return Number(((v[Math.floor(v.length/2)]+v[Math.floor((v.length-1)/2)])/2).toFixed(3));
};
const first=rows[0];
const modes=Object.groupBy(rows,row=>row.mode);
for(const row of rows){
 assert.equal(row.desktop,first.desktop);
 assert.equal(row.model,first.model);
 assert.equal(row.tasks.length,first.model?6:0);
 assert(row.restart.epoch>row.epoch);
}
for(const [mode,runs] of Object.entries(modes)){
 assert.equal(runs.length,modes[first.mode].length);
 const tasks=runs.flatMap(r=>r.tasks);
 const result={mode,runs:runs.length,handshakeMs:median(runs.map(r=>r.handshake)),readyMs:median(runs.map(r=>r.ready)),
  restartMs:median(runs.map(r=>r.restart.ready)),idleMiB:median(runs.map(r=>median(r.idle)))};
 if(tasks.length){
  const sum=field=>tasks.reduce((n,task)=>n+task.usage[field],0);
  Object.assign(result,{model:first.model,tasks:tasks.length,correct:tasks.filter(t=>t.success).length,
   calls:sum('calls'),tools:sum('tools'),inputTokens:sum('inputTokens'),outputTokens:sum('outputTokens'),
   totalTokens:sum('inputTokens')+sum('outputTokens'),medianMs:median(tasks.map(t=>t.duration)),afterMiB:median(runs.map(r=>median(r.after)))});
 }
 console.log(JSON.stringify(result));
}
