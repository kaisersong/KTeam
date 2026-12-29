import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {TeamStore} from '../src/service/team-store.js';
import {modelFingerprint,withModelFingerprints} from '../src/runtime/model-fingerprint.js';

const route={providerId:'fixture',protocol:'openai_legacy',baseUrl:'http://127.0.0.1:1234/v1',wireModel:'ordinary'};
const old=(runtimeOptions?:Record<string,unknown>)=>createHash('sha256').update(JSON.stringify({modelId:'test',...route,runtimeOptions})).digest('hex');

test('model identity excludes only the context window, including on the first explicit window',()=>{
 const initial=modelFingerprint('test',route);
 assert.equal(initial,old());
 assert.equal(modelFingerprint('test',{...route,runtimeOptions:{contextLimit:131072}}),initial);
 assert.notEqual(modelFingerprint('other',route),initial);
 for(const change of [{providerId:'other'},{protocol:'anthropic'},{baseUrl:route.baseUrl+'/proxy'},{wireModel:'different'},
   {runtimeOptions:{contextLimit:131072,reasoningEffort:'high'}},{runtimeOptions:{unknownOption:1}}]){
  assert.notEqual(modelFingerprint('test',{...route,...change}),initial);
 }
});

test('old windows keep only the verified digest across restarts and do not leak into another host',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-fingerprint-')),other=privateTempDir(join(tmpdir(),'kteam-other-'));
 let store=new TeamStore(root);
 const independent=new TeamStore(other);
 try{
  const options={reasoningEffort:'high',contextLimit:131072},before=old(options);
  const binding=store.bind({botId:'member',modelId:'test',model:route.wireModel,fingerprint:before,kind:'xiaok-hosted',revision:7});
  const current={...route,runtimeOptions:options},after={...route,runtimeOptions:{...options,contextLimit:524288}};
  const read=async(value:typeof current)=>{await Promise.resolve();return modelFingerprint('test',value);};
  assert.notEqual(await withModelFingerprints(store,()=>read(after)),before,'no alias without proof');
  const [first,second]=await Promise.all([withModelFingerprints(store,()=>read(current)),withModelFingerprints(independent,()=>read(current))]);
  assert.equal(first,before);assert.equal(second,old({reasoningEffort:'high'}));
  store.close();store=new TeamStore(root);
  await withModelFingerprints(store,async()=>{
   assert.equal(await read(after),before);
   assert.equal(modelFingerprint('test',{...route,runtimeOptions:{reasoningEffort:'high'}}),before);
   assert.notEqual(await read({...after,baseUrl:route.baseUrl+'/changed'}),before);
   assert.notEqual(await read({...after,runtimeOptions:{...after.runtimeOptions,reasoningEffort:'low'}}),before);
   assert.deepEqual(store.binding('member'),binding);
   store.bind({...binding,botId:'other-member',fingerprint:old({})});
   assert.equal(modelFingerprint('test',{...route,runtimeOptions:{}}),old({}));
   assert.equal(modelFingerprint('test',{...route,runtimeOptions:{contextLimit:131072}}),old({}));
   assert.notEqual(modelFingerprint('test',{...route,runtimeOptions:{otherOption:true}}),old({}));
  });
 }finally{
  independent.close();store.close();
  for(const dir of [root,other])rmSync(dir,{force:true,recursive:true});
 }
});
