import {build} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {resolve,dirname} from 'node:path';
import {mkdirSync} from 'node:fs';
const out=resolve('build/host-lab'),dir=resolve('experiments/blood-host');
mkdirSync(out,{recursive:true});
const common={alias:{'sodium-universal':'sodium-javascript','sodium-native':'sodium-javascript'},bundle:true,platform:'node',target:'node24',format:'cjs',external:['sharp','electron','@napi-rs/keyring','better-sqlite3','onnxruntime-node','node-pty','nodejieba']};
await build({...common,entryPoints:['src/runtime/native-child.ts'],outfile:out+'/native-child.cjs'});
const host=async(name,extra={})=>{
 const output=await build({...common,entryPoints:['desktop/host-entry.ts'],outfile:out+'/'+name+'.cjs',...extra,metafile:true});
 const inputs=Object.keys(output.metafile.inputs);
 if(inputs.includes('experiments/blood-host/adapter.mjs')!==!!extra.plugins)throw Error('unexpected_kernel');
};
await host('baseline');
if(!process.argv.includes('--baseline-only')){
 if(process.platform!=='darwin')throw Error('host_lab_requires_macos');
 const run=(cmd,args,cwd)=>execFileSync(cmd,args,{cwd,stdio:'inherit'});
 run('blood',['build','kernel','--offline','--release','--emit','staticlib','--emit-header',out+'/kernel.h','-o',out+'/libkernel.a'],dir+'/kernel');
 run('cc',['-O3','-bundle','-undefined','dynamic_lookup','-I'+resolve(dirname(process.execPath),'../include/node'),'-I'+out,dir+'/bridge.c',out+'/libkernel.a','-o',out+'/kernel.node'],dir);
 const plugins=[{name:'native-host',setup(b){
  b.onResolve({filter:/^\.\/host-decisions\.js$/},args=>args.resolveDir===resolve('src/service')?{path:dir+'/adapter.mjs'}:undefined);
 }}];
 await host('blood',{plugins});
 await host('compact',{minifyWhitespace:true});
 await host('optimized',{plugins,minifyWhitespace:true});
}
