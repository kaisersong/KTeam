import {spawnSync,execFileSync} from 'node:child_process';
import {readdirSync,mkdirSync,readFileSync,writeFileSync,rmSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {withMobileInstall} from './mobile-install.mjs';
import {verifyReleaseChecks} from './release-regressions.mjs';
import {parseStats,assertStats,assertFloor,floorFor,shardSpec,partition,digest} from './test-report.mjs';

export function windowsTestWatchdog({count}){
 // The 75-minute Windows CI step also builds, installs mobile dependencies and cleans up.
 return {timeout:(count>1?60:45)*60_000,killSignal:'SIGKILL'};
}

export function runTests(){
 const files=readdirSync('dist/tests').filter(name=>name.endsWith('.test.js')).sort().map(name=>'dist/tests/'+name);
 const windows=process.platform==='win32',shard=shardSpec(process.env.KTEAM_TEST_SHARD),selected=partition(files,shard);
 if(!selected.length)throw Error('test_shard_empty');
 if(shard.count>1&&process.env.GITHUB_ACTIONS!=='true')throw Error('sharded_checks_require_ci_aggregation');
 const requested=process.env.KTEAM_TEST_CONCURRENCY;
 if(requested!==undefined&&!/^(?:[1-9]|1[0-6])$/.test(requested))throw Error('invalid_test_concurrency');
 const concurrency=requested?Math.min(windows?2:16,Number(requested)):windows?2:undefined;
 const directory='build/test-reports',stem=process.platform+'-'+process.arch+'-'+process.versions.node+'-'+shard.index;
 mkdirSync(directory,{recursive:true});const tap=directory+'/'+stem+'.tap',report=directory+'/'+stem+'.json';rmSync(tap,{force:true});rmSync(report,{force:true});
 // Each run installs into a private directory. The test process receives only that path.
 withMobileInstall({mobile:'mobile'},(installRoot)=>{
  const result=spawnSync(process.execPath,['--preserve-symlinks','--test','--test-reporter=spec','--test-reporter-destination=stdout','--test-reporter=tap','--test-reporter-destination='+tap,...(concurrency?['--test-concurrency='+concurrency]:[]),...(windows?['--test-timeout=600000']:[]),...selected],{
   stdio:'inherit',env:{...process.env,KTEAM_MOBILE_ROOT:installRoot},
   ...(windows?windowsTestWatchdog(shard):{})
  });
  if(result.error)throw result.error;
  if(result.status!==0){process.exitCode=result.status??1;return;}
  const results=readFileSync(tap,'utf8');
  const stats=parseStats(results);assertStats(stats);if(shard.count===1)assertFloor(stats,floorFor(process.platform));
  const releaseChecks=verifyReleaseChecks(files,selected,results);
  const revision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  writeFileSync(report,JSON.stringify({revision,platform:process.platform,arch:process.arch,node:process.versions.node,shard,inventory:files.map(name=>({name,sha256:digest(readFileSync(name))})),files:selected,stats},null,2));
  console.log(JSON.stringify({testReport:report,declared:stats.tests,skipped:stats.skipped,shard,fullFloor:floorFor(process.platform),releaseChecks}));
 });
}

const invoked=process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));
if(invoked)runTests();
