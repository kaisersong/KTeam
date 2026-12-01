import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {verifiedPlatform} from './release-platform.mjs';
import {verifyWindowsRelease,windowsRelease} from './windows-release.mjs';

if (process.platform !== 'win32') throw Error('windows_package_requires_native_windows');
const {arch} = verifiedPlatform('release_platform_not_verified');
const {version} = JSON.parse(readFileSync('package.json', 'utf8'));
const release = windowsRelease(arch, version);
const require = createRequire(import.meta.url);
const node = (args, options = {}) => execFileSync(process.execPath, args, {stdio:'inherit', ...options});
const builder = require.resolve('electron-builder/out/cli/cli.js');
const options = [
  `-c.nsis.artifactName=${release.setup}`,
  `-c.portable.artifactName=${release.portable}`,
  `-c.publish.channel=${release.channel}`,
  // Native addons installed by npm were built for standalone Node's ABI.
  ...(arch === 'arm64' ? ['-c.npmRebuild=true'] : []),
];
node([builder, '--config', 'electron-builder.yml', '--win', 'nsis', 'portable', `--${arch}`, '--publish', 'never', ...options]);
const unpacked = resolve('release', release.unpacked);
const resources = join(unpacked, 'resources');
node(['scripts/verify-packaged-build.mjs', resources]);
verifyWindowsRelease('release', arch, version);
// An x64 app can launch under emulation on Windows Arm. Check the real packaged architecture.
const env = {...process.env,ELECTRON_RUN_AS_NODE:'1'};
const actual = execFileSync(join(unpacked, 'KTeam.exe'), ['-p', 'process.arch'], {env,encoding:'utf8',timeout:30000}).trim();
assert.equal(actual, arch, 'Packaged Electron must run natively');
if (arch === 'arm64') {
  const modules = join(resources, 'app.asar.unpacked', 'node_modules');
  const probe = `const {join}=require('node:path');const load=name=>require(join(process.argv[1],name));
    const db=new (load('better-sqlite3'))(':memory:');
    require('node:assert/strict').equal(db.prepare('SELECT 1 AS value').get().value,1);
    db.close();
    load('sharp')({create:{width:1,height:1,channels:3,background:'#fff'}}).png().toBuffer()
      .catch(error=>{console.error(error);process.exitCode=1;});`;
  execFileSync(join(unpacked, 'KTeam.exe'), ['-e', probe, modules], {env,stdio:'inherit',timeout:30000});
}
console.log(JSON.stringify({arch,artifacts:release.artifacts}));
