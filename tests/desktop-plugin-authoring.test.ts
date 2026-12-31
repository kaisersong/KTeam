import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {parseTeamPlugin} from '../src/plugins/team/manifest.js';
import {authoringGuides,instructionsForAgent,meetingExample} from '../desktop/plugin-authoring.js';
import {readSelectedPlugin} from '../desktop/plugin-file.js';
import {parsePluginSource,pluginSourceLimit} from '../desktop/plugin-source.js';
import {createDesktopAPI,DESKTOP_METHODS,dispatchDesktop} from '../desktop/semantic-api.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';

test('the two desktop guides produce independent installable plugins with distinct versions',()=>{
 const custom=instructionsForAgent('shortcut','  请提取会议风险  ');
 assert.equal(custom.match(/请提取会议风险/g)?.length,1);
 assert.match(custom,/1–4096/);
 assert.match(custom,/1–16/);
 assert.match(custom,/\/plugin/);
 assert.doesNotMatch(instructionsForAgent('shortcut'),/请提取会议风险/);
 const source=instructionsForAgent('header');
 assert.match(source,/直接安装/);
 assert.match(source,/bot\.header/);
 assert.doesNotMatch(source,/catalog\.ts|src\/plugins/);
 const plugin=JSON.parse(source.split('清单示例\n')[1]!);
 assert.deepEqual(plugin,authoringGuides.header.example);
 assert.ok(parseTeamPlugin(plugin).ok);
 assert.throws(()=>parsePluginSource(JSON.stringify(authoringGuides.header.example),'paste'),/plugin_manifest_version/);
 const raw=JSON.stringify(meetingExample),fenced='\x60\x60\x60json\r\n'+raw+'\r\n\x60\x60\x60';
 assert.deepEqual(parsePluginSource(fenced,'paste'),meetingExample);
 assert.throws(()=>parsePluginSource(fenced,'file'),/invalid_plugin_json/);
 for(const invalid of ['false','[{}]','null','说明\n'+fenced,fenced+'\n'+fenced,'{','{} {}']){
  assert.throws(()=>parsePluginSource(invalid,'paste'),/invalid_plugin_json/);
 }
 assert.throws(()=>parsePluginSource('甲'.repeat(pluginSourceLimit/2),'paste'),/plugin_source_too_large/);
});

test('desktop picker accepts one bounded UTF-8 JSON file and reports safe errors through IPC',async t=>{
 const dir=privateTempDir(join(tmpdir(),'kteam-file-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const valid=join(dir,'test.JSON');
 writeFileSync(valid,'\ufeff'+JSON.stringify(meetingExample));
 assert.deepEqual(await readSelectedPlugin(valid),meetingExample);
 const rejected=['empty.json','invalid.json','not-json.txt','extra.json','wrong.json','missing.json','folder.json'];
 writeFileSync(join(dir,rejected[0]!),new Uint8Array(0));
 writeFileSync(join(dir,rejected[1]!),Buffer.from([123,34,0xf0,34,58,49,125]));
 writeFileSync(join(dir,rejected[2]!),JSON.stringify(meetingExample));
 writeFileSync(join(dir,rejected[3]!),Buffer.alloc(pluginSourceLimit+1));
 writeFileSync(join(dir,rejected[4]!),'{');
 mkdirSync(join(dir,'folder.json'));
 if(process.platform!=='win32'){
  symlinkSync(valid,join(dir,'alias.json'));rejected.push('alias.json');
 }
 for(const name of rejected){
  const code=name==='extra.json'?'plugin_source_too_large':name==='wrong.json'?'invalid_plugin_json':'invalid_plugin_file';
  await assert.rejects(readSelectedPlugin(join(dir,name)),{code,message:code});
 }
});

test('the copied example round-trips through the desktop file boundary, live preview, enable and revoke',async t=>{
 const root=privateTempDir(join(tmpdir(),'kteam-guide-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const upstream={brokerUrl:'http://127.0.0.1:1',kswarmUrl:'http://127.0.0.1:1'};
 initConfig(root,{version:1,...upstream});
 const host=await startHost({root,upstream});
 try{
  const source=instructionsForAgent('shortcut').split('清单示例\n')[1]!;
  const selected=join(root,'meeting.json');
  writeFileSync(selected,source);
  let picked=0,cancel=true;
  const call=(path:string,value?:unknown)=>hostRequest(root,'kteam-main',path,value);
  const api=createDesktopAPI(call,{nativeActions:{pickPluginManifest:async()=>{
   picked++;return cancel?null:readSelectedPlugin(selected);
  }}});
  assert.ok(DESKTOP_METHODS.includes('previewPluginFile'));
  await assert.rejects(dispatchDesktop(api,'pickPluginManifest',[]),/desktop_method_forbidden/);
  await assert.rejects(dispatchDesktop(api,'previewPluginFile',[{path:selected}]),/unknown_field/);
  await assert.rejects(createDesktopAPI(call).previewPluginFile(),/plugin_picker_unavailable/);
  assert.equal(picked,0);
  assert.equal(await dispatchDesktop(api,'previewPluginFile',[]),null);
  cancel=false;
  const preview=await api.previewPluginFile();
  assert.equal(picked,2);
  assert.deepEqual(preview,await api.previewPlugin({manifest:parsePluginSource(source,'paste')}));
  assert.deepEqual(preview.manifest,meetingExample);
  assert.ok(!JSON.stringify(preview).includes(root));
  assert.deepEqual((await api.plugins()).plugins,[]);
  writeFileSync(selected,JSON.stringify({...meetingExample,provider:{kind:'host'}}));
  await assert.rejects(api.previewPluginFile(),/unknown_field/);
  assert.deepEqual((await api.plugins()).plugins,[]);
  const request={manifest:preview.manifest,expectedRevision:preview.revision,expectedDigest:preview.digest};
  const added=await api.installPlugin(request);
  assert.equal(added.plugins[0].enabled,false);
  assert.deepEqual(await api.installPlugin(request),added);
  assert.equal((await api.pluginCommands()).commands.length,0);
  const id=meetingExample.id;
  const enabled=await api.changePlugin({id,action:'enable',expectedRevision:added.revision});
  const [cmd]=(await api.pluginCommands()).commands;
  const token={revision:cmd.revision,pluginId:id,commandId:cmd.commandId};
  assert.equal((await api.pluginDraft(token)).draft,meetingExample.contributes.commands[0]!.draft);
  await api.changePlugin({id,action:'remove',expectedRevision:enabled.revision});
  await assert.rejects(api.pluginDraft(token),/plugin_changed/);
  assert.equal((await api.pluginCommands()).commands.length,0);
 }finally{await host.close();}
});
