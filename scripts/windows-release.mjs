import {createHash} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import yaml from 'js-yaml';
import {verifiedPlatform} from './release-platform.mjs';

export function windowsRelease(arch, version) {
  verifiedPlatform('release_platform_not_verified', 'win32', arch);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('release_version_invalid');
  const suffix = arch === 'arm64' ? '-arm64' : '';
  const setup = `KTeam-setup-${version}${suffix}.exe`;
  const portable = `KTeam-portable-${version}${suffix}.exe`;
  const channel = `latest${suffix}`;
  return {
    setup, portable, channel,
    unpacked: arch === 'arm64' ? 'win-arm64-unpacked' : 'win-unpacked',
    artifacts: [setup, `${setup}.blockmap`, portable, `${channel}.yml`],
  };
}

export function verifyWindowsRelease(directory, arch, version) {
  const expected = windowsRelease(arch, version);
  const [setup, , , manifest] = expected.artifacts.map(file => join(directory, file));
  for (const artifact of expected.artifacts) {
    const info = statSync(join(directory, artifact));
    if (!info.isFile() || !info.size) throw Error('release_windows_artifact_invalid: ' + artifact);
  }
  const feed = yaml.load(readFileSync(manifest, 'utf8'));
  if (feed?.version !== version || feed.path !== expected.setup
    || !Array.isArray(feed.files) || feed.files.length !== 1 || feed.files[0]?.url !== expected.setup) {
    throw Error('release_windows_feed_mismatch: ' + expected.channel);
  }
  const installer = readFileSync(setup);
  const digest = createHash('sha512').update(installer).digest('base64');
  if (feed.sha512 !== digest || feed.files[0].sha512 !== digest || feed.files[0].size !== installer.length) {
    throw Error('release_windows_feed_digest_mismatch: ' + expected.channel);
  }
  return expected;
}
