import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {chmodSync,existsSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {selfIdentity} from 'aimp-bridge';
import {configureTailscaleCli} from '../src/runtime/connector-clis.js';
import {AimpFileStorage} from '../src/service/aimp-file-storage.js';
import {AimpAttachments,attachmentFailure,selectedFiles,sharing} from '../src/service/aimp-attachments.js';
import {fileTransport,localPeer} from '../src/service/aimp-file-transport.js';
import {digest,type Config} from '../src/vendor/aimp-attachments/contract.js';
import {author} from '../src/vendor/aimp-attachments/materials.js';
import {newGrid} from '../src/vendor/aimp-attachments/session.js';
import {privateTempDir} from './helpers/private-temp.js';

test('A detached Mac host selects Tailscale CLI mode without inventing a terminal',()=>{
 const env:NodeJS.ProcessEnv={ELECTRON_RUN_AS_NODE:'1'};
 configureTailscaleCli(env,'darwin');
 assert.deepEqual(env,{ELECTRON_RUN_AS_NODE:'1',TAILSCALE_BE_CLI:'1'});
 for(const platform of ['win32','linux'] as const){
  const other:NodeJS.ProcessEnv={};
  configureTailscaleCli(other,platform);
  assert.deepEqual(other,{});
 }
});

function account(name:string){
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const raw=Buffer.from(publicKey.export({format:'jwk'}).x!,'base64url');
 return {status:'connected' as const,device:'dev_'+name,address:'desk@'+name+'.aimp.example',
  handle:name,key:privateKey.export({type:'pkcs8',format:'pem'}).toString(),fingerprint:'SHA256:'+createHash('sha256').update(raw).digest('base64'),
  relay:'https://relay.aimp.example'};
}
const config:Config={kind:'s3',account:'a'.repeat(32),bucket:'test-attachments',accessKeyId:'fixtureaccess',secretAccessKey:'synthetic-value-for-local-test'};
const okay=()=>true;

test('Storage survives restart, binds credentials to enrollment and fails closed on tampering',async t=>{
 const root=privateTempDir(join(tmpdir(),'kteam-aimp-storage-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const one=account('one'),two=account('one'),scope='test-only';
 const identity=join(root,'aimp-network.json'),file=join(root,'config.json');
 writeFileSync(identity,JSON.stringify(one),{mode:0o600});
 writeFileSync(file,JSON.stringify(config),{mode:0o600});
 const vault=(device=one)=>new AimpFileStorage(root,{attachmentSession:()=>device},async c=>{assert.deepEqual(c,config);});
 const target=join(root,'aimp-storage',digest(scope)+'.enc');
 await assert.rejects(vault().import(scope,file,()=>false),/storage_locked/);
 assert.equal(existsSync(target),false);
 if(process.platform!=='win32'){
  chmodSync(file,0o644);
  await assert.rejects(vault().import(scope,file,okay),/storage_locked/);
  chmodSync(file,0o600);
 }
 assert.deepEqual(await vault().import(scope,file,okay),{configured:true});
 const stored=readFileSync(target,'utf8');
 for(const field of [one.key,config.secretAccessKey,config.accessKeyId,config.bucket,config.account])assert.ok(!stored.includes(field));
 if(process.platform!=='win32')assert.equal(statSync(target).mode&0o777,0o600);
 assert.deepEqual(await vault().import(scope,file,okay),{configured:true});
 assert.equal(stored,readFileSync(target,'utf8'));
 rmSync(file);
 assert.deepEqual(vault().read(scope),config);
 assert.throws(()=>vault(two).read(scope),/storage_locked/);
 assert.throws(()=>vault().read('another'),/storage_locked/);
 const i=stored.length-10;
 writeFileSync(target,stored.slice(0,i)+(stored[i]==='A'?'B':'A')+stored.slice(i+1));
 assert.throws(()=>vault().read(scope),/storage_locked/);
});

test('Storage rejects a failed cloud probe, concurrent identity changes and unsafe enrollment permissions',async t=>{
 const root=privateTempDir(join(tmpdir(),'kteam-aimp-storage-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const identity=join(root,'aimp-network.json'),file=join(root,'config.json');
 const current=account('one');
 writeFileSync(identity,JSON.stringify(current),{mode:0o600});
 writeFileSync(file,JSON.stringify(config),{mode:0o600});
 let active=true;
 const network={attachmentSession:()=>current};
 const offline=new AimpFileStorage(root,network,async()=>{throw Error('unavailable');});
 const changed=new AimpFileStorage(root,network,async()=>{active=false;});
 await assert.rejects(offline.import('scope',file,okay),/storage_locked/);
 await assert.rejects(changed.import('scope',file,()=>active),/storage_locked/);
 if(process.platform!=='win32'){
  chmodSync(identity,0o640);
  await assert.rejects(changed.import('scope',file,okay),/storage_locked/);
 }
 assert.equal(existsSync(join(root,'aimp-storage')),false);
});

test('The installed Bridge library uses the enrolled host and does not persist another device key',t=>{
 const root=privateTempDir(join(tmpdir(),'kteam-aimp-transport-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 let s=account('one');
 const peers={k:localPeer(s),a:localPeer(account('two')),b:localPeer(account('three'))};
 const g=newGrid(peers,['tailscale'],'peers');
 const {store}=fileTransport(root,g,()=>s,async()=>false);
 assert.deepEqual(selfIdentity(store),peers.k);
 assert.deepEqual(Object.keys(store.loadPins()),[peers.a.address,peers.b.address]);
 assert.ok(!existsSync(join(root,'controls',g.id,'keys')));
 s=account('one');
 assert.throws(()=>selfIdentity(store));
});

test('Only a staged pair from the current assistant room may be selected, never a path or retired draft',async()=>{
 const data=author('{"metric":"示例","values":[11,12,13,14,15,16]}','k');
 const setup=sharing({routes:['r2'],lan:'peers',uploads:{ids:['csv','png'],roomId:'room'}});
 const source={async content(value:unknown){
  const id=(value as {id:'csv'|'png'}).id,bytes=data[id];
  return {id,name:'test.'+id,extension:id,bytes:bytes.length,ok:true,data:bytes.toString('base64')};
 }};
 assert.deepEqual(await selectedFiles(setup,source,()=> 'room'),data);
 await assert.rejects(selectedFiles(setup,source,()=> 'other'),/aimp_stale/);
 const bad={async content(value:unknown){return {...await source.content(value),name:'test.exe'};}};
 await assert.rejects(selectedFiles(setup,bad,()=> 'room'),/aimp_invalid_attachments/);
 assert.throws(()=>sharing({...setup,path:'/tmp/forbidden'}));
 assert.throws(()=>sharing({...setup,routes:['lan'],lan:'peers'}));
 assert.equal(sharing({...setup,routes:['lan']}).lan,'all');
 const single=sharing({...setup,uploads:{roomId:'room',ids:['png']}});
 assert.deepEqual(await selectedFiles(single,source,()=> 'room'),{png:data.png});
 assert.throws(()=>sharing({...setup,routes:['r2','r2']}));
 assert.throws(()=>sharing({...setup,routes:['other']}));
 assert.throws(()=>sharing({...setup,uploads:{...setup.uploads,ids:['id','id']}}));
});

test('Stale, impermissible and simultaneous file jobs never enter a model or fall back to chat',async t=>{
 const root=privateTempDir(join(tmpdir(),'kteam-aimp-controller-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 let writes=0;
 const no=()=>{writes++;throw Error('unexpected_write');};
 const controller=new AimpAttachments(root,{noticeScope:()=> 'mine',attachmentSession:no,
  collaborationAuthority:no,attachmentMembers:async()=>{throw Error('not_authorized');},
  conversation:()=>({revision:'now',outgoing:[]})},
  {action:async(input:unknown)=>{assert.deepEqual(input,{action:'list'});return {jobs:[]};}},no,okay,()=>{},{content:no},no);
 const start={action:'start',revision:'now',peers:['a','b'],goal:'共享测试',attachments:{routes:['tailscale'],lan:'all'}};
 await assert.rejects(controller.action({...start,revision:'old'}),/aimp_stale/);
 const one=controller.action(start),two=controller.action(start);
 await Promise.all([assert.rejects(one,/not_authorized/),assert.rejects(two,/aimp_busy/)]);
 assert.deepEqual(await controller.action({action:'list'}),{jobs:[]});
 assert.throws(()=>controller.exportCopy({job:'../',id:'test'}));
 assert.equal(writes,0);
 await controller.close();
});

test('Attachment failures identify a single responsible participant, including older forwarded stops',()=>{
 assert.equal(attachmentFailure('peer_a_invalid_series'),'协作者 A 生成的示例未通过校验。');
 assert.equal(attachmentFailure('peer_k_peer_a_invalid_series'),attachmentFailure('peer_a_invalid_series'));
 assert.match(attachmentFailure('peer_b_invalid_peak'),/协作者 B.*唯一峰值/);
 assert.match(attachmentFailure('series_metric'),/小K.*指标名/);
 assert.match(attachmentFailure('peer_a_sample_write_failed'),/协作者 A.*保存/);
 assert.match(attachmentFailure('no_shared_route'),/no_shared_route/);
 assert.match(attachmentFailure('constructor'),/仅已核验/);
});
