import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {existsSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {VoicePerformance} from '../desktop/voice-performance.js';
import {latencyPercentile,summarizeVoiceLatency} from '../desktop/voice-latency.js';
import {VoiceTiming} from '../desktop/voice-timing.js';
import {privateTempDir} from './helpers/private-temp.js';

function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-voice-latency-summary-'));
 const metrics=new VoicePerformance(root);
 t.after(()=>{metrics.stop();rmSync(root,{recursive:true,force:true});});
 const readRows=()=>readFileSync(join(root,'voice-performance.jsonl'),'utf8').trimEnd().split('\n')
  .map(line=>JSON.parse(line) as Record<string,number>);
 const readSummary=()=>JSON.parse(readFileSync(join(root,'voice-latency.json'),'utf8')) as ReturnType<typeof summarizeVoiceLatency>;
 return {root,metrics,readRows,readSummary};
}

test('最近邻百分位给出中位数与 P95，空样本没有数值',()=>{
 assert.equal(latencyPercentile([],.5),undefined);
 assert.equal(latencyPercentile([12],.5),12);
 assert.equal(latencyPercentile([12],.95),12);
 const samples=[10,20,30,40,50,60,70,80,90,100];
 assert.equal(latencyPercentile(samples,.5),50);
 assert.equal(latencyPercentile(samples,.95),100);
 assert.equal(latencyPercentile([4,1,3,2],.5),2);
});

test('按话段类型和本地或模型路径汇总各阶段 P50 与 P95',()=>{
 const rows:Record<string,number>[]=[
  {boundaryKind:1,routeKind:0,quietMs:180,stopToTurnMs:40,stopToPlanMs:90,stopToVerifiedMs:210,preDecisionCaptureMs:12,preDecisionPrefetched:1,failed:0},
  {boundaryKind:1,routeKind:0,quietMs:200,stopToTurnMs:50,stopToPlanMs:110,stopToVerifiedMs:240,preDecisionCaptureMs:18,preDecisionPrefetched:1,failed:0},
  {boundaryKind:3,routeKind:1,quietMs:800,stopToTurnMs:120,stopToPlanMs:640,stopToVerifiedMs:900,preDecisionCaptureMs:220,preDecisionThumbnailMs:35,failed:0},
  {boundaryKind:3,routeKind:1,quietMs:820,stopToTurnMs:140,stopToPlanMs:700,stopToVerifiedMs:980,preDecisionCaptureMs:260,preDecisionThumbnailMs:41,failed:0},
  {boundaryKind:3,routeKind:2,quietMs:810,stopToTurnMs:130,stopToPlanMs:660,stopToVerifiedMs:940,preDecisionCaptureMs:40,preDecisionPrefetched:1,preDecisionThumbnailMs:28,failed:0},
 ];
 const summary=summarizeVoiceLatency(rows);
 assert.equal(summary.samples,5);
 assert.deepEqual(summary.overall.stages.stopToVerifiedMs,{n:5,p50:900,p95:980});
 assert.deepEqual(summary.overall.stages.quietMs,{n:5,p50:800,p95:820});
 assert.equal(summary.byBoundary['1']!.samples,2);
 assert.equal(summary.byBoundary['3']!.samples,3);
 assert.deepEqual(summary.byBoundary['1']!.stages.stopToPlanMs,{n:2,p50:90,p95:110});
 assert.deepEqual(summary.byRoute['0']!.stages.stopToVerifiedMs,{n:2,p50:210,p95:240});
 assert.deepEqual(summary.byRoute['1']!.stages.stopToPlanMs,{n:2,p50:640,p95:700});
 assert.equal(summary.byRoute['2']!.samples,1);
 assert.deepEqual(summary.byBoundaryRoute['1:0']!.stages.stopToTurnMs,{n:2,p50:40,p95:50});
 assert.deepEqual(summary.byBoundaryRoute['3:1']!.preDecision.captureMs,{n:2,p50:220,p95:260});
 assert.equal(summary.byBoundary['1']!.preDecision.prefetchTurns,2);
 assert.equal(summary.byBoundary['1']!.preDecision.freshCaptureTurns,0);
 assert.equal(summary.byBoundary['1']!.preDecision.blockedTurns,0);
 assert.equal(summary.byRoute['1']!.preDecision.freshCaptureTurns,2);
 assert.equal(summary.byRoute['1']!.preDecision.thumbnailTurns,2);
 assert.equal(summary.byRoute['1']!.preDecision.blockedTurns,2);
 assert.equal(summary.overall.preDecision.blockedTurns,3);
 assert.equal(summary.byBoundaryRoute['3:2']!.preDecision.thumbnailTurns,1);
 assert.equal(summary.byBoundaryRoute['3:2']!.preDecision.freshCaptureTurns,0);
 assert.equal(summary.byBoundaryRoute['3:2']!.preDecision.blockedTurns,1);
});

