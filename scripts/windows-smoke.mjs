import {spawnSync} from 'node:child_process';
import {existsSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// Windows PR smoke covers platform-specific risks without the full sharded suite:
// path separators, CRLF checkout, file locks / updater, native host transport and a basic build.
export const WINDOWS_SMOKE_TESTS=[
 'dist/tests/windows-batch-path.test.js',
 'dist/tests/windows-shell.test.js',
 'dist/tests/windows-private-host.test.js',
 'dist/tests/windows-runtime-security.test.js',
 'dist/tests/windows-managed-pipes.test.js',
 'dist/tests/windows-host-shutdown.test.js',
 'dist/tests/windows-installation-absence.test.js',
 'dist/tests/windows-quit-exit.test.js',
 'dist/tests/platform-process.test.js',
 'dist/tests/source-eol.test.js',
 'dist/tests/updater.test.js',
 'dist/tests/enterprise-connectors.test.js',
 'dist/tests/check-workflow.test.js',
 'dist/tests/test-floor.test.js',
 'dist/tests/ci-matrix.test.js',
 'dist/tests/decoupling.test.js',
];

function run(command,args){
 const result=spawnSync(command,args,{stdio:'inherit',env:process.env,shell:process.platform==='win32'&&command==='npm'});
 if(result.error)throw result.error;
 if(result.status!==0)process.exit(result.status??1);
}

export function runWindowsSmoke(){
 if(process.platform!=='win32')throw Error('windows_smoke_requires_win32');
 run('npm',['run','verify:sources']);
 run('npm',['run','lint']);
 run('npm',['run','build']);
 run(process.execPath,['scripts/build-runtime.mjs']);
 run(process.execPath,['scripts/build-service-bundles.mjs']);
 for(const file of WINDOWS_SMOKE_TESTS){
  if(!existsSync(file))throw Error('windows_smoke_test_missing:'+file);
 }
 run(process.execPath,['--preserve-symlinks','--test','--test-timeout=600000',...WINDOWS_SMOKE_TESTS]);
 run(process.execPath,['scripts/smoke-cli.mjs']);
}

const invoked=process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));
if(invoked)runWindowsSmoke();
