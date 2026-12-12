import{execFileSync}from'node:child_process';import{resolve}from'node:path';
import {verifyLocalTeam} from './local-mac-signing.mjs';
const app=resolve('release/mac-arm64/KTeam.app');execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app],{stdio:'inherit'});
const team = process.argv[2];
if (team && team !== '-') verifyLocalTeam(app, team);
execFileSync(process.execPath,['scripts/verify-packaged-build.mjs',resolve(app,'Contents/Resources')],{stdio:['ignore','pipe','inherit']});
console.log(JSON.stringify({localSignature:'codesign-verified',notarization:'not-checked'}));
