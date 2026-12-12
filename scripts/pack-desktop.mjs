import {fileURLToPath,pathToFileURL} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {localIdentity,sealedResources} from './local-mac-signing.mjs';
import {runPack} from './desktop-pack-input.mjs';

const root=dirname(dirname(fileURLToPath(import.meta.url)));

function main(){
  const identity = process.argv.includes('--adhoc') ? null : localIdentity();
  if (!identity) console.warn('Ad-hoc build. Replacing KTeam with this build may reset macOS permissions.');
  const signing = identity
    ? ['-c.mac.identity='+identity.hash, '-c.mac.forceCodeSigning=true',
       '-c.mac.signIgnore='+sealedResources]
    : ['-c.mac.identity=-','-c.mac.hardenedRuntime=false'];
  const build=process.env.npm_execpath?[process.execPath,process.env.npm_execpath,'run','build:desktop']:['npm','run','build:desktop'];
  return runPack({
    root,
    build,
    pack:[
      process.execPath,
      join(root,'node_modules/electron-builder/out/cli/cli.js'),
      '--mac','dir','--arm64','--publish','never',...signing,
      '-c.directories.output='+join(root,'release'),
    ],
    verify:[process.execPath,join(root,'scripts/verify-local-signature.mjs'),identity?.team ?? '-'],
    requireIdentity:true,
    env:identity ? process.env : {...process.env,CSC_IDENTITY_AUTO_DISCOVERY:'false'},
  });
}

const invoked=process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href;
if(invoked)process.exit(main());
