import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {WorkInsights} from '../src/service/insights/collector.js';
import {privateTempDir} from './helpers/private-temp.js';

test('工作回顾读取实际汇总表，趋势图和用途表区分缺报与零命中',async t=>{
 const dir=privateTempDir(join(process.cwd(),'node_modules/.kt-insights-'));
 const db=new DatabaseSync(join(dir,'summary.db'));
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
 const bundle=await build({stdin:{contents:"export {UsageTrend} from './trend';export {Purposes} from './usage';",
  resolveDir:join(process.cwd(),'desktop/renderer/src/insights')},write:false,bundle:true,
  platform:'node',format:'esm',packages:'external',jsx:'automatic'});
 const file=join(dir,'insights.mjs');
 writeFileSync(file,bundle.outputFiles[0]!.contents);
 const {UsageTrend,Purposes}=await import(pathToFileURL(file).href);
 let now=Date.UTC(2026,4,28,8);
 const stats=new WorkInsights(db,()=>now);
 const render=()=>{
  const view=stats.read('week');
  const chart=renderToStaticMarkup(createElement(UsageTrend,{view,plot:'tokens',choose:()=>{}}));
  const table=renderToStaticMarkup(createElement(Purposes,{view}));
  return {chart,table};
 };
 assert.equal(stats.read('week').state,'off');
 stats.change({...stats.read('week'),action:'enable',confirmed:true});
 const request={purpose:'dialog',retry:false,agent:'hidden-agent',model:'hidden-model'} as const;
 stats.begin(request)!();
 const missing=render();
 assert.match(missing.chart,/— Token/);
 assert.match(missing.chart,/命中 —/);
 assert.match(missing.table,/缓存命中 Token<strong>—/);
 now+=86400000;
 stats.begin(request)!({input:7,output:3,cached:0});
 const zero=render();
 assert.match(zero.chart,/10 Token/);
 assert.match(zero.chart,/命中 0/);
 assert.match(zero.table,/缓存命中 Token<strong>0/);
 now+=86400000;
 stats.begin(request)!({input:40,output:1});
 const partial=render();
 assert.match(partial.chart,/41 Token/);
 assert.match(partial.chart,/命中 —/);
 assert.match(partial.table,/缓存回报 1 \/ 3/);
 assert.doesNotMatch(partial.chart+partial.table,/hidden-(model|agent)/);
});