test('决策前截屏和缩略图等待单独记账，规划后的观察与缩略图不计入',t=>{
 const {metrics,readRows}=fixture(t);
 let now=100;
 const clock=new VoiceTiming(()=>now,metrics);
 clock.start();now=400;clock.end(180,'navigation');
 now=430;
 const turn=clock.turn(1);
 turn.metric('prefetched');
 turn.metric('observe',16);
 turn.metric('thumbnail',7);
 now=520;turn.metric('localPlan');turn.metric('plan');
 now=560;turn.metric('observe',90);
 turn.metric('thumbnail',50);
 now=700;turn.finish();
 clock.close();
 const [row]=readRows();
 assert.ok(row);
 assert.equal(row.boundaryKind,1);
 assert.equal(row.routeKind,0);
 assert.equal(row.preDecisionPrefetched,1);
 assert.equal(row.preDecisionCaptureMs,16);
 assert.equal(row.preDecisionThumbnailMs,7);
 assert.equal(row.observeMs,106);
 assert.equal(row.quietMs,180);
 assert.equal(row.stopToPlanMs,300);
});

test('模型路径记录未预取的截屏等待，本地与模型同时出现记为混合路径',t=>{
 const {metrics,readRows}=fixture(t);
 const clock=new VoiceTiming(()=>500,metrics);
 clock.start();clock.end(800,'sentence');
 const model=clock.turn(1);
 model.metric('observe',240);
 model.metric('thumbnail',33);
 model.usage({calls:1,inputTokens:20,outputTokens:4,modelMs:180,corrected:false,usageReported:true});
 model.metric('plan');model.finish();
 clock.start();clock.end(200,'default');
 const mixed=clock.turn(2);
 mixed.metric('observe',30);mixed.metric('localPlan');
 mixed.usage({calls:1,inputTokens:8,outputTokens:2,modelMs:40,corrected:false,usageReported:true});
 mixed.metric('plan');mixed.finish();
 clock.start();clock.end(0,'open');
 clock.turn(3).finish();
 clock.close();
 const rows=readRows();
 assert.deepEqual(rows.map(row=>[row.boundaryKind,row.routeKind,row.preDecisionCaptureMs,row.preDecisionThumbnailMs,row.preDecisionPrefetched]),[
  [3,1,240,33,undefined],
  [0,2,30,undefined,undefined],
  [4,3,undefined,undefined,undefined],
 ]);
});

test('会话结束写出分段汇总，不含转写或画面，停止后目录只有数值诊断文件',t=>{
 const {root,metrics,readSummary}=fixture(t);
 metrics.start();
 metrics.record({sequence:1,boundaryKind:1,routeKind:0,quietMs:180,stopToTurnMs:42,stopToPlanMs:88,stopToVerifiedMs:205,
  preDecisionCaptureMs:11,preDecisionPrefetched:1,question:77,png:88,text:99} as Record<string,number>);
 metrics.record({sequence:2,boundaryKind:3,routeKind:1,quietMs:800,stopToTurnMs:130,stopToPlanMs:610,stopToVerifiedMs:940,
  preDecisionCaptureMs:210,preDecisionThumbnailMs:36});
 metrics.stop();
 const summary=readSummary();
 assert.equal(summary.samples,2);
 assert.deepEqual(summary.byBoundary['1']!.stages.stopToVerifiedMs,{n:1,p50:205,p95:205});
 assert.deepEqual(summary.byRoute['1']!.stages.stopToPlanMs,{n:1,p50:610,p95:610});
 assert.equal(summary.byRoute['1']!.preDecision.blockedTurns,1);
 assert.equal(summary.byRoute['0']!.preDecision.blockedTurns,0);
 const raw=readFileSync(join(root,'voice-latency.json'),'utf8');
 assert.doesNotMatch(raw,/question|png|text|transcript|utterance/i);
 if(process.platform!=='win32')assert.equal(statSync(join(root,'voice-latency.json')).mode&0o777,0o600);
 assert.deepEqual(readdirSync(root).sort(),['voice-latency.json','voice-performance.jsonl']);
});

test('汇总文件不跟随软链接', {skip:process.platform==='win32'},t=>{
 const {root,metrics}=fixture(t);
 const other=join(root,'ordinary');
 writeFileSync(other,'unchanged');
 metrics.start();
 metrics.record({sequence:1,stopToVerifiedMs:12});
 symlinkSync(other,join(root,'voice-latency.json'));
 metrics.stop();
 assert.equal(readFileSync(other,'utf8'),'unchanged');
 assert.equal(existsSync(join(root,'voice-performance.jsonl')),true);
});
