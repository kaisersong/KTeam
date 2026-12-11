import assert from 'node:assert/strict';
import {existsSync,lstatSync,mkdirSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {describeAssignedWorkspace,effectiveWorkspace} from '../src/service/kteam-space.js';
import {TeamStore} from '../src/service/team-store.js';
import {privateTempDir} from './helpers/private-temp.js';

test('an unavailable workspace can be checked without creating or following a link, and only a missing managed directory is recreated',()=>{
 const home=privateTempDir(join(tmpdir(),'kteam-workspace-recovery-'));
 const homeKey=process.platform==='win32'?'USERPROFILE':'HOME',previous=process.env[homeKey];
 process.env[homeKey]=home;
 const root=join(home,'.kteam'),space=join(home,'KTeamSpace');
 mkdirSync(root,{mode:0o700});mkdirSync(space,{mode:0o700});
 const store=new TeamStore(root);
 try{
  const missing=describeAssignedWorkspace(store,'member');
  assert.equal(missing.available,false);
  assert.equal(missing.reason,'missing');
  assert.equal(missing.recoverable,'recreate');
  assert.equal(existsSync(join(space,'bots','member')),false);
  assert.equal(effectiveWorkspace(store,'member'),join(space,'bots','member'));
  assert.equal(describeAssignedWorkspace(store,'member').reason,'ready');

  const linked=join(space,'bots','linked'),elsewhere=join(home,'elsewhere');
  mkdirSync(elsewhere,{mode:0o700});
  symlinkSync(elsewhere,linked);
  store.setState('kteam-space-workspace:'+JSON.stringify([null,'linked']),{path:space,revision:1});
  const changed=describeAssignedWorkspace(store,'linked');
  assert.equal(changed.reason,'changed');
  assert.equal(changed.recoverable,'none');
  assert.throws(()=>effectiveWorkspace(store,'linked'),/space_directory_changed|space_unavailable/);
  assert.equal(lstatSync(linked).isSymbolicLink(),true);

  const custom=join(home,'custom-workspace');
  const configured=describeAssignedWorkspace(store,'custom',undefined,custom);
  assert.equal(configured.recoverable,'choose_directory');
  assert.equal(configured.reason,'missing');
  assert.equal(existsSync(custom),false);

  rmSync(space,{recursive:true,force:true});
  const unavailable=describeAssignedWorkspace(store,'member');
  assert.equal(unavailable.reason,'space_unavailable');
  assert.equal(unavailable.recoverable,'space_settings');
  assert.equal(existsSync(space),false);
 }finally{store.close();if(previous===undefined)delete process.env[homeKey];else process.env[homeKey]=previous;rmSync(home,{recursive:true,force:true});}
});
