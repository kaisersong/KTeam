import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';

test('桌面与服务冷启动不加载协作面板、通话会话或 RTC 传输，普通双工通话也不加载 RTC',async()=>{
 const entries=['desktop/main.ts','desktop/renderer/src/main.tsx','src/service/server.ts','src/service/voice-duplex.ts'];
 const {metafile}=await build({
  entryPoints:entries,bundle:true,platform:'node',format:'esm',packages:'external',write:false,
  outdir:'out',metafile:true,loader:{'.css':'empty','.svg':'text'},jsx:'automatic',
 });
 const eager=new Set<string>();
 function visit(path:string){
  if(eager.has(path))return;
  eager.add(path);
  for(const edge of metafile.inputs[path]?.imports??[]){
   if(edge.kind!=='dynamic-import')visit(edge.path);
  }
 }
 entries.slice(0,3).forEach(visit);
 assert.ok(!eager.has('src/service/voice-duplex.ts'));
 assert.ok(!eager.has('src/service/voice-context.ts'));
 visit('src/service/voice-duplex.ts');
 for(const path of ['desktop/point-ask.ts','desktop/screen-assist.ts','desktop/point-assist-panel.ts',
  'desktop/voice-audio-ducking.ts','desktop/voice-startup.ts','desktop/renderer/src/voice-session.ts',
  'src/service/voice-media.ts','werift']){
  assert.ok(!eager.has(path),path);
 }
 assert.ok(metafile.inputs['src/service/server.ts']!.imports.some(edge=>
  edge.kind==='dynamic-import'&&edge.path==='src/service/voice-duplex.ts'));
});
