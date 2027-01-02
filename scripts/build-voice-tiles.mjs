import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';

export function buildVoiceTiles(source, output) {
  const mode = process.env.KTEAM_BLOOD_TILES;
  if (mode === '0') return false;
  const tool = spawnSync('blood', ['--version'], {encoding:'utf8'});
  if (tool.status !== 0 || !/^blood 0\.0\.30\b/.test(tool.stdout)) {
    if (mode === '1') throw Error('voice_tiles_requires_blood_0.0.30');
    console.log('Voice tiles: using TypeScript (Blood 0.0.30 unavailable)');
    return false;
  }
  const include = join(dirname(realpathSync(process.execPath)), '..', 'include', 'node');
  if (!existsSync(join(include, 'node_api.h'))) throw Error('mac_build_node_api_headers_missing');
  const scratch = mkdtempSync(join(tmpdir(), 'kteam-voice-tiles-'));
  const lib = join(scratch, 'tiles.a');
  try {
    execFileSync('blood', ['build', 'tiles', '--offline', '--release', '--emit', 'staticlib',
      '--emit-header', join(scratch, 'tiles.h'), '-o', lib], {cwd:source, stdio:'inherit'});
    const imports = ['get_cb_info', 'get_typedarray_info', 'get_value_double', 'create_double', 'throw_error', 'create_function'];
    execFileSync('xcrun', ['--sdk', 'macosx', 'clang', '-std=c11', '-O3', '-target', 'arm64-apple-macos15.0',
      '-DNAPI_VERSION=8', '-I', include, '-I', scratch, '-bundle', '-Wl,-dead_strip', join(source, 'bridge.c'), lib,
      ...imports.map(name => '-Wl,-U,_napi_' + name),
      '-Wl,-exported_symbol,_napi_register_module_v1', '-Wl,-exported_symbol,_node_api_module_get_api_version_v1',
      '-o', output], {stdio:'inherit'});
    return true;
  } finally {
    rmSync(scratch, {recursive:true, force:true});
  }
}
