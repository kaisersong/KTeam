import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {writeFileSync,rmSync,symlinkSync} from 'node:fs';
import {privateTempDir} from './helpers/private-temp.js';
import {isNebulaSnapshot,nebulaGraph,expandNebula} from '../src/ontology/nebula.js';
import {indexTopics} from '../src/ontology/timeline.js';
import {OntologyStore} from '../src/ontology/store.js';
import {readOntologySnapshot} from '../desktop/ontology-snapshot.js';
import type {Observation} from '../src/ontology/types.js';
import {digest} from '../src/ontology/evidence.js';

test('scan-local graph includes corroborating sources outside the first page and no transcripts or identities', t=>{
  const root=privateTempDir(join(tmpdir(),'kt-nebula-'));
  const db=new OntologyStore(root);
  t.after(()=>{db.close();rmSync(root,{force:true,recursive:true});});
  db.admin({action:'create',domain:'test'});
  const rows:Observation[]=['请核对《物料清单》和《运输清单》。','《物料清单》核对安排\n后续安排需跟进。'].map((text,i)=>({
    sourceId:digest('entry'+i),scope:digest('room'),actor:digest('actor'),kind:i?'meeting':'message',occurredAt:1723456789111+i,text,version:digest(text),
  }));
  let graph:ReturnType<typeof nebulaGraph>|undefined;
  db.observe('test',digest('profile'),rows,snippets=>{
    graph=nebulaGraph(indexTopics(rows,[...snippets,...snippets],[]));
  });
  assert.ok(graph&&isNebulaSnapshot(graph));
  const expanded=expandNebula(graph);
  const subject=expanded.nodes.find(node=>node.label==='物料清单')!;
  assert.equal(subject.kind,'topic');
  assert.deepEqual(expanded.edges.filter(edge=>edge.from===subject.id).map(x=>x.to).sort(),['G0','H1']);
  assert.equal(graph.sources.length,2);
  const wire=JSON.stringify(graph);
  for(const row of rows)for(const value of [row.sourceId,row.actor,row.scope,row.version,row.text])assert.ok(!value||!wire.includes(value));
  assert.deepEqual(db.observe('test',digest('profile'),rows).duplicates,2);
});

const snapshot={format:'kteam-nebula/1',topics:['运输清单'],sources:[['G12',100]],links:[[0,0,'mentions']]};
test('snapshot parser rejects unrecognized fields, duplicate identities, orphan nodes and invalid links',()=>{
  assert.ok(isNebulaSnapshot(snapshot));
  for(const patch of [{format:'other'},{path:'file.txt'},{links:[]},{topics:['<a>']},{topics:['x','x']},
    {topics:['x','y']},{sources:[['G12',0],['G12',0]]},{sources:[['G12',-1]]},{sources:[['G12',100,'more']]},
    {sources:[['https://invalid.example',0]]},{links:[[0,0,'execute']]},{links:[[0,1,'defines']]},
    {links:[[1,0,'defines']]},{links:[[0,0,'defines'],[0,0,'mentions']]}])
    assert.equal(isNebulaSnapshot({...snapshot,...patch}),false);
});
test('native snapshots are bounded regular files and failed reads leave no selection state',async t=>{
  const dir=privateTempDir(join(tmpdir(),'kt-nebula-file-')),file=join(dir,'graph.json');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(file,JSON.stringify({...snapshot,original:'x'}));
  await assert.rejects(readOntologySnapshot(file));
  writeFileSync(file,Buffer.alloc(12*1024*1024+1));
  await assert.rejects(readOntologySnapshot(file));
  writeFileSync(file,JSON.stringify(snapshot));
  if(process.platform!=='win32'){
    const alias=join(dir,'alias.json');
    symlinkSync(file,alias);
    await assert.rejects(readOntologySnapshot(alias));
  }
  assert.deepEqual(await readOntologySnapshot(file),snapshot);
});
