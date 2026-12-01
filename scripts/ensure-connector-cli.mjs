import {createRequire} from 'node:module';
import {existsSync,mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
const root=dirname(createRequire(import.meta.url).resolve('@yunzhijia/cli/package.json'));
const binary=join(root,'bin',process.platform==='win32'?'yzj-cli.exe':'yzj-cli');
if(!existsSync(binary)){
 const armWindows=process.platform==='win32'&&process.arch==='arm64';
 const installerNode=armWindows?process.env.KTEAM_WINDOWS_X64_NODE:process.execPath;
 if(!installerNode||!isAbsolute(installerNode))throw Error('windows_arm64_connector_requires_x64_build_node');
 if(armWindows){
  // The pinned connector only distributes an x64 Windows helper. Its installer
  // selects the binary from its own Node process architecture.
  const platform=execFileSync(installerNode,['-p','process.platform+"-"+process.arch'],{encoding:'utf8',timeout:15000}).trim();
  if(platform!=='win32-x64')throw Error('windows_arm64_connector_build_node_mismatch');
 }
 const isolatedHome=mkdtempSync(join(tmpdir(),'kteam-cli-installer-'));
 const env={...process.env,HOME:isolatedHome,USERPROFILE:isolatedHome,ELECTRON_RUN_AS_NODE:'1'};
 if(armWindows)delete env.YZJ_CLI_SKIP_INSTALL;
 try{execFileSync(installerNode,[join(root,'scripts/install.js')],{stdio:'inherit',env});}finally{rmSync(isolatedHome,{recursive:true,force:true});}
}
const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
const actual=execFileSync(binary,['--version'],{encoding:'utf8',timeout:15000}).trim();
if(actual!==`yzj-cli ${version}`)throw Error(`Bundled CLI version mismatch: ${actual}`);
console.log(`Bundled ${actual} (${process.platform}-${process.arch})`);
