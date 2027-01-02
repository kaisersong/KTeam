import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {privateTempDir} from './helpers/private-temp.js';
import {withClickDom} from './helpers/react-act-dom.js';

test('an unloaded or failed conversation never claims to be empty, and failure can be retried',async t=>{
 const output=await build({entryPoints:[join(process.cwd(),'desktop/renderer/src/conversation-intro.tsx')],platform:'node',bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic'});
 const dir=privateTempDir(join(process.cwd(),'node_modules/.kteam-intro-ui-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'intro.mjs');writeFileSync(file,output.outputFiles[0]!.text);
 const {ConversationIntro}=await import(pathToFileURL(file).href);
 await withClickDom(async dom=>{
  let retries=0;
  const show=(state:string,kind='group',reason?:string)=>dom.mount(createElement(ConversationIntro,{state,kind,reason,onRetry:()=>{retries++;}}));
  await show('loading');
  assert.match(dom.markup(),/正在加载消息/);assert.doesNotMatch(dom.markup(),/发一条消息/);
  await show('failed','group','服务暂时不可用');
  assert.match(dom.markup(),/消息加载失败：服务暂时不可用/);assert.doesNotMatch(dom.markup(),/发一条消息/);
  await dom.click('重试');assert.equal(retries,1);
  await show('ready');
  assert.match(dom.markup(),/说说这个群想推进什么/);
  await show('ready','assistant');
  assert.doesNotMatch(dom.markup(),/conversation-intro/);
 });
});
