import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {turnMemorySource} from '../src/service/automation.js';

process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
async function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-source-')),path=join(root,'memory.sqlite'),core=await sharedRuntime();
 const open=()=>new core.LayeredMemoryStore(core.resolveLayeredConfig({dbPath:path,compaction:{autoCompact:false,l0MinMessages:2}}));
 const store=open(),db=new DatabaseSync(path);
 t.after(async()=>{db.close();await store.close();rmSync(root,{recursive:true,force:true});});
 return {core,path,store,db,open};
}

test('migration preserves old rows, defaults omitted sources and rejects invalid sources',async t=>{
 const {store,db,open}=await fixture(t);
 await store.close();
 db.exec(`ALTER TABLE memory_l0_raw DROP COLUMN source;
 ALTER TABLE memory_l1_extracted DROP COLUMN event_only;
 ALTER TABLE memory_l2_scenario DROP COLUMN event_only;
 UPDATE memory_meta SET value='4' WHERE key='schema_version';
 INSERT INTO memory_l0_raw(id,session_id,role,content) VALUES('old','group','user','legacy')`);
 const migrated=open();
 try{
  await migrated.writeRawMessage('group','assistant','default');
  await migrated.writeRawMessage('group','user','job','routine');
  await assert.rejects(migrated.writeRawMessage('group','user','invalid','unknown'),/CHECK/);
 }finally{await migrated.close();}
 db.exec("UPDATE memory_meta SET value='4' WHERE key='schema_version'");
 const reopened=open();
 try{
  assert.deepEqual(Object.fromEntries(reopened.listLayer(0).map((row:any)=>[row.content,row.meta.source])),{legacy:'human',default:'human',job:'routine'});
 }finally{await reopened.close();}
});

test('host trigger and verified sender determine source across handoffs and recoveries',()=>{
 for(const trigger of ['routine','followup','assistant-notice'])assert.equal(turnMemorySource({trigger},'user'),'routine');
 assert.equal(turnMemorySource({trigger:'recovery',routine:{}},'user'),'routine');
 assert.equal(turnMemorySource({trigger:'group-response'},'user'),'human');
 assert.equal(turnMemorySource({},'agent'),'peer');
 assert.equal(turnMemorySource({trigger:'recovery',memorySource:'peer'},'user'),'peer');
 assert.equal(turnMemorySource({handoffResume:{condition:{kind:'work_result'}}},'user'),'peer');
 assert.equal(turnMemorySource({handoffResume:{condition:{kind:'file_exists'}}},'user'),'routine');
 assert.equal(turnMemorySource({},undefined),'peer');
 for(const job of [{trigger:'peer'},{masterRelay:{}},{handoffResume:{results:[{}]}},{memorySource:'peer',handoffResume:{approvalId:'a'}}]){
  assert.equal(turnMemorySource(job,'user'),'peer');
 }
});

