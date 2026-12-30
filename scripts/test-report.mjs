import {createHash} from 'node:crypto';
export const POSIX_MIN_TESTS=792;
export const WIN32_MIN_TESTS=792;
// Baseline: 766 declared tests on all platforms at 020efbf; six release regression
// tests, two queue-routing regressions and five group-directory, three GitHub-query and seven team-feedback and three signing-retry regressions are added here. Platform skips are included in the declared count.
export const floorFor=platform=>platform==='win32'?WIN32_MIN_TESTS:POSIX_MIN_TESTS;
export function parseStats(text){
 const read=name=>{const match=text.match(new RegExp('^# '+name+' (\\d+)\\r?$','m'));if(!match)throw Error('test_summary_missing_'+name);return Number(match[1]);};
 return Object.fromEntries(['tests','pass','fail','cancelled','skipped','todo'].map(name=>[name,read(name)]));
}
export function assertStats(stats){for(const name of ['tests','pass','fail','cancelled','skipped','todo'])if(!Number.isSafeInteger(stats?.[name])||stats[name]<0)throw Error('test_summary_invalid_'+name);if(stats.fail||stats.cancelled)throw Error('test_suite_failed');}
export function assertFloor(stats,minimum){assertStats(stats);if(!Number.isSafeInteger(minimum)||minimum<766)throw Error('test_floor_not_calibrated');if(stats.tests<minimum)throw Error('test_count_below_floor');return stats;}
export function shardSpec(value){if(value===undefined)return {index:1,count:1};const match=/^([1-9]\d*)\/([1-9]\d*)$/.exec(value);if(!match||Number(match[1])>Number(match[2])||Number(match[2])>16)throw Error('invalid_test_shard');return {index:Number(match[1]),count:Number(match[2])};}
export const partition=(files,shard)=>files.filter((_,index)=>index%shard.count===shard.index-1);
export const digest=value=>createHash('sha256').update(value).digest('hex');
export const POSIX_GROUPS=['darwin','linux'].flatMap(platform=>['22.24.0','24.24.0'].map(node=>({platform,arch:platform==='darwin'?'arm64':'x64',node,count:1})));
export const GROUPS=[
 ...POSIX_GROUPS,
 {platform:'win32',arch:'x64',node:'22.24.0',count:2},
 {platform:'win32',arch:'x64',node:'24.24.0',count:4},
 {platform:'win32',arch:'arm64',node:'24.24.0',count:2},
];
// Slim PR/main runs keep Node 24 POSIX full-suite reports. Windows x64 smoke does not upload a shard report.
export const SLIM_GROUPS=POSIX_GROUPS.filter(group=>group.node==='24.24.0');
export function groupsForMode(mode){
 if(mode==='full'||mode===undefined||mode==='')return GROUPS;
 if(mode==='slim')return SLIM_GROUPS;
 throw Error('invalid_ci_mode');
}
export function shardLabel(group,index){return `${group.platform}/${group.arch}/node-${group.node} ${index}/${group.count}`;}
export function missingShardLabels(reports,groups=GROUPS){
 const missing=[];
 for(const group of groups){
  const seen=new Set(reports.filter(r=>r.platform===group.platform&&r.arch===group.arch&&r.node===group.node).map(r=>r.shard?.index));
  for(let index=1;index<=group.count;index++)if(!seen.has(index))missing.push(shardLabel(group,index));
 }
 return missing;
}
export function unexpectedReportLabels(reports,groups=GROUPS){
 return reports.filter(report=>!groups.some(group=>report.platform===group.platform&&report.arch===group.arch&&report.node===group.node)).map(report=>`${report.platform}/${report.arch}/node-${report.node} ${report.shard?.index??'?'}/${report.shard?.count??'?'}`);
}
export function incompleteReportSetError(reports,groups=GROUPS){
 const expected=groups.reduce((sum,g)=>sum+g.count,0);
 const missing=missingShardLabels(reports,groups);
 const unexpected=unexpectedReportLabels(reports,groups);
 return `test_report_set_incomplete missing=${missing.join(',')||'none'} unexpected=${unexpected.join(',')||'none'} expected=${expected} actual=${reports.length}`;
}
export function verifyReports(reports,revision,groups=GROUPS){
 if(reports.length!==groups.reduce((sum,g)=>sum+g.count,0))throw Error(incompleteReportSetError(reports,groups));
 const summaries=[];
 for(const group of groups){
  const parts=reports.filter(r=>r.platform===group.platform&&r.arch===group.arch&&r.node===group.node);
  if(parts.length!==group.count||new Set(parts.map(r=>r.shard.index)).size!==group.count)throw Error('test_shards_missing_or_duplicated missing='+(missingShardLabels(reports,[group]).join(',')||'none'));

  const inventory=parts[0].inventory;
  if(!Array.isArray(inventory)||!inventory.length||new Set(inventory.map(f=>f.name)).size!==inventory.length)throw Error('test_inventory_invalid');
  const stats={tests:0,pass:0,fail:0,cancelled:0,skipped:0,todo:0};
  for(const part of parts){
   if(part.revision!==revision||part.shard.count!==group.count||part.shard.index<1||part.shard.index>group.count||JSON.stringify(part.inventory)!==JSON.stringify(inventory)||JSON.stringify(part.files)!==JSON.stringify(partition(inventory.map(f=>f.name),part.shard)))throw Error('test_shard_coverage_mismatch');
   assertStats(part.stats);for(const name of Object.keys(stats))stats[name]+=part.stats[name];
  }
  assertFloor(stats,floorFor(group.platform));summaries.push({...group,...stats});
 }
 return summaries;
}
