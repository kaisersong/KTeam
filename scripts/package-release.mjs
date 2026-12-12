import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {extractFile} from '@electron/asar';
import {sourceGitIdentity} from './build-identity.mjs';
import {signingTeam} from './local-mac-signing.mjs';
import {verifiedPlatform} from './release-platform.mjs';
import {verifyWindowsRelease} from './windows-release.mjs';

const pkg=JSON.parse(readFileSync('package.json','utf8'));
const tag=process.env.RELEASE_TAG??`v${pkg.version}`;
if(!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)||tag!==`v${pkg.version}`)throw Error('release_tag_version_mismatch');
const {key,arch}=verifiedPlatform('release_platform_not_verified');
const sha256=name=>createHash('sha256').update(readFileSync(`release/${name}`)).digest('hex');
const identity=asar=>{
 const info=JSON.parse(extractFile(asar,'build/build-info.json').toString());
 const source=sourceGitIdentity(process.cwd());
 if(info.dirty||info.version!==pkg.version||info.revision!==source.revision)throw Error('release_build_identity_mismatch');
 return info;
};
let artifacts;
if(key==='darwin-arm64'){
 const app='release/mac-arm64/KTeam.app';
 const info=identity(`${app}/Contents/Resources/app.asar`);
 const bundleVersion=execFileSync('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',`${app}/Contents/Info.plist`],{encoding:'utf8'}).trim();
 if(bundleVersion!==pkg.version)throw Error('release_bundle_version_mismatch');
 execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app],{stdio:'inherit'});
 const stem=`KTeam-${pkg.version}-mac-arm64`;
 const archive=`${stem}.zip`,metadata=`${stem}-build.json`;
 execFileSync('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',app,`release/${archive}`]);
 writeFileSync(`release/${metadata}`,JSON.stringify({...info,tag,platform:'darwin',arch:'arm64',signing:signingTeam(app)?'developer-id':'ad-hoc',notarized:false},null,2)+'\n');
 artifacts=[archive,metadata];
}else{
 const output=verifyWindowsRelease('release',arch,pkg.version);
 const info=identity(`release/${output.unpacked}/resources/app.asar`);
 const metadata=`KTeam-${pkg.version}-win-${arch}-build.json`;
 writeFileSync(`release/${metadata}`,JSON.stringify({...info,tag,platform:'win32',arch,signing:'unsigned',notarized:false},null,2)+'\n');
 artifacts=[...output.artifacts,metadata];
}
const sums=artifacts.map(name=>`${sha256(name)}  ${name}`).join('\n')+'\n';
writeFileSync('release/SHA256SUMS',sums);
console.log(sums);