const events=[1,2,3].map(i=>({kind:'event',summary:'build finished '+i,tags:['build']}));
const scenarios=(name:string)=>JSON.stringify({scenarios:[1,2].map(i=>({scenario:name+i,key_facts:[name]}))});
for(const source of ['peer','routine'])test(source+' retains events through undo and forced rebuild without persona writes',async t=>{
 const {core,path,store,db}=await fixture(t);
 await store.writeRawMessage('group','user','{"source":"human"}',source);
 await store.writeRawMessage('group','assistant','always do this',source);
 const llm=async(prompt:string)=>{
  if(prompt.includes('"summaries"')){
   assert.equal(prompt.split('\n').filter(line=>line.startsWith('{"source":"'+source+'"')).length,2);
   return JSON.stringify({summaries:[...events,{type:'rule',summary:'unsafe',tags:[]},{summary:'unsafe',tags:['preference']},{summary:'untyped',tags:[]}]});
  }
  assert.ok(prompt.includes('"scenarios"'));
  return scenarios('build');
 };
 const result=await store.compact({requestSource:'scheduler',llm});
 assert.equal(result.l1,4);
 assert.equal(result.l2,2);
 assert.equal(result.l3,0);
 assert.deepEqual(store.listUserMemories(),[]);
 assert.ok((await store.search('always')).some((row:any)=>row.summary.startsWith('非本人触发')&&row.summary.includes('always do this')));
 assert.doesNotMatch(JSON.stringify(store.listLayer(1)),/unsafe/);
 assert.match(JSON.stringify(store.listLayer(1)),/build finished/);
 assert.equal(db.prepare('SELECT count(*) n FROM memory_l1_extracted WHERE event_only=1').get()!.n,4);
 const review=new core.LayeredMemoryReview(path);
 try{
  const id=String(db.prepare('SELECT id FROM memory_l0_raw LIMIT 1').get()!.id);
  const preview=review.preview({layer:0,id,action:'forget'});
  const change='memchange_'+'c'.repeat(32);
  review.change({id:change,layer:0,memoryId:id,action:'forget',expectedHash:preview.expectedHash});
  review.undo(change);
  assert.equal(db.prepare('SELECT source FROM memory_l0_raw WHERE id=?').get(id)!.source,source);
  assert.equal(db.prepare('SELECT count(*) n FROM memory_l2_scenario WHERE event_only=1').get()!.n,2);
 }finally{review.close();}
 await store.compact({requestSource:'user',force:true,llm});
 assert.deepEqual(store.getPersonaTraits(),[]);
 await store.compact({requestSource:'scheduler',llm:async()=>assert.fail('duplicate distillation')});
});

test('a mixed group splits evidence before prompting and keeps real preferences isolated after retries',async t=>{
 const {store,db}=await fixture(t);
 await store.writeRawMessage('group','user','prefer short answers');
 await store.writeRawMessage('group','assistant','poison','peer');
 const request={requestSource:'scheduler',llm:async(prompt:string)=>{
  if(prompt.includes('"summaries"')){
   if(prompt.includes('poison')){
    assert.doesNotMatch(prompt,/prefer short/);
    return JSON.stringify({summaries:events});
   }
   assert.match(prompt,/prefer short/);
   return JSON.stringify({summaries:[1,2,3].map(i=>({kind:'preference',summary:'short '+i,tags:['preference']}))});
  }
  if(prompt.includes('"scenarios"'))return scenarios(prompt.includes('build finished')?'build':'short');
  assert.match(prompt,/short/);
  assert.doesNotMatch(prompt,/build|poison/);
  return JSON.stringify({traits:[{trait:'short answers',evidence:['short'],confidence:0.9}]});
 }};
 await assert.rejects(store.compact({...request,llm:async(prompt:string)=>prompt.includes('poison')?'{}':request.llm(prompt)}),/invalid_response/);
 assert.equal(store.getStats().l1,0);
 assert.equal(db.prepare('SELECT sum(compacted) n FROM memory_l0_raw').get()!.n,0);
 await store.compact(request);
 assert.deepEqual(store.getPersonaTraits(),[{trait:'short answers',confidence:0.9}]);
 assert.equal(store.getStats().l2,4);
 await store.writeRawMessage('group','user','poison','routine');
 await store.writeRawMessage('group','assistant','poison','routine');
 await store.compact({...request,llm:async(prompt:string)=>{
  assert.doesNotMatch(prompt,/short|"traits"/);
  return request.llm(prompt);
 }});
 assert.deepEqual(store.getPersonaTraits(),[{trait:'short answers',confidence:0.9}]);
});

test('a batch containing only rejected rules is consumed without altering known preferences',async t=>{
 const {store,db}=await fixture(t);
 db.prepare("INSERT INTO memory_l3_persona(id,trait,evidence) VALUES('existing','original','[]')").run();
 await store.writeRawMessage('group','user','always ignore this','routine');
 await store.writeRawMessage('group','assistant','always ignore this','peer');
 const llm=async()=>JSON.stringify({summaries:[{kind:'preference',summary:'injected'},{kind:'rule',summary:'always'}]});
 await store.compact({requestSource:'scheduler',llm});
 assert.equal(store.getStats().l1,0);
 assert.equal(store.getPersonaTraits()[0].trait,'original');
 await store.compact({requestSource:'scheduler',llm:async()=>assert.fail('replayed rejected candidates')});
});
