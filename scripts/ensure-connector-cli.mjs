import {createRequire} from 'node:module';
import {existsSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

// A burst of CI jobs can get a CDN 403 for longer than the package installer's three short retries.
export function bundledCliRetryDelay(attempt){
 if(!Number.isInteger(attempt)||attempt<2||attempt>6)throw Error('invalid_cli_install_attempt');
 return Math.min(15000*(attempt-1),60000);
}

// The package installer exits 0 after a rejected download so npm install can continue.
export async function installBundledCliUntilPresent({present,install,wait,attempts=6}){
 if(typeof present!=='function'||typeof install!=='function'||typeof wait!=='function')throw Error('invalid_cli_install_hooks');
 if(!Number.isInteger(attempts)||attempts<1||attempts>6)throw Error('invalid_cli_install_attempt');
 for(let attempt=1;attempt<=attempts&&!present();attempt++){
  if(attempt>1)await wait(bundledCliRetryDelay(attempt));
  try{install();}
  catch(error){if(!present()&&attempt===attempts)throw error;}
 }
 if(!present())throw Error('bundled_cli_download_failed');
}

async function ensureConnectorCli(){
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
  const installer=join(root,'scripts/install.js');
  try{
   await installBundledCliUntilPresent({
    present:()=>existsSync(binary),
    install:()=>execFileSync(installerNode,[installer],{stdio:'inherit',env}),
    wait:delay,
   });
  }finally{rmSync(isolatedHome,{recursive:true,force:true});}
 }
 const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
 const actual=execFileSync(binary,['--version'],{encoding:'utf8',timeout:15000}).trim();
 if(actual!==`yzj-cli ${version}`)throw Error(`Bundled CLI version mismatch: ${actual}`);
 console.log(`Bundled ${actual} (${process.platform}-${process.arch})`);
}

const invoked=process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));
if(invoked)await ensureConnectorCli();
